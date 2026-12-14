// 领航: one thread between the user and every conversation it follows (the
// desktop's lead.js). Above it, the followed conversations by project; in it,
// what the user said and 领航's words; what is over as flat rows: a card the user
// settled (the conversation, what was asked, who settled it and with what), what
// 领航 settled or saw (a line each, a run of them folded into a sentence; what can
// still be taken back stands whole), with the files the AI sent back as small chips
// under the row. A conversation it opened is a block of its
// own. 领航's own words say whom they go to (领航 → 你, 领航 → 会话); a row names its
// conversation and says what was done in words. What waits is answered in 等你 N's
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
import 'lead_board.dart';
import 'sidebar.dart';
import 'file_view.dart';
import 'chat_screen.dart';
import 'streaming_answer.dart';
import 'theme.dart';
import 'glass.dart';
import 'turn_view.dart';
import '../clock.dart';

/// Answers a card's server checks by these exact words (node-app/src/lead.ts).
const leadAllow = '批准', leadDeny = '拒绝', leadAccept = '收下并合并', leadRetry = '让它重试', leadMine = '我去看';

/// The box's hint while it talks to 领航; short enough for one line on a 320-point phone (the desktop's lead.js says the same).
@visibleForTesting
const leadPlaceholder = '交代事情，或回它的问题';

/// How one might open with 领航, shown only on its empty page; a tap puts the words in the box to finish and send (the desktop's lead.js has the same two).
@visibleForTesting
const leadExamples = ['帮我排一下今天先处理哪几件事', '把这个问题派给对应项目：'];
// Each project keeps one colour on this page, so a line is placed at a glance.
const _colours = [Color(0xFF3B82F6), Color(0xFFA855F7), Color(0xFF14B8A6), Color(0xFFF97316), Color(0xFFEC4899), Color(0xFF84CC16), Color(0xFFEAB308), Color(0xFF64748B)];

String _clip(String text, int size) => text.length > size ? '${text.substring(0, size)}…' : text;

const _lead = '领航', _you = '你';
const _leads = {'approval': '要做一个操作，等批准：', 'question': '问你：', 'finished': '停下来等你：'};
const _kinds = {'approval': '要你批准', 'question': '要你回答', 'finished': '要你定', 'job': '要你定合并', 'failed': '这一轮失败了', 'recheck': '要你看一眼', 'project': '确认建项目', 'schedule': '定时', 'grant': '要不要授权', 'tool': '要调用外部工具'};
final _jobSaid = RegExp(r'」(做完了（[^（）]*），可以合并吗？|做完了，没有改动，收下只会关掉分支，可以吗？|停下了，等你定怎么往下走|做完了，等收下)$');
/// Written before the answer was kept apart from the question: `why` held what waits, `asked` the conversation's words.
bool _old(LeadItem item) => item.kind == 'finished' && item.quote == null;
String _askedOf(LeadItem item) => _old(item) ? item.why : item.asked;
/// A card answered in the thread itself with its own buttons (要不要授权, 批准调用 an outside tool): only the user settles it, so
/// 等你 has a line that goes there and nothing that answers it.
bool _ownButtons(LeadItem item) => item.kind == 'grant' || item.kind == 'tool';
/// A card along a playbook: which and the step its 按建议办 sends (null when it is along none).
Widget? _playNote(LeadItem item, Palette palette) => switch (item.play) {
      final play? => Padding(padding: const EdgeInsets.only(top: 4), child: Text('按打法〔${play.name} v${play.version}〕第 ${play.step} 步', key: ValueKey('play:${item.id}'),
          style: TextStyle(color: palette.text3, fontSize: 12.5))),
      null => null,
    };

String _plain(String text) => text.replaceAllMapped(RegExp(r'\[([^\]]+)\]\([^)]+\)'), (m) => m[1]!).replaceAll('**', '').replaceAll('`', '').replaceAll(RegExp(r'\s+'), ' ').trim();
/// What a card says in one line. A job's card names the job by the words it was given, or its task (lead.ts: '「' + job.title + '」做完了…';
/// older backends also wrote '任务「' + title + '」做完了…');
/// the line already names the conversation, so it says only what happened (the card whole keeps them).
String _saidOf(LeadItem item) {
  if (item.title.isNotEmpty) return _plain(item.title);
  var words = _askedOf(item);
  final job = item.kind == 'job' && (words.startsWith('「') || words.startsWith('任务「')) ? _jobSaid.firstMatch(words) : null;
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

/// What folds, as on the desktop (lead.js `foldable`): a line 领航 settled that cannot be taken back and was not (never a conversation it
/// opened: that is a block of its own), and a card dealt with in the conversation itself, with or without files (the user saw them there).
bool _settled(LeadItem item) => item.type == 'seen' || (item.type == 'did' && item.action != 'start' && item.undo.isEmpty && !item.undone && !item.amend);
bool _elsewhere(LeadItem item) => item.type == 'ask' && item.resolved?.by == 'elsewhere';

// The files of the turn a line is about are of two kinds: what its AI sent back (the thing to look at) and what the user attached
// there themselves (in the project's `.coderfleet-uploads`), which is not something handed over.
bool _attachedThere(String path) => path.startsWith('.coderfleet-uploads/') || path.contains('/.coderfleet-uploads/');
List<String> _sentFiles(LeadItem item) => [...item.files.where((path) => !_attachedThere(path))];
List<String> _ownFiles(LeadItem item) => [...item.files.where(_attachedThere)];

const _seenSaid = '做完了，我看过，没有留事情给你';
/// 改口, said on the line it took back: what the user said there instead.
String _amendedSaid(LeadItem item) => item.amended.isEmpty ? '' : '（你改口了：${_clip(item.amended, 40)}）';
/// Whether a ticked card's tick goes with this answer, as the backend takes it (the card's `tick.answer`; '' any answer of the user's but 我去看).
bool leadTickGoes(LeadItem item, String? answer) => item.tick != null && answer != leadMine && (item.tick!.answer.isEmpty || answer == item.tick!.answer);
/// What 领航 did, in its words (as the desktop's DID): the row names the conversation.
String _didSaid(LeadItem item) => switch (item.action) {
      'approve' => '要做的操作我批了：${_clip(item.asked, 80)}',
      'answer' => '问的我答了：${_clip(item.said, 80)}',
      'reply' => '我回它：${_clip(item.said, 80)}${_amendedSaid(item)}',
      // An offer it did not take up: nothing was sent, so the conversation ran no further turn.
      'skip' => '它提议${_clip(item.asked, 60)}，我没接，也没让它多跑一轮${_amendedSaid(item)}',
      'accept' => '我收下了，让它合并',
      'stop' => '我让它停下了',
      'send' => '我替你转了：${_clip(item.said, 80)}${item.attachments.isEmpty ? '' : '（带了 ${item.attachments.length} 个附件）'}',
      _ => item.action,
    };

/// What a run of settled lines came to, in a few words: the desktop's `tally` (ui/js/lead.js), the same counts in the same words.
String leadTally(Iterable<LeadItem> list) {
  int count(bool Function(LeadItem item) test) => list.where(test).length;
  final approved = count((item) => item.type == 'did' && item.action == 'approve');
  final answered = count((item) => item.type == 'did' && const {'answer', 'reply', 'send'}.contains(item.action));
  final closed = count((item) => item.type == 'seen' || (item.type == 'did' && item.action == 'accept'));
  final stopped = count((item) => item.type == 'did' && item.action == 'stop');
  final skipped = count((item) => item.type == 'did' && item.action == 'skip');
  final elsewhere = count((item) => item.type == 'ask' && item.resolved?.by == 'elsewhere');
  return [
    if (approved > 0) '批了 $approved 个操作', if (answered > 0) '答了 $answered 个提问', if (skipped > 0) '没接 $skipped 个提议', if (closed > 0) '确认 $closed 件做完',
    if (stopped > 0) '叫停 $stopped 次', if (elsewhere > 0) '$elsewhere 条提醒已在各自对话里处理',
  ].join('，');
}

/// Today's ledger, as the desktop's `ledger`: what 领航 settled itself today (not a conversation it opened, not what was taken back),
/// what it handed to the user today (not a card answered in the conversation itself), and how many cards wait now.
({List<LeadItem> done, List<LeadItem> asked, int waiting}) leadLedger(LeadView view, {DateTime? now}) {
  final day = wallTime(now ?? currentTime());
  bool today(LeadItem item) { final at = item.at == null ? null : wallTime(item.at!); return at != null && at.year == day.year && at.month == day.month && at.day == day.day; }
  final items = view.items.where(today);
  return (
    done: [...items.where((item) => item.type == 'seen' || (item.type == 'did' && item.action != 'start' && !item.undone))],
    asked: [...items.where((item) => item.type == 'ask' && item.resolved?.by != 'elsewhere')],
    waiting: view.items.where((item) => item.waiting).length,
  );
}

class LeadScreen extends StatefulWidget {
  const LeadScreen({super.key, required this.client, required this.feed, this.initialTask = '', this.initialPage=Destination.lead, this.initialChannel='', this.select, this.wait = const Duration(seconds: 25), this.attachmentSource = pickAttachments});
  final BackendClient client;
  final String initialTask;
  /// The conversation list: a conversation opened from here is looked up in it, and the chat page reads its projects.
  final ConversationFeed feed;
  final Destination initialPage;
  final String initialChannel;
  final ValueChanged<Destination>? select;
  final Duration wait;
  final AttachmentSource attachmentSource;
  @override
  State<LeadScreen> createState() => _LeadScreenState();
}

class _LeadScreenState extends State<LeadScreen> with WidgetsBindingObserver {
  late final LeadFeed lead = LeadFeed(widget.client, wait: widget.wait)..start();
  late String _channel = widget.initialChannel;
  late String _tab = widget.initialTask.isNotEmpty || widget.initialPage==Destination.tasks ? '任务'
      : widget.initialPage==Destination.channels ? '频道' : '对话';

  void _navigate(String tab, {String? channel}) {
    final changed = channel != null && channel != _channel;
    if (changed && (!attachments.isEmpty || sending || _replyTo.isNotEmpty || _amendTo.isNotEmpty)) {
      showMessage(context,'请先处理输入框里的附件或回复');
      return;
    }
    setState(() {
      _tab=tab;
      _target='';
      if (changed) {
        _drafts[_channel]=input.text;
        _channel=channel;
        lead.resetHistory(channel);
        _requestedHistory=false;
        input.text=_drafts[channel] ?? '';
      }
    });
  }

  void _select(Destination page) {
    switch (page) {
      case Destination.lead: _navigate('对话',channel:'');
      case Destination.tasks: _navigate('任务',channel:'');
      case Destination.channels: _navigate('频道');
      default: widget.select?.call(page);
    }
  }

  late String _target = widget.initialTask;
  var _panel = GlobalKey<LeadBoardPanelState>();

  void _showTask(String id) {
    final task = lead.view?.board?.tasks.where((t) => t.id == id).firstOrNull;
    if (task == null) {
      showMessage(context, '这件任务已不存在或暂时无法查看');
      return;
    }
    if (_channel.isNotEmpty && task.channel != _channel &&
        (!attachments.isEmpty || sending || _replyTo.isNotEmpty || _amendTo.isNotEmpty)) {
      showMessage(context, '请先处理输入框里的附件或回复');
      return;
    }
    setState(() {
      _tab = '任务';
      _target = id;
      _panel = GlobalKey<LeadBoardPanelState>();
      if (_channel.isNotEmpty && task.channel != _channel) {
        _drafts[_channel] = input.text;
        _channel = '';
        lead.resetHistory(_channel);
        _requestedHistory = false;
        input.text = _drafts[_channel] ?? '';
      }
    });
  }

  final _drafts = <String, String>{};
  final input = TextEditingController();
  int _inputRevision = 0;
  final scroller = ScrollController();
  /// 领航's uploads: it belongs to no project, so its files live with it on the backend.
  late final images = UploadCache(widget.client, null);
  late final attachments = Attachments(upload: (name, data, size) => widget.client.upload(null, name, data, size), cache: images)
    ..addListener(() => setState(() {}));
  final inputFocus = FocusNode();
  bool sending = false, _chatOpen = false;
  /// The words of each run seen being written, as a conversation's answers are written (StreamingAnswer, one per turn): a key per run,
  /// held by its draft and then by the reply kept for it, so the words go on being written out where they were instead of starting
  /// over or showing the rest at once, also while the next run starts writing.
  final Map<String, GlobalKey> _words = {};
  /// In this build: the key the draft holds (null when none), and the key each reply kept for such a run holds, by the reply's id.
  GlobalKey? _draftWords;
  Map<String, GlobalKey> _replyWords = const {};
  /// The card the box answers ('' when it talks to 领航), while that card still waits and takes words.
  String _replyTo = '';
  /// 等你 N's sheet: the card unfolded in it, and where that one stood (the next one unfolds there once it is answered).
  String _panelItem = '';
  int _panelIndex = 0;
  /// Each card's row in the thread, to scroll to it; and the one marked for a moment after a jump.
  final _askKeys = <String, GlobalKey>{};
  /// A conversation it opened keeps its block (opened, an undo going on) as it moves from a row of its own to under its reply.
  final _startKeys = <String, GlobalKey>{};
  String _flash = '';
  Timer? _flashTimer;
  /// The project the 等你 / 在跑 sheet is narrowed to ('' for all); the thread itself is never narrowed.
  String only = '';
  /// 停下 asked for these turns of followed conversations, until the backend says so itself.
  final _stopping = <String>{};
  /// 停止 asked for this run of 领航's own, until the view has moved on from it.
  String? _stoppingRun;
  /// Runs for events the user asked to stop on their rows, until they are over.
  final _stoppingGoing = <String>{};
  /// What the user is part way through on a card stays across redraws and the sheet closing: picks on its questions.
  final _picks = <String, Map<String, Set<String>>>{};
  /// Runs of settled lines unfolded, by their first line.
  final _groups = <String>{};
  /// Cards whose tick is on ([leadTick]): it stays across redraws and the sheet closing, and goes only with the answer it belongs to.
  final _ruleTicks = <String>{};
  /// The line of 领航's the box takes back (改口), '' when none: until sent or let go the box holds what the user meant instead.
  String _amendTo = '';
  /// 记住？ rows part way through (rewritten, scoped, being sent), by id: they stay across redraws, and the thread and 等你 / 在跑's
  /// sheet show the same one.
  final _rememberDrafts = <String, _RememberDraft>{};
  /// ⋯'s sheet: its tab (`grants` 授权 / `memory` 它记得的 / `playbooks` 打法 / `tools` 工具); in 它记得的, the search, the project picked (`*` all of them) and the
  /// memories being edited, by id (they stay across redraws).
  String _rulesTab = 'grants';
  final _memorySearch = TextEditingController();
  String _memoryProject = '*';
  final _memoryEdits = <String, _MemoryDraft>{};
  /// The 授权 grid: the cell whose controls are open (`project|type`, '' none), and the days typed for each cell (they stay across redraws).
  String _grantOpen = '';
  final _grantDays = <String, TextEditingController>{};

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
    _memorySearch.dispose();
    for (final draft in _rememberDrafts.values) {
      draft.dispose();
    }
    for (final draft in _memoryEdits.values) {
      draft.dispose();
    }
    for (final days in _grantDays.values) {
      days.dispose();
    }
    inputFocus.dispose();
    attachments.dispose();
    scroller.dispose();
    super.dispose();
  }

  // A project card names one not made yet (or never made): no chip for it.
  List<String> _projects(LeadView view) => {...view.watching.map((item) => item.projectId), ...view.items.where((item) => item.kind != 'project' && item.kind != 'schedule').map((item) => item.projectId)}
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
    final task = view?.board?.tasks.where((t)=>t.workers.any((w)=>w.id==id && !w.previous) && t.active).firstOrNull;
    final worker = task?.workers.where((w)=>w.id==id).firstOrNull;
    if (conversation == null && worker != null && worker.project.isNotEmpty && worker.state!='missing') {
      conversation=Conversation(id:id,projectId:worker.project,name:worker.name,status:worker.state,
        attention:false,updatedAt:task!.updated ?? DateTime.now(),turns:0,account:worker.account);
    }
    if (conversation == null) {
      showMessage(context, '这个对话已经不在了');
      return;
    }
    lead.stop();
    _chatOpen = true;
    Navigator.of(context)
        .push<String>(MaterialPageRoute(builder: (route) => ChatScreen(
          client: widget.client, feed: widget.feed, conversation: conversation, projectId: conversation!.projectId,
          linkedTask:task, onTask: (id) => Navigator.of(route).pop(id),
        )))
        .then((target) async {
          _chatOpen = false;
          if (!mounted) return;
          if (target != null) {
            try {
              final latest = await widget.client.leadChanges('', wait: Duration.zero);
              if (!mounted) return;
              if (latest != null) lead.applyBoard(latest.view);
              _showTask(target);
            } on BackendError catch (error) {
              if (mounted) showMessage(context, error.message);
            }
          }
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

  /// Says what the box holds to 领航, with its attachments; the box is emptied once sent.
  Future<void> say() async {
    final words = input.text.trim(), files = attachments.paths;
    if ((words.isEmpty && files.isEmpty) || sending || attachments.uploading) return;
    setState(() => sending = true);
    final channel = _channel, revision = _inputRevision;
    final submitted = attachments.items.toList();
    final sent = await act(() async {
      final item = await widget.client.leadSay(words, attachments: files, channel: channel);
      if (mounted && item != null) lead.received(item);
    });
    if (!mounted) return;
    setState(() => sending = false);
    if (!sent || channel != _channel) return;
    if (revision == _inputRevision && input.text.trim() == words) input.clear();
    for (final file in submitted) { attachments.remove(file); }
    if (scroller.hasClients) scroller.jumpTo(0);
  }

  /// The card the box answers, while it still waits and takes words; once it does not, the box is 领航's again.
  LeadItem? _replyTarget(LeadView? view) {
    if (_replyTo.isEmpty) return null;
    // A card waved off with 我知道了 no longer counts as waiting, but is still answered.
    final item = view?.items.where((entry) => entry.id == _replyTo && entry.open && entry.free).firstOrNull;
    if (item == null && view != null) _replyTo = '';
    return item;
  }

  /// Scrolls the thread to a card and marks it for a moment.
  /// The list builds only the rows near what is in sight, so it is walked a screen at a time until the card's row exists.
  Future<void> _jumpToAsk(String id) async {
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

  /// The reply of 领航's the box takes back, while 改口 still applies to it.
  LeadItem? _amendTarget(LeadView? view) {
    if (_amendTo.isEmpty) return null;
    final item = view?.items.where((entry) => entry.id == _amendTo && entry.amend).firstOrNull;
    if (item == null && view != null) {
      // Gone on there, or taken back elsewhere: the box is 领航's again and says so; what was typed stays in it.
      _amendTo = '';
      WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) showMessage(context, '这个对话已经往下走了，直接到对话里说'); });
    }
    return item;
  }

  /// 改口 on a line: an offer 领航 left alone is taken up at once; a reply of its own waits for the user's words in the box.
  Future<void> _amend(LeadItem item) async {
    if (item.action == 'skip') { await act(() => widget.client.leadAmend(item.id, '')); return; }
    setState(() { _tab = '对话'; _amendTo = item.id; _replyTo = ''; });
    inputFocus.requestFocus();
  }

  /// Sends what the box holds as what the user meant instead of 领航's reply.
  Future<void> amendSend(LeadItem target) async {
    final words = input.text.trim();
    if (words.isEmpty || sending) return;
    setState(() => sending = true);
    final sent = await act(() => widget.client.leadAmend(target.id, words));
    if (!mounted) return;
    setState(() {
      sending = false;
      if (sent && _amendTo == target.id) _amendTo = '';
    });
    if (!sent) return;
    input.clear();
    if (scroller.hasClients) scroller.jumpTo(0);
  }

  /// Sends what the box holds to the card it answers, as written; one answer per card, the next words are 领航's again.
  Future<void> reply(LeadItem target) async {
    final words = input.text.trim(), files = attachments.paths;
    if (words.isEmpty || sending || attachments.uploading) return;
    setState(() => sending = true);
    final rule = _ruleTicks.contains(target.id) && leadTickGoes(target, words);
    final sent = await act(() => widget.client.leadAnswer(target.id, answer: words, attachments: files, rule: rule));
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

  /// 停止 on the row of a run going on for an event: that run alone (its conversation is handed to the user).
  Future<void> stopGoing(String run) async {
    if (_stoppingGoing.contains(run)) return;
    setState(() => _stoppingGoing.add(run));
    final asked = await act(() => widget.client.leadStop(run));
    if (!asked && mounted) setState(() => _stoppingGoing.remove(run));
  }

  /// A project whose merge limits the user raised on a job's card: the two numbers, and 改回默认.
  Widget _limitRow(BuildContext context, LeadView view, ({String projectId, int files, int lines}) item) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Expanded(child: Text('· 项目 ${item.projectId} 的合并门槛：${item.files} 个文件、${item.lines} 行（默认 ${view.mergeLimits.files} 个、${view.mergeLimits.lines} 行）', style: TextStyle(color: palette.text, height: 1.5))),
      TextButton(key: ValueKey('limit:${item.projectId}'), style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8)),
          onPressed: () => act(() => widget.client.leadResetLimits(item.projectId)), child: const Text('改回默认')),
    ]));
  }

  /// A project as 领航's pages name it: its name from the project list, '' as 所有项目.
  String _projectName(String id) {
    if (id.isEmpty) return '所有项目';
    final name = widget.feed.project(id)?.name ?? '';
    return name.isEmpty ? id : name;
  }

  /// The scopes a judgment can be given: every project, then the projects there are (the project list), and the one it holds for now
  /// even when the list does not have it (yet, or any more): the backend says so if it is gone.
  List<String> _scopes(String current) => ['', for (final project in widget.feed.projects) if (project.id.isNotEmpty) project.id, if (current.isNotEmpty && widget.feed.project(current) == null) current];

  _RememberDraft _rememberDraft(LeadItem item) => _rememberDrafts.putIfAbsent(item.id, () => _RememberDraft(item));

  /// 记住 / 不用 on a 记住？ row; 记住 takes the words as rewritten (改一下) and the scope picked. What was typed stays when it is refused.
  Future<void> _settleRemember(LeadItem item, String action) async {
    final draft = _rememberDraft(item);
    if (draft.busy) return;
    draft.change(() => draft.busy = true);
    // A 存成打法？ row is kept as offered: its words and scope are the draft's.
    final save = action == 'save' && item.kind != 'playbook';
    final done = await act(() => widget.client.leadRemember(item.id, action,
        text: save && draft.editing ? draft.text.text.trim() : null, why: save && draft.editing ? draft.why.text.trim() : null, project: save ? draft.project : null));
    // Settled, it leaves with the next view; until then it is not sent twice.
    if (!done) draft.change(() => draft.busy = false);
  }

  /// A 记住？ row: open, with its words, why, scope and 记住 / 改一下 / 不用; settled, one line (记住了：… / 没记：…).
  Widget _rememberRow(LeadItem item, {required Key key}) {
    if (item.kind == 'playbook') {
      final name = item.playbook?.name ?? item.text;
      if (!item.remembering) return _RememberedLine(key: key, item: item, text: name, playbook: true);
      final draft = _rememberDraft(item);
      final replaced = lead.view?.playbooks.where((entry) => entry.id == item.playbook?.replaces).firstOrNull;
      return ListenableBuilder(key: key, listenable: draft, builder: (context, _) => _PlaybookRememberRow(
            item: item, busy: draft.busy, scope: _projectName(item.playbook?.project ?? item.project),
            next: item.playbook?.replaces.isNotEmpty == true ? (replaced == null ? 0 : replaced.version + 1) : null,
            onSave: () => _settleRemember(item, 'save'), onSkip: () => _settleRemember(item, 'skip')));
    }
    if (!item.remembering) {
      final memory = lead.view?.memories.where((entry) => entry.id == item.memory).firstOrNull;
      return _RememberedLine(key: key, item: item, text: memory?.text ?? item.text, scope: item.done == 'saved' ? _projectName(memory?.project ?? item.project) : '');
    }
    final draft = _rememberDraft(item);
    return ListenableBuilder(key: key, listenable: draft, builder: (context, _) => _RememberRow(
          item: item, draft: draft, scopes: _scopes(item.project), name: _projectName,
          onSave: () => _settleRemember(item, 'save'), onSkip: () => _settleRemember(item, 'skip')));
  }

  /// What a line went by, as chips ([compact]: the first and +N, where room is short); a judgment or fact opens it in 它记得的, a rule in 授权,
  /// a grant in 授权 with its cell marked (the cell that goes by that grant now; none marked when no cell does any more).
  Widget? _basis(LeadItem item, {bool compact = false}) => item.basis.isEmpty ? null : _BasisChips(key: ValueKey('basis:${item.id}'), list: item.basis, compact: compact,
      onTap: (basis) {
        if (lead.view case final view?) {
          final cell = basis.grant ? [for (final row in view.grantCells) for (final cell in row.cells) if (cell.grant == basis.ref) _cellKey(row.project, cell.type)].firstOrNull ?? '' : '';
          if (basis.playbook) {
            _rules(view, tab: 'playbooks', playbook: basis.ref);
          } else {
            _rules(view, tab: basis.remembered ? 'memory' : 'grants', focus: basis.remembered ? basis.ref : '', cell: cell);
          }
        }
      });

  /// A cell of the 授权 grid by its row and kind.
  static String _cellKey(String project, String type) => '$project|$type';

  /// 授权 / 收回 / 跟所有项目 on a cell; the days typed go with 授权 (none: no end). Done, its controls close and the days are let go.
  Future<void> _setGrant(String project, String type, String action, BuildContext sheet, StateSetter redraw) async {
    final key = _cellKey(project, type);
    int? days;
    if (action == 'grant') {
      final typed = _grantDays[key]?.text.trim() ?? '';
      if (typed.isNotEmpty) {
        days = int.tryParse(typed);
        if (days == null || days < 1 || days > 365) {
          showMessage(context, '天数要是 1 到 365 的整数，不限期就空着');
          return;
        }
      }
    }
    final done = await act(() => widget.client.leadSetGrant(action: action, project: project, type: type, days: days));
    if (!done || !mounted) return;
    if (_grantOpen == key) _grantOpen = '';
    final typed = _grantDays.remove(key);
    if (sheet.mounted) redraw(() {});
    // Let go once the field that showed it is gone.
    WidgetsBinding.instance.addPostFrameCallback((_) => typed?.dispose());
  }

  /// The 授权 grid, on top of 授权: a part per project (所有项目 first), a row per kind of thing, each saying whether it does it itself
  /// or asks, and its numbers; a tap opens 授权 (with days) / 收回 / 跟所有项目 under the row. [cell]: the one a basis chip opened (marked).
  List<Widget> _grantGrid(BuildContext sheet, LeadView view, StateSetter redraw, {required String cell, required GlobalKey focused}) {
    if (view.grantCells.isEmpty) return const [];
    final palette = sheet.palette;
    return [
      Text('直接办：它自己办，办完留一行，你可以改口。先问你：先出卡片等你定。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
      for (final row in view.grantCells) ...[
        Padding(padding: const EdgeInsets.only(top: 10, bottom: 2), child: Text(_projectName(row.project), style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600, fontSize: 13.5))),
        for (final item in row.cells)
          _GrantRow(
            key: _cellKey(row.project, item.type) == cell ? focused : ValueKey('grant:${_cellKey(row.project, item.type)}'),
            cellKey: _cellKey(row.project, item.type), project: row.project, cell: item, label: view.grantTypes[item.type] ?? item.type,
            focus: _cellKey(row.project, item.type) == cell, open: _grantOpen == _cellKey(row.project, item.type),
            days: _grantOpen == _cellKey(row.project, item.type) ? _grantDays.putIfAbsent(_cellKey(row.project, item.type), TextEditingController.new) : null,
            onTap: () => redraw(() => _grantOpen = _grantOpen == _cellKey(row.project, item.type) ? '' : _cellKey(row.project, item.type)),
            onGrant: () => _setGrant(row.project, item.type, 'grant', sheet, redraw),
            onRevoke: () => _setGrant(row.project, item.type, 'revoke', sheet, redraw),
            onReset: () => _setGrant(row.project, item.type, 'reset', sheet, redraw)),
      ],
      const SizedBox(height: 14),
    ];
  }

  /// ⋯: which model 领航 judges with, then its rules in two tabs: 授权 (what it may do) and 它记得的 (what it remembers, never a permission).
  /// [focus]: a memory to show (a basis chip tapped): the search and the project picked are cleared so it is in the list.
  /// [cell]: a cell of the 授权 grid to show (a grant basis chip tapped), marked and scrolled to.
  /// [playbook]: a playbook to show in 打法 (a playbook basis chip tapped), marked and scrolled to.
  void _rules(LeadView shown, {String? tab, String focus = '', String cell = '', String playbook = ''}) {
    if (tab != null) _rulesTab = tab;
    if (focus.isNotEmpty) {
      _memorySearch.clear();
      _memoryProject = '*';
    }
    final focused = GlobalKey();
    var placed = focus.isEmpty && cell.isEmpty && playbook.isEmpty;
    showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (sheet) => ListenableBuilder(listenable: Listenable.merge([lead, _memorySearch]), builder: (sheet, _) => StatefulBuilder(builder: (sheet, redraw) {
          // (It follows the thread: a limit put back or a memory deleted leaves the list at once.)
          final palette = sheet.palette, view = lead.view ?? shown;
          if (!placed) {
            placed = true;
            WidgetsBinding.instance.addPostFrameCallback((_) {
              if (focused.currentContext case final row? when row.mounted) Scrollable.ensureVisible(row, alignment: 0.3);
            });
          }
          // One height whichever tab is open (授权 long, 它记得的 maybe empty), as on the desktop.
          return SafeArea(child: SizedBox(
            key: const ValueKey('rulesSheet'), height: MediaQuery.of(sheet).size.height * 0.7,
            child: ListView(padding: EdgeInsets.fromLTRB(20, 0, 20, 16 + MediaQuery.viewInsetsOf(sheet).bottom), children: [
              ..._models(sheet, view),
              Text('领航的规矩', style: Theme.of(sheet).textTheme.titleMedium),
              const SizedBox(height: 6),
              // One row of tabs with how many each holds, as on the desktop (授权 counts its rules).
              _RulesTabs(selected: _rulesTab, onSelected: (key) => redraw(() => _rulesTab = key), tabs: [
                ('grants', '授权', view.rules.length), ('memory', '它记得的', view.memories.length), ('playbooks', '打法', view.playbooks.length), ('tools', '工具', view.tools.length),
              ]),
              const SizedBox(height: 10),
              if (_rulesTab == 'grants') ...[
                ..._grantGrid(sheet, view, redraw, cell: cell, focused: focused),
                Text('授权规则用「记成规矩：规则原文」添加。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
                const SizedBox(height: 8),
                for (final rule in view.rules)
                  Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text.rich(TextSpan(children: [
                    TextSpan(text: '· ${rule.text}', style: TextStyle(color: palette.text, height: 1.5)),
                    if (rule.fixed) TextSpan(text: '  固定，改不了', style: TextStyle(color: palette.text3, fontSize: 12)),
                  ]))),
                for (final item in view.limits) _limitRow(sheet, view, item),
              ] else if (_rulesTab == 'playbooks')
                ..._playbooks(sheet, view, focus: playbook, focused: focused)
              else if (_rulesTab == 'tools')
                ..._toolServers(sheet, view)
              else
                ..._memories(sheet, view, redraw, focus: focus, focused: focused),
            ]),
          ));
        })));
  }

  /// 它记得的: a search and a project filter over what 领航 remembers, each with its kind, project, words, why, how often it was used, a
  /// fact's check date (可能过时 when old), and 改 / 删. Empty, one sentence.
  List<Widget> _memories(BuildContext sheet, LeadView view, StateSetter redraw, {required String focus, required GlobalKey focused}) {
    final palette = sheet.palette;
    Widget faint(String text) => Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text(text, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)));
    if (view.memories.isEmpty) return [faint('还没有记得的。它只记你点了「记住」的做法和它自己查到的事实，只用来给建议，从不当作授权。')];
    final projects = {for (final memory in view.memories) if (memory.project.isNotEmpty) memory.project}.toList()..sort();
    if (_memoryProject != '*' && _memoryProject.isNotEmpty && !projects.contains(_memoryProject)) _memoryProject = '*';
    // The 拼音 still being composed is left out: the list follows the picked 汉字, not the letters on the way to them.
    final typed = _memorySearch.value;
    final words = (typed.composing.isValid && !typed.composing.isCollapsed ? typed.text.replaceRange(typed.composing.start, typed.composing.end, '') : typed.text).trim().toLowerCase();
    final list = [
      for (final memory in view.memories)
        if ((_memoryProject == '*' || memory.project == _memoryProject) &&
            (words.isEmpty || '${memory.text}\n${memory.why}\n${_projectName(memory.project)}'.toLowerCase().contains(words))) memory,
    ];
    return [
      faint('只用来给建议，不给权限。'),
      // The search, and beside it one 范围 button: 全部 (every memory), 所有项目 (the ones that hold everywhere), then each project.
      Row(children: [
        // As tall as the 范围 button beside it.
        Expanded(child: SizedBox(height: 36, child: TextField(key: const ValueKey('memorySearch'), controller: _memorySearch, style: const TextStyle(fontSize: 14), decoration: InputDecoration(
            isDense: true, hintText: '搜记得的', contentPadding: const EdgeInsets.symmetric(vertical: 8),
            prefixIcon: Icon(Icons.search, size: 18, color: palette.text3), prefixIconConstraints: const BoxConstraints(minWidth: 34, minHeight: 36),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: palette.line)),
            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: BorderSide(color: palette.line)))))),
        const SizedBox(width: 8),
        _ScopePicker(id: 'memoryProject', scopes: ['*', '', ...projects], current: _memoryProject, maxWidth: 140, height: 36,
            name: (key) => key == '*' ? '全部' : _projectName(key), onChanged: (key) => redraw(() => _memoryProject = key)),
      ]),
      const SizedBox(height: 4),
      if (list.isEmpty) faint('没有对得上的。'),
      for (final memory in list)
        _MemoryRow(key: memory.id == focus ? focused : ValueKey('memory:${memory.id}'), memory: memory, focus: memory.id == focus, name: _projectName,
            draft: _memoryEdits[memory.id], scopes: _scopes(memory.project),
            onEdit: () => redraw(() => _memoryEdits[memory.id] ??= _MemoryDraft(memory)),
            onCancel: () => redraw(() => _memoryEdits.remove(memory.id)),
            onScope: (project) => redraw(() => _memoryEdits[memory.id]?.project = project),
            onSave: () async {
              final draft = _memoryEdits[memory.id];
              if (draft == null) return;
              final done = await act(() => widget.client.leadChangeMemory(memory.id, 'edit', text: draft.text.text.trim(), why: draft.why.text.trim(), project: draft.project));
              if (done && sheet.mounted) redraw(() => _memoryEdits.remove(memory.id));
            },
            onDelete: () => act(() => widget.client.leadChangeMemory(memory.id, 'delete'))),
    ];
  }

  /// 打法: each playbook the user kept, with its steps, how much it is used, its 上限, its versions (回到这版) and 删除. Empty, one sentence.
  List<Widget> _playbooks(BuildContext sheet, LeadView view, {required String focus, required GlobalKey focused}) {
    final palette = sheet.palette;
    if (view.playbooks.isEmpty) {
      return [Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text('还没有打法。跟领航说「把…存成打法」，以后它就照着那几步派活。',
          style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)))];
    }
    return [
      for (final item in view.playbooks)
        _PlaybookRow(key: item.id == focus ? focused : ValueKey('playbook:${item.id}'), playbook: item, focus: item.id == focus, scope: _projectName(item.project),
            onLimit: (maxOpen) => act(() => widget.client.leadPlaybook(action: 'limit', id: item.id, maxOpen: maxOpen)),
            onRollback: (version) => act(() => widget.client.leadPlaybook(action: 'rollback', id: item.id, version: version)),
            onDelete: () async {
              final sure = await showDialog<bool>(context: sheet, builder: (dialog) => AlertDialog(
                    content: Text('删除打法「${item.name}」？已经照它在做的对话会继续，只是不再往下派它的步骤。'),
                    actions: [
                      TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
                      TextButton(key: const ValueKey('playbookDeleteSure'), onPressed: () => Navigator.pop(dialog, true), child: Text('删除', style: TextStyle(color: palette.red))),
                    ]));
              if (sure == true) await act(() => widget.client.leadPlaybook(action: 'delete', id: item.id));
            }),
      const SizedBox(height: 8),
    ];
  }

  /// 工具: the outside tool servers 领航 may use, each with where it is, its header names, what went wrong, and a tier per tool; 停用 and
  /// 删除 (after a confirm). Connecting one and switching it on again are done in the desktop App. Empty, one sentence.
  List<Widget> _toolServers(BuildContext sheet, LeadView view) {
    final palette = sheet.palette;
    Widget faint(String text) => Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text(text, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)));
    if (view.tools.isEmpty) return [faint('还没接外部工具；在电脑上的 App 里接入。')];
    String tier(String key) => view.toolTiers[key] ?? key;
    return [
      faint('领航能用的外部工具，每个工具一个档：「${tier('off')}」不给它用，「${tier('read')}」它自己用、每次留一行，「${tier('ask')}」每次先问你。接入新的、重新启用在电脑上的 App 里。'),
      for (final server in view.tools)
        _ToolServerRow(key: ValueKey('toolServer:${server.id}'), server: server, tiers: view.toolTiers,
            onTier: (tool, tier) => act(() => widget.client.leadToolRevoke(action: 'tier', id: server.id, tool: tool, tier: tier)),
            onDisable: () => act(() => widget.client.leadToolRevoke(action: 'disable', id: server.id)),
            onRemove: () async {
              final sure = await showDialog<bool>(context: sheet, builder: (dialog) => AlertDialog(
                    title: Text('删除「${server.name}」？'),
                    content: const Text('删除后领航不能再用它的工具；以前的调用记录还在。'),
                    actions: [
                      TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
                      TextButton(key: const ValueKey('toolRemoveSure'), onPressed: () => Navigator.pop(dialog, true), child: Text('删除', style: TextStyle(color: palette.red))),
                    ]));
              if (sure == true) await act(() => widget.client.leadToolRevoke(action: 'remove', id: server.id));
            }),
      const SizedBox(height: 8),
    ];
  }

  /// Which model 领航 judges with, at the top of ⋯'s sheet; the models themselves are added and changed on the computer.
  List<Widget> _models(BuildContext sheet, LeadView view) {
    if (view.names.isEmpty) return const [];
    final palette = sheet.palette;
    final current = view.chosen.isEmpty ? view.names.first : view.chosen;
    return [
      Text('判断用的模型', style: Theme.of(sheet).textTheme.titleMedium),
      const SizedBox(height: 4),
      Text('模型在电脑上的 设置 → 通用 → 模型 里添加和修改。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
      const SizedBox(height: 4),
      for (final name in [...view.names, if (!view.names.contains(current)) current])
        InkWell(
          key: ValueKey('model:$name'), borderRadius: BorderRadius.circular(8),
          onTap: name == current || !view.names.contains(name) ? null : () => act(() => widget.client.leadModel(name)),
          child: Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Row(children: [
            Icon(name == current ? Icons.radio_button_checked : Icons.radio_button_unchecked, size: 20, color: name == current ? palette.accent : palette.text3),
            const SizedBox(width: 10),
            Expanded(child: Text(view.names.contains(name) ? name : '$name（已删除）', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 14.5))),
          ])),
        ),
      // 思考量: the levels the backend lists, as the desktop's model menu has them; a backend too old to have it lists none.
      if (view.thinkingLevels.isNotEmpty) ...[
        const SizedBox(height: 10),
        Text('思考量', style: Theme.of(sheet).textTheme.titleMedium),
        const SizedBox(height: 4),
        Text('越高想得越细，也越慢、越费。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
        const SizedBox(height: 8),
        Row(children: [
          for (final (index, (id: level, :label)) in view.thinkingLevels.indexed) ...[
            if (index > 0) const SizedBox(width: 6),
            Expanded(child: InkWell(
              key: ValueKey('thinking:$level'), borderRadius: BorderRadius.circular(10),
              onTap: level == view.thinking ? null : () => act(() => widget.client.leadThinking(level)),
              child: Container(
                alignment: Alignment.center, padding: const EdgeInsets.symmetric(vertical: 9),
                decoration: BoxDecoration(color: level == view.thinking ? palette.accent.withValues(alpha: 0.12) : palette.fill, borderRadius: BorderRadius.circular(10)),
                child: Text(label, style: TextStyle(color: level == view.thinking ? palette.accent : palette.text2, fontSize: 14, fontWeight: level == view.thinking ? FontWeight.w600 : FontWeight.w400)),
              ),
            )),
          ],
        ]),
      ],
      const SizedBox(height: 12),
    ];
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return ListenableBuilder(listenable: lead, builder: (context, _) {
      final view = lead.view;
      final board=view?.board;
      return Scaffold(
        drawer: board==null ? null : WorkspaceDrawer(feed:widget.feed,board:board,select:_select,
          active:_tab=='任务'?Destination.tasks:_tab=='频道'?Destination.channels:Destination.lead,
          openChannel:(id)=>_navigate('对话',channel:id)),
        appBar: AppBar(
          leading:board==null?null:const SidebarButton(),
          titleSpacing:0,
          flexibleSpace: iosGlass(context) ? glassBar : null,
          backgroundColor: iosGlass(context) ? Colors.transparent : null,
          title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children:[
              Text(board==null || _tab=='对话'?'领航':_tab),
              if(board!=null && _tab!='频道') Flexible(child:TextButton(
                key:const ValueKey('channelPicker'),onPressed:()=>_panel.currentState?.chooseChannel(),
                child:Row(mainAxisSize:MainAxisSize.min,children:[
                  Flexible(child:Text(board.channel(_channel)?.name ?? '全部',maxLines:1,overflow:TextOverflow.ellipsis,
                    style:TextStyle(fontSize:13,color:palette.text2))),
                  Icon(Icons.expand_more,size:16,color:palette.text2),
                ]),
              )),
            ]),
            if (view != null && !view.enabled)
              Text('已停', maxLines: 1, overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, color: palette.text3, fontWeight: FontWeight.w400)),
          ]),
          actions: [
            if (view != null) ...[
              if (board == null) ...[
                _waitButton(palette, view.waitingConversations.length),
                _runButton(palette, view.watching.where((item) => item.status == 'running').length),
              ] else if (_tab=='对话' && view.enabled)
                IconButton(tooltip:'处理记录',icon:const Icon(Icons.history_rounded),onPressed:_openLedger)
              else if (_tab=='任务')
                IconButton(tooltip:'定时任务',icon:const Icon(Icons.alarm),onPressed:()=>_select(Destination.schedules)),
              IconButton(key: const ValueKey('leadMore'), tooltip: '模型和规矩', onPressed: () => _rules(view), icon: Icon(Icons.more_horiz, color: palette.text2)),
              const SizedBox(width: 4),
            ],
          ],
        ),
        body: view?.board == null ? _body(palette, view) : LeadBoardPanel(
          key: _panel, feed: lead, channel: _channel, tab: _tab, initialTask: _target, open: openConversation, decide: _openPanel,
          onChannel:(id)=>_navigate(_tab,channel:id),
          openChannel:(id)=>_navigate('对话',channel:id),
          showTask:_showTask,
          chat: () => _body(palette, view),
        ),
      );
    });
  }

  /// 等你 N: how many conversations wait for the user; plain words, only the dot and the number amber. A tap opens the sheet at 等你
  /// (with nothing waiting too: it says so there, and shows what runs).
  Widget _waitButton(Palette palette, int count) => InkWell(
        key: const ValueKey('leadWait'), borderRadius: BorderRadius.circular(8), onTap: () => _openOverview(),
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8), child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (count > 0) ...[_Dot(colour: palette.amber), const SizedBox(width: 5)],
          Text.rich(TextSpan(children: [
            const TextSpan(text: '等你 '),
            TextSpan(text: '$count', style: TextStyle(color: count > 0 ? palette.amber : palette.text3, fontWeight: count > 0 ? FontWeight.w700 : FontWeight.w400)),
          ]), style: TextStyle(color: count > 0 ? palette.text : palette.text3, fontSize: 13.5, fontWeight: FontWeight.w600)),
        ])),
      );

  /// 在跑 M: followed conversations whose turn is going on (one waiting for the user is under 等你, not here); it opens the sheet at 在跑.
  Widget _runButton(Palette palette, int count) => InkWell(
        key: const ValueKey('leadRunning'), borderRadius: BorderRadius.circular(8), onTap: () => _openOverview(running: true),
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8), child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (count > 0) ...[SizedBox(width: 10, height: 10, child: CircularProgressIndicator(strokeWidth: 1.4, color: palette.accent)), const SizedBox(width: 5)],
          Text('在跑 $count', style: TextStyle(color: count > 0 ? palette.text2 : palette.text3, fontSize: 13.5, fontWeight: FontWeight.w500)),
        ])),
      );

  bool _requestedHistory = false;
  Widget _body(Palette palette, LeadView? view) {
    if (view == null) {
      if (lead.missing) return _centered(palette, '这个后端还没有领航', '把电脑上的 CoderFleet 升级到和 App 一样的版本就有了。');
      return Center(child: lead.error == null ? const CircularProgressIndicator.adaptive() : Text('${lead.error}。会自己再试。', style: TextStyle(color: palette.text3)));
    }
    // A tool audit with a progressId is already shown under its originating message.
    final shown = (view.board?.filter(lead.thread, _channel) ?? lead.thread)
        .where((item) => item.progressId.isEmpty).toList();
    if (shown.isEmpty && _channel.isNotEmpty && lead.earlier > 0 && !_requestedHistory && !lead.historyLoaded) {
      _requestedHistory = true;
      final channel = _channel;
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        if (!mounted || _channel != channel) return;
        try { await lead.loadEarlier(); } on BackendError catch (e) {
          if (mounted && _channel == channel) showMessage(context, e.message);
        }
      });
    }
    final liveHere = _channel.isEmpty || _channel == view.activeChannel;
    // What was part way through on a card no longer waiting goes with it (the controller itself is left to the sheet that may still show it).
    final waiting = {for (final item in view.items) if (item.open) item.id};
    _picks.removeWhere((id, _) => !waiting.contains(id));
    _ruleTicks.removeWhere((id) => !waiting.contains(id));
    final asks = {for (final item in view.items) if (item.type == 'ask') item.id};
    _askKeys.removeWhere((id, _) => !asks.contains(id));
    final starts = {for (final item in view.items) if (item.type == 'did' && item.action == 'start') item.id};
    _startKeys.removeWhere((id, _) => !starts.contains(id));
    // A 记住？ settled (here or elsewhere) and a memory deleted take what was part way through on them along (the controllers are left to a sheet that may still show them).
    final remembering = {for (final item in [...view.items, ...view.remembering]) if (item.remembering) item.id};
    _rememberDrafts.removeWhere((id, _) => !remembering.contains(id));
    final kept = {for (final memory in view.memories) memory.id};
    _memoryEdits.removeWhere((id, _) => !kept.contains(id));
    final turn = view.chatTurn;
    final requestId = turn?.id ?? (view.run?.startsWith('u:') == true ? view.run!.substring(2) : '');
    final stopping = turn?.phase == 'stopping' || (_stoppingRun != null && _stoppingRun == view.run);
    // The run on the user's words, as it writes. What goes on for events only is listed under the thread ([LeadView.going]).
    final active = liveHere && view.working != null && (view.run != null || view.going.isEmpty) && !shown.any((i) => i.id == requestId && i.queued);
    _stoppingGoing.removeWhere((run) => !view.going.any((entry) => entry.run == run));
    final reconnecting = lead.error != null && !lead.unauthorized;
    final thinking = active && !reconnecting && !stopping && view.draft.isEmpty && (turn?.phase == 'thinking' ||
        (turn == null && view.step.isEmpty && (requestId.isNotEmpty || view.working == '你的话')));
    final status = !active ? null : reconnecting ? '正在重连' : stopping ? '正在停止…' : thinking ? '思考中…'
        : turn?.phase == 'summarizing' && view.draft.isEmpty ? '已转发 · 正在整理本轮总结'
        : turn != null || view.draft.isNotEmpty || (view.progressVersion > 0 && view.step.isNotEmpty) ? null
        : view.step.isEmpty ? '领航正在处理…'
        : view.step.startsWith('在读对话「') ? '领航${view.step}…' : '领航正在使用工具…';
    // Newest at the bottom: the list runs upwards from its end.
    final rows = <Widget>[
      if (lead.earlier > 0) _earlierButton(palette),
      if (shown.isEmpty)
        if (_channel.isEmpty) _hello(palette, view)
        else _centered(palette, '# ${view.board?.channel(_channel)?.name ?? ''}',
            lead.earlier > 0 ? '最近没有频道动态，可以查看更早的记录。' : '这个频道还没有消息。可以交代一件事，或把已有对话关联到频道任务。'),
      // Waiting cards can also be opened from the task list.
      // A card still waiting is a line here where it came up (its card opens from that line, or from 等你), so the last line
      // about a conversation is how it stands now.
      // Its answer as it is being written ends the thread, with the conversations this run opened already under it (as they will be once it is kept).
      ..._thread(shown, draft: liveHere ? view.draft : '', liveRun: view.liveRun, requestId: requestId,
        status: status == null ? null : _Working(key: const ValueKey('working'), text: status, thinking: thinking)),
      for (final entry in view.going)
        if (_channel.isEmpty || entry.channel == _channel) _goingRow(entry),
    ].reversed.toList();
    final typing = MediaQuery.viewInsetsOf(context).bottom > 0;
    // The ledger gives its room to the thread and the box whenever the box is in use: the keyboard up, a card being
    // answered in it, or something typed or attached (on a small phone the box alone can take most of the page).
    final calm = !typing && _replyTo.isEmpty && _amendTo.isEmpty && input.text.trim().isEmpty && attachments.isEmpty;
    return LayoutBuilder(builder: (_, box) => Column(children: [
      if (lead.error != null && !(active && reconnecting))
        Container(width: double.infinity, color: palette.amber.withValues(alpha: 0.12), padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Text(reconnecting ? '正在重连' : lead.error!, style: TextStyle(color: palette.amber, fontSize: 13))),
      if (view.board==null && view.enabled && calm) _ledgerLine(palette, view),
      Expanded(child: Align(alignment: Alignment.topCenter, child: ListView(
        controller: scroller, reverse: true, shrinkWrap: true, keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 8), children: rows,
      ))),
      _composer(palette, view, room: box.maxHeight),
    ]));
  }

  /// 看更早的记录: the thread shows its latest lines; this brings in the page before the oldest one shown.
  Widget _earlierButton(Palette palette) => Center(key: const ValueKey('earlier'), child: TextButton(
        onPressed: lead.loadingEarlier ? null : () async {
          try { await lead.loadEarlier(); } on BackendError catch (error) { if (mounted) showMessage(context, error.message); }
        },
        child: Text(lead.loadingEarlier ? '正在读更早的…' : _channel.isNotEmpty && !lead.historyLoaded ? '查看频道历史' : '看更早的记录（还有 ${lead.earlier} 条）', style: TextStyle(color: palette.text2, fontSize: 13)),
      ));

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
          Text(view.enabled ? '可以直接问我，或把一件事交给我跟到交付。需要你决定时，我会在这里告诉你。'
              : '普通对话由你处理。开启自动推进后，我会按授权跟进你交给我的任务。',
              textAlign: TextAlign.center, style: TextStyle(color: palette.text2, height: 1.5)),
          const SizedBox(height: 16),
          Wrap(alignment: WrapAlignment.center, spacing: 8, runSpacing: 8, children: [
            for (final example in leadExamples)
              Material(color: palette.fill, borderRadius: BorderRadius.circular(16), child: InkWell(
                key: ValueKey('example:$example'), borderRadius: BorderRadius.circular(16), onTap: view.configured ? () => _useExample(example) : null,
                child: Padding(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                    child: Text(example, style: TextStyle(fontSize: 13.5, color: view.configured ? palette.text2 : palette.text3))),
              )),
          ]),
        ]),
      );

  /// An opening example from the empty page: into the box, after whatever is already there, for the user to finish and send
  /// (the desktop's lead.js useExample does the same).
  void _useExample(String example) {
    final kept = input.text.trimRight();
    final text = kept.isEmpty ? example : '$kept\n$example';
    input.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length));
    inputFocus.requestFocus();
  }

  /// On a card whole (a sheet): the files of the turn it is about, what its AI sent and, said to be theirs, what the user attached there; none without any.
  Widget? _turnFiles(LeadItem item) => item.files.isEmpty || item.projectId.isEmpty ? null : _TurnFiles(item: item, client: widget.client);
  /// Under a row of the thread: what the AI sent back, a small chip each; nothing of what the user attached there.
  Widget? _sentChips(LeadItem item) => _sentFiles(item).isEmpty || item.projectId.isEmpty ? null : _TurnFiles(item: item, client: widget.client, small: true);
  void _toggle(String key) => setState(() => _groups.contains(key) ? _groups.remove(key) : _groups.add(key));
  /// What 领航 settled or saw, as one row; opened (kept in [_groups] as `one:<id>`), what the user attached there, 查了什么 and the way to the conversation.
  Widget _quietLine(LeadItem item, Key key) => _QuietLine(key: key, item: item, colour: _colour(item.projectId), images: images, client: widget.client,
      words: item.type == 'seen' ? _seenSaid : _didSaid(item), chips: _sentChips(item), basis: _basis(item, compact: true),
      open: _groups.contains('one:${item.id}'), onToggle: () => _toggle('one:${item.id}'), onOpen: () => openConversation(item.conversationId));

  /// A project to create is 领航's own question to the user; every other card comes from a conversation.
  _Flow _flowIn(LeadItem item, {bool both = false}) => item.kind == 'project' || item.kind == 'schedule' || item.kind == 'grant' || item.kind == 'tool'
      ? const _Flow(from: _lead, to: _you)
      : _Flow(from: item.conversation, fromColour: _colour(item.projectId), to: _lead, arrow: both ? '⇄' : '→');

  Widget _ticket(String id) {
    final task=lead.view?.board?.tasks.where((t)=>t.id==id).firstOrNull;
    if(task==null) return const SizedBox.shrink();
    return Card(margin:const EdgeInsets.only(top:12,bottom:6),color:context.palette.surface,
      shape:RoundedRectangleBorder(borderRadius:BorderRadius.circular(14),
        side:BorderSide(color:context.palette.text3.withValues(alpha:.25))),
      child:Padding(
      padding:const EdgeInsets.fromLTRB(14,14,14,6),
      child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        Row(children:[
          Expanded(child:Text(task.title,style:const TextStyle(fontWeight:FontWeight.w600))),
          Text(task.label,style:TextStyle(color:task.status=='wait'?context.palette.amber:context.palette.text2,fontSize:12)),
        ]),
        const Divider(height:16),
        for(final w in task.workers.where((w)=>!w.previous))
          ListTile(contentPadding:EdgeInsets.zero,dense:true,title:Text(w.name,maxLines:1,overflow:TextOverflow.ellipsis),
            trailing:Text(w.label),onTap:w.state=='missing'?null:()=>openConversation(w.id)),
        Row(children:[
          Expanded(child:Text(task.summary,style:Theme.of(context).textTheme.bodySmall)),
          FilledButton(onPressed:()=>_showTask(id),child:const Text('查看任务')),
        ]),
      ]),
    ));
  }

  /// A run's steps, each call in a row with the words the model wrote before it.
  List<Widget> _stepRows(List<LeadStep> steps, {required bool compact}) => [
    for (final step in steps) ...[
      if (step.summary.isNotEmpty) Padding(padding: const EdgeInsets.symmetric(vertical: 5),
        child: Text(step.summary, style: TextStyle(color: context.palette.text2, fontSize: compact ? 13 : null))),
      ProgressToolRow(key: ValueKey(step.tool.id), tool: step.tool, target: step.target),
    ],
  ];

  /// The steps of an opened fold, set in from the line they belong to.
  Widget _stepsBody(List<LeadStep> steps) => Container(
    margin: const EdgeInsets.only(left: 7, bottom: 6),
    decoration: BoxDecoration(border: Border(left: BorderSide(color: context.palette.line))),
    padding: const EdgeInsets.only(left: 14),
    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: _stepRows(steps, compact: true)),
  );

  /// Under the user's words: what the run on them did. Each step as it comes while the run goes on; folded once it is answered.
  List<Widget> _progress(LeadItem item) {
    if (item.progress.isEmpty) return const [];
    final view = lead.view!;
    final key = 'progress:${item.id}';
    final folded = view.chatTurn?.id != item.id && !item.progress.any((s)=>s.tool.status==ToolStatus.running)
        && (view.hasChatTurns || view.items.any((line)=>line.requestId == item.id));
    final open = !folded || _groups.contains(key);
    final palette = context.palette;
    if (!folded) return _stepRows(item.progress, compact: false);
    return [
      Align(alignment: Alignment.centerLeft, child: Semantics(expanded: open, child: TextButton(
        onPressed: () => _toggle(key),
        style: TextButton.styleFrom(
          minimumSize: const Size(0, 44), padding: EdgeInsets.zero,
          visualDensity: VisualDensity.standard, tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          foregroundColor: palette.text2, backgroundColor: Colors.transparent,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(6)),
        ).copyWith(side: WidgetStateProperty.resolveWith((states) =>
          states.contains(WidgetState.focused) ? BorderSide(color: palette.accent, width: 2) : BorderSide.none)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.layers_outlined, size: 16, color: palette.text3),
          const SizedBox(width: 6),
          const Text('执行过程', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500)),
          const SizedBox(width: 6),
          Flexible(child: Text(leadStepsCount(item.progress),
            style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w400))),
          const SizedBox(width: 3),
          Icon(open ? Icons.expand_more : Icons.chevron_right, size: 16, color: palette.text3),
        ]),
      ))),
      if (open) _stepsBody(item.progress),
    ];
  }

  /// Under a line an event's run wrote (or the row of one going on): what that run did, folded into one quiet line.
  List<Widget> _runSteps(String id, List<LeadStep> steps) {
    if (steps.isEmpty) return const [];
    final key = 'steps:$id';
    final open = _groups.contains(key);
    final palette = context.palette;
    return [
      Align(alignment: Alignment.centerLeft, child: Semantics(button: true, expanded: open, child: InkWell(
        key: ValueKey(key), borderRadius: BorderRadius.circular(6), onTap: () => _toggle(key),
        child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(open ? Icons.expand_more : Icons.chevron_right, size: 16, color: palette.text3),
          const SizedBox(width: 2),
          Flexible(child: Text('执行过程 · ${leadStepsCount(steps)}', style: TextStyle(color: palette.text3, fontSize: 12.5))),
        ])),
      ))),
      if (open) _stepsBody(steps),
    ];
  }

  /// A row that is one line until tapped (what 领航 saw, or settled and cannot take back): what its run did shows once it is opened.
  bool _oneLine(LeadItem item) => item.type == 'seen' || (item.type == 'did' && item.action != 'start' && _settled(item));

  /// A thread line, with what the run that wrote it did folded under it (the view's `steps`, on the first line of an event's run).
  Widget _item(LeadItem item, {List<LeadItem> cards = const [], bool showTask = false}) {
    final row = _row(item, cards: cards, showTask: showTask);
    if (item.type == 'user' || item.steps.isEmpty) return row;
    return Column(key: ValueKey('line:${item.id}'), crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      row,
      if (!_oneLine(item) || _groups.contains('one:${item.id}')) ..._runSteps(item.id, item.steps),
    ]);
  }

  /// A run going on for an event: what it is about, the step it is on, and 停止 for this run alone; what it has done so far folds under it.
  Widget _goingRow(LeadGoing entry) {
    final palette = context.palette;
    final name = entry.conversation.isNotEmpty ? entry.conversation : entry.task.isNotEmpty ? entry.task : _lead;
    final stopping = _stoppingGoing.contains(entry.run);
    return Column(key: ValueKey('going:${entry.run}'), crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Row(children: [
        SizedBox(width: 10, height: 10, child: CircularProgressIndicator(strokeWidth: 1.4, color: palette.accent)),
        const SizedBox(width: 8),
        Expanded(child: InkWell(
          borderRadius: BorderRadius.circular(6), onTap: entry.conversationId.isEmpty ? null : () => openConversation(entry.conversationId),
          child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Text.rich(TextSpan(children: [
            TextSpan(text: name, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600)),
            TextSpan(text: ' · ${entry.label} · ', style: TextStyle(color: palette.text3)),
            TextSpan(text: entry.step.isEmpty ? '在想…' : '${entry.step}…', style: TextStyle(color: palette.accent)),
          ]), style: const TextStyle(fontSize: 13, height: 1.45))),
        )),
        TextButton(key: ValueKey('stop:${entry.run}'), onPressed: stopping ? null : () => stopGoing(entry.run),
          style: TextButton.styleFrom(minimumSize: const Size(44, 36), padding: const EdgeInsets.symmetric(horizontal: 8), foregroundColor: palette.text2),
          child: Text(stopping ? '正在停止…' : '停止', style: const TextStyle(fontSize: 13))),
      ]),
      ..._runSteps('going:${entry.run}', entry.steps),
    ]);
  }

  /// [cards]: under a reply, the conversations the same run opened (their blocks, between its words and its time).
  Widget _row(LeadItem item, {List<LeadItem> cards = const [], bool showTask = false}) {
    final key = ValueKey(item.id);
    return switch (item.type) {
      // The user's time is a line under the bubble, on their side (as in a conversation).
      'user' => Padding(key: key, padding: const EdgeInsets.only(top: 4),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          UserMessage(text: item.text, images: item.attachments, cache: images, time: item.at, label: item.queued ? '已排队' : item.into.isNotEmpty ? '一起处理' : null),
          ..._progress(item),
        ])),
      // A reply's time is under its words, on its side (as under a conversation's answer); its head says only whose words go to whom.
      'lead' => _LeadMark(key: key, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const _Flow(from: _lead, to: _you),
          WholeMessage(text: item.text, child: StreamingAnswer(immediate: true, key: _replyWords[item.id] ?? const ValueKey('words'), text: item.text, live: false, onConversation: openConversation)),
          if (_basis(item) case final basis?) Padding(padding: const EdgeInsets.only(top: 4), child: basis),
          for (final card in cards) _item(card),
          if (showTask) _ticket(item.taskId),
          // Its time, then the button that copies its words whole (as under a conversation's answer).
          Row(children: [
            if (item.at case final at?) MessageTime(at),
            CopyButton(text: item.text, tooltip: '复制', inLine: true),

          ]),
        ])),
      'note' when item.partial.isNotEmpty => _LeadMark(key: key, child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          const _Flow(from: _lead, to: _you),
          Answer(text: item.partial, onConversation: openConversation),
          Text(item.text, style: TextStyle(color: context.palette.text2, fontSize: 13)),
        ])),
      'note' => Padding(key: key, padding: const EdgeInsets.symmetric(vertical: 6), child: Center(child: Wrap(alignment: WrapAlignment.center, crossAxisAlignment: WrapCrossAlignment.center, spacing: 6, children: [
          Text(item.text, textAlign: TextAlign.center, style: TextStyle(color: context.palette.text3, fontSize: 12.5)),
          if (_stamp(item.at) case final time?) _Time(time),
        ]))),
      // A conversation it opened: a block of its own. What it settled and cannot be taken back: one row. What can: whole, with 撤回.
      'did' when item.action == 'start' => KeyedSubtree(key: key, child: _StartBlock(key: _startKeys.putIfAbsent(item.id, GlobalKey.new), item: item, images: images, client: widget.client,
          colour: _colour(item.projectId), basis: _basis(item), onOpen: () => openConversation(item.conversationId), onUndo: () => act(() => widget.client.leadUndo(item.id)))),
      'did' when _settled(item) => _quietLine(item, key),
      'did' => _DidRow(key: key, item: item, images: images, colour: _colour(item.projectId), basis: _basis(item), onOpen: () => openConversation(item.conversationId),
          onUndo: () => act(() => widget.client.leadUndo(item.id)), onAmend: item.amend ? () => _amend(item) : null),
      'seen' => _quietLine(item, key),
      'remember' => _rememberRow(item, key: key),
      // Once settled: one flat row that opens the card whole. Still open (waved off or not): its line, whose bar opens 等你's sheet at it.
      'ask' when item.resolved != null => KeyedSubtree(key: key, child: _ResolvedRow(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, colour: _colour(item.projectId),
          chips: _sentChips(item), flash: _flash == item.id, onOpen: () => _openCard(item.id))),
      // 要不要授权: 领航's own question, answered right here with its buttons (only the user raises a cell).
      'ask' when item.kind == 'grant' => KeyedSubtree(key: key, child: _GrantCard(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, flow: _flowIn(item),
          scope: _projectName(item.grant?.project ?? item.projectId), label: lead.view?.grantTypes[item.grant?.type ?? item.act] ?? item.grant?.type ?? '',
          basis: _basis(item), flash: _flash == item.id, onAnswer: (answer) => act(() => widget.client.leadAnswer(item.id, answer: answer)))),
      // 批准调用 an outside tool: as a grant card, answered right here (only the user approves a call).
      'ask' when item.kind == 'tool' => KeyedSubtree(key: key, child: _ToolCard(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, flow: _flowIn(item),
          flash: _flash == item.id, onAnswer: (answer) => act(() => widget.client.leadAnswer(item.id, answer: answer)))),
      // An outside tool 领航 called: one line; a tap shows what it was called with.
      'tool' when item.tool != null => _ToolLine(key: key, item: item, open: _groups.contains('one:${item.id}'), onToggle: () => _toggle('one:${item.id}')),
      'ask' => KeyedSubtree(key: key, child: _AskLine(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, flow: _flowIn(item), colour: _colour(item.projectId), files: _turnFiles(item),
          basis: _basis(item, compact: true),
          // Its conversation archived: not in 等你's sheet, so the line opens the conversation.
          flash: _flash == item.id, onOpen: () => item.archived ? openConversation(item.conversationId) : _openPanel(item.id))),
      _ => SizedBox.shrink(key: key),
    };
  }

  /// An answer 领航 passed on to a card's conversation, where it was given in time, under a line that says which card: 领航's, 领航 → 会话.
  /// (The user's own answer is said on the card's line, not a second time.)
  Widget _answered(LeadItem ask) {
    final resolved = ask.resolved!;
    // Which card it answers and its time sit right under the bubble, outside it: a line above it would read as the row above's.
    return _LeadMark(key: ValueKey('answer:${ask.id}'), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      _Flow(from: _lead, to: ask.conversation, toColour: _colour(ask.projectId)),
      _Relayed(text: resolved.answer, conversation: ask.conversation, time: resolved.at, onReplyTo: () => _jumpToAsk(ask.id)),
    ]));
  }

  /// The thread's rows: a line that leaves nothing to the user and cannot be taken back is folded with the ones next to it into a sentence.
  List<Widget> _thread(List<LeadItem> shown, {String draft = '', String? liveRun, required String requestId, Widget? status}) {
    // An answer 领航 passed on is a row of its own at the time it was given (right under the card when that time was not kept);
    // the user's own answer is on the card's line.
    final items = <(LeadItem, bool)>[for (final item in shown) (item, false)];
    for (final item in shown) {
      final resolved = item.type == 'ask' ? item.resolved : null;
      if (resolved == null || !resolved.byLead || resolved.answer.isEmpty) continue;
      var index = items.indexWhere((entry) => !entry.$2 && entry.$1.id == item.id) + 1;
      while (index < items.length && resolved.at != null && items[index].$1.at != null && !items[index].$1.at!.isAfter(resolved.at!)) {
        index++;
      }
      items.insert(index, (item, true));
    }
    // Conversations 领航 opened go under the reply of their own run, also when that run did something else in between (stopped another
    // conversation, say): the reply's words first, then those blocks; the other lines stay where they were. The reply still being
    // written is that run's reply already, so nothing moves when it is kept. A run with no reply keeps its card as a row.
    final latest = {for (final item in shown) if (item.type == 'lead' && item.taskId.isNotEmpty) item.taskId: item};
    final replyOf = <String, LeadItem>{for (final entry in items) if (!entry.$2 && entry.$1.type == 'lead' && entry.$1.run.isNotEmpty) entry.$1.run: entry.$1};
    final under = <String, List<LeadItem>>{}, underDraft = <LeadItem>[];
    for (final (at, entry) in items.indexed) {
      final card = entry.$1;
      if (entry.$2 || card.type != 'did' || card.action != 'start' || card.run.isEmpty) continue;
      final reply = replyOf[card.run];
      if (reply != null && items.indexWhere((other) => !other.$2 && other.$1.id == reply.id) > at) {
        (under[reply.id] ??= []).add(card);
      } else if (reply == null && draft.isNotEmpty && card.run == liveRun) {
        underDraft.add(card);
      }
    }
    // Who holds a run's words: its draft while no reply is kept for it, then that reply (a run no longer shown lets its key go).
    final drafting = draft.isNotEmpty && liveRun != null && liveRun.isNotEmpty && replyOf[liveRun] == null ? liveRun : null;
    if (drafting != null) _words.putIfAbsent(drafting, GlobalKey.new);
    _words.removeWhere((run, _) => run != drafting && replyOf[run] == null);
    _draftWords = drafting == null ? null : _words[drafting];
    _replyWords = {for (final MapEntry(key: run, value: key) in _words.entries) if (replyOf[run] case final reply?) reply.id: key};
    final moved = {for (final cards in [...under.values, underDraft]) for (final card in cards) card.id};
    items.removeWhere((entry) => !entry.$2 && moved.contains(entry.$1.id));
    bool quiet((LeadItem, bool) entry) => !entry.$2 && (_settled(entry.$1) || _elsewhere(entry.$1));
    final rows = <Widget>[];
    // A newly queued bubble must not split a preceding turn from its reply.
    // (Words the run on the line before took in are answered by that run's reply: it goes under them.)
    final users = shown.where((item)=>item.type=='user').toList();
    String? nextUser(String owner) {
      final at = users.indexWhere((item)=>item.id == owner);
      if (at < 0) return null;
      for (final item in users.skip(at + 1)) {
        if (item.into != owner) return item.id;
      }
      return null;
    }
    void place(String owner, Widget row) {
      final next = nextUser(owner);
      final index = next == null ? -1 : rows.indexWhere((w)=>w.key == ValueKey(next));
      rows.insert(index < 0 ? rows.length : index, row);
    }
    for (var index = 0; index < items.length; index++) {
      final item = items[index].$1;
      if (items[index].$2) {
        rows.add(_answered(item));
        continue;
      }
      if (item.type == 'lead') {
        place(item.requestId, _item(item, cards: under[item.id] ?? const [], showTask: latest[item.taskId] == item));
        continue;
      }
      if (!quiet(items[index])) {
        place(item.requestId, _item(item));
        continue;
      }
      final run = [item];
      while (index + 1 < items.length && quiet(items[index + 1])) {
        run.add(items[++index].$1);
      }
      // One alone is its own row, not a run of one.
      if (run.length == 1) {
        rows.add(_item(item));
        continue;
      }
      final open = _groups.contains(item.id);
      // One row that says how many and of what kind (the desktop's folded line); the run's time is from its first line to its last.
      final first = _stamp(run.first.at), last = _stamp(run.last.at);
      final span = first != null && last != null && first != last ? '$first – $last' : last ?? first;
      final sum = leadTally(run);
      // How many 领航 settled itself: the cards dealt with in their own conversations are said after, not counted in.
      final handled = run.where(_settled).length;
      // How many files came back inside it (the same file sent in two turns is one).
      final files = {for (final line in run) for (final path in _sentFiles(line)) '${line.projectId}:$path'}.length;
      final palette = context.palette;
      rows.add(Column(key: ValueKey('g:${item.id}'), crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Semantics(button: true, expanded: open, child: InkWell(
          key: ValueKey('fold:${item.id}'), borderRadius: BorderRadius.circular(8), onTap: () => _toggle(item.id),
          child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            // Where a row has its project's dot, a run has the mark that says it unfolds; its words start where a row's do.
            SizedBox(width: 14, height: 19, child: OverflowBox(maxWidth: 18, alignment: Alignment.centerLeft,
                child: Transform.translate(offset: const Offset(-5, 0), child: Icon(open ? Icons.expand_more : Icons.chevron_right, size: 18, color: palette.text3)))),
            Expanded(child: Text.rich(TextSpan(children: [
              if (handled > 0) ...[
                const TextSpan(text: '替你办了 '),
                TextSpan(text: '$handled 件', style: TextStyle(fontWeight: FontWeight.w600, color: palette.text2)),
                if (sum.isNotEmpty) TextSpan(text: '：$sum'),
              ] else TextSpan(text: '期间有 $sum'),
              if (files > 0) TextSpan(text: ' · $files 个文件'),
            ]), style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45))),
            if (span != null) Padding(padding: const EdgeInsets.only(left: 8, top: 2), child: _Time(span)),
          ])),
        )),
        if (open) Container(
          margin: const EdgeInsets.only(left: 3, bottom: 4), padding: const EdgeInsets.only(left: 10),
          decoration: BoxDecoration(border: Border(left: BorderSide(color: palette.line, width: 1.5))),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [for (final line in run) _item(line)]),
        ),
      ]));
    }
    // The answer being written ends the thread, laid out as the reply it becomes (its head, its words, the cards), so only its time and copy button come when it is kept.
    if (draft.isNotEmpty) {
      place(requestId, _LeadMark(key: const ValueKey('draft'), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        const _Flow(from: _lead, to: _you),
        WholeMessage(text: draft, child: StreamingAnswer(immediate: true, key: _draftWords ?? const ValueKey('words'), text: draft, live: true, onConversation: openConversation)),
        for (final card in underDraft) _item(card),
      ])));
    }
    if (status != null) place(requestId, status);
    return rows;
  }

  /// Answers a card from a sheet. The sheet closes when nothing else waits (or the user goes to look: 「我去看」 opens the conversation);
  /// otherwise the next card unfolds in it.
  Future<bool> _answerCard(LeadItem item, {String? answer, Map<String, String>? answers, bool follow = false, required BuildContext sheet}) async {
    // The card's tick goes along only with the answer it belongs to, as the backend takes it (按建议办 and picked answers are the user's too).
    final rule = _ruleTicks.contains(item.id) && leadTickGoes(item, answer);
    final done = await act(() => widget.client.leadAnswer(item.id, answer: answer, answers: answers, follow: follow, rule: rule));
    if (!done || !mounted) return done;
    _picks.remove(item.id);
    _ruleTicks.remove(item.id);
    final last = !(lead.view?.items.any((entry) => entry.open && !entry.archived && entry.id != item.id && (!entry.dismissed || entry.id == _panelItem)) ?? false);
    // Only the sheet itself closes: swiped away while the answer was on its way, nothing does.
    if ((last || answer == leadMine) && sheet.mounted && (ModalRoute.of(sheet)?.isCurrent ?? false)) Navigator.of(sheet).pop();
    // A recheck card about a conversation that was being opened has none to open: 我去看 only closes it.
    if (answer == leadMine && item.conversationId.isNotEmpty) openConversation(item.conversationId);
    return done;
  }

  /// 我知道了 on a card in 等你's sheet: it no longer waits (still answerable in the thread); the sheet moves on as after an answer.
  Future<void> _knownCard(LeadItem item, BuildContext sheet) async {
    final done = await act(() => widget.client.leadDismiss(item.conversationId, item.reminder));
    if (!done || !mounted) return;
    if (_panelItem == item.id) _panelItem = '';
    final last = !(lead.view?.items.any((entry) => entry.waiting && entry.id != item.id) ?? false);
    if (last && sheet.mounted && (ModalRoute.of(sheet)?.isCurrent ?? false)) Navigator.of(sheet).pop();
  }

  /// Typing an answer happens in the one box: it answers this card until sent or let go.
  void _startReply(LeadItem item, BuildContext sheet) {
    Navigator.of(sheet).pop();
    setState(() { _tab = '对话'; _replyTo = item.id; _amendTo = ''; });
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
          final palette = context.palette, list = [...?lead.view?.items.where((item) => item.open && !item.archived && (!item.dismissed || item.id == _panelItem))];
          // What 等你 counts: not the one waved off it was opened at (shown, still answerable, but neither counted nor listed).
          final waiting = list.where((item) => !item.dismissed).length;
          // The card unfolded was answered: the one that took its place unfolds.
          if (!list.any((item) => item.id == _panelItem)) _panelItem = list.isEmpty ? '' : list[min(_panelIndex, list.length - 1)].id;
          _panelIndex = max(0, list.indexWhere((item) => item.id == _panelItem));
          // Conversations 等你 N counts without a card here (the user said 我去看 and it still waits there): a row each, to open it.
          final there = [...?lead.view?.watching.where((row) => row.waiting && !list.any((item) => item.conversationId == row.id))];
          // And the ones the backend counts that 领航 has no row for (a conversation it does not follow, work the user stopped).
          final others = [...?lead.view?.waitingList.where((row) => !list.any((item) => item.conversationId == row.id) && !there.any((item) => item.id == row.id))];
          return _sheet(sheet, (context) => [
            if (list.isNotEmpty || (there.isEmpty && others.isEmpty))
              Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 6), child: Text(waiting == 0 ? '没有等你的事了' : '等你 $waiting',
                  style: TextStyle(color: waiting == 0 ? palette.text3 : palette.text, fontWeight: FontWeight.w600, fontSize: 15))),
            // 这 N 件都按建议办: the cards whose view names an answer they take, answered with it at once; what could not be is said.
            if (list.where((item) => item.advised && !item.dismissed).length > 1)
              Padding(padding: const EdgeInsets.fromLTRB(0, 0, 0, 8), child: Align(alignment: Alignment.centerLeft, child: FilledButton.tonal(
                key: const ValueKey('followAll'),
                onPressed: () async {
                  final ids = [...list.where((item) => item.advised && !item.dismissed).map((item) => item.id)];
                  List<String> left = const [];
                  // A ticked card takes its tick along, as its own button would.
                  final done = await act(() async { left = await widget.client.leadFollow(ids, ticked: [...ids.where(_ruleTicks.contains)]); });
                  if (!done || !mounted) return;
                  if (left.isNotEmpty) showMessage(this.context, '${left.length} 件没办成：${left.first}');
                  final last = !(lead.view?.items.any((entry) => entry.waiting) ?? false);
                  if (last && sheet.mounted && (ModalRoute.of(sheet)?.isCurrent ?? false)) Navigator.of(sheet).pop();
                },
                child: Text('这 ${list.where((item) => item.advised && !item.dismissed).length} 件都按建议办')))),
            for (final item in list)
              // A grant or tool card is answered in the thread itself: here a line that goes there.
              if (_ownButtons(item))
                _PanelRow(key: ValueKey('row:${item.id}'), item: item, colour: _colour(item.projectId), onTap: () {
                  Navigator.of(sheet).pop();
                  _jumpToAsk(item.id);
                })
              else if (item.id == _panelItem)
                _AskCard(key: ValueKey('card:${item.id}'), item: item, colour: _colour(item.projectId), picked: _picks.putIfAbsent(item.id, () => {}), files: _turnFiles(item),
                    basis: _basis(item),
                    onOpen: () {
                      Navigator.of(sheet).pop();
                      openConversation(item.conversationId);
                    },
                    onAnswer: ({String? answer, Map<String, String>? answers}) => _answerCard(item, answer: answer, answers: answers, sheet: sheet),
                    // 按建议办 settles the card itself: 领航's view goes to the conversation as the answer.
                    onAgree: () async {
                      await _answerCard(item, follow: true, sheet: sheet);
                    },
                    ruleTicked: _ruleTicks.contains(item.id),
                    onRule: (on) => redraw(() => on ? _ruleTicks.add(item.id) : _ruleTicks.remove(item.id)),
                    onType: item.free ? () => _startReply(item, sheet) : null,
                    // A card waved off still has a line in the thread to jump to.
                    onJump: item.dismissed ? () {
                      Navigator.of(sheet).pop();
                      _jumpToAsk(item.id);
                    } : null,
                    // 我知道了: it leaves 等你 (the next one unfolds; the sheet closes when nothing else waits).
                    onKnown: item.reminder.isEmpty || item.dismissed ? null : () => _knownCard(item, sheet))
              else if (!item.dismissed)
                _PanelRow(key: ValueKey('row:${item.id}'), item: item, colour: _colour(item.projectId), onTap: () => redraw(() => _panelItem = item.id)),
            if (there.isNotEmpty || others.isNotEmpty) ...[
              Padding(padding: const EdgeInsets.fromLTRB(4, 12, 4, 2), child: Text('在原对话里等你 ${there.length + others.length}',
                  style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600, fontSize: 13.5))),
              for (final row in there)
                _WatchRow(key: ValueKey('there:${row.id}'), item: row,
                    // 我知道了, on one the user took and has nothing more to do about: it rests.
                    onDismiss: row.reminder.isEmpty ? null : () => act(() => widget.client.leadDismiss(row.id, row.reminder)),
                    onTap: () {
                      Navigator.of(sheet).pop();
                      openConversation(row.id);
                    }),
              for (final row in others)
                InkWell(
                  key: ValueKey('there:${row.id}'),
                  onTap: () {
                    Navigator.of(sheet).pop();
                    openConversation(row.id);
                  },
                  child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 10), child: Row(children: [
                    Expanded(child: Text(row.name.isEmpty ? '未命名对话' : row.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 15, color: palette.text))),
                    const SizedBox(width: 10),
                    Flexible(child: Text(row.says, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12.5, color: palette.amber))),
                    if (row.reminder.isNotEmpty)
                      TextButton(key: ValueKey('done:${row.id}'), onPressed: () => act(() => widget.client.leadDismiss(row.id, row.reminder)), child: const Text('我知道了')),
                  ])),
                ),
            ],
          ]);
        })));
  }

  /// One tap on a card in 等你 / 在跑's sheet: the answer goes at once and the sheet stays (what is left, and what runs now, show in it).
  /// 我去看 is not an answer: it opens the conversation.
  Future<void> _quick(LeadItem item, BuildContext sheet, {String? answer, Map<String, String>? answers, bool follow = false}) async {
    if (answer == leadMine) {
      await _answerCard(item, answer: answer, sheet: sheet);
      return;
    }
    final rule = _ruleTicks.contains(item.id) && leadTickGoes(item, answer);
    final done = await act(() => widget.client.leadAnswer(item.id, answer: answer, answers: answers, follow: follow, rule: rule));
    if (!done || !mounted) return;
    _picks.remove(item.id);
    _ruleTicks.remove(item.id);
  }

  /// The answers a card takes with one tap in the sheet: 按建议办 (领航's whole view, every question it asks answered), else the answers the card
  /// gives (批准 · 拒绝), else 我去看. A card whose questions need picking has none here: 其他回法 opens it whole.
  List<Widget> _quickAnswers(LeadItem item, BuildContext sheet, Palette palette) {
    final given = item.options.where((option) => option != leadMine).toList();
    final lean = _plain(item.lean);
    ButtonStyle style(bool lead) => (lead ? FilledButton.styleFrom : OutlinedButton.styleFrom)(
        visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap, minimumSize: const Size(0, 32), padding: const EdgeInsets.symmetric(horizontal: 12));
    Widget button(String label, bool lead, VoidCallback run, {String key = ''}) => lead
        ? FilledButton(key: ValueKey('quick:${item.id}$key'), style: style(true), onPressed: run, child: Text(label))
        : OutlinedButton(key: ValueKey('quick:${item.id}$key'), style: style(false), onPressed: run, child: Text(label));
    if (_leaning(item)) return [button('按建议办', true, () => _quick(item, sheet, answers: _leanAnswers(item)))];
    if (item.questions.isNotEmpty) return const [];
    if (given.isEmpty && item.free && item.lean.isNotEmpty) return [button('按建议办', true, () => _quick(item, sheet, follow: true))];
    if (given.isNotEmpty) {
      // 领航's view is one of the answers: that one leads; otherwise the first the card gives.
      final lead = given.indexWhere((option) => lean.isNotEmpty && lean.startsWith(option));
      return [for (final (index, option) in given.take(2).indexed) button(option, index == max(0, lead), () => _quick(item, sheet, answer: option), key: ':$index')];
    }
    if (item.options.contains(leadMine)) return [button(leadMine, true, () => _quick(item, sheet, answer: leadMine))];
    return const [];
  }

  /// 等你 or 在跑, in a sheet from the bottom shaped like ⋯'s: only the part the word tapped names ([running]: 在跑), as the desktop's drawer.
  /// Project chips on top narrow it (to the projects it has).
  /// 等你: each thing that waits, answerable with one tap; 其他回法 opens its card whole (where 我知道了 is); what was waved off is one line.
  /// 在跑: followed conversations whose turn goes on, with 停下 (one that waits for the user is under 等你, not here).
  /// It follows the view, so an answer from elsewhere shows in it at once.
  void _openOverview({bool running = false}) {
    showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (sheet) => ListenableBuilder(listenable: lead, builder: (context, _) => StatefulBuilder(builder: (context, redraw) {
      final palette = context.palette, view = lead.view;
      if (view == null) return const SizedBox(height: 160);
      final cards = [for (final item in view.items) if (item.waiting) item];
      final shelved = [for (final item in view.items) if (item.open && !item.archived && item.dismissed) item];
      // Followed conversations with no card that are not running: one that waits (the user said 我去看 and it still waits there),
      // and one that failed (not counted as waiting, but the user's to look at). Then the ones 领航 does not follow that wait.
      final there = [for (final row in view.watching) if (row.status != 'running' && !cards.any((item) => item.conversationId == row.id)) row];
      final others = [for (final row in view.waitingList) if (!cards.any((item) => item.conversationId == row.id) && !there.any((item) => item.id == row.id)) row];
      final runs = [for (final row in view.watching) if (row.status == 'running') row];
      // 记住？ rows still open: on top of 等你 (they wait for the user too, but are not counted: nothing in a conversation waits on them).
      final remember = view.remembering;
      final projects = (running ? {...runs.map((row) => row.projectId)}
              : {...remember.map((item) => item.project), ...cards.map((item) => item.projectId), ...shelved.map((item) => item.projectId), ...there.map((row) => row.projectId), ...others.map((row) => row.projectId)})
          .where((id) => id.isNotEmpty).toList()..sort();
      if (!projects.contains(only)) only = '';
      bool shown(String projectId) => only.isEmpty || projectId.isEmpty || projectId == only;
      final myCards = [for (final item in cards) if (shown(item.projectId)) item];
      final myShelved = [for (final item in shelved) if (shown(item.projectId)) item];
      final myThere = [for (final row in there) if (shown(row.projectId)) row];
      final myOthers = [for (final row in others) if (shown(row.projectId)) row];
      final myRuns = [for (final row in runs) if (shown(row.projectId)) row];
      final myRemember = [for (final item in remember) if (shown(item.project)) item];
      final waits = {for (final item in myCards) item.conversationId.isEmpty ? 'ask:${item.id}' : item.conversationId, for (final row in myThere) if (row.waiting) row.id, for (final row in myOthers) row.id}.length;
      final advised = [for (final item in myCards) if (item.advised) item.id];
      Widget title(String text, int count, Color colour, {Key? key}) => Padding(key: key, padding: const EdgeInsets.only(top: 4), child: Text.rich(TextSpan(children: [
            TextSpan(text: '$text '),
            TextSpan(text: '$count', style: TextStyle(color: count > 0 ? colour : palette.text3)),
          ]), style: Theme.of(context).textTheme.titleMedium));
      Widget grey(String text) => Padding(padding: const EdgeInsets.only(top: 4, bottom: 8), child: Text(text, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)));
      void open(String id) {
        Navigator.of(sheet).pop();
        openConversation(id);
      }
      // 其他回法 / 已收起: the card whole, in 等你's own sheet (the others that wait a line each under it), in place of this one.
      void whole(String id) {
        Navigator.of(sheet).pop();
        _openPanel(id);
      }
      Widget chip(String projectId, String label) => Padding(padding: const EdgeInsets.only(right: 6), child: ChoiceChip(
            key: ValueKey('only:$projectId'), visualDensity: VisualDensity.compact, selected: only == projectId, onSelected: (_) => redraw(() => only = projectId),
            avatar: projectId.isEmpty ? null : _Dot(colour: _colour(projectId)), label: Text(label, style: const TextStyle(fontSize: 12.5))));
      return SafeArea(child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.7),
        child: SingleChildScrollView(key: const ValueKey('overview'), padding: const EdgeInsets.fromLTRB(20, 0, 20, 16), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (projects.length > 1)
            Padding(padding: const EdgeInsets.only(bottom: 8), child: SingleChildScrollView(scrollDirection: Axis.horizontal, child: Row(children: [
              chip('', '全部'), for (final projectId in projects) chip(projectId, projectId),
            ]))),
          if (running) ...[
            title('在跑', myRuns.length, palette.accent, key: const ValueKey('runHead')),
            grey('等你回复的对话在「等你」里，不算在跑。'),
            for (final row in myRuns)
              _WatchRow(key: ValueKey('run:${row.id}'), item: row, onTap: () => open(row.id),
                  stopping: row.stopping || _stopping.contains(row.turn), onStop: row.turn.isEmpty ? null : () => stopTurn(row.turn)),
            if (myRuns.isEmpty) grey('现在没有在跑的对话，有动静我会接。'),
          ] else ...[
            title('等你', waits, palette.amber, key: const ValueKey('waitHead')),
            grey(waits == 0 ? '没有等你的事了。' : '要你定的事。按建议一按就回；要看全、打字或收起提醒，点「其他回法」。'),
            for (final item in myRemember) Padding(padding: const EdgeInsets.only(bottom: 8), child: _rememberRow(item, key: ValueKey('panelRemember:${item.id}'))),
            // 这 N 件都按建议办: the cards whose view names an answer they take, answered with it at once; what could not be is said.
            if (advised.length > 1)
              Padding(padding: const EdgeInsets.only(bottom: 8), child: Align(alignment: Alignment.centerLeft, child: FilledButton.tonal(
                key: const ValueKey('followAll'),
                onPressed: () async {
                  List<String> left = const [];
                  // A ticked card takes its tick along, as its own button would.
                  final done = await act(() async { left = await widget.client.leadFollow(advised, ticked: [...advised.where(_ruleTicks.contains)]); });
                  if (done && mounted && left.isNotEmpty) showMessage(this.context, '${left.length} 件没办成：${left.first}');
                },
                child: Text('这 ${advised.length} 件都按建议办')))),
            for (final item in myCards)
              _QuickCard(key: ValueKey('todo:${item.id}'), item: item, colour: _colour(item.projectId), answers: _ownButtons(item) ? const [] : _quickAnswers(item, sheet, palette),
                  basis: _basis(item, compact: true), onOther: () => whole(item.id), onOpen: item.conversationId.isEmpty ? null : () => open(item.conversationId),
                  // A grant or tool card: only 看看 ›, to the card in the thread, where its buttons are.
                  onLook: _ownButtons(item) ? () {
                    Navigator.of(sheet).pop();
                    _jumpToAsk(item.id);
                  } : null),
            for (final row in myThere)
              _WatchRow(key: ValueKey('there:${row.id}'), item: row, onTap: () => open(row.id),
                  onDismiss: row.reminder.isEmpty ? null : () => act(() => widget.client.leadDismiss(row.id, row.reminder))),
            for (final row in myOthers)
              InkWell(
                key: ValueKey('there:${row.id}'), onTap: () => open(row.id),
                child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 10), child: Row(children: [
                  Expanded(child: Text(row.name.isEmpty ? '未命名对话' : row.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 15, color: palette.text))),
                  const SizedBox(width: 10),
                  Flexible(child: Text(row.says, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12.5, color: palette.amber))),
                  if (row.reminder.isNotEmpty)
                    TextButton(key: ValueKey('done:${row.id}'), onPressed: () => act(() => widget.client.leadDismiss(row.id, row.reminder)), child: const Text('我知道了')),
                ])),
              ),
            // Waved off with 我知道了: not counted, not done; one line, it opens the first whole (still answerable).
            if (myShelved.isNotEmpty)
              InkWell(
                key: const ValueKey('shelved'), borderRadius: BorderRadius.circular(8), onTap: () => whole(myShelved.first.id),
                child: Padding(padding: const EdgeInsets.symmetric(vertical: 10), child: Text.rich(TextSpan(children: [
                  TextSpan(text: '已收起 ${myShelved.length} 件', style: TextStyle(fontWeight: FontWeight.w600, color: palette.text2)),
                  const TextSpan(text: '，还没处理 · 点开还能回它 ›'),
                ]), style: TextStyle(color: palette.text3, fontSize: 13))),
              ),
          ],
        ])),
      ));
    })));
  }

  /// A card already answered, whole, in a sheet from the bottom: what was asked, why, and what was said.
  void _openCard(String id) => showModalBottomSheet<void>(context: context, isScrollControlled: true, useSafeArea: true, showDragHandle: true, builder: (sheet) =>
      ListenableBuilder(listenable: lead, builder: (context, _) {
        final item = lead.view?.items.where((entry) => entry.id == id).firstOrNull;
        if (item == null) return SizedBox(height: 160, child: Center(child: Text('这张卡片已经不在了', style: TextStyle(color: context.palette.text3))));
        return _sheet(sheet, (context) => [
          _AskCard(key: ValueKey('card:$id'), item: item, colour: _colour(item.projectId), picked: _picks.putIfAbsent(id, () => {}), files: _turnFiles(item),
              basis: _basis(item),
              onOpen: () {
                Navigator.of(sheet).pop();
                openConversation(item.conversationId);
              },
              onAnswer: ({String? answer, Map<String, String>? answers}) => _answerCard(item, answer: answer, answers: answers, sheet: sheet),
              onAgree: () async {}),
        ]);
      }));

  /// 今天替你办了 N 件 · 交给你 M 件: how much 领航 settled today against what it handed over; it opens the day's ledger.
  Widget _ledgerLine(Palette palette, LeadView view) {
    final ledger = leadLedger(view);
    return Align(alignment: Alignment.centerLeft, child: Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 6), child: Material(
      color: palette.green.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(14),
      child: InkWell(
        key: const ValueKey('ledger'), borderRadius: BorderRadius.circular(14), onTap: _openLedger,
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5), child: Text(view.board != null ? '处理记录' : '今天替你办了 ${ledger.done.length} 件 · 交给你 ${ledger.asked.length} 件',
            maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.green, fontSize: 12.5, fontWeight: FontWeight.w600))),
      ),
    )));
  }

  /// The day's ledger, in a sheet: the counts, what 领航 did (and on what grounds it approved), the latest few, and the rules it goes by.
  void _openLedger() => showModalBottomSheet<void>(context: context, isScrollControlled: true, useSafeArea: true, showDragHandle: true, builder: (sheet) =>
      ListenableBuilder(listenable: lead, builder: (context, _) {
        final palette = context.palette, view = lead.view;
        if (view == null) return const SizedBox(height: 160);
        final ledger = leadLedger(view);
        final reasons = <String, int>{};
        for (final item in ledger.done) {
          if (item.type == 'did' && item.action == 'approve') reasons.update(item.reason.isEmpty ? '别的' : item.reason, (count) => count + 1, ifAbsent: () => 1);
        }
        final recent = ledger.done.reversed.take(5).toList();
        Widget head(String text) => Padding(padding: const EdgeInsets.fromLTRB(4, 16, 4, 4), child: Text(text, style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w600)));
        Widget number(int value, String label) => Expanded(child: Container(
              margin: const EdgeInsets.symmetric(horizontal: 4), padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(12)),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('$value', style: TextStyle(color: palette.text, fontSize: 22, fontWeight: FontWeight.w700)),
                Text(label, style: TextStyle(color: palette.text3, fontSize: 12)),
              ])));
        Widget line(String text, {bool faint = false}) => Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
            child: Text(faint ? text : '· $text', style: TextStyle(color: faint ? palette.text3 : palette.text, fontSize: faint ? 12.5 : 14, height: 1.5)));
        return _sheet(sheet, (context) => [
          Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 8), child: Text('今天的账', style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 15))),
          Row(key: const ValueKey('ledgerNumbers'), children: [number(ledger.done.length, '替你办了'), number(ledger.asked.length, '交给你定'), number(ledger.waiting, '还在等你')]),
          head('替你办了的'),
          for (final part in leadTally(ledger.done).split('，').where((part) => part.isNotEmpty)) line(part),
          if (reasons.isNotEmpty) line('批的操作里：${reasons.entries.map((entry) => '${entry.key} ${entry.value}').join(' · ')}', faint: true),
          if (recent.isNotEmpty) head('最近几件'),
          for (final item in recent)
            InkWell(
              key: ValueKey('ledger:${item.id}'), borderRadius: BorderRadius.circular(9),
              onTap: () {
                Navigator.of(sheet).pop();
                openConversation(item.conversationId);
              },
              child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 7), child: Row(children: [
                _Dot(colour: _colour(item.projectId)), const SizedBox(width: 8),
                Expanded(child: Text.rich(TextSpan(children: [
                  TextSpan(text: item.conversation, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
                  TextSpan(text: '：${item.type == 'seen' ? _seenSaid : _didSaid(item)}'),
                ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13))),
                if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 6), child: _Time(time)),
              ])),
            ),
          head('它照着办的规矩'),
          for (final rule in view.rules)
            Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4), child: Text.rich(TextSpan(children: [
              TextSpan(text: '· ${rule.text}', style: TextStyle(color: palette.text, height: 1.5)),
              if (rule.fixed) TextSpan(text: '  固定，改不了', style: TextStyle(color: palette.text3, fontSize: 12)),
            ]))),
          for (final item in view.limits) Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: _limitRow(context, view, item)),
          Padding(padding: const EdgeInsets.fromLTRB(4, 12, 4, 0), child: Text('想加规矩、改规矩或去掉一条，直接跟它说。', style: TextStyle(color: palette.text3, fontSize: 12.5))),
        ]);
      }));

  /// [room] is the page's height under the bar; on a short screen with the keyboard up the box's text gets at most part of it
  /// and scrolls inside, so the row with the button is never pushed under the keyboard.
  Widget _composer(Palette palette, LeadView view, {required double room}) {
    final notice = !view.configured
        ? ('领航要用模型来判断', view.problem.isNotEmpty ? view.problem : '先在电脑上的 设置 → 通用 → 模型 里添加一个。')
        : !view.enabled
            ? ('领航还没开始', '在电脑端开启自动推进后，只跟进已委托的任务。')
            : null;
    final ready = view.configured && !sending;
    final content = input.text.trim().isNotEmpty || !attachments.isEmpty;
    // Answering a card: the box says so in its outline, the line above it, its hint and its button. An answer needs words.
    final fixing = _amendTarget(view);
    final target = fixing == null ? _replyTarget(view) : null;
    final canSend = ready && !attachments.uploading && (target == null && fixing == null ? content : input.text.trim().isNotEmpty);
    // While 领航 is on a run and nothing is typed, the button stops it (as on the desktop); typed words are sent after the run.
    if (_stoppingRun != null && _stoppingRun != view.run) _stoppingRun = null;
    final run = content || sending ? null : view.run;
    return SafeArea(top: false, bottom: false, child: Padding(padding: composerPadding(context), child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (notice != null)
        Container(margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: palette.amber.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12)),
            child: Text.rich(TextSpan(children: [
              TextSpan(text: '${notice.$1}  ', style: const TextStyle(fontWeight: FontWeight.w600)),
              TextSpan(text: notice.$2),
            ]), style: TextStyle(color: palette.amber, fontSize: 13, height: 1.45))),
      Glass(
        // Glass paints the 1.5 border without adding it to the layout.
        padding: const EdgeInsets.all(7.5),
        border: target == null && fixing == null ? null : palette.amber,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (target != null || fixing != null || !attachments.isEmpty)
            Padding(padding: const EdgeInsets.fromLTRB(6, 0, 0, 0), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              // 改口: which reply of 领航's the box takes back.
              if (fixing != null)
                Row(key: const ValueKey('amending'), children: [
                  Text('改口 ', style: TextStyle(color: palette.amber, fontSize: 12.5, fontWeight: FontWeight.w600)),
                  _Dot(colour: _colour(fixing.projectId)), const SizedBox(width: 5),
                  Expanded(child: Text.rich(TextSpan(children: [
                    TextSpan(text: fixing.conversation, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
                    TextSpan(text: '：「${_clip(fixing.said, 40)}」不算，改成'),
                  ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 12.5))),
                  IconButton(icon: Icon(Icons.close, size: 16, color: palette.text3), tooltip: '不改了', visualDensity: VisualDensity.compact,
                      constraints: const BoxConstraints(minWidth: 30, minHeight: 30), padding: EdgeInsets.zero, onPressed: () => setState(() => _amendTo = '')),
                ]),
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
            ])),
          // One line: the clip, the words, the button. The words grow upwards; both buttons stay on the last line.
          Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
            IconButton(icon: Icon(Icons.attach_file, color: palette.text2), tooltip: '添加附件', visualDensity: VisualDensity.compact,
                onPressed: view.configured ? () => showAttachMenu(context, (from) => attachments.add(context, from, widget.attachmentSource)) : null),
            Expanded(child: ConstrainedBox(constraints: BoxConstraints(maxHeight: max(32, room * 0.4 - (attachments.isEmpty ? 0 : 68) - (target == null && fixing == null ? 0 : 30))), child: TextField(
              onChanged: (_) => _inputRevision++,
              controller: input, focusNode: inputFocus, minLines: 1, maxLines: 6, enabled: view.configured, textInputAction: TextInputAction.newline,
              decoration: InputDecoration(
                hintText: fixing != null ? '你本来想说的' : target == null ? leadPlaceholder : '回复「${target.conversation}」…', hintMaxLines: 1,
                border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, disabledBorder: InputBorder.none,
                filled: false, contentPadding: const EdgeInsets.symmetric(vertical: 8),
              ),
            ))),
            const SizedBox(width: 4),
            if (sending)
              const Tooltip(message: '发送中…', child: SizedBox.square(dimension: 36,
                  child: Padding(padding: EdgeInsets.all(8), child: CircularProgressIndicator(strokeWidth: 2, semanticsLabel: '发送中'))))
            else if (run != null)
              Tooltip(message: _stoppingRun != null ? '正在停止…' : '停止', child: Material(
                color: palette.ink.withValues(alpha: _stoppingRun != null ? 0.45 : 1), shape: const CircleBorder(),
                child: InkWell(customBorder: const CircleBorder(), onTap: _stoppingRun != null ? null : () => stopRun(run), child: SizedBox(width: 36, height: 36,
                    child: Center(child: Container(width: 11, height: 11, decoration: BoxDecoration(color: palette.inkText, borderRadius: BorderRadius.circular(2.5)))))),
              ))
            else if (fixing != null)
              Tooltip(message: '改口', child: Material(
                color: canSend ? palette.amber : palette.fill, borderRadius: BorderRadius.circular(18),
                child: InkWell(key: const ValueKey('amendSend'), borderRadius: BorderRadius.circular(18), onTap: canSend ? () => amendSend(fixing) : null,
                    child: Container(height: 36, padding: const EdgeInsets.symmetric(horizontal: 14), alignment: Alignment.center,
                        child: Text('改口', style: TextStyle(color: canSend ? Colors.white : palette.text3, fontWeight: FontWeight.w600, fontSize: 13.5)))),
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
                child: InkWell(customBorder: const CircleBorder(), onTap: canSend ? say : null,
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
class _Compass extends StatefulWidget {
  const _Compass();
  @override
  State<_Compass> createState() => _CompassState();
}

class _CompassState extends State<_Compass> with SingleTickerProviderStateMixin {
  late final _motion = AnimationController(vsync: this, duration: const Duration(milliseconds: 1600));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (MediaQuery.disableAnimationsOf(context)) {
      _motion.reset();
    } else if (!_motion.isAnimating) {
      _motion.repeat();
    }
  }

  @override
  void dispose() {
    _motion.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => RotationTransition(
    key: const ValueKey('leadCompass'), turns: _motion,
    child: CustomPaint(size: const Size.square(18), painter: _CompassPainter(context.palette.accent)));
}

// Same 16-unit path, blade opacities and rotation as leadCompass in core.js.
class _CompassPainter extends CustomPainter {
  const _CompassPainter(this.color);
  final Color color;
  @override
  void paint(Canvas canvas, Size size) {
    final blade = Path()
      ..moveTo(6.2,5.2)
      ..cubicTo(5.6,3.3,7.3,.8,9.8,.6)
      ..cubicTo(11.2,.5,11.6,1.7,10.7,2.6)
      ..lineTo(8.3,5.5)
      ..cubicTo(7.5,6.4,6.5,6.1,6.2,5.2)
      ..close();
    canvas.save();
    canvas.scale(size.width / 16);
    final paint = Paint()..color = color;
    canvas.drawCircle(const Offset(8,8),1.2,paint);
    for (final alpha in const [1.0,.74,.48]) {
      canvas.drawPath(blade, paint..color = color.withValues(alpha: alpha));
      canvas.translate(8,8);
      canvas.rotate(2 * pi / 3);
      canvas.translate(-8,-8);
    }
    canvas.restore();
  }
  @override
  bool shouldRepaint(_CompassPainter oldDelegate) => color != oldDelegate.color;
}

class _Working extends StatelessWidget {
  const _Working({super.key, required this.text, required this.thinking});
  final bool thinking;
  final String text;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Row(children: [
      if (thinking) ...[const _Compass(), const SizedBox(width: 8)],
      Expanded(child: Text(text, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.accent, fontWeight: FontWeight.w500))),
    ]));
  }
}

/// One followed conversation: where it stands, and since when.
/// The title takes the row's width first, up to two lines; under it a faint line carries the rest of the state
/// (the half after 「 · 」, or what 领航 did in a running one) and the time. On the right only the short state word and one button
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
    final (head, detail) = watchNote(item.note, stopping: stopping, running: item.status == 'running');
    final meta = [
      if (detail.isNotEmpty) TextSpan(text: detail, style: TextStyle(color: colour)),
      if (item.at != null) TextSpan(text: relativeTime(item.at!)),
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
/// The backend writes `等你 · 要你批一个操作`, `失败了`; for a running one (the spinner says it runs) only what 领航 did there,
/// `我批了它要做的操作` (faint line, no word on the right), or `正在停下`. Once 停下 was asked the word is 正在停下 even before the backend says so.
@visibleForTesting
(String, String) watchNote(String note, {bool stopping = false, bool running = false}) {
  if (running) return (stopping || note == '正在停下' ? '正在停下' : '', note == '正在停下' ? '' : note);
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
  const _Flow({required this.from, required this.to, this.arrow = '→', this.fromColour, this.toColour});
  final String from, to, arrow;
  /// A conversation's end carries its project's dot.
  final Color? fromColour, toColour;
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
    return Semantics(label: '$from $arrow $to', excludeSemantics: true, child: Row(mainAxisSize: MainAxisSize.min, children: [
      ...end(from, fromColour),
      Padding(padding: const EdgeInsets.symmetric(horizontal: 5), child: Text(arrow, style: TextStyle(color: palette.text3, fontSize: 12.5))),
      ...end(to, toColour),
    ]));
  }
}

/// A small link under a line of 领航's (查了什么, 打开对话, 撤回).
Widget _link(BuildContext context, String label, VoidCallback? onTap, {Color? colour}) => TextButton(
      onPressed: onTap,
      style: TextButton.styleFrom(minimumSize: const Size(0, 30), padding: const EdgeInsets.symmetric(horizontal: 8), visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap),
      child: Text(label, style: TextStyle(fontSize: 12.5, color: colour ?? context.palette.text2)),
    );

/// What a line 领航 settled keeps of how it came to it (查了什么): what the conversation asked, what 领航 looked at, what it said, the files it handed over, why.
class _Grounds extends StatelessWidget {
  const _Grounds({required this.item, required this.images});
  final LeadItem item;
  final UploadCache images;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    Widget part(String title, Widget body) => Padding(padding: const EdgeInsets.only(top: 6), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(title, style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w600)), const SizedBox(height: 2), body,
        ]));
    final small = TextStyle(color: palette.text2, fontSize: 13, height: 1.45);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (item.asked.isNotEmpty) part('${item.conversation} → $_lead', SelectableText(item.asked, style: small)),
      if (item.evidence.isNotEmpty) part('我进项目里看了', _Evidence(list: item.evidence)),
      if (item.said.isNotEmpty) part('$_lead → ${item.conversation}', SelectableText(item.said, style: small)),
      if (item.attachments.isNotEmpty) part('一起交过去的附件', _Files(paths: item.attachments, images: images)),
      if (item.reason.isNotEmpty) part('理由', SelectableText(item.reason, style: small)),
    ]);
  }
}

/// What opens under a row: set in from the row's dot, behind a faint rule.
Widget _under(BuildContext context, List<Widget> children) => Container(
      margin: const EdgeInsets.fromLTRB(3, 0, 0, 6), padding: const EdgeInsets.fromLTRB(10, 0, 0, 4),
      decoration: BoxDecoration(border: Border(left: BorderSide(color: context.palette.line, width: 1.5))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: children),
    );

/// What 领航 settled or saw and nothing is left to do about, as one flat row: the conversation and when, then what it did in its words
/// (two lines at most until opened), and under it what the AI sent back ([chips]). A tap opens it: what the user attached in that
/// conversation (said to be theirs), a settled line's 查了什么, and the way to the conversation.
class _QuietLine extends StatelessWidget {
  const _QuietLine({super.key, required this.item, required this.colour, required this.words, required this.open, required this.onToggle, required this.onOpen, required this.images, required this.client, this.chips, this.basis});
  final LeadItem item;
  final Color colour;
  final String words;
  final bool open;
  final VoidCallback onToggle, onOpen;
  final UploadCache images;
  final BackendClient client;
  final Widget? chips;
  /// What it went by, compact.
  final Widget? basis;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final own = _ownFiles(item);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Semantics(button: true, expanded: open, child: InkWell(
        key: ValueKey('quiet:${item.id}'), borderRadius: BorderRadius.circular(8), onTap: onToggle,
        child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            _Dot(colour: colour), const SizedBox(width: 6),
            // That it opens is said right after the name; the time ends the line, in one column with every row's.
            Expanded(child: Row(children: [
              Flexible(child: Text(item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600, fontSize: 13.5))),
              Padding(padding: const EdgeInsets.only(left: 2), child: Icon(open ? Icons.expand_more : Icons.chevron_right, size: 16, color: palette.text3)),
            ])),
            if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 8), child: _Time(time)),
          ]),
          Padding(padding: const EdgeInsets.only(left: 14, top: 1), child: Text(words, maxLines: open ? null : 2, overflow: open ? null : TextOverflow.ellipsis,
              style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45))),
        ])),
      )),
      if (basis != null) Padding(padding: const EdgeInsets.only(left: 14, bottom: 4), child: basis),
      if (chips != null) Padding(padding: const EdgeInsets.only(left: 14, bottom: 6), child: chips),
      if (open) _under(context, [
        if (own.isNotEmpty && item.projectId.isNotEmpty) _TurnFiles(item: item, client: client, ownOnly: true),
        if (item.type == 'did') _Grounds(item: item, images: images),
        _link(context, '打开对话', onOpen),
      ]),
    ]);
  }
}

/// A card that is settled, as one flat row that opens the card whole: the conversation and when, what was asked (one line), then who
/// settled it and with what (你说 / 你按建议定了 / 领航转过去; one dealt with in its own conversation only says so), and under it what the AI sent back.
class _ResolvedRow extends StatelessWidget {
  const _ResolvedRow({super.key, required this.item, required this.colour, required this.onOpen, this.flash = false, this.chips});
  final LeadItem item;
  final Color colour;
  final VoidCallback onOpen;
  /// Just jumped to: marked for a moment.
  final bool flash;
  final Widget? chips;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, resolved = item.resolved!;
    final answer = _plain(resolved.answer);
    final who = Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
      decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(5)),
      child: Text(resolved.who, style: TextStyle(color: palette.text2, fontSize: 11.5)),
    );
    return AnimatedContainer(duration: const Duration(milliseconds: 250),
        decoration: BoxDecoration(color: flash ? palette.amber.withValues(alpha: 0.14) : Colors.transparent, borderRadius: BorderRadius.circular(8)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Semantics(button: true, child: InkWell(
        key: ValueKey('resolved:${item.id}'), borderRadius: BorderRadius.circular(8), onTap: onOpen,
        child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            _Dot(colour: colour), const SizedBox(width: 6),
            Expanded(child: Text(item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 13.5))),
            if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 8), child: _Time(time)),
          ]),
          Padding(padding: const EdgeInsets.only(left: 14, top: 1), child: Text(_saidOf(item), maxLines: 1, overflow: TextOverflow.ellipsis,
              style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45))),
          Padding(padding: const EdgeInsets.only(left: 14, top: 3), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            who,
            if (answer.isNotEmpty) Expanded(child: Padding(padding: const EdgeInsets.only(left: 6), child: Text(answer, maxLines: 2, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: palette.text, fontSize: 13.5, fontWeight: FontWeight.w500, height: 1.35)))),
          ])),
        ])),
      )),
      if (chips != null) Padding(padding: const EdgeInsets.only(left: 14, bottom: 6), child: chips),
    ]));
  }
}

/// A conversation 领航 opened, as a block of its own: 已开新对话, then the conversation's name (a tap opens it) and what it was told;
/// under the block its time and what can be done with it, 撤回 last and apart.
class _StartBlock extends StatefulWidget {
  const _StartBlock({super.key, required this.item, required this.images, required this.client, required this.colour, required this.onOpen, required this.onUndo, this.basis});
  final LeadItem item;
  /// What it went by.
  final Widget? basis;
  final UploadCache images;
  final BackendClient client;
  final Color colour;
  final VoidCallback onOpen;
  final Future<bool> Function() onUndo;
  @override
  State<_StartBlock> createState() => _StartBlockState();
}

class _StartBlockState extends State<_StartBlock> {
  bool open = false, busy = false;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = widget.item;
    final name = TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 14, height: 1.4, decoration: item.undone ? TextDecoration.lineThrough : null);
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Container(
        padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
        decoration: BoxDecoration(
          color: Color.alphaBlend(palette.accent.withValues(alpha: 0.07), palette.fill),
          borderRadius: const BorderRadius.only(topLeft: Radius.circular(2), bottomLeft: Radius.circular(2), topRight: Radius.circular(10), bottomRight: Radius.circular(10)),
          border: Border(left: BorderSide(color: palette.accent, width: 2.5)),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(Icons.edit_square, size: 13, color: palette.accent), const SizedBox(width: 4),
              Text('已开新对话', style: TextStyle(color: palette.accent, fontWeight: FontWeight.w600, fontSize: 12.5)),
            ]),
            if (item.undone) Text('已撤回', style: TextStyle(color: palette.text3, fontSize: 12)),
          ]),
          const SizedBox(height: 4),
          InkWell(
            key: const ValueKey('startedConversation'), borderRadius: BorderRadius.circular(6), onTap: widget.onOpen,
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              _Dot(colour: widget.colour), const SizedBox(width: 6),
              Flexible(child: Text(item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis, style: name)),
            ]),
          ),
          if (item.said.isNotEmpty || item.attachments.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(
              '${_clip(item.said, 140)}${item.attachments.isEmpty ? '' : '（带了 ${item.attachments.length} 个附件）'}', maxLines: 3, overflow: TextOverflow.ellipsis,
              style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45))),
        ]),
      ),
      if (widget.basis case final basis?) Padding(padding: const EdgeInsets.only(top: 4), child: basis),
      Row(children: [
        if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(right: 4), child: _Time(time)),
        _link(context, open ? '收起' : '查了什么', () => setState(() => open = !open)),
        const Spacer(),
        if (item.canUndo)
          _link(context, '撤回', busy ? null : () async {
            setState(() => busy = true);
            await widget.onUndo();
            if (mounted) setState(() => busy = false);
          }, colour: palette.red),
      ]),
      if (open) _under(context, [_Grounds(item: item, images: widget.images)]),
    ]));
  }
}

/// What 领航 settled by itself and can still be taken back (or was): whose words went to whom, what it did, and under it its time,
/// 查了什么, the way to the conversation and 撤回.
class _DidRow extends StatefulWidget {
  const _DidRow({super.key, required this.item, required this.images, required this.colour, required this.onOpen, required this.onUndo, this.onAmend, this.basis});
  final LeadItem item;
  /// What it went by.
  final Widget? basis;
  final UploadCache images;
  final Color colour;
  final VoidCallback onOpen;
  final Future<bool> Function() onUndo;
  /// 改口 on words 领航 sent by itself, 还是要做 on an offer it left alone; null where neither applies (any more).
  final Future<void> Function()? onAmend;
  @override
  State<_DidRow> createState() => _DidRowState();
}

class _DidRowState extends State<_DidRow> {
  bool open = false, busy = false;

  /// Which way the words went (as the desktop's DID): it asked and 领航 answered, or 领航 told it.
  static String way(LeadItem item) => const {'approve', 'answer', 'accept'}.contains(item.action) ? 'both' : const {'reply', 'stop', 'send'}.contains(item.action) ? 'out' : 'in';

  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = widget.item;
    final flow = way(item) == 'out' ? _Flow(from: _lead, to: item.conversation, toColour: widget.colour)
        : _Flow(from: item.conversation, fromColour: widget.colour, to: _lead, arrow: way(item) == 'both' ? '⇄' : '→');
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        flow,
        Text(_didSaid(item), style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45, decoration: item.undone ? TextDecoration.lineThrough : null)),
        if (widget.basis case final basis?) Padding(padding: const EdgeInsets.only(top: 4), child: basis),
      ])),
      Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
        if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(right: 4), child: _Time(time)),
        if (item.undone) Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: Text('已撤回', style: TextStyle(color: palette.text3, fontSize: 12))),
        _link(context, open ? '收起' : '查了什么', () => setState(() => open = !open)),
        _link(context, '打开对话', widget.onOpen),
        if (item.canUndo)
          _link(context, '撤回', busy ? null : () async {
            setState(() => busy = true);
            await widget.onUndo();
            if (mounted) setState(() => busy = false);
          }, colour: palette.red),
        if (widget.onAmend != null)
          _link(context, item.action == 'skip' ? '还是要做' : '改口', busy ? null : () async {
            setState(() => busy = true);
            await widget.onAmend!();
            if (mounted) setState(() => busy = false);
          }, colour: palette.red),
      ]),
      if (open) _under(context, [_Grounds(item: item, images: widget.images)]),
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
  const _AskCard({super.key, required this.item, required this.colour, required this.picked, required this.onOpen, required this.onAnswer, required this.onAgree, this.onType, this.onJump, this.onKnown, this.files, this.ruleTicked = false, this.onRule, this.basis});
  final LeadItem item;
  /// What its view went by.
  final Widget? basis;
  /// The files of the turn it is about.
  final Widget? files;
  final Color colour;
  final Map<String, Set<String>> picked;
  final VoidCallback onOpen;
  final LeadAnswer onAnswer;
  final Future<void> Function() onAgree;
  /// 打字回它 (null on a card that takes no words of the user's own).
  final VoidCallback? onType;
  /// 跳到对话里那一句 (null where the card has no line in the thread).
  final VoidCallback? onJump;
  /// 我知道了: it leaves 等你, still answerable in the thread (null where it cannot be waved off).
  final VoidCallback? onKnown;
  /// 这类以后直接批 on an approval card that has a rule: whether it is ticked, and ticking it (null where nothing can be answered).
  final bool ruleTicked;
  final ValueChanged<bool>? onRule;
  @override
  State<_AskCard> createState() => _AskCardState();
}

class _AskCardState extends State<_AskCard> {
  bool busy = false, quote = false, evidence = false, raw = false;
  Map<String, Set<String>> get picked => widget.picked;

  Future<void> _answer({String? answer, Map<String, String>? answers}) async {
    setState(() => busy = true);
    await widget.onAnswer(answer: answer, answers: answers);
    if (mounted) setState(() => busy = false);
  }

  static const _titles = {'approval': '要做一个操作，等你批准', 'question': '问你', 'finished': '停下来等你', 'job': '一件活等你定', 'failed': '这一轮失败了', 'project': '确认建项目', 'schedule': '定时', 'grant': '要不要授权', 'tool': '要调用外部工具'};
  static const _icons = {'grant': Icons.verified_user_outlined, 'tool': Icons.extension_outlined, 'approval': Icons.shield_outlined, 'question': Icons.help_outline, 'finished': Icons.chat_bubble_outline, 'job': Icons.task_alt, 'failed': Icons.error_outline, 'project': Icons.create_new_folder_outlined, 'schedule': Icons.alarm};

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
      // 领航's plain words lead when it wrote them; what the conversation itself wanted waits folded below (它原本要做的).
      if (item.title.isNotEmpty) SelectableText(item.title, style: text.copyWith(fontWeight: FontWeight.w600)) else SelectableText(_askedOf(item), style: text),
      if (widget.files case final files?) Padding(padding: const EdgeInsets.only(top: 8), child: files),
      if (why.isNotEmpty) mine(item.open ? '为什么问你' : '当时为什么问你', why),
      ?_playNote(item, palette),
      if (item.lean.isNotEmpty) mine('我的建议', item.lean),
      if (widget.basis case final basis?) Padding(padding: const EdgeInsets.only(top: 6), child: basis),
      if (item.open && item.questions.isNotEmpty) ..._questions(palette),
      // What the tick offers, whole: recorded only when the user gives the answer it belongs to with it ticked.
      if (item.tick case final tick? when item.open && widget.onRule != null)
        Padding(padding: const EdgeInsets.only(top: 6), child: InkWell(
          key: const ValueKey('ruleTick'), borderRadius: BorderRadius.circular(8), onTap: busy ? null : () => widget.onRule!(!widget.ruleTicked),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Padding(padding: const EdgeInsets.only(top: 2, right: 8), child: Icon(widget.ruleTicked ? Icons.check_box : Icons.check_box_outline_blank, size: 18, color: widget.ruleTicked ? palette.accent : palette.text3)),
            Expanded(child: Text.rich(TextSpan(children: [
              TextSpan(text: tick.lead, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
              TextSpan(text: tick.text),
              if (tick.note.isNotEmpty) TextSpan(text: '\n${tick.note}', style: TextStyle(color: palette.text3, fontSize: 12)),
            ]), style: TextStyle(color: palette.text2, fontSize: 13, height: 1.5))),
          ]),
        )),
      if (item.title.isNotEmpty) ...[
        toggle('它原本要做的', raw, () => setState(() => raw = !raw)),
        if (raw) SelectableText(_askedOf(item), style: TextStyle(color: palette.text2, fontSize: 13, height: 1.5)),
      ],
      if (original.isNotEmpty) ...[
        toggle('它的原话', quote, () => setState(() => quote = !quote)),
        if (quote)
          Answer(text: original),
      ],
      // A job's card: what the independent reviewer wrote, open, since it is what the user decides on.
      if (item.review.isNotEmpty) ...[
        Padding(padding: const EdgeInsets.only(top: 8, bottom: 2), child: Text('复审意见', key: const ValueKey('reviewHead'), style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600, fontSize: 13))),
        Answer(text: item.review),
      ],
      if (item.evidence.isNotEmpty) ...[
        toggle('我看了项目里 ${item.evidence.length} 处', evidence, () => setState(() => evidence = !evidence)),
        if (evidence) _Evidence(list: item.evidence),
      ],
      if (item.resolved != null)
        Padding(padding: const EdgeInsets.only(top: 8), child: Text(item.resolved!.by == 'elsewhere' ? '已经在对话里处理了' : '${item.resolved!.who}：${item.resolved!.answer}',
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
      // 领航's view is one of the answers: that one says so (建议), and there is no second button for it.
      final lean = _plain(item.lean);
      bool leansTo(String option) => lean.isNotEmpty && lean.startsWith(option);
      Widget label(String option) => leansTo(option)
          ? Row(mainAxisSize: MainAxisSize.min, children: [Text(option), const SizedBox(width: 6), const Text('建议', style: TextStyle(fontSize: 11))])
          : Text(option);
      actions.addAll([
        if (count > 0)
          FilledButton(onPressed: busy || answers.length != count ? null : () => _answer(answers: answers),
              child: Text(count > 1 ? '提交回答（${answers.length}/$count）' : '就这样回它')),
        // The first answer the card gives leads, unless its questions do; 我去看 never does.
        for (final (index, option) in given.indexed)
          index == 0 && count == 0
              ? FilledButton(onPressed: busy ? null : () => _answer(answer: option), child: label(option))
              : OutlinedButton(onPressed: busy ? null : () => _answer(answer: option), child: label(option)),
        // 领航's own view carried out: by picking what it leans to, or by taking its view as the answer (`follow`).
        if (_leaning(item)) plain('都按你说的办', () => _answer(answers: _leanAnswers(item)))
        // 按建议办 only where the card gives no answer of its own but 我去看 (as the backend takes `follow`): where it does, the view is one of those.
        else if (item.free && item.lean.isNotEmpty && count == 0 && given.isEmpty) plain('按建议办', widget.onAgree),
        if (widget.onType != null) TextButton(onPressed: busy ? null : widget.onType, child: const Text('打字回它')),
        if (item.options.contains(leadMine)) TextButton(onPressed: busy ? null : () => _answer(answer: leadMine), child: const Text(leadMine)),
      ]);
    }
    final card = ActionCard(icon: _icons[item.kind] ?? Icons.flag_outlined, title: item.open && item.dismissed ? '已收起' : _titles[item.kind] ?? '等你', subtitle: item.projectId, body: body, actions: actions, palette: palette);
    // 我知道了 stands apart from the answers, under a dashed line, saying what it does: it only puts the reminder away.
    final known = item.open && widget.onKnown != null;
    return Opacity(
      opacity: item.open ? 1 : 0.72,
      child: !known ? card : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        card,
        CustomPaint(size: const Size.fromHeight(1), painter: _Dashes(palette.line)),
        Padding(padding: const EdgeInsets.only(top: 6), child: Row(children: [
          OutlinedButton(key: ValueKey('known:${item.id}'), onPressed: busy ? null : widget.onKnown, child: const Text('我知道了')),
          const SizedBox(width: 10),
          Expanded(child: Text('只收起提醒，不算办完；它有新动静会再提醒你，收起后在「已收起」里还能回。', style: TextStyle(color: palette.text3, fontSize: 12, height: 1.45))),
        ])),
      ]),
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
              TextSpan(text: '我的建议  ', style: TextStyle(color: palette.accent, fontWeight: FontWeight.w600, fontSize: 12)),
              TextSpan(text: question.lean),
            ]), style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45))),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final (index, option) in question.options.indexed)
              ChoiceChip(
                // Its first option is the one 领航 would pick, when it has a view on this question: marked so, as on the desktop.
                label: question.lean.isNotEmpty && index == 0
                    ? Row(mainAxisSize: MainAxisSize.min, children: [Text(option.label), const SizedBox(width: 6), const Text('建议', style: TextStyle(fontSize: 11))])
                    : Text(option.label), tooltip: option.description.isEmpty ? null : option.description,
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

/// A dashed rule across the width.
class _Dashes extends CustomPainter {
  const _Dashes(this.colour);
  final Color colour;
  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()..color = colour..strokeWidth = 1;
    for (double x = 0; x < size.width; x += 7) {
      canvas.drawLine(Offset(x, 0.5), Offset(min(x + 4, size.width), 0.5), paint);
    }
  }
  @override
  bool shouldRepaint(_Dashes old) => old.colour != colour;
}

/// A thing that waits, in 等你 / 在跑's sheet: whose it is, what it asks, 领航's view, the answers one tap gives, and 其他回法 ›.
class _QuickCard extends StatelessWidget {
  const _QuickCard({super.key, required this.item, required this.colour, required this.answers, required this.onOther, this.onOpen, this.basis, this.onLook});
  final LeadItem item;
  /// What its view went by, compact.
  final Widget? basis;
  final Color colour;
  final List<Widget> answers;
  /// 其他回法: the card whole, in place of this sheet.
  final VoidCallback onOther;
  /// The conversation it is about (null for a card about none).
  final VoidCallback? onOpen;
  /// 看看 ›: the card in the thread, in place of every answer here (a grant card is answered only there).
  final VoidCallback? onLook;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final lean = _plain(item.lean);
    return Container(
      margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
      decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(12)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          _Dot(colour: colour), const SizedBox(width: 6),
          Expanded(child: Row(children: [
            Flexible(child: InkWell(onTap: onOpen, child: Text(item.conversation.isEmpty ? '领航' : item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: palette.text2, fontSize: 12.5, fontWeight: FontWeight.w600)))),
            const SizedBox(width: 8),
            Text(_kinds[item.kind] ?? '等你', style: TextStyle(color: item.kind == 'failed' ? palette.red : palette.amber, fontSize: 12)),
          ])),
          const SizedBox(width: 8),
          if (item.at != null) Text(relativeTime(item.at!), style: TextStyle(color: palette.text3, fontSize: 12)),
        ]),
        Padding(padding: const EdgeInsets.only(top: 4), child: Text(item.title.isNotEmpty ? item.title : _clip(_saidOf(item), 120),
            maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w600, height: 1.45))),
        ?_playNote(item, palette),
        if (lean.isNotEmpty)
          Padding(padding: const EdgeInsets.only(top: 4), child: Text.rich(TextSpan(children: [
            TextSpan(text: '建议  ', style: TextStyle(color: palette.accent, fontWeight: FontWeight.w600, fontSize: 12)),
            TextSpan(text: lean),
          ]), maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45))),
        if (basis != null) Padding(padding: const EdgeInsets.only(top: 4), child: basis),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          if (onLook != null)
            TextButton(key: ValueKey('look:${item.id}'), onPressed: onLook,
                style: TextButton.styleFrom(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap, minimumSize: const Size(0, 32), foregroundColor: palette.text2),
                child: const Text('看看 ›'))
          else ...[
          ...answers,
          TextButton(key: ValueKey('other:${item.id}'), onPressed: onOther,
              style: TextButton.styleFrom(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap, minimumSize: const Size(0, 32), foregroundColor: palette.text2),
              child: const Text('其他回法 ›')),
          ],
        ]),
      ]),
    );
  }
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
  const _Relayed({required this.text, required this.conversation, required this.onReplyTo, this.time});
  final String text;
  final String conversation;
  final DateTime? time;
  final VoidCallback onReplyTo;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final stamp = _stamp(time);
    return Padding(padding: const EdgeInsets.only(top: 4), child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
      Container(
        key: const ValueKey('relayed'),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
        decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(12)),
        child: SelectableText(text, style: TextStyle(color: palette.text, fontSize: 14.5, height: 1.55))),
      // Bottom-left under the bubble: its time first, then which card it answers (shrinking first when narrow).
      Padding(padding: const EdgeInsets.only(top: 2), child: Row(mainAxisSize: MainAxisSize.min, children: [
        if (stamp != null) Padding(padding: const EdgeInsets.only(right: 4), child: _Time(stamp)),
        Flexible(child: Tooltip(message: '跳到那句问话', child: InkWell(key: const ValueKey('replyTo'), onTap: onReplyTo, borderRadius: BorderRadius.circular(6),
            child: Padding(padding: EdgeInsets.fromLTRB(stamp == null ? 12 : 4, 2, 8, 2),
                child: Text('回复 · $conversation', maxLines: 1, softWrap: false, overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: palette.text3, fontSize: 12)))))),
      ])),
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

/// Something 领航 handed to the user that still waits (waved off or not), in the thread where it came up: whose words they are, a line in
/// 领航's words, and the bar that opens it in 等你's sheet. Nothing is answered here. (Once settled it is a [_ResolvedRow].)
class _AskLine extends StatelessWidget {
  const _AskLine({super.key, required this.item, required this.flow, required this.colour, required this.onOpen, this.flash = false, this.files, this.basis});
  final LeadItem item;
  /// What its view went by, compact.
  final Widget? basis;
  /// The files of the turn it is about.
  final Widget? files;
  /// Just jumped to: marked for a moment.
  final bool flash;
  final _Flow flow;
  final Color colour;
  final VoidCallback onOpen;

  static const _marks = {'approval': Icons.shield_outlined, 'question': Icons.help_outline, 'finished': Icons.help_outline, 'job': Icons.call_merge, 'failed': Icons.error_outline, 'project': Icons.create_new_folder_outlined, 'schedule': Icons.alarm};

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final why = _old(item) ? '' : item.why;
    final state = item.archived ? '对话已归档 · 不算等你的事 · 点开对话'
        // Waved off with 我知道了: at rest, still answerable from its card.
        : item.dismissed ? '已收起 · 点开还能回它'
        : [_kinds[item.kind] ?? '等你', if (item.questions.isNotEmpty) '${item.questions.length} 件待定', if (item.evidence.isNotEmpty) '我查了 ${item.evidence.length} 处', '点开处理'].join(' · ');
    final mark = item.archived || item.dismissed ? palette.text3 : item.kind == 'failed' ? palette.red : palette.amber;
    final bar = Material(color: palette.surface, borderRadius: BorderRadius.circular(12), elevation: 0.6, shadowColor: Colors.black26, child: InkWell(
      onTap: onOpen, borderRadius: BorderRadius.circular(12),
      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8), child: Row(children: [
        Container(width: 30, height: 30, decoration: BoxDecoration(color: mark.withValues(alpha: 0.13), borderRadius: BorderRadius.circular(8)),
            child: Icon(_marks[item.kind] ?? Icons.flag_outlined, size: 16, color: mark)),
        const SizedBox(width: 10),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            _Dot(colour: colour), const SizedBox(width: 6),
            Flexible(child: Text(item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 14))),
          ]),
          Text(state, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12)),
        ])),
        Icon(Icons.chevron_right, size: 18, color: palette.text3),
      ])),
    ));
    return AnimatedContainer(duration: const Duration(milliseconds: 250),
        decoration: BoxDecoration(color: flash ? palette.amber.withValues(alpha: 0.14) : Colors.transparent, borderRadius: BorderRadius.circular(12)),
        child: _LeadMark(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      flow,
      // 领航's plain words stand alone; only what was asked as it came gets the kind's lead-in (as on the desktop).
      Text((item.title.isNotEmpty ? '' : _leads[item.kind] ?? '') + _clip(_saidOf(item), 140), style: TextStyle(color: palette.text, fontSize: 14.5, height: 1.5)),
      if (why.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(_clip(why, 140), style: TextStyle(color: palette.amber, fontSize: 13, height: 1.45))),
      ?_playNote(item, palette),
      if (basis != null) Padding(padding: const EdgeInsets.only(top: 4), child: basis),
      if (files != null) Padding(padding: const EdgeInsets.only(top: 6), child: files),
      const SizedBox(height: 8),
      bar,
      if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(top: 4), child: _Time(time)),
    ])));
  }
}

/// The files of the turn a line of 领航's is about, from that conversation's project. What its AI sent (CF_SEND) opens as a preview to save
/// it from, as a sent file does in the conversation: [small] under a row of the thread (a small chip each, and nothing else), else a chip
/// with its path on a card. What the user attached there (its uploads) is theirs, not something handed over: never under a row, and on a
/// card (or alone, [ownOnly]) under a line that says so.
class _TurnFiles extends StatelessWidget {
  const _TurnFiles({required this.item, required this.client, this.small = false, this.ownOnly = false});
  final LeadItem item;
  final BackendClient client;
  final bool small, ownOnly;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final sent = ownOnly ? const <String>[] : _sentFiles(item), own = small ? const <String>[] : _ownFiles(item);
    void open(String path) => openFile(context, name: path.split('/').last, load: () => client.sentFilePreview(item.turnId, path), read: () => client.sentFile(item.turnId, path));
    Widget chip(String path) => Semantics(button: true, label: '预览 ${path.split('/').last}', excludeSemantics: true, child: InkWell(
          key: ValueKey('sentChip:$path'), borderRadius: BorderRadius.circular(7), onTap: () => open(path),
          child: Container(
            constraints: const BoxConstraints(maxWidth: 240), padding: const EdgeInsets.fromLTRB(7, 3, 9, 3),
            decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(7), border: Border.all(color: palette.line)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              Icon(isImageUpload(path) ? Icons.image_outlined : Icons.insert_drive_file_outlined, size: 13, color: palette.text3), const SizedBox(width: 5),
              Flexible(child: Text(path.split('/').last, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 12.5))),
            ]),
          ),
        ));
    return Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
      if (sent.isNotEmpty) Wrap(spacing: 6, runSpacing: 6, children: [
        for (final path in sent)
          small ? chip(path) : FileChip(name: path.split('/').last, detail: path, height: 44, maxWidth: 300, onTap: () => open(path)),
      ]),
      if (own.isNotEmpty) ...[
        Padding(padding: EdgeInsets.only(top: sent.isEmpty ? 0 : 8, bottom: 4), child: Text('你在那个对话里贴的', style: TextStyle(color: palette.text3, fontSize: 11.5))),
        Wrap(spacing: 6, runSpacing: 6, children: [
          for (final path in own) FileChip(name: uploadName(path), detail: '附件', height: 44, maxWidth: 300, onTap: () => openUpload(context, client, item.projectId, path)),
        ]),
      ],
    ]);
  }
}

/// A day as the 授权 grid and grant cards write it: MM-DD, on the workspace's clock.
String _day(DateTime time) {
  final wall = wallTime(time);
  return '${wall.month.toString().padLeft(2, '0')}-${wall.day.toString().padLeft(2, '0')}';
}

/// One cell of the 授权 grid: the kind of thing, 直接办 / 先问你 (跟所有项目 where the project row goes by 所有项目), and a faint line with how
/// its numbers went, when it last did one, until when, why it went back or that its own setting ran out, and whether a card waits.
/// [open]: 授权 (with [days]), 收回 and 跟所有项目 under it.
class _GrantRow extends StatelessWidget {
  const _GrantRow({super.key, required this.cellKey, required this.project, required this.cell, required this.label, required this.onTap,
      required this.onGrant, required this.onRevoke, required this.onReset, this.open = false, this.focus = false, this.days});
  final String cellKey, project, label;
  final LeadGrantCell cell;
  final bool open, focus;
  final TextEditingController? days;
  final VoidCallback onTap, onGrant, onRevoke, onReset;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final colour = cell.direct ? palette.green : palette.text2;
    final meta = [
      if (project.isNotEmpty && cell.inherited) '跟所有项目',
      if (cell.total > 0) '一致 ${cell.agree}/${cell.total}',
      if (cell.lastUsed case final used?) '上次用到 ${relativeTime(used)}',
      if (cell.direct && cell.expires != null) '到 ${_day(cell.expires!)}',
      if (cell.declined == 'never') '你说过这类别提'
      else if (DateTime.tryParse(cell.declined) case final until?) '${_day(until)} 前先不提',
    ];
    final warn = [
      if (cell.downgraded && cell.reason.isNotEmpty) '降回先问你：${cell.reason}',
      if (cell.expired != null) '已过期',
      if (project.isNotEmpty && cell.from == 'own' && !cell.direct && !cell.downgraded) '这个项目单独收回了',
      if (cell.offered.isNotEmpty) '等你点授权',
    ];
    Widget button(String label, VoidCallback run, {required String key, bool lead = false}) {
      final style = (lead ? FilledButton.styleFrom : OutlinedButton.styleFrom)(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          minimumSize: const Size(0, 32), padding: const EdgeInsets.symmetric(horizontal: 12));
      return lead ? FilledButton(key: ValueKey('$key:$cellKey'), style: style, onPressed: run, child: Text(label))
          : OutlinedButton(key: ValueKey('$key:$cellKey'), style: style, onPressed: run, child: Text(label));
    }
    return Container(
      margin: const EdgeInsets.only(top: 4),
      decoration: BoxDecoration(color: focus ? palette.accent.withValues(alpha: 0.08) : palette.fill, borderRadius: BorderRadius.circular(10),
          border: focus ? Border.all(color: palette.accent.withValues(alpha: 0.4)) : null),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        InkWell(
          key: ValueKey('grantRow:$cellKey'), borderRadius: BorderRadius.circular(10), onTap: onTap,
          child: Padding(padding: const EdgeInsets.fromLTRB(10, 8, 10, 8), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Expanded(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w500))),
              const SizedBox(width: 8),
              Text(cell.direct ? '直接办' : '先问你', key: ValueKey('grantLevel:$cellKey'), style: TextStyle(color: colour, fontSize: 13, fontWeight: FontWeight.w600)),
              Icon(open ? Icons.expand_less : Icons.expand_more, size: 18, color: palette.text3),
            ]),
            if (meta.isNotEmpty || warn.isNotEmpty)
              Padding(padding: const EdgeInsets.only(top: 2), child: Text.rich(TextSpan(children: [
                TextSpan(text: meta.join(' · ')),
                if (warn.isNotEmpty) TextSpan(text: '${meta.isEmpty ? '' : ' · '}${warn.join(' · ')}', style: TextStyle(color: palette.amber)),
              ]), key: ValueKey('grantMeta:$cellKey'), style: TextStyle(color: palette.text3, fontSize: 12, height: 1.45))),
          ])),
        ),
        if (open && days != null)
          Padding(padding: const EdgeInsets.fromLTRB(10, 0, 10, 10), child: Wrap(spacing: 8, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
            SizedBox(width: 92, child: TextField(key: ValueKey('grantDays:$cellKey'), controller: days, keyboardType: TextInputType.number,
                style: TextStyle(color: palette.text, fontSize: 14),
                decoration: InputDecoration(isDense: true, hintText: '天数', suffixText: '天', filled: true, fillColor: palette.surface,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: palette.line))))),
            button('授权', onGrant, key: 'grantYes', lead: true),
            if (cell.direct) button('收回', onRevoke, key: 'grantRevoke'),
            if (project.isNotEmpty && cell.own) button('跟所有项目', onReset, key: 'grantReset'),
            Text('天数空着就不限期', style: TextStyle(color: palette.text3, fontSize: 11.5)),
          ])),
      ]),
    );
  }
}

/// 要不要授权: a card of 领航's own in the thread, answered right here with the answers it gives (授权 · 再看看 · 这类别提, or 授权 · 取消).
/// Only the user raises a cell; nothing else answers it (no 按建议办, no words).
class _GrantCard extends StatefulWidget {
  const _GrantCard({super.key, required this.item, required this.flow, required this.scope, required this.label, required this.onAnswer, this.basis, this.flash = false});
  final LeadItem item;
  final _Flow flow;
  /// The cell it offers: the project's name (or 所有项目) and the kind of thing, in the backend's words.
  final String scope, label;
  final Widget? basis;
  /// Just jumped to: marked for a moment.
  final bool flash;
  final Future<bool> Function(String answer) onAnswer;
  @override
  State<_GrantCard> createState() => _GrantCardState();
}

class _GrantCardState extends State<_GrantCard> {
  bool busy = false;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = widget.item, grant = item.grant;
    final facts = [
      if (widget.label.isNotEmpty) '${widget.scope} ×「${widget.label}」',
      if (grant?.expires case final until?) '到 ${_day(until)}',
      if (grant != null && grant.upgrade && grant.total > 0) '一致 ${grant.agree}/${grant.total}',
    ];
    Future<void> answer(String option) async {
      setState(() => busy = true);
      await widget.onAnswer(option);
      if (mounted) setState(() => busy = false);
    }
    return AnimatedContainer(duration: const Duration(milliseconds: 250),
        decoration: BoxDecoration(color: widget.flash ? palette.amber.withValues(alpha: 0.14) : Colors.transparent, borderRadius: BorderRadius.circular(12)),
        child: _LeadMark(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          widget.flow,
          Container(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
            decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: palette.amber.withValues(alpha: 0.45))),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(Icons.verified_user_outlined, size: 16, color: palette.amber), const SizedBox(width: 6),
                Text(_kinds['grant']!, style: TextStyle(color: palette.amber, fontSize: 12.5, fontWeight: FontWeight.w600)),
              ]),
              const SizedBox(height: 4),
              Text(item.title.isNotEmpty ? item.title : item.conversation, style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w600, height: 1.45)),
              if (item.asked.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(item.asked, style: TextStyle(color: palette.text2, fontSize: 13.5, height: 1.5))),
              if (item.why.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(item.why, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.45))),
              if (facts.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(facts.join(' · '), style: TextStyle(color: palette.text3, fontSize: 12))),
              if (widget.basis case final basis?) Padding(padding: const EdgeInsets.only(top: 4), child: basis),
              const SizedBox(height: 8),
              Wrap(spacing: 8, runSpacing: 6, children: [
                for (final (index, option) in item.options.indexed)
                  index == 0
                      ? FilledButton(key: ValueKey('grantAnswer:${item.id}:$option'), style: FilledButton.styleFrom(visualDensity: VisualDensity.compact), onPressed: busy ? null : () => answer(option), child: Text(option))
                      : OutlinedButton(key: ValueKey('grantAnswer:${item.id}:$option'), style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact), onPressed: busy ? null : () => answer(option), child: Text(option)),
              ]),
            ]),
          ),
          if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(top: 4), child: _Time(time)),
        ])));
  }
}

const _basisKinds = {'rule': '授权', 'grant': '授权', 'judgment': '判断', 'fact': '事实', 'playbook': '打法'};

/// What a line went by (its basis), as chips: the kind (授权 / 判断 / 事实) and the words, cut short; one deleted since says so, muted.
/// [compact]: only the first and +N, which unfolds the rest (where a row has little room). A tap on one still there opens it in ⋯.
class _BasisChips extends StatefulWidget {
  const _BasisChips({super.key, required this.list, required this.onTap, this.compact = false});
  final List<LeadBasis> list;
  final bool compact;
  final ValueChanged<LeadBasis> onTap;
  @override
  State<_BasisChips> createState() => _BasisChipsState();
}

class _BasisChipsState extends State<_BasisChips> {
  bool all = false;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final folded = widget.compact && !all && widget.list.length > 1;
    final shown = folded ? widget.list.take(1) : widget.list;
    Color colour(LeadBasis basis) => basis.gone ? palette.text3 : basis.kind == 'fact' ? palette.green : basis.kind == 'rule' ? palette.amber : palette.accent;
    Widget chip(LeadBasis basis) => Material(color: palette.fill, borderRadius: BorderRadius.circular(6), child: InkWell(
          key: ValueKey('basisChip:${basis.ref}'), borderRadius: BorderRadius.circular(6), onTap: basis.gone ? null : () => widget.onTap(basis),
          child: Container(constraints: const BoxConstraints(maxWidth: 240), padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text.rich(TextSpan(children: [
            TextSpan(text: '${_basisKinds[basis.kind] ?? basis.kind} ', style: TextStyle(color: colour(basis), fontWeight: FontWeight.w600)),
            TextSpan(text: _clip(basis.text, 24), style: TextStyle(color: basis.gone ? palette.text3 : palette.text2, decoration: basis.gone ? TextDecoration.lineThrough : null)),
            if (basis.gone) TextSpan(text: ' 依据已删除', style: TextStyle(color: palette.text3)),
          ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 12))),
        ));
    return Wrap(spacing: 5, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
      Text('依据', style: TextStyle(color: palette.text3, fontSize: 12)),
      for (final basis in shown) chip(basis),
      if (folded)
        Material(color: palette.fill, borderRadius: BorderRadius.circular(6), child: InkWell(
          key: const ValueKey('basisMore'), borderRadius: BorderRadius.circular(6), onTap: () => setState(() => all = true),
          child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text('+${widget.list.length - 1}', style: TextStyle(color: palette.text2, fontSize: 12))),
        )),
    ]);
  }
}

/// A 记住？ row part way through: rewritten (改一下), the scope picked, being sent. It belongs to the page, so a redraw keeps it.
class _RememberDraft extends ChangeNotifier {
  _RememberDraft(LeadItem item) : text = TextEditingController(text: item.text), why = TextEditingController(text: item.why), project = item.project;
  final TextEditingController text, why;
  String project;
  bool editing = false, busy = false;
  void change(VoidCallback run) {
    run();
    notifyListeners();
  }
  @override
  void dispose() {
    text.dispose();
    why.dispose();
    super.dispose();
  }
}

/// The 规矩 sheet's tabs: one row, each with how many it holds; the open one raised on the surface colour, as on the desktop (.lead-tabs).
class _RulesTabs extends StatelessWidget {
  const _RulesTabs({required this.tabs, required this.selected, required this.onSelected});
  final List<(String key, String label, int count)> tabs;
  final String selected;
  final ValueChanged<String> onSelected;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Container(
      padding: const EdgeInsets.all(2), decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(10)),
      child: Row(children: [
        for (final (key, label, count) in tabs)
          Expanded(child: Semantics(key: ValueKey('rulesTab:$key'), selected: key == selected, button: true, child: Material(
            color: key == selected ? palette.surface : Colors.transparent, borderRadius: BorderRadius.circular(8),
            elevation: key == selected ? 0.5 : 0, shadowColor: Colors.black26,
            child: InkWell(borderRadius: BorderRadius.circular(8), onTap: () => onSelected(key),
              child: SizedBox(height: 34, child: Center(child: FittedBox(fit: BoxFit.scaleDown, child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: Text.rich(TextSpan(children: [
                TextSpan(text: label, style: TextStyle(fontSize: 13.5, color: key == selected ? palette.text : palette.text2, fontWeight: key == selected ? FontWeight.w600 : FontWeight.w400)),
                TextSpan(text: ' $count', style: TextStyle(fontSize: 11.5, color: palette.text3)),
              ])))))))))),
      ]),
    );
  }
}

/// 范围 on a 记住？ row and on a memory being edited: a small button naming the scope chosen; a tap opens a menu under it,
/// 所有项目 first, then each project, the chosen one ticked (the 它记得的 filter puts 全部 before them). [id] keys the button; each entry is `[id]:<project>`.
/// [onChanged] null: it cannot be changed now (the row is being saved).
class _ScopePicker extends StatelessWidget {
  const _ScopePicker({required this.id, required this.scopes, required this.current, required this.name, required this.onChanged, this.maxWidth = 240, this.height = 28});
  final String id, current;
  /// The button's widest (the name chosen is cut short past it), and its height (36 beside the search, 28 among small buttons).
  final double maxWidth, height;
  final List<String> scopes;
  final String Function(String project) name;
  final ValueChanged<String>? onChanged;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, onChanged = this.onChanged;
    return Row(mainAxisSize: MainAxisSize.min, children: [
      ExcludeSemantics(child: Text('范围', style: TextStyle(color: palette.text3, fontSize: 12))),
      const SizedBox(width: 6),
      Flexible(child: Semantics(label: '范围', child: PopupMenuButton<String>(
        key: ValueKey(id), tooltip: '', enabled: onChanged != null, position: PopupMenuPosition.under, offset: const Offset(0, 4),
        // A plain list on the surface colour, as small as the names allow; many projects: it stays this tall and scrolls inside.
        constraints: const BoxConstraints(minWidth: 160, maxWidth: 240, maxHeight: 360), onSelected: onChanged,
        color: palette.surface, surfaceTintColor: Colors.transparent, elevation: 6, menuPadding: const EdgeInsets.symmetric(vertical: 4),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12), side: BorderSide(color: palette.line)),
        itemBuilder: (_) => [
          // The one chosen: its name in the accent colour with a small tick at the end (no shaded row).
          for (final project in scopes)
            PopupMenuItem<String>(key: ValueKey('$id:$project'), value: project, height: 40, padding: const EdgeInsets.symmetric(horizontal: 14),
                child: Semantics(selected: project == current, child: Row(children: [
                  Expanded(child: Text(name(project), maxLines: 1, overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 14, color: project == current ? palette.accent : palette.text, fontWeight: project == current ? FontWeight.w600 : FontWeight.w400))),
                  if (project == current) Padding(padding: const EdgeInsets.only(left: 8), child: Icon(Icons.check_rounded, key: const ValueKey('scopeChosen'), size: 16, color: palette.accent)),
                ]))),
        ],
        child: Container(
          height: height, constraints: BoxConstraints(maxWidth: maxWidth), padding: const EdgeInsets.only(left: 10, right: 6),
          decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(height >= 36 ? 10 : 8), border: Border.all(color: palette.line)),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Flexible(child: Text(name(current), maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: onChanged == null ? palette.text3 : palette.text, fontSize: height >= 36 ? 13.5 : 12.5))),
            const SizedBox(width: 2),
            Icon(Icons.keyboard_arrow_down_rounded, size: 16, color: palette.text3),
          ]),
        ),
      ))),
    ]);
  }
}

/// 记住？: a judgment 领航 offers to keep: its words, why, the scope (所有项目 or a project; the row's own at first), and 记住 / 改一下 / 不用.
/// Nothing is kept until 记住.
class _RememberRow extends StatelessWidget {
  const _RememberRow({required this.item, required this.draft, required this.scopes, required this.name, required this.onSave, required this.onSkip});
  final LeadItem item;
  final _RememberDraft draft;
  final List<String> scopes;
  final String Function(String project) name;
  final VoidCallback onSave, onSkip;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final small = TextStyle(color: palette.text2, fontSize: 13, height: 1.45);
    InputDecoration field(String hint) => InputDecoration(isDense: true, hintText: hint, filled: true, fillColor: palette.surface,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: palette.line)));
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 4), padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
      decoration: BoxDecoration(color: Color.alphaBlend(palette.accent.withValues(alpha: 0.06), palette.fill), borderRadius: BorderRadius.circular(12),
          border: Border.all(color: palette.accent.withValues(alpha: 0.3))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text.rich(TextSpan(children: [
          TextSpan(text: '记住？', style: TextStyle(color: palette.accent, fontWeight: FontWeight.w700, fontSize: 13)),
          if (item.fromText.isNotEmpty) TextSpan(text: '  来自「${item.fromText}」', style: TextStyle(color: palette.text3, fontSize: 12)),
        ]), maxLines: 1, overflow: TextOverflow.ellipsis),
        const SizedBox(height: 4),
        if (draft.editing) ...[
          TextField(key: ValueKey('rememberText:${item.id}'), controller: draft.text, minLines: 1, maxLines: 4, style: TextStyle(color: palette.text, fontSize: 14.5), decoration: field('以后怎么办')),
          const SizedBox(height: 6),
          TextField(key: ValueKey('rememberWhy:${item.id}'), controller: draft.why, minLines: 1, maxLines: 3, style: small, decoration: field('为什么（可不填）')),
        ] else ...[
          Text('以后：${item.text}', style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w600, height: 1.45)),
          Padding(padding: const EdgeInsets.only(top: 2), child: Text(item.why.isEmpty ? '理由：你没说，我不编' : '因为：${item.why}', style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45))),
        ],
        const SizedBox(height: 6),
        _ScopePicker(id: 'rememberScope:${item.id}', scopes: scopes, current: draft.project, name: name,
            onChanged: draft.busy ? null : (project) => draft.change(() => draft.project = project)),
        const SizedBox(height: 6),
        Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
          FilledButton(key: ValueKey('rememberSave:${item.id}'), onPressed: draft.busy ? null : onSave, style: FilledButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('记住')),
          TextButton(key: ValueKey('rememberEdit:${item.id}'), onPressed: draft.busy ? null : () => draft.change(() => draft.editing = !draft.editing),
              style: TextButton.styleFrom(visualDensity: VisualDensity.compact), child: Text(draft.editing ? '不改了' : '改一下')),
          OutlinedButton(key: ValueKey('rememberSkip:${item.id}'), onPressed: draft.busy ? null : onSkip, style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('不用')),
        ]),
        Text('记住的只用来给建议，不等于授权。', style: TextStyle(color: palette.text3, fontSize: 11.5)),
      ]),
    );
  }
}

/// A 记住？ settled: one quiet line, 记住了：… (and where it holds) or 没记：…; a 存成打法？ one: 存下了打法：… or 没存：….
class _RememberedLine extends StatelessWidget {
  const _RememberedLine({super.key, required this.item, required this.text, this.scope = '', this.playbook = false});
  final LeadItem item;
  final String text, scope;
  final bool playbook;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final saved = item.done == 'saved';
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text.rich(TextSpan(children: [
      TextSpan(text: playbook ? (saved ? '存下了打法：' : '没存：') : saved ? '记住了：' : '没记：', style: TextStyle(color: saved ? palette.accent : palette.text3, fontWeight: FontWeight.w600)),
      TextSpan(text: text),
      if (scope.isNotEmpty) TextSpan(text: ' · $scope', style: TextStyle(color: palette.text3, fontSize: 12)),
    ]), maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45)));
  }
}

/// A memory being edited in 它记得的: its words, why and project as changed so far.
class _MemoryDraft {
  _MemoryDraft(LeadMemory memory) : text = TextEditingController(text: memory.text), why = TextEditingController(text: memory.why), project = memory.project;
  final TextEditingController text, why;
  String project;
  void dispose() {
    text.dispose();
    why.dispose();
  }
}

/// One thing 领航 remembers in 它记得的: kind, project, words, why, how often it was used, a fact's check date (可能过时 once old), 改 / 删.
/// [draft]: being edited (its fields in place of the words).
class _MemoryRow extends StatelessWidget {
  const _MemoryRow({super.key, required this.memory, required this.name, required this.scopes, required this.onEdit, required this.onCancel, required this.onScope,
      required this.onSave, required this.onDelete, this.draft, this.focus = false});
  final LeadMemory memory;
  final String Function(String project) name;
  final List<String> scopes;
  final _MemoryDraft? draft;
  /// Opened from a basis chip: marked.
  final bool focus;
  final VoidCallback onEdit, onCancel, onSave, onDelete;
  final ValueChanged<String> onScope;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, draft = this.draft;
    final colour = memory.fact ? palette.green : palette.accent;
    final checked = memory.checked ?? memory.at;
    final stale = memory.stale;
    String day(DateTime time) { final wall = wallTime(time); return '${wall.month}月${wall.day}日'; }
    final meta = [
      '用过 ${memory.uses} 次',
      if (memory.fact && checked != null) '查证于 ${day(checked)}',
    ].join(' · ');
    InputDecoration field(String hint) => InputDecoration(isDense: true, hintText: hint, border: OutlineInputBorder(borderRadius: BorderRadius.circular(8)));
    Widget action(String label, VoidCallback onTap, {Key? key, Color? colour}) => TextButton(key: key, onPressed: onTap,
        style: TextButton.styleFrom(visualDensity: VisualDensity.compact, minimumSize: const Size(0, 28), padding: const EdgeInsets.symmetric(horizontal: 8), tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            foregroundColor: colour ?? palette.text2),
        child: Text(label, style: const TextStyle(fontSize: 13)));
    return Container(
      margin: const EdgeInsets.only(top: 6), padding: const EdgeInsets.fromLTRB(10, 8, 6, 8),
      decoration: BoxDecoration(color: focus ? palette.accent.withValues(alpha: 0.08) : palette.fill, borderRadius: BorderRadius.circular(10),
          border: focus ? Border.all(color: palette.accent.withValues(alpha: 0.4)) : null),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Container(padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1), decoration: BoxDecoration(color: colour.withValues(alpha: 0.13), borderRadius: BorderRadius.circular(4)),
              child: Text(memory.fact ? '事实' : '判断', style: TextStyle(color: colour, fontSize: 11.5, fontWeight: FontWeight.w600))),
          const SizedBox(width: 6),
          Expanded(child: Text(name(memory.project), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12))),
          if (draft == null) ...[
            action('改', onEdit, key: ValueKey('memoryEdit:${memory.id}')),
            action('删', onDelete, key: ValueKey('memoryDelete:${memory.id}'), colour: palette.red),
          ],
        ]),
        const SizedBox(height: 4),
        if (draft != null) ...[
          TextField(key: ValueKey('memoryText:${memory.id}'), controller: draft.text, minLines: 1, maxLines: 4, decoration: field('记的内容')),
          const SizedBox(height: 6),
          TextField(key: ValueKey('memoryWhy:${memory.id}'), controller: draft.why, minLines: 1, maxLines: 3, decoration: field(memory.fact ? '查的是什么（可不填）' : '为什么（可不填）')),
          const SizedBox(height: 6),
          _ScopePicker(id: 'memoryScope:${memory.id}', scopes: scopes, current: draft.project, name: name, onChanged: onScope),
          const SizedBox(height: 6),
          Row(children: [
            FilledButton(key: ValueKey('memorySave:${memory.id}'), onPressed: onSave, style: FilledButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('保存')),
            const SizedBox(width: 6),
            action('取消', onCancel),
          ]),
        ] else ...[
          Text(memory.text, style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w500, height: 1.45)),
          if (memory.why.isNotEmpty)
            Text('${memory.fact ? '查的是：' : '因为：'}${memory.why}', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.45)),
          if (memory.sourceText.isNotEmpty)
            Text('来自：${memory.sourceText}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12, height: 1.45)),
          Padding(padding: const EdgeInsets.only(top: 2), child: Text.rich(TextSpan(children: [
            TextSpan(text: meta),
            if (stale) TextSpan(text: ' · 可能过时', style: TextStyle(color: palette.amber, fontWeight: FontWeight.w600)),
          ]), style: TextStyle(color: palette.text3, fontSize: 12))),
        ],
      ]),
    );
  }
}

/// A playbook's steps, numbered: each with its 验收 and, on a 停点, a mark.
class _PlaybookSteps extends StatelessWidget {
  const _PlaybookSteps({required this.steps});
  final List<LeadPlaybookStep> steps;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      for (final (index, step) in steps.indexed)
        Padding(padding: const EdgeInsets.only(top: 3), child: Text.rich(TextSpan(children: [
          TextSpan(text: '${index + 1}. ${step.text}', style: TextStyle(color: palette.text)),
          if (step.stop) TextSpan(text: '  停点', style: TextStyle(color: palette.amber, fontWeight: FontWeight.w600, fontSize: 12)),
          if (step.check.isNotEmpty) TextSpan(text: '\n验收：${step.check}', style: TextStyle(color: palette.text3, fontSize: 12.5)),
        ]), style: const TextStyle(fontSize: 13.5, height: 1.45))),
    ]);
  }
}

/// 存成打法？: a playbook 领航 offers to keep (or the next version of one, [next]; 0 when the one it replaces is gone): its name, scope,
/// when to use it, its steps, and 存下 / 不用. Kept as offered; nothing is kept until 存下.
class _PlaybookRememberRow extends StatelessWidget {
  const _PlaybookRememberRow({required this.item, required this.busy, required this.scope, required this.next, required this.onSave, required this.onSkip});
  final LeadItem item;
  final bool busy;
  final String scope;
  final int? next;
  final VoidCallback onSave, onSkip;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, draft = item.playbook;
    final faint = TextStyle(color: palette.text3, fontSize: 12.5, height: 1.45);
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 4), padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
      decoration: BoxDecoration(color: Color.alphaBlend(palette.accent.withValues(alpha: 0.06), palette.fill), borderRadius: BorderRadius.circular(12),
          border: Border.all(color: palette.accent.withValues(alpha: 0.3))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text.rich(TextSpan(children: [
          TextSpan(text: '存成打法？', style: TextStyle(color: palette.accent, fontWeight: FontWeight.w700, fontSize: 13)),
          if (next case final version?) TextSpan(text: version > 0 ? '  改成 v$version' : '  改一套已有的', style: TextStyle(color: palette.text3, fontSize: 12)),
        ])),
        const SizedBox(height: 4),
        Text.rich(TextSpan(children: [
          TextSpan(text: draft?.name ?? item.text, style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w600)),
          TextSpan(text: ' · $scope', style: TextStyle(color: palette.text3, fontSize: 12)),
        ]), style: const TextStyle(height: 1.45)),
        if (item.source == 'lead') Text('我从你的对话里看出来的', style: faint),
        if (draft != null && draft.when.isNotEmpty) Text('什么时候用：${draft.when}', style: faint),
        if (draft != null && draft.note.isNotEmpty) Text('改了什么：${draft.note}', style: faint),
        if (draft != null) _PlaybookSteps(steps: draft.steps),
        const SizedBox(height: 6),
        Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
          FilledButton(key: ValueKey('rememberSave:${item.id}'), onPressed: busy ? null : onSave, style: FilledButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('存下')),
          OutlinedButton(key: ValueKey('rememberSkip:${item.id}'), onPressed: busy ? null : onSkip, style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('不用')),
        ]),
        Text('打法只是做法，不给任何权限。', style: TextStyle(color: palette.text3, fontSize: 11.5)),
      ]),
    );
  }
}

/// A playbook in 打法: name and version, scope, when to use it, steps, how much it is in use, the 上限 (1–10), its versions with
/// 回到这版 on the older ones, and 删除.
class _PlaybookRow extends StatelessWidget {
  const _PlaybookRow({super.key, required this.playbook, required this.scope, required this.onLimit, required this.onRollback, required this.onDelete, this.focus = false});
  final LeadPlaybook playbook;
  final String scope;
  final bool focus;
  final ValueChanged<int> onLimit, onRollback;
  final VoidCallback onDelete;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = playbook;
    final faint = TextStyle(color: palette.text3, fontSize: 12.5, height: 1.45);
    String day(DateTime time) { final wall = wallTime(time); return '${wall.month}月${wall.day}日'; }
    Widget small(String label, VoidCallback? onTap, {Key? key, Color? colour}) => TextButton(key: key, onPressed: onTap,
        style: TextButton.styleFrom(visualDensity: VisualDensity.compact, minimumSize: const Size(0, 28), padding: const EdgeInsets.symmetric(horizontal: 8), tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            foregroundColor: colour ?? palette.text2),
        child: Text(label, style: const TextStyle(fontSize: 13)));
    Widget step(IconData icon, int to, Key key) => IconButton(key: key, visualDensity: VisualDensity.compact, iconSize: 18, constraints: const BoxConstraints(minWidth: 32, minHeight: 32), padding: EdgeInsets.zero,
        onPressed: to < 1 || to > 10 ? null : () => onLimit(to), icon: Icon(icon));
    return Container(
      margin: const EdgeInsets.only(top: 6), padding: const EdgeInsets.fromLTRB(10, 8, 6, 8),
      decoration: BoxDecoration(color: focus ? palette.accent.withValues(alpha: 0.08) : palette.fill, borderRadius: BorderRadius.circular(10),
          border: focus ? Border.all(color: palette.accent.withValues(alpha: 0.4)) : null),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text.rich(TextSpan(children: [
            TextSpan(text: '${item.name} v${item.version}', style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w600)),
            TextSpan(text: ' · $scope', style: TextStyle(color: palette.text3, fontSize: 12)),
          ]))),
          small('删除', onDelete, key: ValueKey('playbookDelete:${item.id}'), colour: palette.red),
        ]),
        if (item.when.isNotEmpty) Text('什么时候用：${item.when}', style: faint),
        _PlaybookSteps(steps: item.steps),
        const SizedBox(height: 4),
        Row(children: [
          Expanded(child: Text('在做 ${item.open}/${item.maxOpen} · 用过 ${item.uses} 次', key: ValueKey('playbookMeta:${item.id}'), style: faint)),
          Text('上限', style: faint),
          step(Icons.remove, item.maxOpen - 1, ValueKey('playbookLess:${item.id}')),
          Text('${item.maxOpen}', key: ValueKey('playbookMax:${item.id}'), style: TextStyle(color: palette.text, fontSize: 13.5)),
          step(Icons.add, item.maxOpen + 1, ValueKey('playbookMore:${item.id}')),
        ]),
        if (item.versions.length > 1) ...[
          Text('版本', style: faint),
          for (final version in item.versions.reversed)
            Row(children: [
              Expanded(child: Text([
                'v${version.v}',
                if (version.at case final at?) day(at),
                if (version.note.isNotEmpty) version.note,
                if (version.v == item.version) '在用',
              ].join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: version.v == item.version ? palette.text2 : palette.text3, fontSize: 12.5))),
              if (version.v != item.version) small('回到这版', () => onRollback(version.v), key: ValueKey('playbookRollback:${item.id}:${version.v}')),
            ]),
        ],
      ]),
    );
  }
}

/// An outside tool server in 工具: its name (and 已停用), where it is, the names of its request headers or environment variables, what went wrong when it was last
/// listed, each tool with its tier (关 / 可查 / 每次问, in the backend's words), 停用 (while on) and 删除.
class _ToolServerRow extends StatelessWidget {
  const _ToolServerRow({super.key, required this.server, required this.tiers, required this.onTier, required this.onDisable, required this.onRemove});
  final LeadToolServer server;
  final Map<String, String> tiers;
  final void Function(String tool, String tier) onTier;
  final VoidCallback onDisable, onRemove;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = server;
    final faint = TextStyle(color: palette.text3, fontSize: 12.5, height: 1.45);
    final order = tiers.isEmpty ? const ['off', 'read', 'ask'] : tiers.keys.toList();
    Widget small(String label, VoidCallback onTap, {Key? key, Color? colour}) => TextButton(key: key, onPressed: onTap,
        style: TextButton.styleFrom(visualDensity: VisualDensity.compact, minimumSize: const Size(0, 28), padding: const EdgeInsets.symmetric(horizontal: 8), tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            foregroundColor: colour ?? palette.text2),
        child: Text(label, style: const TextStyle(fontSize: 13)));
    return Container(
      margin: const EdgeInsets.only(top: 6), padding: const EdgeInsets.fromLTRB(10, 8, 6, 8),
      decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(10)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text.rich(TextSpan(children: [
            TextSpan(text: item.name, style: TextStyle(color: item.enabled ? palette.text : palette.text3, fontSize: 14.5, fontWeight: FontWeight.w600)),
            if (!item.enabled) TextSpan(text: '  已停用', style: TextStyle(color: palette.amber, fontSize: 12, fontWeight: FontWeight.w600)),
          ]), key: ValueKey('toolName:${item.id}'))),
          if (item.enabled) small('停用', onDisable, key: ValueKey('toolDisable:${item.id}')),
          small('删除', onRemove, key: ValueKey('toolRemove:${item.id}'), colour: palette.red),
        ]),
        if (item.place.isNotEmpty)
          Text(item.place, key: ValueKey('toolPlace:${item.id}'), maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontFamily: 'monospace', fontSize: 12, color: palette.text2, height: 1.4)),
        if (item.headers.isNotEmpty) Text('请求头：${item.headers.join('、')}', key: ValueKey('toolHeaders:${item.id}'), style: faint),
        if (item.env.isNotEmpty) Text('环境变量：${item.env.join('、')}', key: ValueKey('toolEnv:${item.id}'), style: faint),
        if (item.error.isNotEmpty) Text('上次没连上：${item.error}', key: ValueKey('toolError:${item.id}'), style: TextStyle(color: palette.red, fontSize: 12.5, height: 1.45)),
        if (!item.enabled) Text('停用了：领航不会用它的工具。在电脑上的 App 里重新启用。', style: faint),
        if (item.tools.isEmpty) Text('它没有列出工具。', style: faint),
        for (final tool in item.tools)
          Padding(padding: const EdgeInsets.only(top: 6), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(tool.name, style: TextStyle(fontFamily: 'monospace', fontSize: 13, color: palette.text)),
            if (tool.description.isNotEmpty) Text(tool.description, maxLines: 2, overflow: TextOverflow.ellipsis, style: faint),
            const SizedBox(height: 2),
            Wrap(spacing: 6, runSpacing: 4, children: [
              for (final key in order)
                ChoiceChip(key: ValueKey('toolTier:${item.id}:${tool.name}:$key'), visualDensity: VisualDensity.compact, selected: tool.tier == key,
                    label: Text(tiers[key] ?? key, style: const TextStyle(fontSize: 12.5)),
                    onSelected: (_) {
                      if (tool.tier != key) onTier(tool.name, key);
                    }),
            ]),
          ])),
      ]),
    );
  }
}

/// 批准调用: 领航 wants to call an outside tool the user set to 每次问. The card says which tool of which server and what it would be called
/// with (folded when long), and is answered right here with its own answers (批准调用 · 取消); only the user approves a call.
class _ToolCard extends StatefulWidget {
  const _ToolCard({super.key, required this.item, required this.flow, required this.onAnswer, this.flash = false});
  final LeadItem item;
  final _Flow flow;
  final bool flash;
  final Future<bool> Function(String answer) onAnswer;
  @override
  State<_ToolCard> createState() => _ToolCardState();
}

class _ToolCardState extends State<_ToolCard> {
  bool busy = false, unfolded = false;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, item = widget.item, call = item.tool;
    final serverName = call?.serverName ?? item.conversation, name = call?.name ?? '';
    final args = call?.args ?? '';
    final long = args.length > 160 || '\n'.allMatches(args).length > 3;
    Future<void> answer(String option) async {
      setState(() => busy = true);
      await widget.onAnswer(option);
      if (mounted) setState(() => busy = false);
    }
    return AnimatedContainer(duration: const Duration(milliseconds: 250),
        decoration: BoxDecoration(color: widget.flash ? palette.amber.withValues(alpha: 0.14) : Colors.transparent, borderRadius: BorderRadius.circular(12)),
        child: _LeadMark(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          widget.flow,
          Container(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
            decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: palette.amber.withValues(alpha: 0.45))),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Icon(Icons.extension_outlined, size: 16, color: palette.amber), const SizedBox(width: 6),
                Text(_kinds['tool']!, style: TextStyle(color: palette.amber, fontSize: 12.5, fontWeight: FontWeight.w600)),
              ]),
              const SizedBox(height: 4),
              Text('领航想调用「$serverName」的 $name', key: ValueKey('toolAsk:${item.id}'),
                  style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w600, height: 1.45)),
              if (call != null && call.words.isNotEmpty)
                Padding(padding: const EdgeInsets.only(top: 2), child: Text('为了你说的：${_clip(call.words, 60)}', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.45))),
              if (args.isNotEmpty && args != '{}') ...[
                const SizedBox(height: 6),
                Container(
                  width: double.infinity, padding: const EdgeInsets.fromLTRB(8, 6, 8, 6),
                  decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(8)),
                  child: Text(args, key: ValueKey('toolArgs:${item.id}'), maxLines: long && !unfolded ? 3 : null, overflow: long && !unfolded ? TextOverflow.ellipsis : null,
                      style: TextStyle(fontFamily: 'monospace', fontSize: 12, color: palette.text2, height: 1.4)),
                ),
                if (long)
                  TextButton(key: ValueKey('toolArgsFold:${item.id}'), onPressed: () => setState(() => unfolded = !unfolded),
                      style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: EdgeInsets.zero, minimumSize: const Size(0, 28), tapTargetSize: MaterialTapTargetSize.shrinkWrap),
                      child: Text(unfolded ? '收起' : '展开', style: const TextStyle(fontSize: 12.5))),
              ],
              if (item.why.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(item.why, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.45))),
              const SizedBox(height: 8),
              Wrap(spacing: 8, runSpacing: 6, children: [
                for (final (index, option) in item.options.indexed)
                  index == 0
                      ? FilledButton(key: ValueKey('toolAnswer:${item.id}:$option'), style: FilledButton.styleFrom(visualDensity: VisualDensity.compact), onPressed: busy ? null : () => answer(option), child: Text(option))
                      : OutlinedButton(key: ValueKey('toolAnswer:${item.id}:$option'), style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact), onPressed: busy ? null : () => answer(option), child: Text(option)),
              ]),
            ]),
          ),
          if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(top: 4), child: _Time(time)),
        ])));
  }
}

/// What a call of an outside tool says on its line: which tool of which server, how it was allowed (可查 by itself, or the user approved
/// it) and how it went.
String leadToolSaid(LeadToolCall call) =>
    '调用了「${call.serverName}」的 ${call.name}（${call.by == 'approved' ? '你批准的' : '可查'}）· ${call.ok ? '成功' : '失败${call.error.isEmpty ? '' : '：${call.error}'}'}';

/// An outside tool 领航 called: one quiet line; opened, what it was called with.
class _ToolLine extends StatelessWidget {
  const _ToolLine({super.key, required this.item, required this.open, required this.onToggle});
  final LeadItem item;
  final bool open;
  final VoidCallback onToggle;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, call = item.tool!;
    return InkWell(
      key: ValueKey('toolLine:${item.id}'), borderRadius: BorderRadius.circular(8), onTap: call.args.isEmpty ? null : onToggle,
      child: Padding(padding: const EdgeInsets.symmetric(vertical: 6), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Padding(padding: const EdgeInsets.only(top: 2), child: Icon(Icons.extension_outlined, size: 14, color: call.ok ? palette.text3 : palette.red)),
          const SizedBox(width: 6),
          Expanded(child: Text(leadToolSaid(call), key: ValueKey('toolSaid:${item.id}'),
              style: TextStyle(color: call.ok ? palette.text2 : palette.red, fontSize: 13, height: 1.45))),
          if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 6), child: _Time(time)),
        ]),
        if (open && call.args.isNotEmpty)
          Padding(padding: const EdgeInsets.only(left: 20, top: 4), child: Text(call.args, key: ValueKey('toolLineArgs:${item.id}'),
              style: TextStyle(fontFamily: 'monospace', fontSize: 12, color: palette.text3, height: 1.4))),
      ])),
    );
  }
}
