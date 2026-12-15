// One conversation: turns (newest at the bottom), queued messages, and the
// composer with attachments (any file), auto mode, model and one send/stop button. Sending while a turn
// runs goes into it (Claude, Codex, Antigravity, Grok) or waits as the next turn (other agents).
import 'dart:async';

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../backend.dart';
import '../models.dart';
import '../management.dart';
import '../state.dart';
import 'attachments.dart';
import 'lead_board.dart';
import 'steady_scroll.dart';
import 'theme.dart';
import 'glass.dart';
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'operation_screen.dart';
import 'turn_view.dart';

export 'attachments.dart' show AttachFrom, AttachmentSource, PickedFile, pickAttachments, pickedBytes;

part 'chat_home.dart';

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
  /// The conversation's job, as the App's job card shows it: fetched when the chat opens and each time a turn starts or ends.
  Job? job;
  JobChanges? jobChanges;
  bool starting = false;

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
    await showModalBottomSheet<void>(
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
    final p = context.palette;
    final visible = quota == null ? <Json>[] : chatWindows(quota!, model);
    final used = visible.fold<num>(0, (high, w) => w['used'] > high ? w['used'] as num : high);
    final offline = chat?.error != null;
    final alert = offline ? (chat!.unauthorized ? '未授权' : '正在重连')
        : used >= 100 ? '额度已用尽' : used >= 75 ? '已用 ${used.round()}%' : '';
    return Semantics(button: true, hint: '查看对话详情', child: GestureDetector(
      behavior: HitTestBehavior.opaque,
      onTap: _details,
      child: SizedBox(height: kToolbarHeight, child: Column(
        mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
          DefaultTextStyle(
            style: TextStyle(fontSize: 12, color: p.text2, fontWeight: FontWeight.w400),
            child: Row(children: [
              if (alert.isNotEmpty)
                Text('$alert · ', style: TextStyle(color: !offline && used >= 90 ? p.red : p.amber)),
              Flexible(child: Text(_place, maxLines: 1, overflow: TextOverflow.ellipsis)),
              const SizedBox(width: 4),
              Icon(CupertinoIcons.chevron_down, size: 11, color: p.text2),
            ]),
          ),
        ],
      )),
    ));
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

  bool jobBusy = false, jobReasonsOpen = false;
  /// A job closed from here (收下 / 丢弃) stays on its card, so the ending is seen; others show only while open.
  String jobClosedHere = '';
  String _jobSeen = '';

  String get autoKey => '${widget.client.profile.id}:${widget.projectId}';
  Project? get project => widget.feed.project(widget.projectId);
  /// The account this conversation uses, where the project holds several (null: the project's only one).
  String? get account => (project?.accounts.length ?? 0) > 1 ? widget.conversation?.account ?? widget.account : null;
  bool get harness => (project?.account(account ?? project?.defaultAccount)?.type ?? project?.type) == 'dsh';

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

  void _toggleJob() {
    if (!jobWanted && !jobSupport.supported) {
      showMessage(context, '在独立分支上做用不了${jobSupport.reason.isEmpty ? '' : '：${jobSupport.reason}'}');
      return;
    }
    setState(() => jobWanted = !jobWanted);
    if (jobWanted) showMessage(context, '在独立分支上做，做完另找一个 AI 复审，再由你（或领航）收下或丢弃');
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
        await Scrollable.ensureVisible(target, alignment: 0.9, duration: const Duration(milliseconds: 200));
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

  /// Asks for the job again when a turn starts or ends (the author's, the review, the merge): that is when its state moves.
  void _watchJob() {
    final turns = chat?.turns ?? const <Turn>[];
    final seen = '${turns.length}:${turns.lastOrNull?.id}:${turns.lastOrNull?.status}';
    if (seen == _jobSeen) return;
    _jobSeen = seen;
    unawaited(_refreshJob());
  }

  Future<void> _refreshJob() async {
    final id = conversationId;
    if (id == null || jobBusy) return;
    try {
      final next = await widget.client.job(id);
      var changes = next == null || next.id != job?.id ? null : jobChanges;
      if (next != null && (changes == null || next.state != job?.state || next.state == 'working')) {
        try { changes = await widget.client.jobChanges(id); } catch (_) { /* the container may be stopped: keep what was shown */ }
      }
      if (!mounted || id != conversationId) return;
      setState(() {
        if (next?.id != job?.id) jobReasonsOpen = false;
        job = next;
        jobChanges = changes;
        jobOpen = next?.open ?? false;
      });
    } catch (_) { /* an older backend does not let the phone read jobs: the switch keeps what the list said */ }
  }

  /// 收下 or 丢弃, as on the App's card; 丢弃 asks first (the branch and its directory cannot be got back).
  Future<void> _endJob(String action) async {
    final id = conversationId, current = job;
    if (id == null || current == null || jobBusy) return;
    if (action == 'discard') {
      final ok = await showDialog<bool>(context: context, builder: (context) => AlertDialog(
        title: const Text('丢弃这次的改动？'),
        content: Text('分支 ${current.branch} 和它的工作目录会被删除，不能恢复。对话会保留。'),
        actions: [TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('取消')),
          TextButton(onPressed: () => Navigator.pop(context, true), style: TextButton.styleFrom(foregroundColor: context.palette.red), child: const Text('丢弃'))],
      ));
      if (ok != true || !mounted) return;
    }
    setState(() => jobBusy = true);
    try {
      await widget.client.endJob(id, action);
      jobClosedHere = current.id;
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    }
    if (!mounted) return;
    setState(() => jobBusy = false);
    await _refreshJob();
    chat?.poke();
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

  Future<void> _send() async {
    final text = input.text.trim();
    if (sending || (text.isEmpty && attachments.isEmpty) || attachments.uploading) return;
    setState(() => sending = true);
    try {
      var id = conversationId;
      if (id == null) {
        final created = await widget.client.createConversation(widget.projectId, account: account);
        if (!mounted) return;
        id = conversationId = created.id;
        widget.onCreated?.call(id);
        _follow(id);
      }
      final delivery = await widget.client.send(id, prompt: text, images: attachments.paths, model: model, effort: sentEffort, auto: auto, job: jobWanted && !jobOpen);
      if (!mounted) return;
      if (jobWanted) { jobOpen = true; unawaited(_refreshJob()); }
      jobWanted = false;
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
    setState(() { conversationId = created.id; title = created.name.isEmpty ? title : created.name; jobOpen = false; jobWanted = false; job = null; jobChanges = null; });
    _follow(created.id);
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
    final inset = ios && !hasTask ? MediaQuery.paddingOf(context).top + kToolbarHeight : 0.0;
    return Scaffold(
      drawer: widget.drawer?.call(conversationId),
      drawerScrimColor: Colors.black.withValues(alpha: .22),
      onDrawerChanged: (open) {
        if (open) {
          widget.feed.start();
        } else if (ModalRoute.of(context)?.isCurrent == true) {
          widget.feed.stop();
        }
      },
      extendBodyBehindAppBar: ios && !hasTask,
      appBar: AppBar(
        leading: widget.onHistory != null ? BackButton(onPressed: widget.onHistory) : widget.drawer != null ? const SidebarButton() : null,
        titleSpacing: 0,
        backgroundColor: ios ? Colors.transparent : null,
        flexibleSpace: ios ? glassBar : null,
        scrolledUnderElevation: 0,
        title: feed == null ? _heading() : ListenableBuilder(listenable: feed, builder: (_, _) => _heading()),
        actions: [
          if (widget.onCompose != null) IconButton(tooltip: '新对话', icon: const Icon(CupertinoIcons.square_pencil), onPressed: widget.onCompose),
          if (conversationId != null && !widget.client.canManage) IconButton(icon: const Icon(Icons.edit_outlined), tooltip: '重命名', onPressed: _rename),
          if (conversationId != null) PopupMenuButton<String>(tooltip: '对话选项',
            onSelected: (choice) {
              switch (choice) {
                case 'task': return unawaited(connectLeadTask(context, widget.client, conversationId!, widget.onTask));
                case 'rename': return unawaited(_rename());
                default: return unawaited(_manageChat(choice));
              }
            },
            itemBuilder: (_) => [
              PopupMenuItem(value: 'task', child: Text(task != null || widget.conversation?.taskTitle.isNotEmpty == true ? '查看任务' : '交给领航')),
              if (widget.client.canManage) ...const [
                PopupMenuItem(value: 'rename', child: Text('重命名')),
                PopupMenuItem(value: 'archive', child: Text('归档对话')),
                PopupMenuItem(value: 'delete', child: Text('删除对话')),
              ],
            ])
        ],
      ),
      body: Column(children: [
        if (hasTask) Material(color:palette.accent.withValues(alpha:.07),child:ListTile(
          dense:true,
          title:Text('${(worker?.dispatched ?? widget.conversation?.dispatched ?? false)?'领航派发':'关联任务'} · ${task?.title ?? widget.conversation!.taskTitle}',
            maxLines:1,overflow:TextOverflow.ellipsis),
          subtitle:task==null?null:Text('${worker?.label ?? ''} · 任务${task.label}'),
          trailing:const Text('查看任务 ›'),onTap:()=>widget.onTask?.call(task?.id ?? widget.conversation!.taskId),
        )),
        Expanded(child: feed == null
            ? Padding(padding: EdgeInsets.only(top: inset), child: ChatWelcome(title: '在 ${project?.name ?? widget.projectId} 里做点什么？'))
            : ListenableBuilder(listenable: feed, builder: (context, _) {
                if (!feed.loaded) {
                  return Center(child: feed.error == null ? const CircularProgressIndicator.adaptive() : Text(feed.error!, style: TextStyle(color: palette.text3)));
                }
                final turns = feed.turns.reversed.toList();
                // Newest first: the gap row goes after the turns later than it.
                final gapAt = feed.gap > 0 ? turns.length - feed.beforeGap : -1;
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
                  Expanded(child: Stack(children: [
                    Align(alignment: Alignment.topCenter, child: ListView.builder(
                      controller: scroller, physics: SteadyPhysics(growth),
                      reverse: true, shrinkWrap: true, keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag, padding: EdgeInsets.only(top: 8 + (_showRetry ? 0 : inset)),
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
                    Positioned(left: 0, right: 0, bottom: 8, child: Center(child: ValueListenableBuilder<bool>(
                      valueListenable: away,
                      builder: (context, shown, child) => IgnorePointer(ignoring: !shown, child: AnimatedOpacity(opacity: shown ? 1 : 0, duration: const Duration(milliseconds: 150), child: child)),
                      child: Material(
                        color: palette.surface, shape: CircleBorder(side: BorderSide(color: palette.line)), elevation: 2, shadowColor: Colors.black26,
                        child: IconButton(icon: Icon(Icons.arrow_downward_rounded, size: 20, color: palette.text), tooltip: '回到底部', visualDensity: VisualDensity.compact,
                            onPressed: () => scroller.animateTo(0, duration: const Duration(milliseconds: 260), curve: Curves.easeOut)),
                      ),
                    ))),
                  ])),
                ]));
              })),
        if (feed != null) ListenableBuilder(listenable: feed, builder: (context, _) => _composer(palette, feed.activeTurn, feed.followUps)) else _composer(palette, null, const []),
      ]),
    );
  }

  Widget _composer(Palette palette, Turn? running, List<FollowUp> followUps) {
    final ready = project?.running ?? true;
    final uploading = attachments.uploading;
    final canSend = !sending && ready && !uploading && (input.text.trim().isNotEmpty || !attachments.isEmpty);
    return SafeArea(top: false, bottom: false, child: Padding(padding: composerPadding(context, chat: true), child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (job != null && (job!.open || job!.id == jobClosedHere)) _jobCard(palette, job!),
      if (!ready)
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
        onSend: canSend ? _send : null,
        stop: running != null && input.text.trim().isEmpty && attachments.isEmpty ? _stopButton(palette, running) : null,
        above: [
          if (!attachments.isEmpty) AttachmentRow(attachments: attachments),
          if (slashMatches.isNotEmpty) _slashList(palette, slashMatches),
        ],
        options: [
          if (!jobWanted && !jobOpen) _chip(palette, Icons.bolt, '自动', auto, () async {
            final next = !auto;
            if (next) {
              final ok = await showDialog<bool>(context: context, builder: (context) => AlertDialog(
                title: const Text('打开自动模式？'),
                content: const Text('之后发的消息里，工具直接执行，不再逐个确认（Claude 跳过权限确认，Codex 不再限制在工作区，其他账号自动批准）。'),
                actions: [TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('取消')), FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('打开'))],
              ));
              if (ok != true) return;
            }
            setState(() => auto = next);
            await autos.set(autoKey, next);
          }),
          if (!jobOpen) ...[
            if (!jobWanted) const SizedBox(width: 6),
            _chip(palette, Icons.call_split, '独立分支', jobWanted, _toggleJob),
          ],
          if (models.isNotEmpty) ...[
            const SizedBox(width: 6),
            PopupMenuButton<String>(
              initialValue: model, onSelected: (value) => setState(() { model = value; modelPicked = true; }), enabled: running == null && offeredModels.isNotEmpty,
              itemBuilder: (_) => [if (!harness) const PopupMenuItem(value: '', child: Text('默认模型')), for (final item in offeredModels) PopupMenuItem(value: item.id, child: Text(item.label))],
              child: _chipBody(palette, Icons.tune, model.isEmpty ? '默认模型' : (models.where((item) => item.id == model).firstOrNull?.label ?? (harness ? '原模型不可用' : model)), false),
            ),
          ],
          if (efforts.isNotEmpty) ...[
            const SizedBox(width: 6),
            PopupMenuButton<String>(
              tooltip: '思考强度', initialValue: sentEffort, onSelected: (value) => setState(() { effort = value; effortPicked = true; }), enabled: running == null,
              itemBuilder: (_) => [const PopupMenuItem(value: '', child: Text('思考：默认')), for (final item in efforts) PopupMenuItem(value: item.id, child: Text('思考：${item.label}'))],
              child: _chipBody(palette, Icons.psychology_outlined, sentEffort.isEmpty ? '思考' : efforts.firstWhere((item) => item.id == sentEffort).label, false),
            ),
          ],
        ],
      ),
    ])));
  }

  /// 在独立分支上做: where the work stands, what it changed, what the reviewer said, and 收下 / 丢弃 when it is the user's move.
  Widget _jobCard(Palette palette, Job job) {
    final changes = jobChanges, count = changes?.files.length ?? 0;
    final small = TextStyle(color: palette.text2, fontSize: 12.5, height: 1.4);
    const verdicts = {'pass': '通过', 'changes': '要改', 'unclear': '没给出结论', 'failed': '没跑成'};
    final stateColor = job.state == 'review' || job.state == 'waiting' ? palette.amber : job.open ? palette.accent : palette.text3;
    final ending = job.state == 'accepted' ? (job.mergedInto.isNotEmpty ? '合并进了 ${job.mergedInto}，分支已删除' : '没有要合并的改动，分支已删除')
        : job.state == 'discarded' ? '分支和工作目录已删除，对话可以接着聊' : '';
    // 统一交付: a branch of 领航's task is merged by the task's one decision, never from here.
    final canAccept = !job.taskDecides && (job.state == 'review' || (job.state == 'waiting' && count > 0 && job.reason != 'merge'));
    String short(String sha) => sha.length < 7 ? sha : sha.substring(0, 7);
    final canDiscard = job.state == 'review' || job.state == 'waiting';
    return Container(
      key: const ValueKey('jobCard'), margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
      decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(14), border: Border.all(color: palette.line)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        Row(children: [
          Icon(Icons.call_split, size: 15, color: stateColor), const SizedBox(width: 4),
          Text(job.label, style: TextStyle(color: stateColor, fontSize: 13, fontWeight: FontWeight.w600)),
          const SizedBox(width: 8),
          Expanded(child: Text(job.branch, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontFamily: 'monospace', fontSize: 12, color: palette.text3))),
          if (job.open || job.state == 'accepted')
            Text(changes == null ? '…' : count == 0 ? '还没有改动' : '$count 个文件 +${changes.added} −${changes.removed}', style: TextStyle(color: palette.text2, fontSize: 12.5)),
        ]),
        if (widget.client.canManage && job.open && count > 0)
          TextButton(onPressed:()=>Navigator.push(context, MaterialPageRoute(builder:(_)=>PatchScreen(client:widget.client,conversation:conversationId!))),child:const Text('查看代码差异')),
        if (job.target.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(
            '交付到 ${job.target}（从 ${job.start}@${short(job.base)} 起${job.checkout.isNotEmpty && job.checkout != job.target ? '，项目检出的 ${job.checkout} 不受影响' : ''}）'
            '${job.taskDecides && job.open ? '；合并在任务页的合并决定里确认' : ''}', key: const ValueKey('jobRoute'), style: small)),
        if (job.merged case final m?) Padding(padding: const EdgeInsets.only(top: 4), child: Text('已合入 ${m.target}：提交 ${short(m.head)}，${m.target} 现在在 ${short(m.commit)}', style: small)),
        if (ending.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(ending, style: small)),
        if (job.open && job.reviewSkipped.isNotEmpty) Text(job.reviewSkipped, style: small),
        if (job.open && (job.phase == 'reviewing' || job.verdict.isNotEmpty))
          Padding(padding: const EdgeInsets.only(top: 6), child: GestureDetector(
            onTap: job.reasons.isEmpty ? null : () => setState(() => jobReasonsOpen = !jobReasonsOpen),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text.rich(TextSpan(style: small, children: [
                const TextSpan(text: '复审：'),
                TextSpan(text: job.phase == 'reviewing' ? '复审中…' : verdicts[job.verdict] ?? job.verdict,
                    style: TextStyle(fontWeight: FontWeight.w600, color: job.verdict == 'pass' ? palette.green : job.verdict == 'changes' ? palette.red : palette.text2)),
                if (job.phase != 'reviewing' && job.reasons.isNotEmpty) TextSpan(text: jobReasonsOpen ? '  收起' : '  看意见', style: TextStyle(color: palette.accent)),
              ])),
              if (job.phase != 'reviewing' && jobReasonsOpen && job.reasons.isNotEmpty)
                Padding(padding: const EdgeInsets.only(top: 4), child: ConstrainedBox(constraints: const BoxConstraints(maxHeight: 180),
                    child: SingleChildScrollView(child: SelectableText(job.reasons, style: small)))),
            ]),
          )),
        if (job.state == 'waiting')
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(
            '${job.reason == 'stopped' ? '你把它停下了' : job.reason == 'merge' ? '收下了，还没有合并' : job.reason == 'failed' ? '这一轮出错了' : '停下来等你'}。'
            '${job.reason == 'merge' ? '回它一句（比如合并到哪个分支），它就接着合并。' : '在下面回一句话，它就接着做。'}'
            '${(job.reason == 'merge' ? job.mergeError : job.error).isEmpty ? '' : '\n${job.reason == 'merge' ? job.mergeError : job.error}'}', style: small)),
        if (job.state == 'review')
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(job.taskDecides ? '领航核对后，在任务页给出唯一的合并决定（写明目标和入库的改动）。想再改，直接在下面说。'
              : job.verdict == 'pass' ? '想再改，直接在下面说。收下后由它把改动合并回去，拿不准合并到哪会先问你。'
              : '复审没有通过：照意见让它改（在下面说），或者照现在的样子收下、丢弃。', style: small)),
        if (canAccept || canDiscard)
          Padding(padding: const EdgeInsets.only(top: 8), child: Row(mainAxisAlignment: MainAxisAlignment.end, children: [
            if (canDiscard) TextButton(onPressed: jobBusy ? null : () => _endJob('discard'), style: TextButton.styleFrom(foregroundColor: palette.red), child: const Text('丢弃')),
            if (canAccept) ...[const SizedBox(width: 8), FilledButton(onPressed: jobBusy ? null : () => _endJob('accept'), child: const Text('收下'))],
          ])),
      ]),
    );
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
  final safe = MediaQuery.paddingOf(context).bottom;
  final compact = chat && iosGlass(context) && safe >= 30;
  final bottom = compact ? safe - 10 : safe;
  return EdgeInsets.fromLTRB(10, 4, 10, keyboard ? 4 : bottom > 0 ? bottom : 6);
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
