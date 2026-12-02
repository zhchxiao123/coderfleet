// 领航: one thread between the user and every conversation it follows (the
// desktop's lead.js). Above it, the followed conversations by project; in it,
// what the user said and 领航's words, each thing it hands to the user as a line
// with a bar, and what it settled (one faint line each, a run of them folded into
// a sentence; some can be taken back). Everything on 领航's side says whose words
// go to whom (会话 → 领航, 领航 → 会话, 领航 → 你). What waits is answered in 等你 N's
// sheet, one shape for every card; an answer typed goes through the one box below,
// which says which card it answers. Its switch stays on the computer: the phone
// shows whether it runs, nothing more.
import 'dart:async';
import 'dart:math';

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart' hide Thumb;

import '../backend.dart';
import '../models.dart';
import '../state.dart';
import 'attachments.dart';
import 'file_view.dart';
import 'chat_screen.dart';
import 'theme.dart';
import 'tasks_screen.dart' show TaskPage;
import 'turn_view.dart';

/// Answers a card's server checks by these exact words (node-app/src/lead.ts).
const leadAllow = '批准', leadDeny = '拒绝', leadAccept = '收下并合并', leadRetry = '让它重试', leadMine = '我去看';
const _hints = ['现在都在忙什么', '你现在能自己定什么'];
// Each project keeps one colour on this page, so a line is placed at a glance.
const _colours = [Color(0xFF3B82F6), Color(0xFFA855F7), Color(0xFF14B8A6), Color(0xFFF97316), Color(0xFFEC4899), Color(0xFF84CC16), Color(0xFFEAB308), Color(0xFF64748B)];

String _clip(String text, int size) => text.length > size ? '${text.substring(0, size)}…' : text;

const _lead = '领航', _you = '你';
const _leads = {'approval': '要做一个操作，等批准：', 'question': '问你：', 'finished': '停下来等你：'};
const _kinds = {'approval': '要你批准', 'question': '要你回答', 'finished': '要你定', 'job': '要你定合并', 'failed': '这一轮失败了', 'recheck': '要你看一眼', 'project': '确认建项目'};
final _jobSaid = RegExp(r'」(做完了（[^（）]*），可以合并吗？|停下了，等你定怎么往下走|做完了，等收下)$');
/// Written before the answer was kept apart from the question: `why` held what waits, `asked` the conversation's words.
bool _old(LeadItem item) => item.kind == 'finished' && item.quote == null;
String _askedOf(LeadItem item) => _old(item) ? item.why : item.asked;
String _plain(String text) => text.replaceAllMapped(RegExp(r'\[([^\]]+)\]\([^)]+\)'), (m) => m[1]!).replaceAll('**', '').replaceAll('`', '').replaceAll(RegExp(r'\s+'), ' ').trim();
/// What a card says in one line. A job's card names the job by the words it was given (lead.ts: '「' + job.title + '」做完了…');
/// the line already names the conversation, so it says only what happened (the card whole keeps them).
String _saidOf(LeadItem item) {
  var words = _askedOf(item);
  final job = item.kind == 'job' && words.startsWith('「') ? _jobSaid.firstMatch(words) : null;
  if (job != null) return _plain(job.group(1)!);
  if (item.conversationId.isNotEmpty) {
    final stripped = words.replaceFirst(RegExp(r'^\s*\[[^\]]+\]\(conv:' + RegExp.escape(item.conversationId) + r'\)[\s：:，,·—-]*'), '').trim();
    if (stripped.isNotEmpty) words = stripped;
  }
  final text = _plain(words);
  final name = item.conversation.trim();
  if (name.isEmpty) return text;
  final bare = text.startsWith('「$name」') ? text.substring(name.length + 2) : text.startsWith(name) ? text.substring(name.length) : '';
  final trimmed = bare.replaceFirst(RegExp(r'^[\s：:，,·—-]+'), '').trim();
  return trimmed.isNotEmpty ? trimmed : text;
}

class LeadScreen extends StatefulWidget {
  const LeadScreen({super.key, required this.client, required this.feed, this.wait = const Duration(seconds: 25), this.attachmentSource = pickAttachments});
  final BackendClient client;
  /// The conversation list: a conversation opened from here is looked up in it, and the chat page reads its projects.
  final ConversationFeed feed;
  final Duration wait;
  final AttachmentSource attachmentSource;
  @override
  State<LeadScreen> createState() => _LeadScreenState();
}

class _LeadScreenState extends State<LeadScreen> with WidgetsBindingObserver {
  late final LeadFeed lead = LeadFeed(widget.client, wait: widget.wait)..start();
  final input = TextEditingController();
  final scroller = ScrollController();
  /// 领航's uploads: it belongs to no project, so its files live with it on the backend.
  late final images = UploadCache(widget.client, null);
  late final attachments = Attachments(upload: (name, data, size) => widget.client.upload(null, name, data, size), cache: images)
    ..addListener(() => setState(() {}));
  final inputFocus = FocusNode();
  bool sending = false, folded = false, _chatOpen = false;
  /// The card the box answers ('' when it talks to 领航), while that card still waits and takes words.
  String _replyTo = '';
  /// 等你 N's sheet: the card unfolded in it, and where that one stood (the next one unfolds there once it is answered).
  String _panelItem = '';
  int _panelIndex = 0;
  /// Each card's row in the thread, to scroll to it; and the one marked for a moment after a jump.
  final _askKeys = <String, GlobalKey>{};
  String _flash = '';
  Timer? _flashTimer;
  /// The project the page is narrowed to ('' for all).
  String only = '';
  /// 停下 asked for these turns of followed conversations, until the backend says so itself.
  final _stopping = <String>{};
  /// 停止 asked for this run of 领航's own, until the view has moved on from it.
  String? _stoppingRun;
  /// What the user is part way through on a card stays across redraws and the sheet closing: picks on its questions.
  final _picks = <String, Map<String, Set<String>>>{};
  /// Runs of settled lines unfolded, by their first line.
  final _groups = <String>{};

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    input.addListener(() => setState(() {}));
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && !_chatOpen) {
      lead.start();
    } else if (state == AppLifecycleState.paused) {
      lead.stop();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    lead.dispose();
    _flashTimer?.cancel();
    input.dispose();
    inputFocus.dispose();
    attachments.dispose();
    scroller.dispose();
    super.dispose();
  }

  // A project card names one not made yet (or never made): no chip for it.
  List<String> _projects(LeadView view) => {...view.watching.map((item) => item.projectId), ...view.items.where((item) => item.kind != 'project').map((item) => item.projectId)}
      .where((id) => id.isNotEmpty).toList()..sort();

  Color _colour(String projectId) {
    final ids = lead.view == null ? const <String>[] : _projects(lead.view!);
    return _colours[max(0, ids.indexOf(projectId)) % _colours.length];
  }

  /// Opens a conversation 领航 names: from the list when it is there, otherwise from what 领航 knows of it.
  void openConversation(String id) {
    if (id.isEmpty) {
      showMessage(context, '这件没有对应的对话，到对话列表里看一眼');
      return;
    }
    final view = lead.view;
    var conversation = widget.feed.conversations.where((item) => item.id == id).firstOrNull;
    if (conversation == null) {
      final watch = view?.watching.where((item) => item.id == id).firstOrNull;
      final named = view?.items.where((item) => item.conversationId == id && item.projectId.isNotEmpty).lastOrNull;
      if (watch != null || named != null) {
        conversation = Conversation(id: id, projectId: watch?.projectId ?? named!.projectId, name: watch?.name ?? named!.conversation,
            status: watch?.status == 'running' ? 'running' : '', attention: watch?.status == 'waiting', updatedAt: watch?.at ?? DateTime.fromMillisecondsSinceEpoch(0),
            turns: 0, account: watch?.account);
      }
    }
    if (conversation == null) {
      showMessage(context, '这个对话已经不在了');
      return;
    }
    lead.stop();
    _chatOpen = true;
    Navigator.of(context)
        .push(MaterialPageRoute(builder: (_) => ChatScreen(client: widget.client, feed: widget.feed, conversation: conversation, projectId: conversation!.projectId)))
        .then((_) {
          _chatOpen = false;
          if (mounted) lead.start();
        });
  }

  /// Runs something the user did to 领航, then reads its state again; an error is shown.
  Future<bool> act(Future<void> Function() run) async {
    try {
      await run();
      lead.poke();
      return true;
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
      return false;
    }
  }

  /// Says [text] to 领航; [typed]: it is what the box holds, sent with the attachments and emptied once sent.
  /// A hint or 按你说的办 says only its words.
  Future<void> say(String text, {bool typed = false}) async {
    final words = text.trim(), files = typed ? attachments.paths : const <String>[];
    if ((words.isEmpty && files.isEmpty) || sending || (typed && attachments.uploading)) return;
    setState(() => sending = true);
    final sent = await act(() => widget.client.leadSay(words, attachments: files));
    if (!mounted) return;
    setState(() => sending = false);
    if (sent && typed) {
      input.clear();
      attachments.clear();
    }
    // What was just said is at the end.
    if (sent && scroller.hasClients) scroller.jumpTo(0);
  }

  /// The card the box answers, while it still waits and takes words; once it does not, the box is 领航's again.
  LeadItem? _replyTarget(LeadView? view) {
    if (_replyTo.isEmpty) return null;
    // A card waved off with 我知道了 no longer counts as waiting, but is still answered.
    final item = view?.items.where((entry) => entry.id == _replyTo && entry.open && entry.free).firstOrNull;
    if (item == null && view != null) _replyTo = '';
    return item;
  }

  /// Scrolls the thread to a card and marks it for a moment (showing every project first if the page is narrowed to another).
  /// The list builds only the rows near what is in sight, so it is walked a screen at a time until the card's row exists.
  Future<void> _jumpToAsk(String id) async {
    if (only.isNotEmpty) setState(() => only = '');
    BuildContext? found() => _askKeys[id]?.currentContext;
    await WidgetsBinding.instance.endOfFrame;
    // Towards the older rows from where the page stands, then once more from the newest.
    for (var pass = 0; pass < 2 && found() == null; pass++) {
      if (!mounted || !scroller.hasClients) return;
      if (pass == 1) {
        scroller.jumpTo(0);
        await WidgetsBinding.instance.endOfFrame;
      }
      while (mounted && scroller.hasClients && found() == null) {
        final position = scroller.position;
        if (position.pixels >= position.maxScrollExtent) break;
        scroller.jumpTo(min(position.maxScrollExtent, position.pixels + position.viewportDimension * 0.9));
        await WidgetsBinding.instance.endOfFrame;
      }
    }
    final row = found();
    if (row == null || !row.mounted) return;
    await Scrollable.ensureVisible(row, alignment: 0.5, duration: const Duration(milliseconds: 200));
    if (!mounted) return;
    setState(() => _flash = id);
    _flashTimer?.cancel();
    _flashTimer = Timer(const Duration(milliseconds: 1400), () {
      if (mounted) setState(() => _flash = '');
    });
  }

  /// Sends what the box holds to the card it answers, as written; one answer per card, the next words are 领航's again.
  Future<void> reply(LeadItem target) async {
    final words = input.text.trim(), files = attachments.paths;
    if (words.isEmpty || sending || attachments.uploading) return;
    setState(() => sending = true);
    final sent = await act(() => widget.client.leadAnswer(target.id, answer: words, attachments: files));
    if (!mounted) return;
    setState(() {
      sending = false;
      if (sent && _replyTo == target.id) _replyTo = '';
    });
    if (!sent) return;
    input.clear();
    attachments.clear();
    if (scroller.hasClients) scroller.jumpTo(0);
  }

  /// 停下 on a followed conversation: ends the turn going on there, with the conversation's own cancel.
  Future<void> stopTurn(String turnId) async {
    setState(() => _stopping.add(turnId));
    await act(() => widget.client.cancel(turnId));
    if (mounted) setState(() => _stopping.remove(turnId));
  }

  /// 停止 for 领航's own run, the one the view names (as on the desktop): it is not carried on.
  Future<void> stopRun(String run) async {
    if (_stoppingRun != null) return;
    setState(() => _stoppingRun = run);
    final asked = await act(() => widget.client.leadStop(run));
    if (!asked && mounted) setState(() => _stoppingRun = null);
  }

  void _rules(LeadView view) => showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (sheet) {
        final palette = sheet.palette;
        return SafeArea(child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(sheet).size.height * 0.7),
          child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(20, 0, 20, 16), children: [
            Text('领航的规矩', style: Theme.of(sheet).textTheme.titleMedium),
            const SizedBox(height: 4),
            Text('它只做决定：改代码、提交、合并都是各个对话自己动手。想改规矩，直接跟它说。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
            const SizedBox(height: 8),
            for (final rule in view.rules)
              Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text.rich(TextSpan(children: [
                TextSpan(text: '· ${rule.text}', style: TextStyle(color: palette.text, height: 1.5)),
                if (rule.fixed) TextSpan(text: '  固定，改不了', style: TextStyle(color: palette.text3, fontSize: 12)),
              ]))),
          ]),
        ));
      });

  /// Which model 领航 judges with; the models themselves are added and changed on the computer.
  Widget _modelMenu(Palette palette, LeadView view) {
    final current = view.chosen.isEmpty ? view.names.first : view.chosen;
    final gone = !view.names.contains(current);
    return PopupMenuButton<String>(
      tooltip: '领航用哪个模型判断',
      onSelected: (name) => act(() => widget.client.leadModel(name)),
      itemBuilder: (_) => [for (final name in view.names) CheckedPopupMenuItem(value: name, checked: name == current, child: Text(name))],
      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6), child: Row(mainAxisSize: MainAxisSize.min, children: [
        ConstrainedBox(constraints: const BoxConstraints(maxWidth: 110),
            child: Text(gone ? '$current（已删除）' : current, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13))),
        Icon(Icons.arrow_drop_down, size: 18, color: palette.text3),
      ])),
    );
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return ListenableBuilder(listenable: lead, builder: (context, _) {
      final view = lead.view;
      final followed = view == null ? 0 : view.watching.length + view.rest;
      return Scaffold(
        appBar: AppBar(
          title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('领航'),
            if (view != null)
              Text(view.enabled ? '在替你跟 $followed 个对话' : '还没开始', maxLines: 1, overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, color: palette.text3, fontWeight: FontWeight.w400)),
          ]),
          actions: [
            if (view != null) ...[
              _waitButton(palette, view.waitingConversations.length),
              if (view.names.isNotEmpty) _modelMenu(palette, view),
              TextButton(onPressed: () => _rules(view), style: TextButton.styleFrom(minimumSize: const Size(0, 36), padding: const EdgeInsets.symmetric(horizontal: 8)), child: Text('规矩', style: TextStyle(color: palette.text2))),
              // Read only: starting and stopping 领航 is done on the computer.
              Tooltip(message: '在电脑上的领航页开关', child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                decoration: BoxDecoration(color: (view.enabled ? palette.green : palette.text3).withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12)),
                child: Row(mainAxisSize: MainAxisSize.min, children: [
                  _Dot(colour: view.enabled ? palette.green : palette.text3), const SizedBox(width: 5),
                  Text(view.enabled ? '在跟' : '已停', style: TextStyle(color: view.enabled ? palette.green : palette.text3, fontSize: 12.5, fontWeight: FontWeight.w600)),
                ]),
              )),
              const SizedBox(width: 12),
            ],
          ],
        ),
        body: _body(palette, view),
      );
    });
  }

  /// 等你 N: how many conversations wait for the user (as the list below marks them); it opens what waits in a sheet. Nothing waits: it says so and does nothing.
  Widget _waitButton(Palette palette, int count) => Padding(padding: const EdgeInsets.only(right: 2), child: Material(
        color: count > 0 ? palette.amber.withValues(alpha: 0.14) : Colors.transparent, borderRadius: BorderRadius.circular(14),
        child: InkWell(
          borderRadius: BorderRadius.circular(14), onTap: count > 0 ? () => _openPanel() : null,
          child: Padding(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5), child: Text(count > 0 ? '等你 $count' : '没有等你的',
              style: TextStyle(color: count > 0 ? palette.amber : palette.text3, fontSize: 12.5, fontWeight: count > 0 ? FontWeight.w700 : FontWeight.w400))),
        ),
      ));

  Widget _body(Palette palette, LeadView? view) {
    if (view == null) {
      if (lead.missing) return _centered(palette, '这个后端还没有领航', '把电脑上的 CoderFleet 升级到和 App 一样的版本就有了。');
      return Center(child: lead.error == null ? const CircularProgressIndicator.adaptive() : Text(lead.error!, style: TextStyle(color: palette.text3)));
    }
    final projects = _projects(view);
    if (!projects.contains(only)) only = '';
    final shown = view.items.where((item) => only.isEmpty || item.projectId.isEmpty || item.projectId == only).toList();
    // What was part way through on a card no longer waiting goes with it (the controller itself is left to the sheet that may still show it).
    final waiting = {for (final item in view.items) if (item.open) item.id};
    _picks.removeWhere((id, _) => !waiting.contains(id));
    final asks = {for (final item in view.items) if (item.type == 'ask') item.id};
    _askKeys.removeWhere((id, _) => !asks.contains(id));
    final status = view.draft.isNotEmpty
        ? '领航正在输入…'
        : view.working == null
            ? null
            : view.step.isNotEmpty
                ? '领航${view.step}…'
                : '领航在看${view.working!.isEmpty ? '' : '「${view.working}」'}…';
    // Newest at the bottom: the list runs upwards from its end.
    final rows = <Widget>[
      if (view.items.isEmpty) _hello(palette, view),
      ..._thread(shown),
      if (view.draft.isNotEmpty) Answer(key: const ValueKey('draft'), text: view.draft, onConversation: openConversation),
      if (status != null) _Working(key: const ValueKey('working'), text: status),
    ].reversed.toList();
    // While the keyboard is up, the followed list is its one line, so the box with its button stays whole above the keyboard;
    // it comes back as it was only once the keyboard is gone (not when the box loses focus: the keyboard is still going down then).
    final typing = MediaQuery.viewInsetsOf(context).bottom > 0;
    return LayoutBuilder(builder: (_, box) => Column(children: [
      if (lead.error != null)
        Container(width: double.infinity, color: palette.amber.withValues(alpha: 0.12), padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Text('连接中断，正在重连…', style: TextStyle(color: palette.amber, fontSize: 13))),
      if (view.enabled && view.configured) _watch(palette, view, projects, typing: typing),
      Expanded(child: Align(alignment: Alignment.topCenter, child: ListView(
        controller: scroller, reverse: true, shrinkWrap: true, keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8), children: rows,
      ))),
      _composer(palette, view, room: box.maxHeight),
    ]));
  }

  Widget _centered(Palette palette, String title, String text) => Center(child: Padding(padding: const EdgeInsets.all(32), child: Column(mainAxisSize: MainAxisSize.min, children: [
        Icon(Icons.explore_outlined, size: 36, color: palette.text3),
        const SizedBox(height: 12),
        Text(title, style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: palette.text)),
        Padding(padding: const EdgeInsets.only(top: 6), child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: palette.text2, height: 1.5))),
      ])));

  Widget _hello(Palette palette, LeadView view) => Padding(
        key: const ValueKey('hello'), padding: const EdgeInsets.symmetric(vertical: 32, horizontal: 8),
        child: Column(children: [
          Icon(Icons.explore_outlined, size: 30, color: palette.accent),
          const SizedBox(height: 10),
          Text('领航', style: TextStyle(fontSize: 19, fontWeight: FontWeight.w700, color: palette.text)),
          const SizedBox(height: 6),
          Text(view.enabled ? '现在没有要你定的事。哪个对话停下来等你，我先看；我定不了的，会在这里跟你说。'
              : '你同时开着好几个对话的时候，它替你盯着：能定的小事它定，拿不准的、删除推送这类要紧的，它拿来问你。它自己不改代码。',
              textAlign: TextAlign.center, style: TextStyle(color: palette.text2, height: 1.5)),
        ]),
      );

  /// The files of the turn a line is about (what the user attached there, what its AI sent), as on the desktop; none without any.
  Widget? _turnFiles(LeadItem item) => item.files.isEmpty || item.projectId.isEmpty ? null : _TurnFiles(item: item, client: widget.client);

  /// A project to create is 领航's own question to the user; every other card comes from a conversation.
  _Flow _flowIn(LeadItem item, {bool both = false}) => item.kind == 'project'
      ? _Flow(from: _lead, to: _you, time: item.at)
      : _Flow(from: item.conversation, fromColour: _colour(item.projectId), to: _lead, arrow: both ? '⇄' : '→', time: item.at);

  Widget _item(LeadItem item) {
    final key = ValueKey(item.id);
    return switch (item.type) {
      // The user's time is a line under the bubble, on their side (as in a conversation).
      'user' => Padding(key: key, padding: const EdgeInsets.only(top: 4), child: UserMessage(text: item.text, images: item.attachments, cache: images, time: item.at)),
      // A reply's time is under its words, on its side (as under a conversation's answer); its head says only whose words go to whom.
      'lead' => _LeadMark(key: key, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const _Flow(from: _lead, to: _you),
          WholeMessage(text: item.text, child: Answer(text: item.text, onConversation: openConversation)),
          // Its time, then the button that copies its words whole (as under a conversation's answer).
          Row(children: [
            if (item.at case final at?) MessageTime(at),
            CopyButton(text: item.text, tooltip: '复制', inLine: true),
          ]),
        ])),
      'note' => Padding(key: key, padding: const EdgeInsets.symmetric(vertical: 6), child: Center(child: Wrap(alignment: WrapAlignment.center, crossAxisAlignment: WrapCrossAlignment.center, spacing: 6, children: [
          Text(item.text, textAlign: TextAlign.center, style: TextStyle(color: context.palette.text3, fontSize: 12.5)),
          if (_stamp(item.at) case final time?) _Time(time),
        ]))),
      'did' => _DidRow(key: key, item: item, images: images, colour: _colour(item.projectId), onOpen: () => openConversation(item.conversationId),
          onUndo: () => act(() => widget.client.leadUndo(item.id))),
      'seen' => _NoteLine(key: key, item: item, colour: _colour(item.projectId), way: 'in', words: '做完了，我看过，没有留事情给你', files: _turnFiles(item)),
      'delivered' when item.task != null => _Delivered(key: key, item: item, client: widget.client),
      // While it waits its bar opens 等你's sheet at it; once answered, the card whole.
      'ask' => KeyedSubtree(key: key, child: _AskLine(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, flow: _flowIn(item), colour: _colour(item.projectId), files: _turnFiles(item),
          flash: _flash == item.id, onOpen: () => item.open ? _openPanel(item.id) : _openCard(item.id))),
      _ => SizedBox.shrink(key: key),
    };
  }

  /// A card's answer where it was given in time, under a line that says which card. Whose it is comes from its `by`, never from its words:
  /// the user's own is theirs, on the right; what 领航 passed on to the conversation from what the user told it is 领航's, 领航 → 会话.
  Widget _answered(LeadItem ask) {
    final resolved = ask.resolved!;
    if (resolved.byLead) {
      // Which card it answers is said right under the bubble, outside it: a line above it would read as the row above's.
      return _LeadMark(key: ValueKey('answer:${ask.id}'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        _Flow(from: _lead, to: ask.conversation, toColour: _colour(ask.projectId), time: resolved.at),
        _Relayed(text: resolved.answer, conversation: ask.conversation, onReplyTo: () => _jumpToAsk(ask.id)),
      ]));
    }
    // Right under the user's own bubble, outside it, on their side, as 领航's passed-on answers do: a line above it would read as the row above's.
    // A tap goes back to the card it answers.
    final replyTo = Tooltip(message: '跳到那句问话', child: InkWell(key: const ValueKey('replyTo'), onTap: () => _jumpToAsk(ask.id), borderRadius: BorderRadius.circular(6),
          child: Padding(padding: const EdgeInsets.fromLTRB(14, 2, 14, 2), child: Row(mainAxisSize: MainAxisSize.min, children: [
            Text('回复 ', style: TextStyle(color: context.palette.text3, fontSize: 12)),
            _Dot(colour: _colour(ask.projectId)), const SizedBox(width: 5),
            Flexible(child: Text('${ask.conversation}：${_clip(_saidOf(ask), 40)}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: context.palette.text3, fontSize: 12))),
          ]))));
    // Its time at that line's end, so the line stays right under the bubble.
    return KeyedSubtree(key: ValueKey('answer:${ask.id}'), child: UserMessage(text: resolved.answer, images: const [], cache: images, time: resolved.at, footer: replyTo));
  }

  /// The thread's rows: a line that leaves nothing to the user and cannot be taken back is folded with the ones next to it into a sentence.
  List<Widget> _thread(List<LeadItem> shown) {
    // A card's answer is a row of its own at the time it was given (right under the card when that time was not kept).
    final items = <(LeadItem, bool)>[for (final item in shown) (item, false)];
    for (final item in shown) {
      final resolved = item.type == 'ask' ? item.resolved : null;
      if (resolved == null || resolved.answeredBy.isEmpty || resolved.answer.isEmpty) continue;
      var index = items.indexWhere((entry) => !entry.$2 && entry.$1.id == item.id) + 1;
      while (index < items.length && resolved.at != null && items[index].$1.at != null && !items[index].$1.at!.isAfter(resolved.at!)) {
        index++;
      }
      items.insert(index, (item, true));
    }
    // Nothing can be taken back any more, and nothing was (what was taken back stays in sight).
    bool quiet((LeadItem, bool) entry) => !entry.$2 && (entry.$1.type == 'seen' || (entry.$1.type == 'did' && entry.$1.undo.isEmpty && !entry.$1.undone));
    final rows = <Widget>[];
    for (var index = 0; index < items.length; index++) {
      final item = items[index].$1;
      if (items[index].$2) {
        rows.add(_answered(item));
        continue;
      }
      if (!quiet(items[index])) {
        rows.add(_item(item));
        continue;
      }
      final run = [item];
      while (index + 1 < items.length && quiet(items[index + 1])) {
        run.add(items[++index].$1);
      }
      if (run.length == 1) {
        rows.add(_LeadMark(key: ValueKey('m:${item.id}'), child: _item(item)));
        continue;
      }
      final open = _groups.contains(item.id);
      rows.add(_LeadMark(key: ValueKey('g:${item.id}'), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        // The run's time is its newest line's; each line unfolded says its own.
        _Flow(from: _lead, to: _you, time: run.last.at),
        Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
          Padding(padding: const EdgeInsets.only(top: 4), child: Text('这期间我自己办了 ${run.length} 件，没有要你管的。', style: TextStyle(color: context.palette.text2, fontSize: 13.5))),
          TextButton(
            onPressed: () => setState(() => open ? _groups.remove(item.id) : _groups.add(item.id)),
            style: TextButton.styleFrom(minimumSize: const Size(0, 30), padding: const EdgeInsets.symmetric(horizontal: 8), visualDensity: VisualDensity.compact),
            child: Text(open ? '收起' : '看是哪几件', style: TextStyle(fontSize: 13, color: context.palette.text3)),
          ),
        ]),
        if (open) for (final line in run) _item(line),
      ])));
    }
    return rows;
  }

  /// Answers a card from a sheet. The sheet closes when nothing else waits (or the user goes to look: 「我去看」 opens the conversation);
  /// otherwise the next card unfolds in it.
  Future<bool> _answerCard(LeadItem item, {String? answer, Map<String, String>? answers, required BuildContext sheet}) async {
    final done = await act(() => widget.client.leadAnswer(item.id, answer: answer, answers: answers));
    if (!done || !mounted) return done;
    _picks.remove(item.id);
    final last = !(lead.view?.items.any((entry) => entry.open && entry.id != item.id && (!entry.dismissed || entry.id == _panelItem)) ?? false);
    // Only the sheet itself closes: swiped away while the answer was on its way, nothing does.
    if ((last || answer == leadMine) && sheet.mounted && (ModalRoute.of(sheet)?.isCurrent ?? false)) Navigator.of(sheet).pop();
    // A recheck card about a conversation that was being opened has none to open: 我去看 only closes it.
    if (answer == leadMine && item.conversationId.isNotEmpty) openConversation(item.conversationId);
    return done;
  }

  /// Typing an answer happens in the one box: it answers this card until sent or let go.
  void _startReply(LeadItem item, BuildContext sheet) {
    Navigator.of(sheet).pop();
    setState(() => _replyTo = item.id);
    inputFocus.requestFocus();
  }

  Widget _sheet(BuildContext sheet, List<Widget> Function(BuildContext context) children) => DraggableScrollableSheet(
      expand: false, initialChildSize: 0.8, minChildSize: 0.4, maxChildSize: 0.95, builder: (context, controller) => ListView(
            controller: controller, padding: EdgeInsets.fromLTRB(12, 0, 12, 16 + MediaQuery.viewInsetsOf(context).bottom), children: children(context)));

  /// 等你 N: what waits, in a sheet from the bottom; one card unfolded ([id], or the first), the others a line each.
  /// It follows the thread, so an answer from elsewhere shows in it at once.
  void _openPanel([String id = '']) {
    _panelItem = id;
    showModalBottomSheet<void>(context: context, isScrollControlled: true, useSafeArea: true, showDragHandle: true, builder: (sheet) =>
        ListenableBuilder(listenable: lead, builder: (context, _) => StatefulBuilder(builder: (context, redraw) {
          // What waits, and the card the sheet was opened at even if it was waved off with 我知道了 (it no longer counts, but is still answered).
          final palette = context.palette, list = [...?lead.view?.items.where((item) => item.open && (!item.dismissed || item.id == _panelItem))];
          // The card unfolded was answered: the one that took its place unfolds.
          if (!list.any((item) => item.id == _panelItem)) _panelItem = list.isEmpty ? '' : list[min(_panelIndex, list.length - 1)].id;
          _panelIndex = max(0, list.indexWhere((item) => item.id == _panelItem));
          // Conversations 等你 N counts without a card here (the user said 我去看 and it still waits there): a row each, to open it.
          final there = [...?lead.view?.watching.where((row) => row.waiting && !list.any((item) => item.conversationId == row.id))];
          return _sheet(sheet, (context) => [
            if (list.isNotEmpty || there.isEmpty)
              Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 6), child: Text(list.isEmpty ? '没有等你的事了' : '等你 ${list.length}',
                  style: TextStyle(color: list.isEmpty ? palette.text3 : palette.text, fontWeight: FontWeight.w600, fontSize: 15))),
            for (final item in list)
              if (item.id == _panelItem)
                _AskCard(client: widget.client, key: ValueKey('card:${item.id}'), item: item, colour: _colour(item.projectId), picked: _picks.putIfAbsent(item.id, () => {}), files: _turnFiles(item),
                    onOpen: () {
                      Navigator.of(sheet).pop();
                      openConversation(item.conversationId);
                    },
                    onAnswer: ({String? answer, Map<String, String>? answers}) => _answerCard(item, answer: answer, answers: answers, sheet: sheet),
                    onAgree: () async {
                      Navigator.of(sheet).pop();
                      await say('「${item.conversation}」这件按你的建议办：${_clip(_plain(item.lean), 120)}');
                    },
                    onType: item.free ? () => _startReply(item, sheet) : null,
                    onJump: () {
                      Navigator.of(sheet).pop();
                      _jumpToAsk(item.id);
                    })
              else
                _PanelRow(key: ValueKey('row:${item.id}'), item: item, colour: _colour(item.projectId), onTap: () => redraw(() => _panelItem = item.id)),
            if (there.isNotEmpty) ...[
              Padding(padding: const EdgeInsets.fromLTRB(4, 12, 4, 2), child: Text('在原对话里等你 ${there.length}',
                  style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600, fontSize: 13.5))),
              for (final row in there)
                _WatchRow(key: ValueKey('there:${row.id}'), item: row, onTap: () {
                  Navigator.of(sheet).pop();
                  openConversation(row.id);
                }),
            ],
          ]);
        })));
  }

  /// A card already answered, whole, in a sheet from the bottom: what was asked, why, and what was said.
  void _openCard(String id) => showModalBottomSheet<void>(context: context, isScrollControlled: true, useSafeArea: true, showDragHandle: true, builder: (sheet) =>
      ListenableBuilder(listenable: lead, builder: (context, _) {
        final item = lead.view?.items.where((entry) => entry.id == id).firstOrNull;
        if (item == null) return SizedBox(height: 160, child: Center(child: Text('这张卡片已经不在了', style: TextStyle(color: context.palette.text3))));
        return _sheet(sheet, (context) => [
          _AskCard(client: widget.client, key: ValueKey('card:$id'), item: item, colour: _colour(item.projectId), picked: _picks.putIfAbsent(id, () => {}), files: _turnFiles(item),
              onOpen: () {
                Navigator.of(sheet).pop();
                openConversation(item.conversationId);
              },
              onAnswer: ({String? answer, Map<String, String>? answers}) => _answerCard(item, answer: answer, answers: answers, sheet: sheet),
              onAgree: () async {}),
        ]);
      }));

  /// The conversations 领航 follows, by project; a project chip narrows the page to it.
  Widget _watch(Palette palette, LeadView view, List<String> projects, {bool typing = false}) {
    final list = view.watching;
    final groups = {for (final item in list) item.projectId}.toList();
    final running = list.where((item) => item.status == 'running').length;
    int waits(String projectId) => view.items.where((item) => item.open && !item.dismissed && (projectId.isEmpty || item.projectId == projectId)).length;
    Widget chip(String projectId, String label) {
      final count = waits(projectId);
      return Padding(padding: const EdgeInsets.only(right: 6), child: ChoiceChip(
        visualDensity: VisualDensity.compact, selected: only == projectId, onSelected: (_) => setState(() => only = projectId),
        avatar: projectId.isEmpty ? null : _Dot(colour: _colour(projectId)),
        label: Text(count > 0 ? '$label $count' : label, style: const TextStyle(fontSize: 12.5)),
      ));
    }
    final sum = [if (running > 0) '$running 个在跑', view.waiting > 0 ? '${view.waiting} 件等你' : '没有要你管的'].join(' · ');
    final open = !folded && !typing;
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 4),
      decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(14), border: Border.all(color: palette.line)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        InkWell(
          borderRadius: BorderRadius.circular(14),
          // Folded for the keyboard, a tap puts the keyboard away and the list shows once it is gone.
          onTap: typing ? () => setState(() {
            inputFocus.unfocus();
            folded = false;
          }) : () => setState(() => folded = !folded),
          child: Padding(padding: const EdgeInsets.fromLTRB(12, 10, 8, 10), child: Row(children: [
            Text('正在跟的对话', style: TextStyle(fontWeight: FontWeight.w600, color: palette.text, fontSize: 14)),
            const SizedBox(width: 8),
            Expanded(child: Text(sum, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12.5))),
            Icon(open ? Icons.expand_less : Icons.expand_more, size: 20, color: palette.text3),
          ])),
        ),
        if (open) ...[
          if (projects.length > 1)
            SizedBox(height: 40, child: ListView(scrollDirection: Axis.horizontal, padding: const EdgeInsets.symmetric(horizontal: 10), children: [
              chip('', '全部'), for (final projectId in projects) chip(projectId, projectId),
            ])),
          ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.3),
            child: ListView(shrinkWrap: true, padding: const EdgeInsets.only(bottom: 8), children: [
              for (final projectId in groups.where((id) => only.isEmpty || id == only)) ...[
                Padding(padding: const EdgeInsets.fromLTRB(12, 6, 12, 2), child: Row(children: [
                  _Dot(colour: _colour(projectId)), const SizedBox(width: 6),
                  Text(projectId, style: TextStyle(color: palette.text2, fontSize: 12.5, fontWeight: FontWeight.w600)),
                  const SizedBox(width: 6),
                  Text('${list.where((item) => item.projectId == projectId).length} 个对话', style: TextStyle(color: palette.text3, fontSize: 12)),
                ])),
                for (final item in list.where((item) => item.projectId == projectId)) _WatchRow(item: item, onTap: () => openConversation(item.id),
                    onDismiss: item.reminder.isEmpty ? null : () => act(() => widget.client.leadDismiss(item.id, item.reminder)),
                    stopping: item.stopping || _stopping.contains(item.turn), onStop: item.turn.isEmpty ? null : () => stopTurn(item.turn)),
              ],
              Padding(padding: const EdgeInsets.fromLTRB(12, 6, 12, 0), child: Text(
                  list.isEmpty ? '现在没有在跑或等你的对话，有动静我会接。' : view.rest > 0 ? '其余 ${view.rest} 个对话停着，有动静我会接。' : '',
                  style: TextStyle(color: palette.text3, fontSize: 12))),
            ]),
          ),
        ],
      ]),
    );
  }

  /// [room] is the page's height under the bar; on a short screen with the keyboard up the box's text gets at most part of it
  /// and scrolls inside, so the row with the button is never pushed under the keyboard.
  Widget _composer(Palette palette, LeadView view, {required double room}) {
    final notice = !view.configured
        ? ('领航要用模型来判断', view.problem.isNotEmpty ? view.problem : '先在电脑上的 设置 → 通用 → 模型 里添加一个。')
        : !view.enabled
            ? ('领航还没开始', '在电脑上的领航页打开它：之后对话里的批准和问题先到它这里。')
            : null;
    final ready = view.configured && !sending;
    final content = input.text.trim().isNotEmpty || !attachments.isEmpty;
    // Answering a card: the box says so in its outline, the line above it, its hint and its button. An answer needs words.
    final target = _replyTarget(view);
    final canSend = ready && !attachments.uploading && (target == null ? content : input.text.trim().isNotEmpty);
    // While 领航 is on a run and nothing is typed, the button stops it (as on the desktop); typed words are sent after the run.
    if (_stoppingRun != null && _stoppingRun != view.run) _stoppingRun = null;
    final run = content ? null : view.run;
    return SafeArea(top: false, child: Padding(padding: const EdgeInsets.fromLTRB(10, 4, 10, 8), child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (notice != null)
        Container(margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: palette.amber.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12)),
            child: Text.rich(TextSpan(children: [
              TextSpan(text: '${notice.$1}  ', style: const TextStyle(fontWeight: FontWeight.w600)),
              TextSpan(text: notice.$2),
            ]), style: TextStyle(color: palette.amber, fontSize: 13, height: 1.45))),
      Container(
        padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
        decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(22),
            border: Border.all(color: target == null ? Colors.transparent : palette.amber, width: 1.5),
            boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.07), blurRadius: 20, offset: const Offset(0, 4))]),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (target != null)
            Row(children: [
              Expanded(child: InkWell(
                onTap: () => _openPanel(target.id), borderRadius: BorderRadius.circular(8),
                child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Row(children: [
                  Text('回复 ', style: TextStyle(color: palette.amber, fontSize: 12.5, fontWeight: FontWeight.w600)),
                  _Dot(colour: _colour(target.projectId)), const SizedBox(width: 5),
                  Expanded(child: Text.rich(TextSpan(children: [
                    TextSpan(text: target.conversation, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
                    TextSpan(text: '：${_clip(_saidOf(target), 60)}'),
                  ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 12.5))),
                ])),
              )),
              IconButton(icon: Icon(Icons.close, size: 16, color: palette.text3), tooltip: '不回这件了', visualDensity: VisualDensity.compact,
                  constraints: const BoxConstraints(minWidth: 30, minHeight: 30), padding: EdgeInsets.zero, onPressed: () => setState(() => _replyTo = '')),
            ]),
          if (!attachments.isEmpty) AttachmentRow(attachments: attachments),
          ConstrainedBox(constraints: BoxConstraints(maxHeight: max(32, room * 0.4 - (attachments.isEmpty ? 0 : 68) - (target == null ? 0 : 30))), child: TextField(
            controller: input, focusNode: inputFocus, minLines: 1, maxLines: 6, enabled: view.configured, textInputAction: TextInputAction.newline,
            decoration: InputDecoration(
              hintText: target == null ? '直接说就行：交代一件事，或者一句话回它问你的几件事…' : '回复「${target.conversation}」…',
              border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, disabledBorder: InputBorder.none,
              filled: false, contentPadding: EdgeInsets.symmetric(vertical: 6),
            ),
          )),
          Row(children: [
            IconButton(icon: Icon(Icons.attach_file, color: palette.text2), tooltip: '添加附件', visualDensity: VisualDensity.compact,
                onPressed: view.configured ? () => showAttachMenu(context, (from) => attachments.add(context, from, widget.attachmentSource)) : null),
            const SizedBox(width: 2),
            Expanded(child: SingleChildScrollView(scrollDirection: Axis.horizontal, child: Row(children: [
              for (final hint in _hints)
                Padding(padding: const EdgeInsets.only(right: 6), child: GestureDetector(
                  onTap: ready ? () => say(hint) : null,
                  child: Container(height: 30, padding: const EdgeInsets.symmetric(horizontal: 10), alignment: Alignment.center,
                      decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(15)),
                      child: Text(hint, style: TextStyle(fontSize: 13, color: palette.text2))),
                )),
            ]))),
            const SizedBox(width: 6),
            if (run != null)
              Tooltip(message: _stoppingRun != null ? '正在停止…' : '停止', child: Material(
                color: palette.ink.withValues(alpha: _stoppingRun != null ? 0.45 : 1), shape: const CircleBorder(),
                child: InkWell(customBorder: const CircleBorder(), onTap: _stoppingRun != null ? null : () => stopRun(run), child: SizedBox(width: 36, height: 36,
                    child: Center(child: Container(width: 11, height: 11, decoration: BoxDecoration(color: palette.inkText, borderRadius: BorderRadius.circular(2.5)))))),
              ))
            else if (target != null)
              Tooltip(message: '回复「${target.conversation}」', child: Material(
                color: canSend ? palette.amber : palette.fill, borderRadius: BorderRadius.circular(18),
                child: InkWell(borderRadius: BorderRadius.circular(18), onTap: canSend ? () => reply(target) : null,
                    child: Container(height: 36, padding: const EdgeInsets.symmetric(horizontal: 14), alignment: Alignment.center,
                        child: Text('回它', style: TextStyle(color: canSend ? Colors.white : palette.text3, fontWeight: FontWeight.w600, fontSize: 13.5)))),
              ))
            else
              Tooltip(message: '发送', child: Material(
                color: canSend ? palette.ink : palette.fill, shape: const CircleBorder(),
                child: InkWell(customBorder: const CircleBorder(), onTap: canSend ? () => say(input.text, typed: true) : null,
                    child: SizedBox(width: 36, height: 36, child: Icon(Icons.arrow_upward_rounded, size: 20, color: canSend ? palette.inkText : palette.text3))),
              )),
          ]),
        ]),
      ),
    ])));
  }
}

class _Dot extends StatelessWidget {
  const _Dot({required this.colour});
  final Color colour;
  @override
  Widget build(BuildContext context) => Container(width: 8, height: 8, decoration: BoxDecoration(color: colour, shape: BoxShape.circle));
}

/// What 领航 is doing right now: writing its answer, or which conversation it is looking at.
class _Working extends StatelessWidget {
  const _Working({super.key, required this.text});
  final String text;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Row(children: [
      SizedBox(width: 12, height: 12, child: CircularProgressIndicator(strokeWidth: 1.6, color: palette.accent)),
      const SizedBox(width: 8),
      Expanded(child: Text(text, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.accent, fontWeight: FontWeight.w500))),
    ]));
  }
}

/// One followed conversation: where it stands, and since when.
/// The title takes the row's width first, up to two lines; under it a faint line carries the rest of the state
/// (the half after 「 · 」), the time and the account. On the right only the short state word and one button
/// (停下 or 我知道了), so neither pushes the title (docs/prototype/watch-row, 建议版).
class _WatchRow extends StatelessWidget {
  const _WatchRow({super.key, required this.item, required this.onTap, this.onDismiss, this.onStop, this.stopping = false});
  final LeadWatch item;
  final VoidCallback onTap;
  /// 我知道了, on what only tells the user something.
  final VoidCallback? onDismiss;
  /// 停下, on a conversation whose turn is going on; `stopping`: asked, the turn is not over yet.
  final VoidCallback? onStop;
  final bool stopping;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final colour = item.waiting ? palette.amber : item.status == 'failed' ? palette.red : palette.accent;
    final (head, detail) = watchNote(item.note, stopping: stopping);
    final meta = [
      if (detail.isNotEmpty) TextSpan(text: detail, style: TextStyle(color: colour)),
      if (item.at != null) TextSpan(text: relativeTime(item.at!)),
      if (item.account.isNotEmpty) TextSpan(text: item.account),
    ];
    // The short word stays whole up to four characters (正在停下), at any text size; longer ones are cut.
    final noteWidth = MediaQuery.textScalerOf(context).scale(12.5) * 4.4;
    return InkWell(onTap: onTap, child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        // Lead mark and right side are 28 high; the title's first line (20) sits centred on them.
        SizedBox(width: 14, height: 28, child: Center(child: item.status == 'running'
            ? SizedBox(width: 10, height: 10, child: CircularProgressIndicator(strokeWidth: 1.4, color: colour))
            : Container(width: 7, height: 7, decoration: BoxDecoration(color: colour, shape: BoxShape.circle)))),
        const SizedBox(width: 6),
        Expanded(child: Padding(padding: const EdgeInsets.only(top: 4), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(item.name, key: const ValueKey('watch-title'), maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 14, height: 20 / 14)),
          if (meta.isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 2), child: Text.rich(
                TextSpan(children: [for (final (i, span) in meta.indexed) ...[if (i > 0) const TextSpan(text: ' · '), span]]),
                key: const ValueKey('watch-meta'), maxLines: 1, softWrap: false, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: palette.text3, fontSize: 12, height: 16 / 12))),
        ]))),
        const SizedBox(width: 6),
        SizedBox(height: 28, child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (head.isNotEmpty)
            ConstrainedBox(constraints: BoxConstraints(maxWidth: noteWidth), child: Text(head, key: const ValueKey('watch-state'), maxLines: 1, softWrap: false,
                overflow: TextOverflow.ellipsis, style: TextStyle(color: colour, fontSize: 12.5, fontWeight: FontWeight.w500))),
          if (onDismiss != null) DismissButton(onPressed: onDismiss!),
          // While it stops the state word says 正在停下; no second, greyed button.
          if (onStop != null && !stopping) _RowButton(label: '停下', onPressed: onStop),
        ])),
      ]),
    ));
  }
}

/// A followed conversation's state as the row shows it: the short word on the right, the rest for the faint line.
/// The backend writes `在跑 · 我批了它要做的操作`, `等你 · 要你批一个操作`, `正在停下`, `失败了`; once 停下 was asked
/// the word is 正在停下 even before the backend says so.
@visibleForTesting
(String, String) watchNote(String note, {bool stopping = false}) {
  final cut = note.indexOf(' · ');
  final head = cut < 0 ? note : note.substring(0, cut), detail = cut < 0 ? '' : note.substring(cut + 3);
  return (stopping ? '正在停下' : head, detail);
}

/// 我知道了: one tap, no confirmation; what it waves off comes back when something newer happens (the home list and 领航's list both use it).
class DismissButton extends StatelessWidget {
  const DismissButton({super.key, required this.onPressed});
  final VoidCallback onPressed;
  @override
  Widget build(BuildContext context) => _RowButton(label: '我知道了', onPressed: onPressed);
}

/// A small outlined button at the end of a list row; null [onPressed] shows it greyed out.
class _RowButton extends StatelessWidget {
  const _RowButton({required this.label, required this.onPressed});
  final String label;
  final VoidCallback? onPressed;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.only(left: 6), child: OutlinedButton(
      onPressed: onPressed,
      style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap, minimumSize: const Size(0, 28),
          padding: const EdgeInsets.symmetric(horizontal: 10), foregroundColor: context.palette.text2, side: BorderSide(color: context.palette.line),
          textStyle: const TextStyle(fontSize: 12.5)),
      child: Text(label)));
}

/// A message's time as messages are stamped (turn_view.dart [shortTime], the desktop's CF.stampTime); null without one (nothing is made up).
String? _stamp(DateTime? time) => time == null ? null : shortTime(time);

/// A message's time where it stands on its own: as small and faint as [UserMessage]'s label above the user's bubble.
class _Time extends StatelessWidget {
  const _Time(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Text(text, key: const ValueKey('leadTime'), maxLines: 1, softWrap: false,
      style: TextStyle(color: context.palette.text3, fontSize: 11.5, fontFeatures: const [FontFeature.tabularFigures()]));
}

/// Whose words go to whom, on everything on 领航's side: 会话 → 领航, 领航 → 会话, 领航 → 你 (⇄: it asked and 领航 answered).
/// It comes from the line's type, never from its words; what the user says has none (it is all said to 领航).
class _Flow extends StatelessWidget {
  const _Flow({required this.from, required this.to, this.arrow = '→', this.fromColour, this.toColour, this.time});
  final String from, to, arrow;
  /// A conversation's end carries its project's dot.
  final Color? fromColour, toColour;
  /// The time of the message it heads, said last on it (none for a line without a time it kept).
  final DateTime? time;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    // Only a conversation's end (the one with a dot) gives way, its name cut with …; 领航 and 你 keep their width.
    List<Widget> end(String name, Color? colour) {
      final label = Text(name, maxLines: 1, softWrap: false, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 12.5, fontWeight: FontWeight.w600));
      return [
        if (colour != null) Padding(padding: const EdgeInsets.only(right: 5), child: _Dot(colour: colour)),
        colour != null ? Flexible(child: label) : label,
      ];
    }
    final flow = Semantics(label: '$from $arrow $to', excludeSemantics: true, child: Row(mainAxisSize: MainAxisSize.min, children: [
      ...end(from, fromColour),
      Padding(padding: const EdgeInsets.symmetric(horizontal: 5), child: Text(arrow, style: TextStyle(color: palette.text3, fontSize: 12.5))),
      ...end(to, toColour),
    ]));
    final stamp = _stamp(time);
    if (stamp == null) return flow;
    // The time keeps its width: the conversation's name gives way first.
    return Row(mainAxisSize: MainAxisSize.min, children: [Flexible(child: flow), Padding(padding: const EdgeInsets.only(left: 8), child: _Time(stamp))]);
  }
}

/// A line about a conversation, faint: which way the words went ([way]: `in` it reported, `out` 领航 told it, `both` it asked and 领航 answered),
/// then what happened, without the conversation's name (the flow names it).
class _NoteLine extends StatelessWidget {
  const _NoteLine({super.key, required this.item, required this.colour, required this.way, required this.words, this.undone = false, this.files});
  final LeadItem item;
  final Widget? files;
  final Color colour;
  final String way, words;
  final bool undone;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      way == 'out' ? _Flow(from: _lead, to: item.conversation, toColour: colour, time: item.at)
          : _Flow(from: item.conversation, fromColour: colour, to: _lead, arrow: way == 'both' ? '⇄' : '→', time: item.at),
      Text(words, style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45, decoration: undone ? TextDecoration.lineThrough : null)),
      if (files != null) Padding(padding: const EdgeInsets.only(top: 6), child: files),
    ]));
  }
}

/// What 领航 settled by itself: one faint line; its grounds open below, and what can be taken back has 撤回.
class _DidRow extends StatefulWidget {
  const _DidRow({super.key, required this.item, required this.images, required this.colour, required this.onOpen, required this.onUndo});
  final LeadItem item;
  final UploadCache images;
  final Color colour;
  final VoidCallback onOpen;
  final Future<bool> Function() onUndo;
  @override
  State<_DidRow> createState() => _DidRowState();
}

class _DidRowState extends State<_DidRow> {
  bool open = false, busy = false;

  /// Which way the words went, and what 领航 did (as the desktop's DID).
  static (String, String) words(LeadItem item) => switch (item.action) {
        'approve' => ('both', '要做的操作我批了：${_clip(item.asked, 80)}'),
        'answer' => ('both', '问的我答了：${_clip(item.said, 80)}'),
        'reply' => ('out', '我回它：${_clip(item.said, 80)}'),
        'accept' => ('both', '我收下了，让它合并'),
        'stop' => ('out', '我让它停下了'),
        'send' => ('out', '我替你转了：${_clip(item.said, 80)}${item.attachments.isEmpty ? '' : '（带了 ${item.attachments.length} 个附件）'}'),
        'start' => ('out', '开了这个新对话：${_clip(item.said, 80)}${item.attachments.isEmpty ? '' : '（带了 ${item.attachments.length} 个附件）'}'),
        _ => ('in', item.action),
      };

  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = widget.item;
    final (way, said) = words(item);
    Widget link(String label, VoidCallback? onTap, {Color? colour}) => TextButton(
          onPressed: onTap,
          style: TextButton.styleFrom(minimumSize: const Size(0, 30), padding: const EdgeInsets.symmetric(horizontal: 8), visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap),
          child: Text(label, style: TextStyle(fontSize: 12.5, color: colour ?? palette.text2)),
        );
    Widget part(String title, Widget body) => Padding(padding: const EdgeInsets.only(top: 6), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w600)), const SizedBox(height: 2), body,
        ]));
    final small = TextStyle(color: palette.text2, fontSize: 13, height: 1.45);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _NoteLine(item: item, colour: widget.colour, way: way, words: said, undone: item.undone),
      Padding(padding: const EdgeInsets.only(left: 8), child: Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
        if (item.undone) Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: Text('已撤回', style: TextStyle(color: palette.text3, fontSize: 12))),
        link(open ? '收起' : '依据', () => setState(() => open = !open)),
        link('打开对话', widget.onOpen),
        if (item.canUndo)
          link('撤回', busy ? null : () async {
            setState(() => busy = true);
            await widget.onUndo();
            if (mounted) setState(() => busy = false);
          }, colour: palette.red),
      ])),
      if (open)
        Container(
          margin: const EdgeInsets.fromLTRB(14, 0, 0, 6), padding: const EdgeInsets.fromLTRB(10, 0, 0, 6),
          decoration: BoxDecoration(border: Border(left: BorderSide(color: palette.line, width: 2))),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (item.asked.isNotEmpty) part('${item.conversation} → $_lead', SelectableText(item.asked, style: small)),
            if (item.evidence.isNotEmpty) part('我进项目里看了', _Evidence(list: item.evidence)),
            if (item.said.isNotEmpty) part('$_lead → ${item.conversation}', SelectableText(item.said, style: small)),
            if (item.attachments.isNotEmpty) part('一起交过去的附件', _Files(paths: item.attachments, images: widget.images)),
            if (item.reason.isNotEmpty) part('依据', SelectableText(item.reason, style: small)),
          ]),
        ),
    ]);
  }
}

/// Files 领航 handed over: images open full screen, other files open as a preview to save them from.
class _Files extends StatelessWidget {
  const _Files({required this.paths, required this.images});
  final List<String> paths;
  final UploadCache images;
  @override
  Widget build(BuildContext context) => Wrap(spacing: 6, runSpacing: 6, children: [
        for (final path in paths)
          isImageUpload(path)
              ? Thumb(path: path, cache: images, size: 72)
              : FileChip(name: uploadName(path), height: 44, onTap: () => openUpload(context, images.client, images.projectId, path)),
      ]);
}

class _Evidence extends StatelessWidget {
  const _Evidence({required this.list});
  final List<LeadEvidence> list;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final item in list)
        Container(
          margin: const EdgeInsets.only(top: 4), padding: const EdgeInsets.all(10),
          decoration: BoxDecoration(color: palette.code, borderRadius: BorderRadius.circular(10)),
          child: SingleChildScrollView(scrollDirection: Axis.horizontal, child: Text('\$ ${item.command}\n${item.output.isEmpty ? '（没有输出）' : item.output}',
              style: mono.copyWith(color: const Color(0xFFE3E7EF), fontSize: 12))),
        ),
    ]);
  }
}

typedef LeadAnswer = Future<bool> Function({String? answer, Map<String, String>? answers});

/// Every question has 领航's view: its first option is the one it would pick.
bool _leaning(LeadItem item) => item.kind != 'question' && item.questions.isNotEmpty && item.questions.every((question) => question.lean.isNotEmpty);
/// Its view on every question, picked.
Map<String, String> _leanAnswers(LeadItem item) => {for (final question in item.questions) question.question: question.options.first.label};

/// A card whole, in a sheet. One shape for every kind: each part shows when the card has it, and the answers are the ones the card gives;
/// an answer typed goes through the page's one box ([onType]). What is picked belongs to the page ([picked]): it stays when the sheet closes.
class _AskCard extends StatefulWidget {
  const _AskCard({super.key, required this.item, required this.colour, required this.picked, required this.onOpen, required this.onAnswer, required this.onAgree, this.onType, this.onJump, this.files, this.client});
  /// For the way to a task from a quote of task-held work.
  final BackendClient? client;
  final LeadItem item;
  /// The files of the turn it is about.
  final Widget? files;
  final Color colour;
  final Map<String, Set<String>> picked;
  final VoidCallback onOpen;
  final LeadAnswer onAnswer;
  final Future<void> Function() onAgree;
  /// 打字回它 (null on a card that takes no words of the user's own).
  final VoidCallback? onType;
  /// 跳到对话里那一句 (null where the card is not shown from the thread's waiting list).
  final VoidCallback? onJump;
  @override
  State<_AskCard> createState() => _AskCardState();
}

class _AskCardState extends State<_AskCard> {
  bool busy = false, quote = false, evidence = false;
  Map<String, Set<String>> get picked => widget.picked;

  Future<void> _answer({String? answer, Map<String, String>? answers}) async {
    setState(() => busy = true);
    await widget.onAnswer(answer: answer, answers: answers);
    if (mounted) setState(() => busy = false);
  }

  static const _titles = {'approval': '要做一个操作，等你批准', 'question': '问你', 'finished': '停下来等你', 'job': '一件活等你定', 'failed': '这一轮失败了', 'project': '确认建项目'};
  static const _icons = {'approval': Icons.shield_outlined, 'question': Icons.help_outline, 'finished': Icons.chat_bubble_outline, 'job': Icons.task_alt, 'failed': Icons.error_outline, 'project': Icons.create_new_folder_outlined};

  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = widget.item;
    final old = _old(item);
    final original = old ? item.asked : item.quote ?? '';
    final why = old ? '' : item.why;
    final text = TextStyle(color: palette.text, fontSize: 14.5, height: 1.5);
    Widget toggle(String label, bool on, VoidCallback onTap) => Align(alignment: Alignment.centerLeft, child: TextButton.icon(
          onPressed: onTap, icon: Icon(on ? Icons.expand_less : Icons.expand_more, size: 16), label: Text(label, style: const TextStyle(fontSize: 13)),
          style: TextButton.styleFrom(foregroundColor: palette.text3, padding: const EdgeInsets.symmetric(horizontal: 4), minimumSize: const Size(0, 30), visualDensity: VisualDensity.compact),
        ));
    Widget mine(String title, String body) => Padding(padding: const EdgeInsets.only(top: 4), child: Text.rich(TextSpan(children: [
          TextSpan(text: '$title：', style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
          TextSpan(text: body),
        ]), style: TextStyle(color: palette.text2, fontSize: 13.5, height: 1.5)));
    final body = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      // A card about no conversation (a project to create, or one being opened) names it without a way into one.
      Align(alignment: Alignment.centerLeft, child: InkWell(
        onTap: item.conversationId.isEmpty ? null : widget.onOpen, borderRadius: BorderRadius.circular(8),
        child: Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: Row(mainAxisSize: MainAxisSize.min, children: [
          _Dot(colour: widget.colour), const SizedBox(width: 6),
          Flexible(child: Text('「${item.conversation}」', maxLines: 1, overflow: TextOverflow.ellipsis,
              style: TextStyle(color: item.conversationId.isEmpty ? palette.text : palette.accent, fontWeight: FontWeight.w600, fontSize: 14))),
          if (item.conversationId.isNotEmpty) Icon(Icons.chevron_right, size: 16, color: palette.accent),
        ])),
      )),
      const SizedBox(height: 4),
      SelectableText(_askedOf(item), style: text),
      if (widget.files case final files?) Padding(padding: const EdgeInsets.only(top: 8), child: files),
      if (why.isNotEmpty) mine(item.open ? '为什么问你' : '当时为什么问你', why),
      if (item.lean.isNotEmpty) mine('我的倾向', item.lean),
      if (item.open && item.questions.isNotEmpty) ..._questions(palette),
      if (original.isNotEmpty) ...[
        toggle('它的原话', quote, () => setState(() => quote = !quote)),
        if (quote)
          if (widget.item.task == null || widget.client == null) Answer(text: original)
          else Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            for (final (:text, :criteria) in criteriaParts(original, task: widget.item.task))
              criteria ? TaskLink(task: widget.item.task!, client: widget.client!) : Answer(text: text),
          ]),
      ],
      if (item.evidence.isNotEmpty) ...[
        toggle('我看了项目里 ${item.evidence.length} 处', evidence, () => setState(() => evidence = !evidence)),
        if (evidence) _Evidence(list: item.evidence),
      ],
      if (item.resolved != null)
        Padding(padding: const EdgeInsets.only(top: 8), child: Text(item.resolved!.answeredBy.isNotEmpty ? '${item.resolved!.answeredBy}${item.resolved!.answer}' : '已经在对话里处理了',
            style: TextStyle(color: palette.text3, fontSize: 13, fontWeight: FontWeight.w500))),
      if (widget.onJump != null)
        Align(alignment: Alignment.centerLeft, child: TextButton(
          onPressed: widget.onJump,
          style: TextButton.styleFrom(foregroundColor: palette.text3, padding: const EdgeInsets.symmetric(horizontal: 4), minimumSize: const Size(0, 30), visualDensity: VisualDensity.compact),
          child: const Text('跳到对话里那一句', style: TextStyle(fontSize: 13)))),
    ]);
    final actions = <Widget>[];
    if (item.open) {
      final answers = _answers(), count = item.questions.length;
      final given = item.options.where((option) => option != leadMine).toList();
      Widget plain(String label, VoidCallback run) => OutlinedButton(onPressed: busy ? null : run, child: Text(label));
      actions.addAll([
        if (count > 0)
          FilledButton(onPressed: busy || answers.length != count ? null : () => _answer(answers: answers),
              child: Text(count > 1 ? '提交回答（${answers.length}/$count）' : '就这样回它')),
        // The first answer the card gives leads, unless its questions do; 我去看 never does.
        for (final (index, option) in given.indexed)
          index == 0 && count == 0 ? FilledButton(onPressed: busy ? null : () => _answer(answer: option), child: Text(option)) : plain(option, () => _answer(answer: option)),
        // 领航's own view carried out: by picking what it leans to, or by telling it so, like any other sentence to it.
        if (_leaning(item)) plain('都按你说的办', () => _answer(answers: _leanAnswers(item)))
        else if (item.free && item.lean.isNotEmpty && count == 0) plain('按建议办', widget.onAgree),
        if (widget.onType != null) TextButton(onPressed: busy ? null : widget.onType, child: const Text('打字回它')),
        if (item.options.contains(leadMine)) TextButton(onPressed: busy ? null : () => _answer(answer: leadMine), child: const Text(leadMine)),
      ]);
    }
    return Opacity(
      opacity: item.open ? 1 : 0.72,
      child: ActionCard(icon: _icons[item.kind] ?? Icons.flag_outlined, title: _titles[item.kind] ?? '等你', subtitle: item.projectId, body: body, actions: actions, palette: palette),
    );
  }

  Map<String, String> _answers() => {
        for (final question in widget.item.questions)
          if (picked[question.question]?.isNotEmpty ?? false) question.question: picked[question.question]!.join(', '),
      };

  List<Widget> _questions(Palette palette) => [
        for (final question in widget.item.questions) ...[
          if (question.header.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 12), child: Text(question.header, style: TextStyle(color: palette.text3, fontSize: 12))),
          Padding(padding: EdgeInsets.only(top: question.header.isEmpty ? 10 : 2, bottom: 6), child: Text(question.question, style: TextStyle(color: palette.text, fontWeight: FontWeight.w500))),
          if (question.lean.isNotEmpty)
            Padding(padding: const EdgeInsets.only(bottom: 6), child: Text.rich(TextSpan(children: [
              TextSpan(text: '我倾向  ', style: TextStyle(color: palette.accent, fontWeight: FontWeight.w600, fontSize: 12)),
              TextSpan(text: question.lean),
            ]), style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45))),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final option in question.options)
              ChoiceChip(
                label: Text(option.label), tooltip: option.description.isEmpty ? null : option.description,
                selected: picked[question.question]?.contains(option.label) ?? false,
                onSelected: busy ? null : (selected) => setState(() {
                  final set = picked.putIfAbsent(question.question, () => {});
                  if (!question.multiSelect) set.clear();
                  if (selected) { set.add(option.label); } else { set.remove(option.label); }
                }),
              ),
          ]),
        ],
      ];
}

/// A card that waits, folded in 等你's sheet: whose it is, what it asks, which kind; a tap unfolds it.
class _PanelRow extends StatelessWidget {
  const _PanelRow({super.key, required this.item, required this.colour, required this.onTap});
  final LeadItem item;
  final Color colour;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 3), child: Material(color: palette.surface, borderRadius: BorderRadius.circular(12), child: InkWell(
      onTap: onTap, borderRadius: BorderRadius.circular(12),
      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 11), child: Row(children: [
        _Dot(colour: colour), const SizedBox(width: 8),
        Expanded(child: Text.rich(TextSpan(children: [
          TextSpan(text: item.conversation, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
          TextSpan(text: '：${_clip(_saidOf(item), 60)}'),
        ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13.5))),
        const SizedBox(width: 8),
        Text(_kinds[item.kind] ?? '等你', style: TextStyle(color: palette.amber, fontSize: 12)),
        if (item.at != null) Padding(padding: const EdgeInsets.only(left: 6), child: Text(relativeTime(item.at!), style: TextStyle(color: palette.text3, fontSize: 12))),
      ])),
    )));
  }
}

/// 领航's mark beside what it says: its words, the lines it settled, what it hands to the user.
/// What 领航 passed on to a conversation, in its words as they went: on 领航's side, not a bubble of the user's.
/// Right under the bubble, outside it and touching its bottom edge, one quiet line says which conversation's card it
/// answers (回复 · 标题); a tap goes back to the card. Inside the bubble are only the words that went.
class _Relayed extends StatelessWidget {
  const _Relayed({required this.text, required this.conversation, required this.onReplyTo});
  final String text;
  final String conversation;
  final VoidCallback onReplyTo;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.only(top: 4), child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      Container(
        key: const ValueKey('relayed'),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
        decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(12)),
        child: SelectableText(text, style: TextStyle(color: palette.text, fontSize: 14.5, height: 1.55))),
      // Indented like the words above it, so it reads as this bubble's and not the next row's.
      Tooltip(message: '跳到那句问话', child: InkWell(key: const ValueKey('replyTo'), onTap: onReplyTo, borderRadius: BorderRadius.circular(6),
          child: Padding(padding: const EdgeInsets.fromLTRB(12, 2, 12, 2),
              child: Text('回复 · $conversation', maxLines: 1, softWrap: false, overflow: TextOverflow.ellipsis,
                  style: TextStyle(color: palette.text3, fontSize: 12))))),
    ]));
  }
}

/// A message on 领航's side of the thread: no avatar and no slot for one, so 领航's replies, what it passed on and what came from a conversation
/// all start at the same edge as the lines that never had one (its flow says whose words they are).
class _LeadMark extends StatelessWidget {
  const _LeadMark({super.key, required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: child);
}

/// Something 领航 hands to the user, in the thread: whose words they are, a line in 领航's words, and the bar that opens it
/// (in 等你's sheet while it waits, whole once answered). Nothing is answered here; the user's answer is a row of its own.
class _AskLine extends StatelessWidget {
  const _AskLine({super.key, required this.item, required this.flow, required this.colour, required this.onOpen, this.flash = false, this.files});
  final LeadItem item;
  /// The files of the turn it is about.
  final Widget? files;
  /// Just jumped to: marked for a moment.
  final bool flash;
  final _Flow flow;
  final Color colour;
  final VoidCallback onOpen;

  static const _marks = {'approval': Icons.shield_outlined, 'question': Icons.help_outline, 'finished': Icons.help_outline, 'job': Icons.call_merge, 'failed': Icons.error_outline, 'project': Icons.create_new_folder_outlined};

  @override
  Widget build(BuildContext context) {
    final palette = context.palette, resolved = item.resolved;
    final why = _old(item) ? '' : item.why;
    final state = resolved != null
        ? (resolved.answeredBy.isNotEmpty ? '已处理 · ${resolved.answeredBy}${resolved.answer}' : '已经在对话里处理了')
        : [_kinds[item.kind] ?? '等你', if (item.questions.isNotEmpty) '${item.questions.length} 件待定', if (item.evidence.isNotEmpty) '我查了 ${item.evidence.length} 处', '点开处理'].join(' · ');
    final mark = resolved != null ? palette.text3 : item.kind == 'failed' ? palette.red : palette.amber;
    final bar = Material(color: palette.surface, borderRadius: BorderRadius.circular(12), elevation: 0.6, shadowColor: Colors.black26, child: InkWell(
      onTap: onOpen, borderRadius: BorderRadius.circular(12),
      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8), child: Row(children: [
        Container(width: 30, height: 30, decoration: BoxDecoration(color: mark.withValues(alpha: 0.13), borderRadius: BorderRadius.circular(8)),
            child: Icon(resolved != null ? Icons.check : _marks[item.kind] ?? Icons.flag_outlined, size: 16, color: mark)),
        const SizedBox(width: 10),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            _Dot(colour: colour), const SizedBox(width: 6),
            Flexible(child: Text(item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 14))),
          ]),
          Text(state, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: resolved != null ? palette.text2 : palette.text3, fontSize: 12)),
        ])),
        Icon(Icons.chevron_right, size: 18, color: palette.text3),
      ])),
    ));
    return AnimatedContainer(duration: const Duration(milliseconds: 250),
        decoration: BoxDecoration(color: flash ? palette.amber.withValues(alpha: 0.14) : Colors.transparent, borderRadius: BorderRadius.circular(12)),
        child: _LeadMark(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      flow,
      Text((_leads[item.kind] ?? '') + _clip(_saidOf(item), 140), style: TextStyle(color: palette.text, fontSize: 14.5, height: 1.5)),
      if (why.isNotEmpty && resolved == null) Padding(padding: const EdgeInsets.only(top: 2), child: Text(_clip(why, 140), style: TextStyle(color: palette.amber, fontSize: 13, height: 1.45))),
      if (files != null) Padding(padding: const EdgeInsets.only(top: 6), child: files),
      const SizedBox(height: 8),
      bar,
    ])));
  }
}

/// A task's dispatch came back with its result: the start of it here, the task (all of the result, its checklist, its record) one tap away.
class _Delivered extends StatelessWidget {
  const _Delivered({super.key, required this.item, required this.client});
  final LeadItem item;
  final BackendClient client;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final task = item.task!;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Material(
        color: palette.surface,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: palette.line)),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          key: const ValueKey('deliveredTask'),
          onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => TaskPage(client: client, id: task.id))),
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                Icon(Icons.task_alt, size: 16, color: palette.text3),
                const SizedBox(width: 6),
                Flexible(child: Text('任务「${task.title}」', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 13.5))),
                const SizedBox(width: 6),
                Text('${item.by.isEmpty ? '执行者' : item.by} 交回了', style: TextStyle(color: palette.text2, fontSize: 13)),
                const Spacer(),
                if (_stamp(item.at) case final time?) _Time(time),
              ]),
              const SizedBox(height: 6),
              ConstrainedBox(constraints: const BoxConstraints(maxHeight: 180), child: ClipRect(child: Answer(text: item.text, gap: 0))),
              const SizedBox(height: 6),
              Text('打开任务看全部', style: TextStyle(color: palette.accent, fontWeight: FontWeight.w600, fontSize: 13.5)),
            ]),
          ),
        ),
      ),
    );
  }
}

/// The files of the turn a line of 领航's is about, from that conversation's project: what the user attached there (its uploads) and
/// what its AI sent (CF_SEND). Each opens as a preview to save it from, as a sent file does in the conversation.
class _TurnFiles extends StatelessWidget {
  const _TurnFiles({required this.item, required this.client});
  final LeadItem item;
  final BackendClient client;
  @override
  Widget build(BuildContext context) => Wrap(spacing: 6, runSpacing: 6, children: [
        for (final path in item.files)
          FileChip(name: path.startsWith('.coderfleet-uploads/') ? uploadName(path) : path.split('/').last, detail: path.startsWith('.coderfleet-uploads/') ? '附件' : path,
              height: 44, maxWidth: 300,
              onTap: () => path.startsWith('.coderfleet-uploads/')
                  ? openUpload(context, client, item.projectId, path)
                  : openFile(context, name: path.split('/').last, load: () => client.sentFilePreview(item.turnId, path), read: () => client.sentFile(item.turnId, path))),
      ]);
}
