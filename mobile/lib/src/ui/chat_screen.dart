// One conversation: turns (newest at the bottom), queued messages, and the
// composer with attachments (any file), auto mode, model and one send/stop button. Sending while a turn
// runs goes into it (Claude, Codex, Antigravity, Grok) or waits as the next turn (other agents).
import 'dart:async';

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../backend.dart';
import '../models.dart';
import '../management.dart';
import '../state.dart';
import 'attachments.dart';
import 'lead_board.dart';
import 'steady_scroll.dart';
import 'sidebar.dart';
import 'theme.dart';
import 'glass.dart';
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'operation_screen.dart';
import 'turn_view.dart';

export 'attachments.dart' show AttachFrom, AttachmentSource, PickedFile, pickAttachments, pickedBytes;

part 'chat_home.dart';
part 'phone_composer.dart';

/// Per-project auto mode, remembered on the phone.
class AutoModeStore {
  AutoModeStore({this.persist = true});
  final bool persist;
  static const _storage = FlutterSecureStorage();
  final Map<String, bool> _memory = {};
  Future<bool> get(String key) async {
    if (_memory.containsKey(key) || !persist) return _memory[key] ?? false;
    try { return _memory[key] = await _storage.read(key: 'auto:$key') == '1'; } catch (_) { return false; }
  }
  Future<void> set(String key, bool value) async {
    _memory[key] = value;
    if (persist) { try { await _storage.write(key: 'auto:$key', value: value ? '1' : ''); } catch (_) {} }
  }
}

class ChatScreen extends StatefulWidget {
  const ChatScreen({
    super.key, required this.client, required this.feed, required this.projectId, this.conversation, this.account,
    this.autoStore, this.attachmentSource = pickAttachments, this.chatWait = const Duration(seconds: 25), this.revealTurn,
    this.drawer, this.linkedTask, this.onCompose, this.onTask, this.onCreated, this.onRemoved, this.onHistory, this.onFork, this.initialOffset = 0, this.onScroll, this.initialText = '', this.onDraft, this.attachOnOpen = false,
  });
  final Widget Function(String?)? drawer;
  final VoidCallback? onCompose, onRemoved, onHistory;
  final LeadTask? linkedTask;
  final ValueChanged<String>? onCreated, onTask;
  final ValueChanged<Conversation>? onFork;
  final double initialOffset;
  final void Function(String id, double offset)? onScroll;
  final String initialText;
  final bool attachOnOpen;
  final void Function(String? id, String text)? onDraft;
  final BackendClient client;
  final ConversationFeed feed;
  final Conversation? conversation;
  final String projectId;
  /// For a new conversation in a project with several accounts: the one picked for it.
  final String? account;
  final AutoModeStore? autoStore;
  final AttachmentSource attachmentSource;
  final Duration chatWait;
  /// Opened from a search hit: this turn is shown (and marked a moment) instead of the end.
  final String? revealTurn;
  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> with WidgetsBindingObserver {
  late final AutoModeStore autos = widget.autoStore ?? AutoModeStore();
  late final UploadCache images = UploadCache(widget.client, widget.projectId);
  final input = TextEditingController();
  late final attachments = Attachments(upload: (name, data, size) => widget.client.upload(widget.projectId, name, data, size), cache: images)
    ..addListener(() => setState(() {}));
  late final scroller = ScrollController(initialScrollOffset: widget.initialOffset, keepScrollOffset: false);
  final growth = Growth();
  /// Far enough from the end of the conversation for the button that goes back there.
  late final away = ValueNotifier(widget.initialOffset > 240);
  ChatFeed? chat;
  String? conversationId;
  String title = '新对话';
  bool auto = false, sending = false, translatable = false;
  List<ModelOption> models = [];
  String model = '';
  /// 思考强度 for the next message ('' = the model's default); offered when the picked model lists levels.
  String effort = '';
  bool effortPicked = false;
  List<EffortLevel> get efforts => models.where((item) => item.id == model).firstOrNull?.efforts ?? const [];
  String get sentEffort => efforts.any((item) => item.id == effort) ? effort : '';
  /// Slash commands of this conversation's account in the project, as last fetched.
  List<SlashCommand> commands = [];
  bool slashOpen = false;
  /// 在独立分支上做 for the next message (the App's switch in its「+」menu), and whether the project can (asked once).
  bool jobWanted = false;
  ({bool supported, String reason}) jobSupport = (supported: false, reason: '');
  /// This conversation's job is open: its messages go to it, so the switch is not offered. As on the desktop, read when
  /// the conversation opens and set once a message starts one (the conversation list is not polled while a chat is open).
  late bool jobOpen = widget.conversation?.jobOpen ?? false;
  late bool _pinned = widget.conversation?.pinned ?? false;
  bool starting = false;

  bool get _isPinned {
    final id = conversationId;
    if (id == null) return false;
    final live = widget.feed.conversations.where((item) => item.id == id).firstOrNull;
    return live?.pinned ?? _pinned;
  }

  Json? quota;
  bool _requestedQuota = false;
  @override
  void didUpdateWidget(covariant ChatScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    // On cold launch the permission probe may complete after chat restoration.
    if (!_requestedQuota && widget.client.canManage) unawaited(_loadQuota());
  }

  Future<void> _loadQuota() async {
    if (!widget.client.canManage) return;
    _requestedQuota = true;
    final name = widget.conversation?.account ?? widget.account ?? project?.defaultAccount;
    if (name == null || name.isEmpty) return;
    try {
      final list = records(await widget.client.manage('GET', 'accounts'));
      if (mounted) setState(() => quota = list.where((a) => a['name'] == name).firstOrNull);
    } on BackendError {
      // Quota is optional. Losing the management connection never blocks chat.
    }
  }

  String get _place => project == null ? widget.projectId : '${project!.name} · ${project!.label(account)}';

  Future<void> _details() async {
    final item = quota;
    await showAdaptiveSheet<void>(
      context: context,
      builder: (sheet) => SafeArea(child: ListView(shrinkWrap: true, children: [
        ListTile(title: Text(title), subtitle: Text(_place)),
        if (item != null) ...[
          const Divider(),
          ListTile(title: Text("${item['name']} 的套餐额度"), subtitle: Text(usageLabel(item))),
          for (final w in windows(item))
            ListTile(title: Text("${w['label']} 已用 ${w['used'].round()}%"), subtitle: Text(resetLabel(w['resetsAt']))),
          TextButton(onPressed: () async {
            Navigator.pop(sheet);
            try {
              await widget.client.manage('POST', "accounts/${item['name']}/usage");
              if (mounted) await _loadQuota();
            } on BackendError catch (error) {
              if (mounted) showMessage(context, error.message);
            }
          }, child: const Text('刷新额度')),
        ],
      ])),
    );
  }

  Widget _heading() {
    final floating = !hasRail(context) && iosGlass(context);
    final p = context.palette;
    final visible = quota == null ? <Json>[] : chatWindows(quota!, model);
    final used = visible.fold<num>(0, (high, w) => w['used'] > high ? w['used'] as num : high);
    final offline = chat?.error != null;
    final alert = offline ? (chat!.unauthorized ? '未授权' : '正在重连')
        : used >= 100 ? '额度已用尽' : used >= 75 ? '已用 ${used.round()}%' : '';
    final rail = hasRail(context);
    final caption = SizedBox(height: kToolbarHeight, child: Column(
        mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: floating ? CrossAxisAlignment.center : CrossAxisAlignment.start,
        children: [
          Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
          DefaultTextStyle.merge(
            style: TextStyle(fontSize: 12, color: p.text2, fontWeight: FontWeight.w400),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              if (alert.isNotEmpty)
                Flexible(child: Text('$alert · ', maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: !offline && used >= 90 ? p.red : p.amber))),
              Flexible(child: Text(_place, maxLines: 1, overflow: TextOverflow.ellipsis)),
              if (rail) ...[
                const SizedBox(width: 4),
                Icon(CupertinoIcons.chevron_down, size: 11, color: p.text2),
              ],
            ]),
          ),
        ],
      ));
    if (!rail) return Semantics(header: true, child: caption);
    return Semantics(button: true, hint: '查看对话详情', child: GestureDetector(
      behavior: HitTestBehavior.opaque, onTap: _details, child: caption,
    ));
  }

  Future<void> _phoneOptions(bool linked) async {
    FocusManager.instance.primaryFocus?.unfocus();
    final action = await _phoneSheet<String>(
      context: context,
      builder: (sheet) {
        Widget item(String value, String name, IconData icon) => ListTile(
          leading: Icon(icon), title: Text(name), onTap: () => Navigator.pop(sheet, value),
          textColor: value == 'delete' ? sheet.palette.red : null,
          iconColor: value == 'delete' ? sheet.palette.red : null,
        );
        return _SheetBody(title: '对话选项', closeLabel: '关闭对话选项', entries: [
          _SheetGroup(children: [
            if (models.isNotEmpty || !manualOnly || accountType != 'droid')
              item('settings', '发送设置', Icons.tune_rounded),
            item('details', '对话详情', Icons.info_outline_rounded),
          ]),
          if (conversationId != null) ...[
            _SheetGroup(children: [
              item('pin', _isPinned ? '取消置顶' : '置顶对话', _isPinned ? Icons.push_pin : Icons.push_pin_outlined),
              item('task', linked ? '查看任务' : '交给领航', Icons.checklist_rounded),
              item('rename', '重命名', Icons.edit_outlined),
            ]),
            if (widget.client.canManage) _SheetGroup(children: [
              item('archive', '归档对话', Icons.archive_outlined),
              item('delete', '删除对话', Icons.delete_outline_rounded),
            ]),
          ],
        ]);
      },
    );
    if (action == null || !mounted || !WorkspaceLayout.actsNow(context)) return;
    switch (action) {
      case 'settings': _showSettings();
      case 'details': await _details();
      case 'pin': await _togglePin();
      case 'task': await connectLeadTask(context, widget.client, conversationId!, widget.onTask);
      case 'rename': await _rename();
      default: await _manageChat(action);
    }
  }

  Timer? _reconnect;
  bool _showRetry = false;

  void _connectionChanged() {
    if (chat?.error == null) {
      _reconnect?.cancel();
      _reconnect = null;
      if (_showRetry) setState(() => _showRetry = false);
    } else {
      _reconnect ??= Timer(const Duration(seconds: 8), () {
        if (mounted && chat?.error != null) setState(() => _showRetry = true);
      });
    }
  }

  Future<void> _start() async {
    setState(() => starting = true);
    try {
      final path = 'projects/${widget.projectId}';
      if (project?.active == false) {
        if (!await confirmAction(context, '启用项目', '启用此项目并启动容器？')) return;
        await widget.client.manage('POST', '$path/enable');
      }
      final op = asMap(await widget.client.manage('POST', '$path/start'));
      if (!mounted) return;
      await trackOperation(context, widget.client, op);
      if (mounted) await widget.feed.refreshProjects();
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => starting = false);
    }
  }

  Future<void> _manageChat(String action) async {
    final id = conversationId;
    if (id == null) return;
    final remove = action == 'delete';
    if (remove && !await confirmAction(context, '删除对话', '将永久删除此对话记录，无法恢复。', action: '删除')) return;
    try {
      await widget.client.manage(remove ? 'DELETE' : 'PUT', 'conversations/$id', body: remove ? null : {'archived': true});
      if (!mounted) return;
      input.clear();
      if (widget.onRemoved != null) {
        widget.onRemoved!();
      } else {
        Navigator.pop(context);
      }
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    }
  }

  String _jobSeen = '';

  String get autoKey => '${widget.client.profile.id}:${widget.projectId}';
  Project? get project => widget.feed.project(widget.projectId);
  /// The account this conversation uses, where the project holds several (null: the project's only one).
  String? get account => (project?.accounts.length ?? 0) > 1 ? widget.conversation?.account ?? widget.account : null;
  String? get accountType => project?.account(account ?? project?.defaultAccount)?.type ?? project?.type;
  bool get harness => accountType == 'dsh';
  bool get manualOnly => const {'copilot', 'kiro', 'droid'}.contains(accountType);

  List<ModelOption> get offeredModels {
    if (!harness) return models;
    final first = chat?.turns.where((turn) => !turn.inherited).firstOrNull;
    if (first == null) return models;
    final provider = first.requestedModel.isEmpty ? 'official' : first.requestedModel.split(':').first;
    return models.where((item) => item.id.split(':').first == provider).toList();
  }

  String? get listAccount => account == null || account!.isEmpty ? null : account;

  /// The start of a command name being typed: the box holds nothing but `/` and it (and no attachment, which a command cannot carry).
  String? get slashToken => attachments.isEmpty ? RegExp(r'^/([\w:.-]*)$').firstMatch(input.text)?.group(1) : null;

  /// The commands to offer for what is typed: names starting with it first, then names containing it.
  List<SlashCommand> get slashMatches {
    final token = slashToken?.toLowerCase();
    if (token == null) return const [];
    final starts = commands.where((item) => item.name.toLowerCase().startsWith(token)).toList();
    return [...starts, ...commands.where((item) => !item.name.toLowerCase().startsWith(token) && item.name.toLowerCase().contains(token))].take(50).toList();
  }

  void _slashChanged() {
    final open = slashToken != null;
    // Asked for again each time the list opens: a turn may have reported new commands since.
    if (open && !slashOpen) {
      widget.client.commands(widget.projectId, account: listAccount).then((list) { if (mounted) setState(() => commands = list); }).catchError((_) {});
    }
    slashOpen = open;
  }

  void _pickSlash(SlashCommand item) {
    final text = '/${item.name} ';
    input.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length));
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    conversationId = widget.conversation?.id;
    unawaited(_loadQuota());
    title = widget.conversation?.name ?? '新对话';
    if (conversationId != null) _follow(conversationId!);
    if (conversationId != null && widget.revealTurn != null) unawaited(_reveal(widget.revealTurn!));
    input.text = widget.initialText;
    input.addListener(() => setState(_slashChanged));
    if (input.text.isNotEmpty) _slashChanged();
    if (widget.attachOnOpen) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && ModalRoute.of(context)?.isCurrent == true) _attach();
      });
    }
    scroller.addListener(() {
      if (!scroller.hasClients) return;
      away.value = scroller.offset > 240;
      final id = conversationId;
      if (id != null && widget.revealTurn == null) {
        widget.onScroll?.call(id, scroller.offset.clamp(0.0, scroller.position.maxScrollExtent));
      }
    });
    autos.get(autoKey).then((value) { if (mounted) setState(() => auto = value); });
    widget.client.canTranslate().then((value) { if (mounted) setState(() => translatable = value); }).catchError((_) {});
    widget.client.models(widget.projectId, account: listAccount).then((list) {
      if (!mounted) return;
      setState(() {
        models = list;
        if (harness && conversationId == null && list.isNotEmpty && !modelPicked) model = list.first.id;
      });
    }).catchError((_) {});
    widget.client.jobSupport(widget.projectId, account: listAccount).then((value) { if (mounted) setState(() => jobSupport = value); }).catchError((_) {});
  }

  Future<void> _toggleAuto() async {
    final next = !auto;
    if (next) {
      final ok = await showDialog<bool>(context: context, builder: (context) => AlertDialog(
        title: const Text('打开自动模式？'),
        content: const Text('之后发的消息里，工具直接执行，不再逐个确认（Claude 跳过权限确认，Codex 不再限制在工作区，其他账号自动批准）。'),
        actions: [TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('取消')), FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('打开'))],
      ));
      if (!mounted || ok != true) return;
    }
    setState(() => auto = next);
    await autos.set(autoKey, next);
  }

  void _pickModel(String id) => setState(() {
    model = id;
    modelPicked = true;
  });

  void _pickEffort(String id) => setState(() {
    effort = id;
    effortPicked = true;
  });

  void _toggleJob() {
    if (!jobWanted && !jobSupport.supported) {
      showMessage(context, '在独立分支上做用不了${jobSupport.reason.isEmpty ? '' : '：${jobSupport.reason}'}');
      return;
    }
    setState(() => jobWanted = !jobWanted);
    if (jobWanted) showMessage(context, '在独立分支上做：做完停在分支上，你在对话里说合并或丢掉，它照办');
  }

  /// The turn a search hit opened, while it is marked.
  String? found;
  final _foundKey = GlobalKey();

  /// Brings turn [turnId] on screen: fetched if it is further back than the latest turns, then scrolled to,
  /// a screen at a time while it is not built yet (the list builds only what is near the view).
  Future<void> _reveal(String turnId) async {
    final feed = chat;
    if (feed == null) return;
    final held = await feed.reveal(turnId);
    if (!mounted) return;
    // Not passed over in silence: the conversation opens at its end, and says why.
    if (!held) return showMessage(context, '没找到搜到的那一轮，可能已经不在这个对话里');
    setState(() => found = turnId);
    for (var tries = 0; tries < 80 && mounted; tries++) {
      await WidgetsBinding.instance.endOfFrame;
      if (!mounted) return;
      final target = _foundKey.currentContext;
      if (target != null && target.mounted) {
        final duration = MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 200);
        await Scrollable.ensureVisible(target, alignment: 0.9, duration: duration);
        break;
      }
      if (!scroller.hasClients) continue;
      // The list is reversed: older turns are further up, at larger offsets.
      final position = scroller.position;
      scroller.jumpTo((position.pixels + position.viewportDimension * 0.8).clamp(0, position.maxScrollExtent));
    }
    Timer(const Duration(milliseconds: 2400), () { if (mounted) setState(() => found = null); });
  }

  void _follow(String id) {
    _reconnect?.cancel();
    _reconnect = null;
    _showRetry = false;
    chat?.dispose();
    _jobSeen = '';
    chat = ChatFeed(widget.client, id, wait: widget.chatWait)..addListener(_connectionChanged)..addListener(_followModel)..addListener(_watchJob)..start();
  }

  /// Asks whether the conversation's branch is open again when a turn starts or ends: that is when it may close.
  void _watchJob() {
    final turns = chat?.turns ?? const <Turn>[];
    final seen = '${turns.length}:${turns.lastOrNull?.id}:${turns.lastOrNull?.status}';
    if (seen == _jobSeen) return;
    _jobSeen = seen;
    unawaited(_refreshJob());
  }

  Future<void> _refreshJob() async {
    final id = conversationId;
    if (id == null) return;
    try {
      final next = await widget.client.job(id);
      if (!mounted || id != conversationId) return;
      setState(() => jobOpen = next?.open ?? false);
    } catch (_) { /* an older backend does not let the phone read jobs: the switch keeps what the list said */ }
  }

  /// The model stays with the conversation: the one its latest message used, unless one was picked here.
  bool modelPicked = false;
  void _followModel() {
    final own = chat?.turns.where((turn) => !turn.inherited).toList() ?? const <Turn>[];
    if (own.isEmpty) return;
    // 思考强度 stays with the conversation the same way.
    final nextModel = modelPicked ? model : (harness && own.last.requestedModel.isEmpty ? 'official' : own.last.requestedModel), nextEffort = effortPicked ? effort : own.last.requestedEffort;
    if (nextModel == model && nextEffort == effort) return;
    setState(() { model = nextModel; effort = nextEffort; });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      chat?.start();
    } else if (state == AppLifecycleState.paused) {
      chat?.stop();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _reconnect?.cancel();
    chat?.dispose();
    final restore = widget.onDraft;
    if (restore != null) {
      final text = input.text;
      final id = conversationId;
      WidgetsBinding.instance.addPostFrameCallback((_) => restore(id, text));
    }
    input.dispose();
    attachments.dispose();
    scroller.dispose();
    away.dispose();
    super.dispose();
  }

  void _attach() => showAttachMenu(context, (from) => attachments.add(context, from, widget.attachmentSource));

  String? pendingSignature;
  String? pendingId;

  Future<void> _send() async {
    final text = input.text.trim();
    if (sending || (text.isEmpty && attachments.isEmpty) || attachments.uploading) return;
    setState(() => sending = true);
    try {
      final signature = [text, ...attachments.paths, model, sentEffort, auto, jobWanted, account].join('\u0000');
      if (pendingSignature != signature) {
        pendingSignature = signature;
        pendingId = DateTime.now().microsecondsSinceEpoch.toString();
      }
      var id = conversationId;
      if (id == null) {
        final created = await widget.client.createConversation(widget.projectId, account: account, projectUid: project?.projectUid.isNotEmpty == true ? project!.projectUid : null, sendId: project?.projectUid.isNotEmpty == true ? 'new-$pendingId' : null);
        if (!mounted) return;
        id = conversationId = created.id;
        widget.onCreated?.call(id);
        _follow(id);
      }
      final delivery = await widget.client.send(id, sendId: project?.projectUid.isNotEmpty == true ? pendingId : null, prompt: text, images: attachments.paths, model: model, effort: sentEffort, auto: auto && !manualOnly, job: jobWanted && !jobOpen);
      if (!mounted) return;
      if (jobWanted) { jobOpen = true; unawaited(_refreshJob()); }
      jobWanted = false;
      pendingSignature = null;
      input.clear();
      attachments.clear();
      // Only a new conversation takes its title from the first message (like the backend, 40 characters).
      if (widget.conversation == null && title == '新对话') {
        final first = text.isEmpty ? '附件' : text.replaceAll(RegExp(r'\s+'), ' ');
        title = first.length > 40 ? first.substring(0, 40) : first;
      }
      if (delivery == Delivery.queued && mounted) showMessage(context, '已排队，这一轮结束后自动发出');
      chat?.poke();
      // What was just sent is at the end.
      if (scroller.hasClients) scroller.jumpTo(0);
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  Future<void> _stop() async {
    final turn = chat?.activeTurn;
    if (turn == null) return;
    try { await widget.client.cancel(turn.id); chat?.poke(); } on BackendError catch (error) { if (mounted) showMessage(context, error.message); }
  }

  /// A fork is a new conversation: this page switches to it.
  void _openFork(Conversation created) {
    if (widget.onFork != null) return widget.onFork!(created);
    widget.onCreated?.call(created.id);
    // The new conversation has no job of its own yet.
    setState(() { conversationId = created.id; title = created.name.isEmpty ? title : created.name; _pinned = created.pinned; jobOpen = false; jobWanted = false; });
    _follow(created.id);
  }

  Future<void> _togglePin() async {
    final id = conversationId;
    if (id == null) return;
    final next = !_isPinned;
    try {
      await widget.client.setPinned(id, next);
      widget.feed.applyPinned(id, next);
      if (mounted) {
        setState(() => _pinned = next);
        showMessage(context, next ? '已置顶' : '已取消置顶');
      }
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    }
  }

  Future<void> _rename() async {
    final id = conversationId;
    if (id == null) return;
    final controller = TextEditingController(text: title);
    final name = await showDialog<String>(context: context, builder: (context) => AlertDialog(
      title: const Text('重命名对话'),
      content: TextField(controller: controller, autofocus: true, maxLength: 100),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
        FilledButton(onPressed: () => Navigator.pop(context, controller.text.trim()), child: const Text('保存')),
      ],
    ));
    if (name == null || name.isEmpty) return;
    try { await widget.client.rename(id, name); setState(() => title = name); } on BackendError catch (error) { if (mounted) showMessage(context, error.message); }
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final feed = chat;
    final ios = iosGlass(context);
    final task=widget.linkedTask;
    final worker=task?.workers.where((w)=>w.id==conversationId).firstOrNull;
    final hasTask=task!=null || widget.conversation?.taskId.isNotEmpty==true;
    final rail = hasRail(context);
    final inset = 0.0;
    final phoneFloating = ios && !rail;
    final pageCanvas = rail ? chatCanvasColor(context) : phoneCanvas(context);
    final heading = MediaQuery.withClampedTextScaling(
      maxScaleFactor: phoneFloating ? 1.12 : 1.28,
      child: feed == null ? _heading() : ListenableBuilder(listenable: feed, builder: (_, _) => _heading()),
    );
    final actions = <Widget>[
      if (widget.onCompose != null && !dockSidebar(context))
        IconButton(tooltip: '新对话', icon: Icon(ios || rail ? CupertinoIcons.square_pencil : Icons.edit_square), onPressed: widget.onCompose),
      if (!rail)
        IconButton(tooltip: '对话选项', onPressed: () {
          if (!WorkspaceLayout.actsNow(context)) return;
          _phoneOptions(task != null || widget.conversation?.taskTitle.isNotEmpty == true);
        },
          icon: Icon(ios ? CupertinoIcons.ellipsis : Icons.more_vert))
      else if (conversationId != null || (ios && (models.isNotEmpty || !manualOnly || accountType != 'droid')))
        PopupMenuButton<String>(tooltip: '对话选项',
          icon: ios ? const Icon(CupertinoIcons.ellipsis) : null,
          shape: ios ? RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)) : null,
          surfaceTintColor: Colors.transparent,
          onSelected: (choice) {
            switch (choice) {
              case 'settings': return _showSettings();
              case 'pin': return unawaited(_togglePin());
              case 'task': return unawaited(connectLeadTask(context, widget.client, conversationId!, widget.onTask));
              case 'rename': return unawaited(_rename());
              default: return unawaited(_manageChat(choice));
            }
          },
          itemBuilder: (_) => [
            if (ios && (models.isNotEmpty || !manualOnly || accountType != 'droid'))
              const PopupMenuItem(value: 'settings', child: Text('发送设置')),
            if (conversationId != null) ...[
              PopupMenuItem(value: 'pin', child: Text(_isPinned ? '取消置顶' : '置顶对话')),
              PopupMenuItem(value: 'task', child: Text(task != null || widget.conversation?.taskTitle.isNotEmpty == true ? '查看任务' : '交给领航')),
              const PopupMenuItem(value: 'rename', child: Text('重命名')),
              if (widget.client.canManage) ...const [
                PopupMenuItem(value: 'archive', child: Text('归档对话')),
                PopupMenuItem(value: 'delete', child: Text('删除对话')),
              ],
            ],
          ])
    ];
    final leading = widget.onHistory != null
        ? BackButton(onPressed: widget.onHistory)
        : widget.drawer != null ? const SidebarButton() : null;
    final composerWidget = feed != null
        ? ListenableBuilder(listenable: feed, builder: (context, _) => _composer(palette, feed.activeTurn, feed.followUps))
        : _composer(palette, null, const []);
    Widget buildBody(BuildContext bodyContext) {
      final centeredComposer = (ios && MediaQuery.sizeOf(bodyContext).width >= 600)
          ? Center(
              heightFactor: 1,
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 680),
                child: composerWidget,
              ),
            )
          : composerWidget;
      final dockedComposer = ColoredBox(
        color: pageCanvas,
        child: RepaintBoundary(child: centeredComposer),
      );
      return Column(children: [
        if (hasTask)
          ios
              ? Padding(
                  padding: const EdgeInsets.fromLTRB(14, 4, 14, 6),
                  child: Material(
                    color: PhoneTones.of(bodyContext).surface,
                    shape: RoundedRectangleBorder(
                      borderRadius: BorderRadius.circular(16),
                      side: BorderSide(color: PhoneTones.of(bodyContext).edge, width: .8),
                    ),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () => widget.onTask?.call(task?.id ?? widget.conversation!.taskId),
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 10),
                        child: Row(
                          children: [
                            Icon(CupertinoIcons.sparkles, size: 16, color: palette.accent),
                            const SizedBox(width: 9),
                            Expanded(
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Text(
                                    '${(worker?.dispatched ?? widget.conversation?.dispatched ?? false) ? '领航派发' : '关联任务'} · ${task?.title ?? widget.conversation!.taskTitle}',
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: palette.text),
                                  ),
                                  if (task != null)
                                    Text(
                                      '${worker?.label ?? ''} · 任务${task.label}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontSize: 12, color: palette.text2),
                                    ),
                                ],
                              ),
                            ),
                            const SizedBox(width: 8),
                            Text('查看任务 ›', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: palette.accent)),
                          ],
                        ),
                      ),
                    ),
                  ),
                )
              : Material(color:palette.accent.withValues(alpha:.07),child:ListTile(
                  dense:true,
                  title:Text('${(worker?.dispatched ?? widget.conversation?.dispatched ?? false)?'领航派发':'关联任务'} · ${task?.title ?? widget.conversation!.taskTitle}',
                    maxLines:1,overflow:TextOverflow.ellipsis),
                  subtitle:task==null?null:Text('${worker?.label ?? ''} · 任务${task.label}'),
                  trailing:const Text('查看任务 ›'),onTap:()=>widget.onTask?.call(task?.id ?? widget.conversation!.taskId),
                )),
        Expanded(child: feed == null
            ? Padding(padding: EdgeInsets.only(top: inset),
                child: ChatWelcome(title: '在 ${project?.name ?? widget.projectId} 里做点什么？'))
            : ListenableBuilder(listenable: feed, builder: (context, _) {
                if (!feed.loaded) {
                  if (feed.error == null) return const Center(child: CircularProgressIndicator.adaptive());
                  return Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(feed.error!, textAlign: TextAlign.center, style: TextStyle(color: palette.text3)),
                          const SizedBox(height: 12),
                          OutlinedButton(onPressed: feed.poke, child: const Text('重试')),
                        ],
                      ),
                    ),
                  );
                }
                final turns = feed.turns.reversed.toList();
                // Newest first: the gap row goes after the turns later than it.
                final gapAt = feed.gap > 0 ? turns.length - feed.beforeGap : -1;
                final jumpIcon = IconButton(
                  icon: Icon(Icons.arrow_downward_rounded, size: 20, color: palette.text),
                  tooltip: '回到底部',
                  visualDensity: VisualDensity.compact,
                  onPressed: () => MediaQuery.disableAnimationsOf(context)
                      ? scroller.jumpTo(0)
                      : scroller.animateTo(0, duration: const Duration(milliseconds: 260), curve: Curves.easeOut),
                );
                final jumpButton = ios
                    ? GlassPress(
                        child: Glass(radius: 20, capsule: true, child: SizedBox.square(dimension: 40, child: jumpIcon)),
                      )
                    : Material(
                        color: palette.surface,
                        shape: CircleBorder(side: BorderSide(color: palette.line)),
                        elevation: 2,
                        shadowColor: Colors.black26,
                        child: jumpIcon,
                      );
                Widget buildList(double bottomPad) => Stack(children: [
                  RepaintBoundary(
                    child: Align(alignment: Alignment.topCenter, child: ListView.builder(
                      controller: scroller, physics: SteadyPhysics(growth),
                      reverse: true, shrinkWrap: true, keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                      padding: EdgeInsets.only(top: 10 + (_showRetry ? 0 : inset), bottom: bottomPad),
                      itemCount: turns.length + (gapAt >= 0 ? 1 : 0) + (feed.earlier > 0 ? 1 : 0),
                      itemBuilder: (context, index) {
                        // Between a search hit's turns and the later ones: the turns not fetched, a page per tap.
                        if (index == gapAt) {
                          return _Gap(key: ValueKey('gap-$gapAt'), count: feed.gap, loading: feed.fillingGap, onTap: () => unawaited(feed.fillGap().catchError((_) {})));
                        }
                        final at = gapAt >= 0 && index > gapAt ? index - 1 : index;
                        // Above the oldest turn held: reaching it fetches the ones before.
                        if (at == turns.length) return _Earlier(key: ValueKey('earlier-${turns.last.id}'), onShown: feed.loadEarlier);
                        return TrackGrowth(
                          key: ValueKey(turns[at].id), growth: at == 0 ? growth : null,
                          child: _Found(key: turns[at].id == found ? _foundKey : null, on: turns[at].id == found,
                              child: TurnView(turn: turns[at], client: widget.client, images: images, onChanged: () => feed.poke(), canTranslate: translatable, onFork: _openFork)),
                        );
                      },
                    )),
                  ),
                  if (ios && !hasTask)
                    Positioned(
                      top: 0,
                      left: 0,
                      right: 0,
                      height: 14,
                      child: IgnorePointer(
                        child: DecoratedBox(
                          decoration: BoxDecoration(
                            gradient: LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: [pageCanvas, pageCanvas.withValues(alpha: 0)],
                            ),
                          ),
                        ),
                      ),
                    ),
                  if (ios)
                    Positioned(
                      bottom: 0,
                      left: 0,
                      right: 0,
                      height: 10,
                      child: IgnorePointer(
                        child: DecoratedBox(
                          decoration: BoxDecoration(
                            gradient: LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: [pageCanvas.withValues(alpha: 0), pageCanvas],
                            ),
                          ),
                        ),
                      ),
                    ),
                  Positioned(left: 0, right: 0, bottom: bottomPad + 8, child: Center(child: ValueListenableBuilder<bool>(
                    valueListenable: away,
                    builder: (context, shown, _) => AnimatedSwitcher(
                      duration: MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 150),
                      child: shown ? KeyedSubtree(key: const ValueKey('jump-shown'), child: jumpButton) : const SizedBox.shrink(key: ValueKey('jump-hidden')),
                    ),
                  ))),
                ]);
                return TweenAnimationBuilder<double>(
                  tween: Tween(begin: 0, end: 1),
                  duration: MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 160),
                  builder: (_, value, child) => Opacity(opacity: value, child: child),
                  child: Column(children: [
                  if (_showRetry) ...[
                    SizedBox(height: inset),
                    Material(color: palette.amber.withValues(alpha: .12), child: InkWell(
                      onTap: feed.poke,
                      child: SizedBox(width: double.infinity, child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                        child: Text(feed.unauthorized ? '此设备未获授权，请检查连接' : '仍未连接，点按重试',
                            style: TextStyle(color: palette.amber, fontSize: 13)),
                      )),
                    )),
                  ],
                  // A conversation shorter than the screen starts at the top; a longer one stays at its end.
                  // At the end the view follows the text being written; scrolled up, what is on screen stays put.
                  Expanded(
                    child: buildList(ios ? 6 : 0),
                  ),
                ]));
              })),
        dockedComposer,
      ]);
    }
    return WorkspaceScaffold(
      backgroundColor: pageCanvas,
      // The list's feed follows the drawer from the screen that gives it (it is a list on screen while open).
      drawer: widget.drawer?.call(conversationId),
      extendBodyBehindAppBar: false,
      scrollUnderTabs: false,
      appBar: (hasWorkspaceRail) => AppBar(
        automaticallyImplyLeading: !hasWorkspaceRail,
        leadingWidth: phoneFloating ? 62 : null,
        leading: hasWorkspaceRail ? const RailLeading() : leading == null ? null : phoneBarGroup(context, leading),
        titleSpacing: phoneFloating ? 4 : 0,
        backgroundColor: rail
            ? chatCanvasColor(context)
            : phoneFloating
            ? phoneCanvas(context)
            : PhoneTones.of(context).bar,
        surfaceTintColor: Colors.transparent,
        centerTitle: rail ? null : phoneFloating,
        scrolledUnderElevation: 0,
        shape: rail && !ios ? Border(bottom: BorderSide(color: palette.line, width: .5)) : null,
        title: phoneFloating
            ? DefaultTextStyle.merge(style: TextStyle(
                  color: palette.text, fontSize: 17, fontWeight: FontWeight.w600), child: heading)
            : heading,
        actions: ios && actions.isNotEmpty
            ? [
                Center(
                  widthFactor: 1,
                  child: GlassPress(
                    child: Glass(
                      radius: 25,
                      capsule: true,
                      child: SizedBox(
                        height: rail ? 40 : 44,
                        child: Row(mainAxisSize: MainAxisSize.min, children: actions),
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 12),
              ]
            : actions,
      ),
      body: Builder(builder: buildBody),
    );
  }

  Widget _composer(Palette palette, Turn? running, List<FollowUp> followUps) {
    final ready = project?.running ?? true;
    final uploading = attachments.uploading;
    final canSend = !sending && ready && !uploading && (input.text.trim().isNotEmpty || !attachments.isEmpty);
    return SafeArea(top: false, bottom: false, child: Padding(padding: composerPadding(context, chat: true), child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (project?.hostName.isNotEmpty == true)
        Text(project!.reason.isNotEmpty ? project!.reason : project!.hostName),
      if (!ready && project?.reason.isNotEmpty != true)
        Container(margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: palette.amber.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12)),
            child: widget.client.canManage ? Row(children:[
              const Expanded(child:Text('项目容器未运行')),
              FilledButton(onPressed:starting?null:_start,child:Text(starting?'正在启动':'启动容器')),
            ]) : Text('项目容器没有运行，在电脑上启动后才能对话。', style: TextStyle(color: palette.amber, fontSize: 13))),
      for (final item in followUps)
        Container(
          margin: const EdgeInsets.only(bottom: 6), padding: const EdgeInsets.fromLTRB(10, 2, 2, 2),
          decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(10), border: Border.all(color: palette.line)),
          child: Row(children: [
            Text('排队中', style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w600)),
            const SizedBox(width: 8),
            Expanded(child: Text(item.text.isEmpty ? '附件' : item.text, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13.5))),
            IconButton(icon: const Icon(Icons.close, size: 16), tooltip: '不发了', onPressed: () async {
              try { await widget.client.withdraw(conversationId!, item.id); chat?.poke(); } on BackendError catch (error) { if (mounted) showMessage(context, error.message); }
            }),
          ]),
        ),
      // The agent's guess at the next message (after the conversation's last turn): a tap writes it into the box.
      if (running == null && followUps.isEmpty && input.text.isEmpty && attachments.isEmpty && (chat?.turns.lastOrNull?.suggestion ?? '').isNotEmpty)
        Align(alignment: Alignment.centerLeft, child: Padding(padding: const EdgeInsets.only(bottom: 6), child: Semantics(button: true, label: '填入建议', child: GestureDetector(
          key: const ValueKey('suggestion'),
          onTap: () { final text = chat!.turns.last.suggestion; input.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length)); },
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
            decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(16), border: Border.all(color: palette.line)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.auto_awesome, size: 14, color: palette.text3), const SizedBox(width: 6),
              Flexible(child: Text(chat!.turns.last.suggestion, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13.5))),
            ]),
          ),
        )))),
      _ChatComposer(
        input: input,
        hint: running == null ? '给 ${project?.name ?? widget.projectId} 发消息' : (running.takesMessages ? '插话：会进入当前这一轮' : '排队：这一轮结束后发出'),
        onAttach: _attach,
        status: jobOpen || jobWanted
            ? (auto && !manualOnly ? '独立分支 · 自动执行' : '独立分支')
            : auto && !manualOnly ? '自动执行' : null,
        branch: jobOpen || jobWanted,
        delivery: running != null && (input.text.trim().isNotEmpty || !attachments.isEmpty)
            ? (running.takesMessages ? '插话' : '排队') : null,
        onSend: canSend ? _send : null,
        sending: sending,
        stop: running != null && input.text.trim().isEmpty && attachments.isEmpty ? _stopButton(palette, running) : null,
        above: [
          if (!attachments.isEmpty) AttachmentRow(attachments: attachments),
          if (slashMatches.isNotEmpty) _slashList(palette, slashMatches),
        ],
        options: (!hasRail(context) || iosGlass(context)) ? const [] : [
          if (!manualOnly && !jobWanted && !jobOpen) _chip(palette, Icons.bolt, '自动', auto, _toggleAuto),
          if (!jobOpen && accountType != 'droid') ...[
            if (!manualOnly && !jobWanted) const SizedBox(width: 6),
            _chip(palette, Icons.call_split, '独立分支', jobWanted, _toggleJob),
          ],
          if (models.isNotEmpty) ...[
            const SizedBox(width: 6),
            if (iosGlass(context))
              Builder(
                builder: (chipCtx) {
                  final canPick = running == null && offeredModels.isNotEmpty;
                  return Opacity(
                    opacity: canPick ? 1 : 0.45,
                    child: GlassPress(
                      child: InkWell(
                        borderRadius: BorderRadius.circular(14),
                        onTap: !canPick
                            ? null
                            : () async {
                                final picked = await showGlassMenu<String>(
                                  context: chipCtx,
                                  width: 224,
                                  items: [
                                    if (!harness)
                                      GlassMenuItem(value: '', label: '默认模型', selected: model.isEmpty),
                                    for (final item in offeredModels)
                                      GlassMenuItem(value: item.id, label: item.label, selected: item.id == model),
                                  ],
                                );
                                if (mounted && picked != null) _pickModel(picked);
                              },
                        child: _chipBody(palette, Icons.tune, _modelName, false),
                      ),
                    ),
                  );
                },
              )
            else
              PopupMenuButton<String>(
                initialValue: model, onSelected: _pickModel, enabled: running == null && offeredModels.isNotEmpty,
                itemBuilder: (_) => [if (!harness) const PopupMenuItem(value: '', child: Text('默认模型')), for (final item in offeredModels) PopupMenuItem(value: item.id, child: Text(item.label))],
                child: _chipBody(palette, Icons.tune, _modelName, false),
              ),
          ],
          if (efforts.isNotEmpty) ...[
            const SizedBox(width: 6),
            if (iosGlass(context))
              Builder(
                builder: (chipCtx) {
                  final canPick = running == null;
                  return Tooltip(
                    message: '思考强度',
                    child: Opacity(
                      opacity: canPick ? 1 : 0.45,
                      child: GlassPress(
                        child: InkWell(
                          borderRadius: BorderRadius.circular(14),
                          onTap: !canPick
                              ? null
                              : () async {
                                  final picked = await showGlassMenu<String>(
                                    context: chipCtx,
                                    width: 184,
                                    items: [
                                      GlassMenuItem(value: '', label: '思考：默认', selected: sentEffort.isEmpty),
                                      for (final item in efforts)
                                        GlassMenuItem(value: item.id, label: '思考：${item.label}', selected: item.id == sentEffort),
                                    ],
                                  );
                                  if (mounted && picked != null) _pickEffort(picked);
                                },
                          child: _chipBody(palette, Icons.psychology_outlined, sentEffort.isEmpty ? '思考' : efforts.firstWhere((item) => item.id == sentEffort).label, false),
                        ),
                      ),
                    ),
                  );
                },
              )
            else
              PopupMenuButton<String>(
                tooltip: '思考强度', initialValue: sentEffort, onSelected: _pickEffort, enabled: running == null,
                itemBuilder: (_) => [const PopupMenuItem(value: '', child: Text('思考：默认')), for (final item in efforts) PopupMenuItem(value: item.id, child: Text('思考：${item.label}'))],
                child: _chipBody(palette, Icons.psychology_outlined, sentEffort.isEmpty ? '思考' : efforts.firstWhere((item) => item.id == sentEffort).label, false),
              ),
          ],
        ],
      ),
    ])));
  }

  /// The commands matching what is typed, above the text field; a tap writes the name into the box.
  Widget _slashList(Palette palette, List<SlashCommand> items) => ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 216),
        child: ListView.builder(
          key: const ValueKey('slashCommands'), shrinkWrap: true, padding: const EdgeInsets.only(bottom: 4), itemCount: items.length,
          itemBuilder: (context, index) {
            final item = items[index];
            return InkWell(
              borderRadius: BorderRadius.circular(8), onTap: () => _pickSlash(item),
              child: Padding(padding: const EdgeInsets.symmetric(vertical: 7, horizontal: 2), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('/${item.name}${item.argumentHint.isEmpty ? '' : ' ${item.argumentHint}'}', maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontFamily: 'monospace', fontSize: 13.5, color: palette.text)),
                if (item.description.isNotEmpty) Text(item.description, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: palette.text3)),
              ])),
            );
          },
        ),
      );

  /// The stop button: a small rounded square on the filled circle, as on the desktop.
  Widget _stopButton(Palette palette, Turn running) => Tooltip(
        message: running.stopping ? '正在停止…' : '中断',
        child: Material(
          color: palette.ink.withValues(alpha: running.stopping ? 0.45 : 1), shape: const CircleBorder(),
          child: InkWell(customBorder: const CircleBorder(), onTap: running.stopping ? null : _stop, child: SizedBox(width: 36, height: 36,
              child: Center(child: Container(width: 11, height: 11, decoration: BoxDecoration(color: palette.inkText, borderRadius: BorderRadius.circular(2.5)))))),
        ),
      );
}

class ChatWelcome extends StatelessWidget {
  const ChatWelcome({super.key, required this.title, this.detail = '对话在项目容器里运行，可以读写这个项目的文件。'});
  final String title, detail;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Center(child: SingleChildScrollView(padding: const EdgeInsets.all(32), child: Column(mainAxisSize: MainAxisSize.min, children: [
      ClipRRect(borderRadius: BorderRadius.circular(15), child: Image.asset('assets/mark.png', width: 52, height: 52)),
      const SizedBox(height: 16),
      Text(title, textAlign: TextAlign.center, style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: palette.text)),
      const SizedBox(height: 6),
      Text(detail, textAlign: TextAlign.center, style: TextStyle(color: palette.text2)),
    ])));
  }
}

/// A spinner above the oldest turn on screen: `onShown` runs when it scrolls into view.
class _Earlier extends StatefulWidget {
  const _Earlier({super.key, required this.onShown});
  final Future<void> Function() onShown;
  @override
  State<_Earlier> createState() => _EarlierState();
}

class _EarlierState extends State<_Earlier> {
  @override
  void initState() {
    super.initState();
    // A failed fetch is tried again when the row is next built (it is keyed by the oldest turn).
    WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) unawaited(widget.onShown().catchError((_) {})); });
  }

  @override
  Widget build(BuildContext context) => const Padding(padding: EdgeInsets.symmetric(vertical: 16), child: Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator.adaptive(strokeWidth: 2))));
}

/// Let only the curved bottom of the iOS chat surface extend into the inset.
/// The controls sit inside the surface, above the home gesture area.
EdgeInsets composerPadding(BuildContext context, {bool chat = false}) {
  final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
  final ios = iosGlass(context);
  final phoneChat = chat && !hasRail(context) && PhoneNavigation.of(context) != null;
  final side = phoneChat ? (ios ? 14.0 : 12.0) : 10.0;
  // The workspace tabs own the home indicator inset while shown.
  if (!hasRail(context) && !keyboard && PhoneNavigation.of(context) != null) {
    return EdgeInsets.fromLTRB(side, 4, side, ios ? 4 : 10);
  }
  final safe = MediaQuery.paddingOf(context).bottom;
  final compact = chat && ios && safe >= 30;
  final bottom = compact ? safe - 10 : safe;
  return EdgeInsets.fromLTRB(side, 4, side, keyboard ? 4 : bottom > 0 ? bottom : 6);
}

/// The turns between a search hit's and the later ones, not fetched yet: a tap fetches the next page of them.
class _Gap extends StatelessWidget {
  const _Gap({super.key, required this.count, required this.loading, required this.onTap});
  final int count;
  final bool loading;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Center(child: loading
            ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator.adaptive(strokeWidth: 2))
            : TextButton.icon(onPressed: onTap, icon: const Icon(Icons.unfold_more_rounded, size: 18), label: Text('中间还有 $count 轮，点按载入'))),
      );
}

/// A turn a search hit opened: tinted for a moment.
class _Found extends StatelessWidget {
  const _Found({super.key, required this.on, required this.child});
  final bool on;
  final Widget child;
  @override
  Widget build(BuildContext context) => AnimatedContainer(
        duration: const Duration(milliseconds: 600),
        decoration: BoxDecoration(color: on ? context.palette.accent.withValues(alpha: 0.08) : Colors.transparent, borderRadius: BorderRadius.circular(12)),
        child: child,
      );
}
