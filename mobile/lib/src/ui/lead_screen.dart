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
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart' hide Thumb;
import 'package:flutter/scheduler.dart' show SchedulerBinding, SchedulerPhase;
import 'package:flutter/rendering.dart' show ClipRectLayer, PaintingContext, RenderAbstractViewport, RenderObject, RenderProxyBox;

import '../backend.dart';
import '../models.dart';
import 'lead_memory.dart';
import '../state.dart';
import 'attachments.dart';
import 'lead_board.dart';
import 'rich_ui.dart';
import 'sidebar.dart';
import 'file_view.dart';
import 'chat_screen.dart';
import 'streaming_answer.dart';
import 'theme.dart';
import 'glass.dart';
import 'turn_view.dart';
import '../clock.dart';

/// Answers a card's server checks by these exact words (node-app/src/lead.ts; 批准 / 拒绝 are [leadAllow] / [leadDeny]).
const leadAccept = '收下并合并', leadRetry = '让它重试', leadMine = '我去看';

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
const _kinds = {'projectChoice': '选择执行项目', 'approval': '要你批准', 'question': '要你回答', 'finished': '要你定', 'job': '要你定合并', 'failed': '这一轮失败了', 'recheck': '要你看一眼', 'project': '确认建项目', 'schedule': '定时', 'grant': '要不要授权', 'tool': '要调用外部工具', 'budget': '任务预算用完了'};
/// A job's card is a merge decision only when it offers 收下并合并 or 只交成果; one that offers neither asks the user to look.
String? _kindOf(LeadItem item) => item.kind == 'job' && !item.options.any((option) => option == leadAccept || option == '归档成果并关闭分支') ? '要你看一眼' : _kinds[item.kind];
/// As the desktop's `JOB_SAID` (ui/js/lead.js), including 统一交付's cards (合到…？, 只交成果, 核对还有没确认的部分, 成果没齐).
final _jobSaid = RegExp(r'」(做完了（[^（）]*），可以合并吗？|做完了，没有改动，收下只会关掉分支，可以吗？|停下了，等你定怎么往下走|做完了，等收下|合到 [^？\s]+？.*|只交成果，不入库：.*|核对还有没确认的部分.*|成果没齐.*|[^」]*，等你定怎么往下走)$');
/// Written before the answer was kept apart from the question: `why` held what waits, `asked` the conversation's words.
bool _old(LeadItem item) => item.kind == 'finished' && item.quote == null;
String _askedOf(LeadItem item) => _old(item) ? item.why : item.asked;
/// A card answered in the thread itself with its own buttons (批准调用 an outside tool): only the user settles it, so
/// 等你 has a line that goes there and nothing that answers it.
bool _ownButtons(LeadItem item) => item.kind == 'tool';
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
bool _settled(LeadItem item) => item.type == 'seen' || (item.type == 'did' && item.action != 'start' && item.undo.isEmpty && !item.undone);
bool _elsewhere(LeadItem item) => item.type == 'ask' && item.resolved?.by == 'elsewhere';
/// A card the user answered with 我去看 only: they went to look, and the main thread says nothing more of it.
bool _wentToLook(LeadItem item) => item.type == 'ask' && item.resolved != null && item.resolved!.byUser && item.resolved!.answer == leadMine;
/// A card answered on the card (by the user, or 领航 passing their words on): what was decided, a faint line in the main thread.
bool _decidedCard(LeadItem item) => item.type == 'ask' && item.resolved != null && item.resolved!.by != 'elsewhere' && item.alert.isEmpty;
/// What the user picked on a card, without the question each pick answers and without a 「（建议）」 an option's label carried
/// (the desktop's `pickedWords`, ui/js/lead.js).
String leadPicked(LeadItem item) {
  final questions = [for (final question in item.questions) question.question];
  return (item.resolved?.answer ?? '').split('\n').map((line) => line.trim()).where((line) => line.isNotEmpty).map((line) {
    for (final question in questions) { if (line.startsWith('$question：')) return line.substring(question.length + 1); }
    return line;
  }).map((line) => line.replaceAll(RegExp(r'\s*[（(]\s*(?:我的)?(?:建议|推荐)\s*[）)]\s*'), ' ').trim()).where((line) => line.isNotEmpty).join('；');
}

// The files of the turn a line is about are of two kinds: what its AI sent back (the thing to look at) and what the user attached
// there themselves (in the project's `.coderfleet-uploads`), which is not something handed over.
bool _attachedThere(String path) => path.startsWith('.coderfleet-uploads/') || path.contains('/.coderfleet-uploads/');
List<String> _sentFiles(LeadItem item) => [...item.files.where((path) => !_attachedThere(path))];
List<String> _ownFiles(LeadItem item) => [...item.files.where(_attachedThere)];

const _seenSaid = '做完了，我看过，没有留事情给你';
/// (Lines an older version wrote.) What the user said instead of a line of 领航's (改口), shown as history.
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

/// 领航's pages, in 柔卡 ([softTheme]): the page and every sheet and dialog it opens; the side menu keeps the App's own look.
class LeadScreen extends StatelessWidget {
  const LeadScreen({super.key, required this.client, required this.feed, this.initialTask = '', this.initialPage=Destination.lead, this.initialChannel='', this.select, this.onWorkspace, this.drawerBuilder, this.wait = const Duration(seconds: 25), this.attachmentSource = pickAttachments});
  final BackendClient client;
  final String initialTask;
  /// The conversation list: a conversation opened from here is looked up in it, and the chat page reads its projects.
  final ConversationFeed feed;
  final Destination initialPage;
  final String initialChannel;
  final ValueChanged<Destination>? select;
  /// What the workspace shows beside 领航: the rail page, the board and the context list. `settled` is false
  /// until the first request for the board has an answer (a board, a failure, or no 领航 on this backend).
  final void Function(Destination active, LeadBoard? board, Widget? contextList, bool settled, ValueChanged<Destination> navigate)? onWorkspace;
  final Widget Function(Destination active, LeadBoard? board, String channel, ValueChanged<Destination> select, ValueChanged<String> openChannel)? drawerBuilder;
  final Duration wait;
  final AttachmentSource attachmentSource;
  @override
  Widget build(BuildContext context) {
    final app = Theme.of(context);
    return Theme(data: softTheme(app), child: _LeadPage(screen: this, app: app));
  }
}

class _LeadPage extends StatefulWidget {
  const _LeadPage({required this.screen, required this.app});
  final LeadScreen screen;
  /// The App's own theme, for what on this page is not 领航's (the side menu).
  final ThemeData app;
  BackendClient get client => screen.client;
  String get initialTask => screen.initialTask;
  ConversationFeed get feed => screen.feed;
  Destination get initialPage => screen.initialPage;
  String get initialChannel => screen.initialChannel;
  ValueChanged<Destination>? get select => screen.select;
  Duration get wait => screen.wait;
  AttachmentSource get attachmentSource => screen.attachmentSource;
  @override
  State<_LeadPage> createState() => _LeadScreenState();
}

class _LeadScreenState extends State<_LeadPage> with WidgetsBindingObserver {
  late final LeadFeed lead = LeadFeed(widget.client, wait: widget.wait)..start();
  late String _channel = widget.initialChannel;
  late String _tab = widget.initialTask.isNotEmpty || widget.initialPage==Destination.tasks ? '任务'
      : widget.initialPage==Destination.channels ? '频道' : '对话';

  void _navigate(String tab, {String? channel}) {
    final changed = channel != null && channel != _channel;
    if (changed && (!attachments.isEmpty || sending || _replyTo.isNotEmpty)) {
      showMessage(context,'请先处理输入框里的附件或回复');
      return;
    }
    setState(() {
      _tab=tab;
      _selectedTask='';
      if (changed) {
        _drafts[_channel]=input.text;
        _channel=channel;
        lead.resetHistory(channel);
        _requestedHistory=false;
        input.text=_drafts[channel] ?? '';
      }
    });
    _updateSidebar();
  }

  Destination get _activeDestination =>
      _tab == '任务' ? Destination.tasks : _tab == '频道' ? Destination.channels : Destination.lead;

  Widget get _sidebar => widget.screen.drawerBuilder?.call(
        _activeDestination,
        lead.view?.board,
        _channel,
        _select,
        (id) => _navigate('对话', channel: id),
      ) ??
      WorkspaceDrawer(
        feed: widget.feed,
        board: lead.view?.board,
        select: _select,
        channel: _channel,
        active: _activeDestination,
        openChannel: (id) => _navigate('对话', channel: id),
      );

  late String _selectedTask = widget.initialTask;

  Widget? _contextList() {
    final board = lead.view?.board;
    if (board == null || _tab == '频道') return null;
    if (_tab == '任务') return board.tasks.any((t) => t.id == _selectedTask) ? _tasksContextList(board) : null;
    return _channelsContextList(board);
  }

  Widget _channelsContextList(LeadBoard board) {
    final pendingTasks = board.tasks.where((t) => t.needsDecision || t.status == 'wait').toList();
    final channels = [
      ...board.channels.where((c) => c.pinned),
      ...board.channels.where((c) => !c.pinned && !c.automatic),
    ];
    return Theme(
      data: widget.app,
      child: Builder(builder: (ctx) {
        final p = ctx.palette;
        Widget row(IconData icon, String name, {required bool selected, int count = 0, VoidCallback? onTap}) =>
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 1),
              child: Material(
                color: selected ? p.surface : Colors.transparent,
                borderRadius: BorderRadius.circular(10),
                child: InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () {
                    if (!WorkspaceLayout.chosenIn(ctx)) return;
                    onTap?.call();
                  },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 9),
                    child: Row(children: [
                      Icon(icon, size: 17, color: selected ? p.accent : p.text2),
                      const SizedBox(width: 9),
                      Expanded(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13.5, fontWeight: selected ? FontWeight.w600 : FontWeight.w500, color: selected ? p.accent : p.text))),
                      if (count > 0) Text('$count', style: TextStyle(fontSize: 11.5, color: p.text3)),
                    ]),
                  ),
                ),
              ),
            );
        final glassOverlay = !dockSidebar(ctx) && iosGlass(ctx);
        final listView = ListView(
          primary: false,
          padding: EdgeInsets.symmetric(vertical: glassOverlay ? 10 : 8),
          children: [
            row(CupertinoIcons.sparkles, '全部频道', selected: _channel.isEmpty, count: board.tasks.length, onTap: () => _navigate('对话', channel: '')),
            for (final c in channels)
              row(c.automatic ? CupertinoIcons.folder : CupertinoIcons.number, c.name, selected: _channel == c.id,
                count: board.tasks.where((t) => t.channel == c.id).length,
                onTap: () => _navigate('对话', channel: c.id)),
            if (pendingTasks.isNotEmpty) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 14, 14, 6),
                child: Text('待你拍板 · ${pendingTasks.length}', style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: p.amber)),
              ),
              for (final t in pendingTasks)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 1),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(10),
                    onTap: () {
                      if (!WorkspaceLayout.chosenIn(ctx)) return;
                      _showTask(t.id);
                    },
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: p.amber, shape: BoxShape.circle)),
                          const SizedBox(width: 6),
                          Expanded(child: Text(t.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w500, color: p.text))),
                        ]),
                        Padding(padding: const EdgeInsets.only(left: 12.5, top: 2),
                          child: Text(t.label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11.5, color: p.text3))),
                      ]),
                    ),
                  ),
                ),
            ],
          ],
        );
        return Material(
          color: glassOverlay ? Colors.transparent : listPaneColor(ctx),
          shape: glassOverlay ? const RoundedRectangleBorder() : Border(right: BorderSide(color: p.line, width: .5)),
          child: SafeArea(
            right: false,
            child: Column(children: [
              Container(
                height: kToolbarHeight,
                padding: EdgeInsets.only(left: dockHeaderLeft(ctx, 14), right: 6),
                decoration: glassOverlay ? null : BoxDecoration(border: Border(bottom: BorderSide(color: p.line, width: .5))),
                child: Row(children: [
                  Expanded(child: Text('领航频道', style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: p.text))),
                  IconButton(tooltip: '管理频道', icon: Icon(CupertinoIcons.slider_horizontal_3, size: 18, color: p.text2), onPressed: () {
                    if (!WorkspaceLayout.chosenIn(ctx)) return;
                    _navigate('频道');
                  }),
                ]),
              ),
              Expanded(child: glassOverlay ? _glassSidebarFeather(listView) : listView),
            ]),
          ),
        );
      }),
    );
  }

  Widget _tasksContextList(LeadBoard board) {
    final tasks = board.tasks.where((t) => _channel.isEmpty || t.channel == _channel).toList();
    final activeId = _selectedTask;
    const order = [('wait', '等你'), ('held', '停着'), ('run', '正在做'), ('suggested', '领航建议'), ('later', '稍后'), ('done', '已完成')];
    return Theme(
      data: widget.app,
      child: Builder(builder: (ctx) {
        final p = ctx.palette;
        Color dotColor(String status) => switch (status) {
          'wait' => p.amber,
          'run' => p.accent,
          'done' => p.green,
          _ => p.text3,
        };
        final glassOverlay = !dockSidebar(ctx) && iosGlass(ctx);
        final listView = ListView(
          primary: false,
          padding: EdgeInsets.symmetric(vertical: glassOverlay ? 10 : 6),
          children: [
            for (final (status, label) in order) ...[
              if (tasks.where((t) => (t.needsDecision ? 'wait' : t.status) == status).toList() case final group when group.isNotEmpty) ...[
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 10, 14, 4),
                  child: Text('$label · ${group.length}', style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700,
                    color: status == 'wait' ? p.amber : status == 'run' ? p.accent : p.text3)),
                ),
                for (final t in group)
                  Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 1),
                    child: Material(
                      color: t.id == activeId ? p.surface : Colors.transparent,
                      borderRadius: BorderRadius.circular(10),
                      child: InkWell(
                        borderRadius: BorderRadius.circular(10),
                        onTap: () {
                          if (!WorkspaceLayout.chosenIn(ctx)) return;
                          setState(() => _selectedTask = t.id);
                          _panel.currentState?.selectTask(t.id);
                          _updateSidebar();
                        },
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Row(children: [
                              Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: dotColor(t.needsDecision ? 'wait' : t.status), shape: BoxShape.circle)),
                              const SizedBox(width: 6),
                              Expanded(child: Text(t.title, maxLines: 1, overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 13.5, fontWeight: t.id == activeId ? FontWeight.w600 : FontWeight.w500, color: p.text))),
                            ]),
                            Padding(padding: const EdgeInsets.only(left: 12.5, top: 2),
                              child: Text([
                                if (board.channel(t.channel) case final ch?) '# ${ch.name}',
                                if (t.updated != null) relativeTime(t.updated!),
                              ].join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11.5, color: p.text3))),
                          ]),
                        ),
                      ),
                    ),
                  ),
              ],
            ],
          ],
        );
        return Material(
          color: glassOverlay ? Colors.transparent : listPaneColor(ctx),
          shape: glassOverlay ? const RoundedRectangleBorder() : Border(right: BorderSide(color: p.line, width: .5)),
          child: SafeArea(
            right: false,
            child: Column(children: [
              Container(
                height: kToolbarHeight,
                padding: EdgeInsets.only(left: dockHeaderLeft(ctx, 14), right: 6),
                decoration: glassOverlay ? null : BoxDecoration(border: Border(bottom: BorderSide(color: p.line, width: .5))),
                child: Row(children: [
                  Expanded(child: Text('任务', style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w700, color: p.text))),
                  IconButton(tooltip: '定时任务', icon: Icon(CupertinoIcons.clock, size: 19, color: p.text2), onPressed: () {
                    if (!WorkspaceLayout.chosenIn(ctx)) return;
                    _select(Destination.schedules);
                  }),
                ]),
              ),
              Expanded(child: tasks.isEmpty
                  ? Center(child: Padding(padding: const EdgeInsets.all(20), child: Text('暂无任务', style: TextStyle(color: p.text3, fontSize: 13))))
                  : (glassOverlay ? _glassSidebarFeather(listView) : listView)),
            ]),
          ),
        );
      }),
    );
  }

  Widget _glassSidebarFeather(Widget child) => ShaderMask(
    blendMode: BlendMode.dstIn,
    shaderCallback: (rect) {
      final h = rect.height > 0 ? rect.height : 1.0;
      final topStop = (16 / h).clamp(0.0, 0.12);
      final bottomStop = (1 - 22 / h).clamp(0.85, 1.0);
      return LinearGradient(
        begin: Alignment.topCenter,
        end: Alignment.bottomCenter,
        colors: const [Colors.transparent, Colors.black, Colors.black, Colors.transparent],
        stops: [0.0, topStop, bottomStop, 1.0],
      ).createShader(rect);
    },
    child: child,
  );

  void _updateSidebar() => widget.screen.onWorkspace
      ?.call(_activeDestination, lead.view?.board, _contextList(), lead.loaded || lead.error != null, _select);

  void _select(Destination page) {
    switch (page) {
      case Destination.lead: _navigate('对话',channel:'');
      case Destination.tasks: _navigate('任务',channel:'');
      case Destination.channels: _navigate('频道');
      default: widget.select?.call(page);
    }
  }

  final _panel = GlobalKey<LeadBoardPanelState>();

  void _showTask(String id) {
    final task = lead.view?.board?.tasks.where((t) => t.id == id).firstOrNull;
    if (task == null) {
      showMessage(context, '这件任务已不存在或暂时无法查看');
      return;
    }
    if (_channel.isNotEmpty && task.channel != _channel &&
        (!attachments.isEmpty || sending || _replyTo.isNotEmpty)) {
      showMessage(context, '请先处理输入框里的附件或回复');
      return;
    }
    if (_tab == '任务' && _selectedTask == id && _panel.currentState != null) {
      _panel.currentState!.selectTask(id);
      return;
    }
    setState(() {
      _tab = '任务';
      _selectedTask = id;
      if (_channel.isNotEmpty && task.channel != _channel) {
        _drafts[_channel] = input.text;
        _channel = '';
        lead.resetHistory(_channel);
        _requestedHistory = false;
        input.text = _drafts[_channel] ?? '';
      }
    });
    _updateSidebar();
  }

  final _drafts = <String, String>{};
  final _richUiState = RichUiStateStore();
  final _outgoing = <Object,({String channel, String text})>{};
  final _unconfirmed = <String,List<String>>{};
  final input = TextEditingController();
  int _inputRevision = 0;
  final scroller = ScrollController();
  final _threadKey = GlobalKey();

  /// Background updates never move what the user is reading. The thread is drawn from its end (reverse), so a line arriving below
  /// would push everything above it up. Two parts, for any timing (idle, a finger on the screen, a fling) and any amount:
  /// - New lines at the end are held back while the user reads further up ([_held]: the lines shown when that began); a pill above
  ///   the box says how many wait, and they come in when it is tapped, when the user reaches the end, or when they send something.
  ///   Holding them back also keeps the lines read from regrouping (a task's newer update folding its older one into its footer).
  /// - A line shown that changes in place (a card answered, a reply still being written): where each line drawn stands is noted
  ///   before the change is drawn, and after it the view is moved back by what the line nearest the top of the view moved.
  /// At the end of the thread, new lines come in as in any chat.
  Set<String>? _held;
  String _heldChannel = '';
  /// Fingers on the thread now.
  int _fingers = 0;
  /// The thread's viewport, as last measured.
  RenderObject? _viewport;
  /// The lines the thread had when it was last drawn, shown or not (what [_held] starts from).
  Set<String> _lastShown = const {};
  bool get _readingUp => scroller.hasClients && scroller.position.pixels > 24;

  void _keepPlace() {
    if (!mounted || !scroller.hasClients || !_readingUp) return;
    _held ??= _lastShown;
    _heldChannel = _channel;
    final before = _linePlaces();
    if (before.isEmpty) return;
    // The line read: the one nearest the top of the view, among those shown. When what changed pushed it out of the lines kept
    // drawn, the one nearest it that still is (between it and the change, everything moves as it does).
    final read = before.values.where((place) => place.$2).map((place) => place.$3).fold<double?>(null, (a, b) => a == null || b.abs() < a.abs() ? b : a);
    if (read == null) return;
    final order = before.keys.toList()..sort((a, b) => (before[a]!.$3 - read).abs().compareTo((before[b]!.$3 - read).abs()));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !scroller.hasClients) return;
      final after = _linePlaces();
      final id = order.where(after.containsKey).firstOrNull;
      if (id == null) return;
      // By how much the line's place in the list changed (not where it is on screen, which a finger may have moved meanwhile).
      final shift = after[id]!.$1 - before[id]!.$1, now = scroller.position;
      if (shift.abs() < .5) return;
      final to = (now.pixels + shift).clamp(now.minScrollExtent, now.maxScrollExtent);
      final viewport = _viewport, flinging = _fingers == 0 && now.isScrollingNotifier.value, speed = _speed;
      if (_fingers > 0 && viewport != null && viewport.attached) {
        // A finger on the screen: the offset is corrected under the drag (a jump would end the drag), which goes on from there.
        now.correctBy(to - now.pixels);
        viewport.markNeedsLayout();
      } else {
        scroller.jumpTo(to);
        // Still gliding after a flick: it glides on from the corrected place at the speed it had (a jump alone would stop it).
        if (flinging && now is ScrollPositionWithSingleContext && speed.abs() > 20) now.goBallistic(speed);
      }
    });
  }

  /// Back at the end of the thread: what was held back comes in.
  void _release() {
    if (_held == null || !mounted) return;
    // (From a scroll in the middle of a frame's layout, on the next frame.)
    if (SchedulerBinding.instance.schedulerPhase == SchedulerPhase.persistentCallbacks) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _release());
      return;
    }
    setState(() => _held = null);
  }
  /// How fast the thread moves now (pixels a second), from the last frames: what a glide goes on at after a correction.
  double _speed = 0, _lastPixels = 0;
  Duration? _lastAt;
  void _onScroll() {
    if (scroller.hasClients) {
      final at = SchedulerBinding.instance.currentSystemFrameTimeStamp, pixels = scroller.position.pixels, last = _lastAt;
      if (last != null && at > last) _speed = (pixels - _lastPixels) / ((at - last).inMicroseconds / 1e6);
      if (last == null || at > last) { _lastAt = at; _lastPixels = pixels; }
    }
    if (_held == null || _readingUp) return;
    _release();
    // The list keeps the lines it had in place as the ones that waited go in under them (a sliver list's own correction),
    // so once they are drawn the view goes on to the newest, unless a finger still holds it.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && scroller.hasClients && _fingers == 0) scroller.jumpTo(0);
    });
  }
  /// To the newest line, with all that waited (again once they are drawn, see [_onScroll]).
  void _toEnd() {
    _release();
    if (!scroller.hasClients) return;
    scroller.jumpTo(0);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted && scroller.hasClients) scroller.jumpTo(0);
    });
  }

  /// Each line of the thread that is drawn (shown, or kept just out of view): the scroll offset that puts its top at the top of the view
  /// (its place in the list, whatever the offset now; the view's own height counts, so a pill or a strip appearing under it is made up for),
  /// whether it shows, and where its top is from the top of the view.
  Map<String, (double, bool, double)> _linePlaces() {
    final context = _threadKey.currentContext, list = context?.findRenderObject();
    if (context == null || list is! RenderBox || !list.hasSize) return const {};
    // The whole thread as drawn, the pages of 看更早的记录 too (not only the latest lines the view holds).
    final ids = {for (final item in lead.thread) item.id};
    final places = <String, (double, bool, double)>{};
    void visit(Element element) {
      final key = element.widget.key;
      if (key is ValueKey<String> && ids.contains(key.value)) {
        final box = element.renderObject;
        final viewport = box == null ? null : RenderAbstractViewport.maybeOf(box);
        if (box is RenderBox && box.attached && box.hasSize && viewport != null) {
          _viewport = viewport as RenderObject;
          final top = box.localToGlobal(Offset.zero, ancestor: list).dy;
          places[key.value] = (viewport.getOffsetToReveal(box, 1).offset, top + box.size.height > 0 && top < list.size.height, top);
        }
        return;
      }
      element.visitChildren(visit);
    }
    context.visitChildElements(visit);
    return places;
  }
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
  bool _batchBusy = false;
  /// Runs of settled lines unfolded, by their first line.
  final _groups = <String>{};
  /// Unasked reports found taller than their fold as laid out ([_HeightFold]), by id.
  final _tall = <String>{};
  /// Ticks with every rebuild of the page, so the background sheet (its own route) follows folds and 正在停止… too.
  final _pageTick = ValueNotifier(0);
  @override
  void setState(VoidCallback fn) { super.setState(fn); _pageTick.value++; }
  /// Cards whose tick is on ([leadTick]): it stays across redraws and the sheet closing, and goes only with the answer it belongs to.
  final _ruleTicks = <String>{};
  /// 记住？ rows being settled (sent, not answered yet), by id: neither the thread's copy nor 等你's sends one twice.
  final _remembering = ValueNotifier<Set<String>>(const {});
  /// ⋯'s sheet: its tab (`rules` 规矩 / `memory` 记忆 / `playbooks` 打法 / `tools` 工具).
  String _rulesTab = 'rules';
  /// 规矩、记忆、打法 as last fetched ([BackendClient.leadKnowledge]; null until then), the view's [LeadView.knowledge] they were
  /// fetched at (another by now: they changed and are fetched again), and why they could not be read ('' when they were).
  LeadKnowledge? _knowledge;
  String? _knowledgeAt;
  bool _knowledgeLoading = false;
  String _knowledgeError = '';
  /// What the user has in each text's box (`rules`, `memory`, `playbook:<slug>`, `playbook:` a new one): they stay across redraws
  /// and the sheet closing, so an edit is never lost to a refresh. The playbooks unfolded, by slug.
  final _edits = <String, _TextEdit>{};
  final _playbooksOpen = <String>{};
  /// Redraws the open 规矩 sheet (a box's words changed what its foot says, or the texts came).
  final _knowledgeTick = ValueNotifier<int>(0);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    input.addListener(() => setState(() {}));
    lead.addListener(_keepPlace);
    scroller.addListener(_onScroll);
    if (widget.screen.onWorkspace != null) {
      lead.addListener(_updateSidebar);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _updateSidebar();
      });
    }
  }

  bool _visible = true;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final visible = PhoneNavigation.of(context)?.leadVisible ?? true;
    if (visible == _visible) return;
    _visible = visible;
    if (!visible) {
      lead.stop();
    } else if (!_chatOpen && WidgetsBinding.instance.lifecycleState != AppLifecycleState.paused) {
      lead.start();
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && !_chatOpen && _visible) {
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
    _remembering.dispose();
    _knowledgeTick.dispose();
    _pageTick.dispose();
    for (final edit in _edits.values) {
      edit.controller.dispose();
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
  void openConversation(String id, {String turnId = ''}) {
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
          revealTurn: turnId.isEmpty ? null : turnId,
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
          if (mounted && _visible) lead.start();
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

  /// Ordinary messages have independent receipts. Files and answers still
  /// guard the shared upload or pending decision until acknowledged.
  Future<void> say() async {
    // A covered 领航, or one whose page is being left, sends nothing (a screen reader's tap on its old node).
    if (!WorkspaceLayout.actsNow(context)) return;
    final words = input.text.trim(), files = attachments.paths;
    if ((words.isEmpty && files.isEmpty) || sending || attachments.uploading) return;
    // What the user says goes at the end, with what waited there.
    _toEnd();
    final channel = _channel, revision = _inputRevision;
    if (files.isEmpty) {
      final ticket = Object(), typed = input.text;
      setState(() {
        _outgoing[ticket]=(channel:channel,text:words);
        input.clear();
      });
      final sent=await act(() async {
        final item=await widget.client.leadSay(words,channel:channel);
        if(mounted && item!=null) lead.received(item);
      });
      if(!mounted) return;
      setState((){
        _outgoing.remove(ticket);
        if(!sent) {
          if(channel==_channel && input.text.isEmpty && _replyTo.isEmpty && !sending) {
            input.text=typed;
          } else {
            (_unconfirmed[channel]??=[]).add(typed);
          }
        }
      });
      if(sent && channel==_channel) _toEnd();
      return;
    }
    setState(() => sending = true);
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
    _toEnd();
  }

  /// The card the box answers, while it still waits and takes words; once it does not, the box is 领航's again.
  LeadItem? _replyTarget(LeadView? view) {
    if (_replyTo.isEmpty) return null;
    // A card waved off with 我知道了 no longer counts as waiting, but is still answered.
    final item = view?.withOlderAsks.where((entry) => entry.id == _replyTo && entry.open && entry.free).firstOrNull;
    if (item == null && view != null) _replyTo = '';
    return item;
  }

  /// Scrolls the thread to a card and marks it for a moment.
  /// The list builds only the rows near what is in sight, so it is walked a screen at a time until the card's row exists.
  Future<void> _jumpToAsk(String id) async {
    BuildContext? found() => _askKeys[id]?.currentContext;
    _release();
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
    if (!mounted || row == null || !row.mounted) return;
    await Scrollable.ensureVisible(row, alignment: 0.5, duration: _motion(context, 200));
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
    _toEnd();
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
    _toEnd();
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

  /// A project where the user lets 领航 merge by itself (the merge rule, ticked on a merge card): its limits, and 改回.
  Widget _limitRow(BuildContext context, LeadView view, ({String projectId, int files, int lines}) item) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Expanded(child: Text('· 项目 ${item.projectId}：复审通过、不删文件、${item.files} 个文件和 ${item.lines} 行以内的，领航直接合', style: TextStyle(color: palette.text, height: 1.5))),
      TextButton(key: ValueKey('limit:${item.projectId}'), style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 8)),
          onPressed: () => act(() => widget.client.leadResetLimits(item.projectId)), child: const Text('改回：都先问我')),
    ]));
  }

  /// A project as 领航's pages name it: its name from the project list, '' as 所有项目.
  String _projectName(String id) {
    if (id.isEmpty) return '所有项目';
    final name = widget.feed.project(id)?.name ?? '';
    return name.isEmpty ? id : name;
  }

  /// 记住 / 不用 on a 记住？ row. Until the view says it is settled it is not sent twice.
  Future<void> _settleRemember(LeadItem item, String action) async {
    if (_remembering.value.contains(item.id)) return;
    _remembering.value = {..._remembering.value, item.id};
    await act(() => widget.client.leadRemember(item.id, action));
    if (mounted) _remembering.value = {..._remembering.value}..remove(item.id);
  }

  /// A 记住？ row: open, the line as it would be written, where it goes and 记住 / 不用; settled, one line (记住了：… / 没记：…).
  Widget _rememberRow(LeadItem item, {required Key key}) {
    if (!item.remembering) return _RememberedLine(key: key, item: item);
    return ValueListenableBuilder(key: key, valueListenable: _remembering, builder: (context, busy, _) => _RememberRow(
          item: item, busy: busy.contains(item.id), scope: _projectName(item.project),
          onSave: () => _settleRemember(item, 'save'), onSkip: () => _settleRemember(item, 'skip')));
  }

  /// Reads 规矩、记忆、打法 again: the sheet opened, the view says they changed, or 再读一次. A box nobody typed in takes the new words;
  /// one being edited keeps what was typed (its foot then says the text is another).
  Future<void> _loadKnowledge() async {
    if (_knowledgeLoading) return;
    _knowledgeLoading = true;
    final at = lead.view?.knowledge;
    try {
      final got = await widget.client.leadKnowledge();
      if (!mounted) return;
      _knowledgeError = '';
      _took(got);
    } on BackendError catch (error) {
      if (!mounted) return;
      _knowledgeError = error.message;
    } finally {
      _knowledgeLoading = false;
    }
    // (Also after a failure: asked again when the texts change or the user says so, not on every redraw.)
    _knowledgeAt = at;
    _knowledgeTick.value++;
  }

  /// The texts as they are now ([_knowledge]): every box without an edit in it shows them.
  void _took(LeadKnowledge got) {
    _knowledge = got;
    ({String text, String version})? kept(String id) => switch (id) {
          'rules' => (text: got.rules.text, version: got.rules.version),
          'memory' => (text: got.memory.text, version: got.memory.version),
          _ => switch (got.playbooks.where((item) => 'playbook:${item.slug}' == id).firstOrNull) { final found? => (text: found.text, version: found.version), null => null },
        };
    for (final entry in _edits.entries.toList()) {
      if (entry.key == _newPlaybook || entry.value.changed) continue;
      final now = kept(entry.key);
      if (now == null) {
        // A playbook deleted elsewhere: its box goes once nothing shows it any more.
        final gone = _edits.remove(entry.key);
        WidgetsBinding.instance.addPostFrameCallback((_) => gone?.controller.dispose());
      } else if (now.version != entry.value.base) {
        entry.value.reset(now.text, now.version);
      }
    }
  }

  _TextEdit _edit(String id, String text, String version) => _edits.putIfAbsent(id, () => _TextEdit(text, version)..controller.addListener(() => _knowledgeTick.value++));

  /// Saves what a box holds, against the version its words began from. Refused (it changed meanwhile, it is too long): said, the
  /// words stay, and the texts are read again so the box's notice says where things stand.
  Future<void> _saveText(String id, Future<LeadKnowledge> Function(String text, String base) save) async {
    final edit = _edits[id];
    if (edit == null || edit.saving) return;
    final sent = edit.controller.text, before = {for (final item in _knowledge?.playbooks ?? const <LeadPlaybook>[]) item.slug};
    edit.saving = true;
    _knowledgeTick.value++;
    try {
      final got = await save(sent, edit.base);
      if (!mounted) return;
      edit.saving = false;
      if (id == _newPlaybook) {
        // A new playbook is one of the list now, unfolded where it landed.
        _edits.remove(id);
        WidgetsBinding.instance.addPostFrameCallback((_) => edit.controller.dispose());
        _playbooksOpen.addAll(got.playbooks.map((item) => item.slug).where((slug) => !before.contains(slug)));
      } else {
        final now = switch (id) { 'rules' => got.rules, 'memory' => got.memory, _ => null };
        final playbook = got.playbooks.where((item) => 'playbook:${item.slug}' == id).firstOrNull;
        final text = now?.text ?? playbook?.text ?? sent, version = now?.version ?? playbook?.version ?? '';
        // (More typed while it was being saved stays an edit, of what was just saved.)
        if (edit.controller.text == sent) { edit.reset(text, version); } else { edit..kept = text..base = version; }
      }
      _took(got);
      lead.poke();
      if (mounted) showMessage(context, '已保存');
    } on BackendError catch (error) {
      edit.saving = false;
      if (mounted) showMessage(context, error.message);
      await _loadKnowledge();
    }
    if (mounted) _knowledgeTick.value++;
  }

  /// One text to edit: a notice when it changed elsewhere under the edit, the box, and under it how long it is, 放弃改动 and 保存.
  /// [force]: 保存 is there with nothing typed (规矩 changed outside the App: saving takes them as they read).
  List<Widget> _textEditor(BuildContext sheet, {required String id, required String text, required String version, required int limit,
      required Future<LeadKnowledge> Function(String text, String base) save, int lines = 8, String hint = '', bool force = false, Widget? more, VoidCallback? onDrop}) {
    final palette = sheet.palette;
    final edit = _edit(id, text, version);
    final fresh = id == _newPlaybook;
    final length = edit.controller.text.length;
    // (`behind`: the text is another than the one this edit began from: saving is held back until the user has seen it.)
    final behind = !fresh && edit.changed && edit.base != version;
    return [
      if (behind)
        Container(
          key: ValueKey('knowBehind:$id'), margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.fromLTRB(14, 10, 14, 4),
          decoration: BoxDecoration(color: sheet.soft.emberSoft, borderRadius: BorderRadius.circular(SoftLook.rowRadius)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('这份文字刚在别处改过（另一台设备，或领航自己加了一条）。你没存的改动还在下面，但存不进去：先把要留的复制出来。', style: TextStyle(color: palette.text, fontSize: 12.5, height: 1.5)),
            TextButton(key: ValueKey('knowLatest:$id'), onPressed: () => edit.reset(text, version), style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: EdgeInsets.zero), child: const Text('看最新的')),
          ])),
      // (A long text scrolls inside its box: the count and 保存 stay within reach under it.)
      TextField(
        key: ValueKey('knowText:$id'), controller: edit.controller, minLines: lines, maxLines: 14, keyboardType: TextInputType.multiline, autocorrect: false,
        style: TextStyle(color: palette.text, fontSize: 14, height: 1.6),
        decoration: InputDecoration(isDense: true, hintText: hint, hintMaxLines: 3, contentPadding: const EdgeInsets.all(14))),
      Padding(padding: const EdgeInsets.only(top: 4, bottom: 12), child: Row(children: [
        Text('$length / $limit 字', key: ValueKey('knowCount:$id'), style: TextStyle(color: length > limit ? palette.red : palette.text3, fontSize: 11.5)),
        const Spacer(),
        ?more,
        if (fresh || edit.changed)
          TextButton(key: ValueKey('knowDrop:$id'), onPressed: edit.saving ? null : onDrop ?? () => edit.reset(text, version),
              style: TextButton.styleFrom(visualDensity: VisualDensity.compact), child: Text(fresh ? '取消' : '放弃改动')),
        const SizedBox(width: 6),
        FilledButton(key: ValueKey('knowSave:$id'), onPressed: (edit.changed || force) && !behind && length <= limit && !edit.saving ? () => _saveText(id, save) : null,
            style: FilledButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('保存')),
      ])),
    ];
  }

  /// 记住？ rows still open for one of the texts, on top of its tab.
  List<Widget> _offered(LeadView view, String target) => [
        for (final item in view.remembering)
          if (item.target == target) Padding(padding: const EdgeInsets.only(bottom: 8), child: _rememberRow(item, key: ValueKey('sheetRemember:${item.id}'))),
      ];

  /// Where a text would be while the texts are not here: being read, or why not, with 再读一次.
  Widget _knowledgeWait(BuildContext sheet) => Padding(padding: const EdgeInsets.symmetric(vertical: 10), child: _knowledgeError.isEmpty
      ? Text('正在读…', key: const ValueKey('knowWait'), style: TextStyle(color: sheet.palette.text3, fontSize: 12.5))
      : Row(children: [
          Expanded(child: Text('没读到：$_knowledgeError', key: const ValueKey('knowError'), style: TextStyle(color: sheet.palette.text3, fontSize: 12.5, height: 1.5))),
          TextButton(key: const ValueKey('knowRetry'), onPressed: () { _knowledgeError = ''; _knowledgeTick.value++; _loadKnowledge(); }, child: const Text('再读一次')),
        ]));

  Future<void> _updateMemory(Future<LeadKnowledge> request) async {
    try {
      final got = await request;
      if (!mounted) return;
      _took(got);
      _knowledgeTick.value++;
      lead.poke();
    } on BackendError {
      if (mounted) await _loadKnowledge();
      rethrow;
    }
  }

  List<Widget> _memoryEditor(BuildContext sheet, LeadKnowledge known) {
    final editor = _textEditor(sheet, id: 'memory', text: known.memory.text, version: known.memory.version, limit: known.memory.limit, lines: 10,
        hint: '还没有记下什么。可以直接写，也可以跟它说「记住：…」。', save: (text, base) => widget.client.leadSaveText('memory', text: text, base: base));
    if (known.recallStamp == null) return editor;
    return [ExpansionTile(title: const Text('记忆原文 · 长期安排'), maintainState: true,
      subtitle: const Text('更正、停用或修改原文后，旧版本留在历史里。'), children: editor)];
  }

  /// ⋯: which model 领航 judges with, then what it goes by in four tabs: 规矩, 记忆 and 打法 (three texts the user edits, lead-files.ts)
  /// and 工具. Under 规矩: the rules that are code and the raised merge limits.
  void _rules(LeadView shown, {String? tab, List<String>? memoryRefs}) {
    if (tab != null) _rulesTab = tab;
    showAdaptiveSheet<void>(context: context, isScrollControlled: true, maxWidth: 520, maxHeight: 640, builder: (sheet) => ListenableBuilder(listenable: Listenable.merge([lead, _knowledgeTick]), builder: (sheet, _) => StatefulBuilder(builder: (sheet, redraw) {
          // (It follows the thread: a limit put back or a 记住？ settled leaves the list at once.)
          final palette = sheet.palette, view = lead.view ?? shown, known = _knowledge;
          // The texts changed (the view says so), or were never read: read them, after this frame.
          if (!_knowledgeLoading && (view.knowledge != _knowledgeAt || (known == null && _knowledgeError.isEmpty))) {
            WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) _loadKnowledge(); });
          }
          Widget lede(String words) => Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(words, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)));
          int offered(String target) => view.remembering.where((item) => item.target == target).length;
          // One height whichever tab is open, as on the desktop.
          return SafeArea(child: SizedBox(
            key: const ValueKey('rulesSheet'), height: MediaQuery.of(sheet).size.height * 0.7,
            child: ListView(padding: EdgeInsets.fromLTRB(20, 0, 20, 16 + MediaQuery.viewInsetsOf(sheet).bottom), children: [
              ..._models(sheet, view),
              Text('领航的规矩', style: _sheetTitle(sheet)),
              const SizedBox(height: 6),
              // One row of tabs, as on the desktop: 规矩 and 记忆 count the 记住？ rows waiting there, 打法 and 工具 what they hold.
              _RulesTabs(selected: _rulesTab, onSelected: (key) => redraw(() => _rulesTab = key), tabs: [
                ('rules', '规矩', offered('rules')), ('memory', '记忆', offered('memory')), ('playbooks', '打法', known?.playbooks.length ?? 0), ('tools', '工具', view.tools.length),
              ]),
              const SizedBox(height: 10),
              if (_rulesTab == 'tools')
                ..._toolServers(sheet, view)
              else if (_rulesTab == 'memory') ...[
                lede(known?.recallStamp == null ? '它记得的事：你的习惯，和各个项目里的情况。它想加一条时先问你；你随时能改、能删。只帮它判断，不给它权限。'
                    : '对话中的建议经你确认后才会保存。记忆只帮领航判断，不授予权限。'),
                if (known == null || known.memoryBase.isEmpty)
                  ..._offered(view, 'memory')
                else ...[
                  LeadMemoryPanel(known: known, refs: memoryRefs, pending: _offered(view, 'memory'),
                    load: widget.client.leadRecall,
                    review: (row, base, action, text, replace) => _updateMemory(widget.client.reviewLeadRecall(row, base, action, text, replace)),
                    change: (entry, action, base, text, until) => _updateMemory(widget.client.changeLeadMemory(entry.id, action, base, text: text, until: until))),
                ],
                if (known == null) _knowledgeWait(sheet) else ..._memoryEditor(sheet, known),
              ] else if (_rulesTab == 'playbooks') ...[
                lede('一类事照什么步骤做，第一行写「# 名字」。只是做法，不给权限。让它开活时说「按「名字」做」，它会带上那一份。'),
                ..._offered(view, 'playbook'),
                if (known == null) _knowledgeWait(sheet) else ..._playbooks(sheet, known),
              ] else ...[
                lede('你对它的要求，用自己的话写，一行一条，它照着办。合并、推送、发布、删除这类回不了头的事，它照样先问你。'),
                ..._offered(view, 'rules'),
                if (known == null) _knowledgeWait(sheet) else ...[
                  if (known.rules.outside)
                    Container(
                      key: const ValueKey('rulesOutside'), margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
                      decoration: BoxDecoration(color: sheet.soft.emberSoft, borderRadius: BorderRadius.circular(SoftLook.rowRadius)),
                      child: Text('这份规矩在 App 外面被改过，领航暂时不照它办。看一遍，没问题就点保存。', style: TextStyle(color: palette.text, fontSize: 12.5, height: 1.5))),
                  ..._textEditor(sheet, id: 'rules', text: known.rules.text, version: known.rules.version, limit: known.rules.limit, lines: 6, force: known.rules.outside,
                      save: (text, base) => widget.client.leadSaveText('rules', text: text, base: base)),
                  if (known.builtIn.isNotEmpty) lede('固定的，改不了：'),
                  for (final line in known.builtIn)
                    Padding(padding: const EdgeInsets.only(bottom: 6), child: Text('· $line', style: TextStyle(color: palette.text2, fontSize: 13, height: 1.5))),
                  const SizedBox(height: 8),
                ],
                for (final item in view.limits) _limitRow(sheet, view, item),
              ],
            ]),
          ));
        })));
  }

  /// 打法: each playbook by name, folded; open, its text to edit, with 删除 (after a confirm). 新建打法 starts one. None, one sentence.
  List<Widget> _playbooks(BuildContext sheet, LeadKnowledge known) {
    final palette = sheet.palette;
    final fresh = _edits[_newPlaybook];
    return [
      if (known.playbooks.isEmpty && fresh == null)
        Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text('还没有打法：点「新建打法」自己写，或者跟领航说「把刚才这几步存成打法」。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5))),
      for (final item in known.playbooks) ...[
        Material(color: sheet.soft.block, borderRadius: BorderRadius.circular(SoftLook.rowRadius), child: InkWell(
          key: ValueKey('playbook:${item.slug}'), borderRadius: BorderRadius.circular(SoftLook.rowRadius),
          onTap: () { if (!_playbooksOpen.remove(item.slug)) _playbooksOpen.add(item.slug); _knowledgeTick.value++; },
          child: Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13), child: Row(children: [
            Icon(_playbooksOpen.contains(item.slug) ? Icons.keyboard_arrow_down_rounded : Icons.chevron_right_rounded, size: 18, color: palette.text3),
            const SizedBox(width: 4),
            Expanded(child: Text(item.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 14, fontWeight: FontWeight.w600))),
            if (_edits['playbook:${item.slug}']?.changed == true) Text('改了，还没存', style: TextStyle(color: palette.amber, fontSize: 11.5)),
          ])))),
        const SizedBox(height: 6),
        if (_playbooksOpen.contains(item.slug))
          ..._textEditor(sheet, id: 'playbook:${item.slug}', text: item.text, version: item.version, limit: known.playbookLimit, lines: 6,
              save: (text, base) => widget.client.leadSavePlaybook(slug: item.slug, text: text, base: base),
              more: TextButton(key: ValueKey('playbookDelete:${item.slug}'), style: TextButton.styleFrom(visualDensity: VisualDensity.compact), onPressed: () async {
                final sure = await showDialog<bool>(context: sheet, builder: (dialog) => AlertDialog(
                      content: Text('删除打法「${item.title}」？删掉后领航不再能照它派活；已经派出去的不受影响。'),
                      actions: [
                        TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
                        TextButton(key: const ValueKey('playbookDeleteSure'), onPressed: () => Navigator.pop(dialog, true), child: Text('删除', style: TextStyle(color: palette.red))),
                      ]));
                if (sure != true || !mounted) return;
                try {
                  final got = await widget.client.leadSavePlaybook(slug: item.slug, text: '', base: item.version, remove: true);
                  if (!mounted) return;
                  _playbooksOpen.remove(item.slug);
                  final gone = _edits.remove('playbook:${item.slug}');
                  WidgetsBinding.instance.addPostFrameCallback((_) => gone?.controller.dispose());
                  _took(got);
                  lead.poke();
                } on BackendError catch (error) {
                  if (mounted) showMessage(context, error.message);
                  await _loadKnowledge();
                }
                if (mounted) _knowledgeTick.value++;
              }, child: Text('删除', style: TextStyle(color: palette.red)))),
      ],
      if (fresh != null) ...[
        Padding(padding: const EdgeInsets.only(top: 4, bottom: 6), child: Text('新打法', style: TextStyle(color: palette.text, fontSize: 14, fontWeight: FontWeight.w600))),
        ..._textEditor(sheet, id: _newPlaybook, text: '', version: '', limit: known.playbookLimit, lines: 6,
            save: (text, base) => widget.client.leadSavePlaybook(slug: '', text: text, base: ''),
            onDrop: () { final gone = _edits.remove(_newPlaybook); WidgetsBinding.instance.addPostFrameCallback((_) => gone?.controller.dispose()); _knowledgeTick.value++; }),
      ] else
        Align(alignment: Alignment.centerLeft, child: OutlinedButton(key: const ValueKey('playbookNew'), style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact),
            onPressed: () { _edit(_newPlaybook, '', '').controller.text = '# 新打法\n\n什么时候用：\n\n1. '; }, child: const Text('＋ 新建打法'))),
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
      Text('判断用的模型', style: _sheetTitle(sheet)),
      const SizedBox(height: 4),
      Text('模型可在「设置 → 模型与用途」里添加和修改。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
      const SizedBox(height: 4),
      for (final name in [...view.names, if (!view.names.contains(current)) current])
        Semantics(
          button: true,
          selected: name == current,
          child: InkWell(
            key: ValueKey('model:$name'), borderRadius: BorderRadius.circular(8),
            onTap: name == current || !view.names.contains(name) ? null : () => act(() => widget.client.leadModel(name)),
            child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 44), child: Row(children: [
              Icon(name == current ? Icons.radio_button_checked : Icons.radio_button_unchecked, size: 20, color: name == current ? palette.accent : palette.text3),
              const SizedBox(width: 10),
              Expanded(child: Text(view.names.contains(name) ? name : '$name（已删除）', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 14.5))),
            ])),
          ),
        ),
      // 思考量: the levels the backend lists, as the desktop's model menu has them; a backend too old to have it lists none.
      if (view.thinkingLevels.isNotEmpty) ...[
        const SizedBox(height: 10),
        Text('思考量', style: _sheetTitle(sheet)),
        const SizedBox(height: 4),
        Text('越高想得越细，也越慢、越费。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
        const SizedBox(height: 8),
        SoftTrack(children: [
          for (final (id: level, :label) in view.thinkingLevels)
            Expanded(child: SoftTab(
              inkKey: ValueKey('thinking:$level'), selected: level == view.thinking,
              onTap: level == view.thinking ? null : () => act(() => widget.client.leadThinking(level)),
              child: Text(label, style: TextStyle(color: level == view.thinking ? palette.text : palette.text2, fontSize: 14, fontWeight: level == view.thinking ? FontWeight.w600 : FontWeight.w400)),
            )),
        ]),
      ],
      // What sending does while 领航 answers: 插话 into that run, or 排队 after it (the desktop's model menu has the same two).
      if (view.busyEnter.isNotEmpty) ...[
        const SizedBox(height: 10),
        Text('回复中发送', style: _sheetTitle(sheet)),
        const SizedBox(height: 4),
        Text('插话：领航下一步就会看到；排队：这一轮办完再单独办。', style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.5)),
        const SizedBox(height: 8),
        SoftTrack(children: [
          for (final (id, label) in const [('steer', '插话'), ('queue', '排队')])
            Expanded(child: SoftTab(
              inkKey: ValueKey('busyEnter:$id'), selected: id == view.busyEnter,
              onTap: id == view.busyEnter ? null : () => act(() => widget.client.leadBusyEnter(id)),
              child: Text(label, style: TextStyle(color: id == view.busyEnter ? palette.text : palette.text2, fontSize: 14, fontWeight: id == view.busyEnter ? FontWeight.w600 : FontWeight.w400)),
            )),
        ]),
      ],
      ..._settings(sheet, view),
      const SizedBox(height: 12),
    ];
  }

  /// A cap as it is written: `5`, `2.5`.
  static String _amount(double cap) => cap == cap.roundToDouble() ? cap.toStringAsFixed(0) : '$cap';

  /// Opens the live Rich UI `spend_trends` view (7d / 30d) using `POST lead/ui/live`, matching the desktop trend sheet.
  Future<void> _openSpendTrends(BuildContext context, {int initialDays = 7}) async {
    var days = initialDays;
    Map<String, dynamic>? liveBlock;
    String? error;
    var loading = true;
    var started = false;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, setModalState) {
          Future<void> load(int nextDays) async {
            setModalState(() {
              days = nextDays;
              loading = true;
              error = null;
            });
            try {
              final data = await widget.client.leadUiLive({'source': 'spend_trends', 'days': nextDays});
              if (!sheet.mounted) return;
              setModalState(() {
                liveBlock = data;
                loading = false;
              });
            } catch (e) {
              if (!sheet.mounted) return;
              setModalState(() {
                error = '$e';
                loading = false;
              });
            }
          }
          if (!started) {
            started = true;
            Future.microtask(() => load(days));
          }
          final palette = sheet.palette;
          return DraggableScrollableSheet(
            expand: false,
            initialChildSize: 0.78,
            minChildSize: 0.45,
            maxChildSize: 0.94,
            builder: (sheet, scroll) => Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 14, 8, 6),
                  child: Row(children: [
                    const Expanded(child: Text('近期 Token 与花费趋势', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w700))),
                    IconButton(onPressed: () => Navigator.pop(sheet), icon: const Icon(Icons.close), tooltip: '关闭'),
                  ]),
                ),
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                  child: Row(children: [
                    for (final n in const [7, 30]) ...[
                      ChoiceChip(
                        key: ValueKey('spendTrendsDays:$n'),
                        label: Text('近 $n 天'),
                        selected: days == n,
                        onSelected: (_) { if (days != n) load(n); },
                      ),
                      const SizedBox(width: 8),
                    ],
                  ]),
                ),
                Expanded(
                  child: ListView(
                    controller: scroll,
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
                    children: [
                      if (loading)
                        const Padding(padding: EdgeInsets.symmetric(vertical: 32), child: Center(child: CircularProgressIndicator()))
                      else if (error != null)
                        Text('加载失败：$error', style: TextStyle(color: palette.red, fontSize: 13.5))
                      else if (liveBlock != null)
                        RichUiPanel(
                          spec: {'version': 1, 'blocks': [liveBlock!]},
                          stateKey: 'lead-spend-trends:$days',
                          store: _richUiState,
                          onConversation: openConversation,
                          onTask: _showTask,
                          onAsk: _openCard,
                          onDraft: _fillDraft,
                          onRefreshLive: widget.client.leadUiLive,
                        ),
                    ],
                  ),
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  /// Sets the daily cap: a number of USD, empty or 0 for none. The backend checks it and says what is wrong with it.
  /// Also displays today's token total & input/output/cache breakdown and offers the 7-day trend sheet.
  Future<void> _spendCap(BuildContext sheet, LeadSpend spend) async {
    final today = [spend.said, if (spend.note.isNotEmpty) spend.note].join('；');
    final hasTokenInfo = spend.tokenSaid.isNotEmpty || spend.tokenDetail.isNotEmpty;
    final warnUsage = spend.usageStatus == 'missing' || spend.usageStatus == 'partial';
    var value = spend.cap > 0 ? _amount(spend.cap) : '';
    var openTrends = false;
    final typed = await showDialog<String>(context: sheet, builder: (dialog) {
      final palette = dialog.palette;
      return AlertDialog(
          title: const Text('每天的花费上限'),
          scrollable: true,
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              if (hasTokenInfo) ...[
                Container(
                  key: const ValueKey('spendTokenBox'),
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                  decoration: BoxDecoration(
                    color: warnUsage ? Color.alphaBlend(dialog.soft.emberSoft, palette.surface) : dialog.soft.raised,
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        spend.tokenSaid.isNotEmpty ? spend.tokenSaid : '今日 Token',
                        style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: warnUsage ? palette.amber : palette.text),
                      ),
                      if (spend.tokenDetail.isNotEmpty) ...[
                        const SizedBox(height: 4),
                        Text(spend.tokenDetail, key: const ValueKey('spendTokenDetail'), style: TextStyle(fontSize: 12, color: palette.text2)),
                      ],
                      Align(
                        alignment: Alignment.centerRight,
                        child: TextButton(
                          key: const ValueKey('spendTrendsOpen'),
                          style: TextButton.styleFrom(visualDensity: VisualDensity.compact, padding: const EdgeInsets.symmetric(horizontal: 6)),
                          onPressed: () { openTrends = true; Navigator.pop(dialog); },
                          child: const Text('查看近 7 天趋势'),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 12),
              ],
              TextFormField(
                key: const ValueKey('spendCapInput'), initialValue: value, autofocus: true, keyboardType: const TextInputType.numberWithOptions(decimal: true),
                decoration: InputDecoration(prefixText: '\$ ', hintText: '不限', helperText: '$today。到了上限，领航只回你对它说的话，别的先放着，第二天接着办。留空或 0 是不设上限。', helperMaxLines: 6),
                onChanged: (text) => value = text,
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(dialog), child: const Text('取消')),
            FilledButton(key: const ValueKey('spendCapSave'), onPressed: () => Navigator.pop(dialog, value.trim()), child: const Text('保存')),
          ]);
    });
    if (openTrends) {
      if (sheet.mounted) await _openSpendTrends(sheet);
      return;
    }
    if (typed == null) return;
    await act(() => widget.client.leadSpendCap(typed.isEmpty ? 0 : num.tryParse(typed) ?? typed));
  }

  /// Under the model and 思考量, what else is set for 领航, one line each as on the desktop's model menu: what today cost and the
  /// daily cap (the backend's words; what to know about the cap just now stands in the day's place), 巡查, 简报时间. A backend
  /// too old to have one of them says nothing of it, and it is not shown.
  List<Widget> _settings(BuildContext sheet, LeadView view) {
    final palette = sheet.palette;
    final spend = view.spend, patrol = view.patrol, briefAt = view.briefAt;
    Widget line(Widget title, List<Widget> trailing, {Key? key, VoidCallback? onTap}) => InkWell(
          key: key, borderRadius: BorderRadius.circular(8), onTap: onTap,
          child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 44), child: Row(children: [Expanded(child: title), const SizedBox(width: 10), ...trailing])),
        );
    Text words(String text, {Key? key}) => Text(text, key: key, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 14.5));
    Future<void> pick(String now) async {
      final parts = now.split(':');
      final picked = await showTimePicker(context: sheet, initialTime: TimeOfDay(hour: int.tryParse(parts.first) ?? 9, minute: parts.length > 1 ? int.tryParse(parts[1]) ?? 0 : 0),
          helpText: '每天几点发简报', confirmText: '确定', cancelText: '取消', hourLabelText: '时', minuteLabelText: '分', errorInvalidText: '写一个有效的时间', builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: true), child: child!));
      if (picked == null) return;
      await act(() => widget.client.leadBriefAt('${picked.hour.toString().padLeft(2, '0')}:${picked.minute.toString().padLeft(2, '0')}'));
    }
    return [
      if (spend != null || (patrol != null && briefAt != null)) const SizedBox(height: 10),
      if (spend != null)
        line(
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              words(spend.note.isNotEmpty ? spend.note : spend.said, key: const ValueKey('spendSaid')),
              if (spend.tokenSaid.isNotEmpty)
                Text(
                  spend.tokenSaid,
                  key: const ValueKey('spendTokens'),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: (spend.usageStatus == 'missing' || spend.usageStatus == 'partial') ? palette.amber : palette.text2,
                    fontSize: 12.5,
                  ),
                ),
            ],
          ),
          [
            Text(spend.cap > 0 ? '每天上限 \$${_amount(spend.cap)}' : '不设上限', style: TextStyle(color: palette.text2, fontSize: 14.5)),
            Icon(Icons.chevron_right, size: 18, color: palette.text3),
          ],
          key: const ValueKey('spendCap'),
          onTap: () => _spendCap(sheet, spend),
        ),
      if (patrol != null && briefAt != null) ...[
        line(words('巡查'), [Switch(key: const ValueKey('patrol'), value: patrol, onChanged: (on) => act(() => widget.client.leadPatrol(on)))]),
        line(words('简报时间'), [
          if (briefAt.isNotEmpty) TextButton(key: const ValueKey('briefAt'), onPressed: () => pick(briefAt), child: Text(briefAt))
          else Text('不发', style: TextStyle(color: palette.text2, fontSize: 14.5)),
          // (Switched on again it is 09:00, the time it has until one is picked.)
          Switch(key: const ValueKey('brief'), value: briefAt.isNotEmpty, onChanged: (on) => act(() => widget.client.leadBriefAt(on ? '09:00' : ''))),
        ]),
      ],
    ];
  }

  /// The top bar has little room: a narrow phone, or large text on a phone.
  bool _tightBar(BuildContext context) => MediaQuery.sizeOf(context).width / MediaQuery.textScalerOf(context).scale(1) < 300;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return ListenableBuilder(listenable: lead, builder: (context, _) {
      final view = lead.view;
      final board=view?.board;
      final selectedTask = board != null && _tab == '任务'
          ? board.tasks.where((t) => t.id == _selectedTask).firstOrNull
          : null;
      final phoneTasks = !hasRail(context) && board != null && _tab == '任务' && selectedTask == null;
      final phoneTaskDetail = !hasRail(context) && selectedTask != null;
      final phoneChannelDetail = !hasRail(context) && board != null && _tab == '频道' && _channel.isNotEmpty;
      final ios = iosGlass(context);
      final phoneGlass = !hasRail(context) && ios;
      return WorkspaceScaffold(
        extendBodyBehindAppBar: phoneTasks && ios,
        scrollUnderTabs: phoneTasks,
        hideTabs: phoneTaskDetail || phoneChannelDetail,
        backgroundColor: (phoneTasks || phoneGlass) ? phoneCanvas(context) : null,
        drawer: board == null ? null : Theme(data: widget.app, child: _sidebar),
        appBar: (rail) {
          if (phoneTaskDetail && ios) {
            return AppBar(
              automaticallyImplyLeading: false,
              leadingWidth: 62,
              leading: iosBackButton(
                context,
                tooltip: '返回列表',
                onPressed: () => _panel.currentState?.closeDetail(),
              ),
              centerTitle: true,
              titleSpacing: 4,
              backgroundColor: phoneCanvas(context),
              surfaceTintColor: Colors.transparent,
              scrolledUnderElevation: 0,
              title: Text(
                board?.channel(selectedTask.channel)?.name ?? '任务详情',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: palette.text),
              ),
              actions: [
                phoneBarGroup(
                  context,
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      IconButton(
                        tooltip: selectedTask.pinned ? '取消置顶' : '置顶',
                        onPressed: () => _panel.currentState?.togglePin(selectedTask),
                        icon: Icon(selectedTask.pinned ? CupertinoIcons.pin_fill : CupertinoIcons.pin, size: 19),
                      ),
                      Builder(
                        builder: (btnCtx) => IconButton(
                          tooltip: '手工操作',
                          onPressed: () => _panel.currentState?.openOptions(selectedTask, btnCtx),
                          icon: const Icon(CupertinoIcons.ellipsis),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 12),
              ],
            );
          }
          return AppBar(
          automaticallyImplyLeading: !rail,
          leadingWidth: phoneGlass ? 62 : null,
          leading: rail ? const RailLeading() : board == null ? null
              : phoneChannelDetail && ios
              ? iosBackButton(context, tooltip: '返回频道', onPressed: () => _navigate('频道', channel: ''))
              : phoneGlass ? phoneBarGroup(context, const SidebarButton()) : const SidebarButton(),
          titleSpacing: phoneGlass ? 4 : 0,
          centerTitle: phoneGlass && !phoneTasks && _tab == '频道',
          flexibleSpace: phoneTasks && ios ? const PhoneTopVeil() : null,
          backgroundColor: phoneTasks
              ? (ios ? Colors.transparent : phoneCanvas(context))
              : phoneGlass ? phoneCanvas(context) : null,
          surfaceTintColor: Colors.transparent,
          scrolledUnderElevation: 0,
          shape: rail ? Border(bottom: BorderSide(color: palette.line, width: .5)) : null,
          title: phoneTasks ? (view!.enabled ? null : const Text('已停')) :
            phoneChannelDetail && ios
            ? Text(board.channel(_channel)?.name ?? '频道', maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: palette.text))
            : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children:[
              // Where the bar is tight (a narrow phone with large text) the channel it shows has the room, not the page's name
              // (both do not fit beside its buttons; the page is named in the sidebar and the tab bar).
              if (board == null || _tab == '频道' || !_tightBar(context))
                Flexible(child: Text(board==null || _tab=='对话'?'领航':_tab, maxLines: 1, overflow: TextOverflow.ellipsis)),
              if(board!=null && _tab!='频道') Flexible(flex: 2, child:TextButton(
                key:const ValueKey('channelPicker'),onPressed:()=>_panel.currentState?.chooseChannel(),
                style: TextButton.styleFrom(minimumSize: const Size(44, 40), padding: const EdgeInsets.symmetric(horizontal: 6)),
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
              if (board != null && !phoneTasks && !phoneChannelDetail)
                // What waits for the user: a quiet icon when nothing does; plain ● 等你 N (ember dot + ink words + ember count, no fill) when something does.
                view.countIn(_channel) > 0
                    ? () {
                        final count = view.countIn(_channel);
                        final tight = _tightBar(context);
                        return Center(child: Tooltip(message: '待办 $count', excludeFromSemantics: true, child: Semantics(container: true, button: true, label: '待办 $count', onTap: _openPanel, excludeSemantics: true,
                          child: Material(type: MaterialType.transparency, child: InkWell(
                            key: const ValueKey('leadInbox'), borderRadius: BorderRadius.circular(10), onTap: () => _openPanel(),
                            child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 44, minWidth: 44), child: Padding(padding: EdgeInsets.symmetric(horizontal: tight ? 8 : 10),
                              // Where the bar is tight, the dot and count alone (a screen reader still hears 待办 N): the channel keeps its room.
                              child: Row(mainAxisSize: MainAxisSize.min, mainAxisAlignment: MainAxisAlignment.center, children: [
                                Container(width: 7, height: 7, decoration: BoxDecoration(color: context.soft.ember, shape: BoxShape.circle)),
                                SizedBox(width: tight ? 5 : 6),
                                Text.rich(TextSpan(children: [
                                  if (!tight) const TextSpan(text: '等你 '),
                                  TextSpan(text: '$count', style: TextStyle(color: palette.amber, fontWeight: FontWeight.w700, fontFeatures: const [FontFeature.tabularFigures()])),
                                ]), key: const ValueKey('leadInboxCount'), style: TextStyle(color: palette.text, fontSize: 13.5, fontWeight: FontWeight.w600)),
                              ]))))))));
                      }()
                    : IconButton(key: const ValueKey('leadInbox'), tooltip: '待办 0', onPressed: () => _openPanel(), icon: Icon(ios ? CupertinoIcons.tray : Icons.inbox_outlined)),
              if (board == null) ...[
                _waitButton(palette, view.waitingConversations.length),
                _runButton(palette, view.watching.where((item) => item.status == 'running').length),
              ] else if (_tab=='对话' && !phoneGlass)
                IconButton(tooltip:'处理记录',icon:const Icon(Icons.history_rounded),onPressed:_openLedger)
              else if (_tab=='任务' && !dockSidebar(context) && !phoneTasks)
                IconButton(tooltip:'定时任务',icon:const Icon(Icons.alarm),onPressed:()=>_select(Destination.schedules)),
              if (phoneTasks) ...[
                phoneBarGroup(context, Row(mainAxisSize: MainAxisSize.min, children: [
                  IconButton(tooltip: '搜索任务', icon: Icon(ios ? CupertinoIcons.search : Icons.search_rounded),
                    onPressed: () => _panel.currentState?.toggleSearch()),
                  if (ios)
                    Builder(
                      builder: (btnCtx) => IconButton(
                        tooltip: '任务选项',
                        onPressed: () async {
                          final value = await showGlassMenu<String>(
                            context: btnCtx,
                            items: [
                              GlassMenuItem(
                                value: 'inbox',
                                label: '待办 ${view.countIn(_channel)}',
                                icon: CupertinoIcons.tray,
                                accent: view.countIn(_channel) > 0,
                              ),
                              const GlassMenuItem(value: 'schedule', label: '定时任务', icon: CupertinoIcons.alarm),
                              const GlassMenuItem(value: 'rules', label: '模型和规矩', icon: CupertinoIcons.slider_horizontal_3),
                            ],
                          );
                          if (!mounted || value == null) return;
                          switch (value) {
                            case 'inbox': _openPanel();
                            case 'schedule': _select(Destination.schedules);
                            case 'rules': _rules(view);
                          }
                        },
                        icon: Badge(
                          isLabelVisible: view.countIn(_channel) > 0,
                          backgroundColor: context.soft.ember,
                          child: const Icon(CupertinoIcons.ellipsis),
                        ),
                      ),
                    )
                  else
                    PopupMenuButton<String>(
                      tooltip: '任务选项',
                      icon: Badge(isLabelVisible: view.countIn(_channel) > 0,
                        backgroundColor: context.soft.ember, child: const Icon(Icons.more_vert)),
                      onSelected: (value) {
                        switch (value) {
                          case 'inbox': _openPanel();
                          case 'schedule': _select(Destination.schedules);
                          case 'rules': _rules(view);
                        }
                      },
                      itemBuilder: (_) => [
                        PopupMenuItem(value: 'inbox', child: Text('待办 ${view.countIn(_channel)}')),
                        const PopupMenuItem(value: 'schedule', child: Text('定时任务')),
                        const PopupMenuItem(value: 'rules', child: Text('模型和规矩')),
                      ],
                    ),
                ])),
                const SizedBox(width: 12),
              ] else if (phoneGlass) ...[
                phoneBarGroup(
                  context,
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (_tab == '对话')
                        IconButton(tooltip: '处理记录', icon: const Icon(CupertinoIcons.clock), onPressed: _openLedger),
                      IconButton(
                        key: const ValueKey('leadMore'),
                        tooltip: '模型和规矩',
                        onPressed: () => _rules(view),
                        icon: const Icon(CupertinoIcons.ellipsis),
                      ),
                    ],
                  ),
                ),
                const SizedBox(width: 12),
              ] else ...[
                IconButton(key: const ValueKey('leadMore'), tooltip: '模型和规矩', onPressed: () => _rules(view), icon: Icon(Icons.more_horiz, color: palette.text2)),
                const SizedBox(width: 4),
              ],
            ],
          ],
        );
        },
        body: view?.board == null ? _body(palette, view) : LeadBoardPanel(
          key: _panel, feed: lead, channel: _channel, tab: _tab, initialTask: _selectedTask, open: openConversation, decide: _openPanel,
          onSelectTask: (id) {
            setState(() => _selectedTask = id);
            _updateSidebar();
          },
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
  Widget _waitButton(Palette palette, int count) => Center(child: InkWell(
        key: const ValueKey('leadWait'), borderRadius: BorderRadius.circular(10), onTap: () => _openOverview(),
        child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 44), child: Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (count > 0) ...[Container(width: 7, height: 7, decoration: BoxDecoration(color: context.soft.ember, shape: BoxShape.circle)), const SizedBox(width: 6)],
          Text.rich(TextSpan(children: [
            const TextSpan(text: '等你 '),
            TextSpan(text: '$count', style: TextStyle(color: count > 0 ? palette.amber : palette.text3, fontWeight: count > 0 ? FontWeight.w700 : FontWeight.w400, fontFeatures: const [FontFeature.tabularFigures()])),
          ]), style: TextStyle(color: count > 0 ? palette.text : palette.text3, fontSize: 13.5, fontWeight: FontWeight.w600)),
        ]))),
      ));

  /// 在跑 M: followed conversations whose turn is going on (one waiting for the user is under 等你, not here); it opens the sheet at 在跑.
  Widget _runButton(Palette palette, int count) => InkWell(
        key: const ValueKey('leadRunning'), borderRadius: BorderRadius.circular(8), onTap: () => _openOverview(running: true),
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 8), child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (count > 0) ...[SizedBox(width: 10, height: 10, child: CircularProgressIndicator(strokeWidth: 1.4, color: palette.accent)), const SizedBox(width: 5)],
          Text('在跑 $count', style: TextStyle(color: count > 0 ? palette.text2 : palette.text3, fontSize: 13.5, fontWeight: FontWeight.w500)),
        ])),
      );

  bool _requestedHistory = false;
  bool _fullHistory = false;
  Widget _body(Palette palette, LeadView? view) {
    if (view == null) {
      if (lead.missing) return _centered(palette, '这个后端还没有领航', '把电脑上的 CoderFleet 升级到和 App 一样的版本就有了。');
      if (lead.error == null) return const Center(child: CircularProgressIndicator.adaptive());
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text('${lead.error}。会自己再试。', textAlign: TextAlign.center, style: TextStyle(color: palette.text3)),
            const SizedBox(height: 12),
            OutlinedButton(onPressed: lead.poke, child: const Text('立即重试')),
          ]),
        ),
      );
    }
    // A tool audit with a progressId is already shown under its originating message.
    final shown = (view.board?.filter(lead.thread, _channel) ?? lead.thread)
        .where((item) => item.progressId.isEmpty && (view.board == null || _fullHistory ||
            // The main thread: what needs nothing of the user is not in it (the backend's reading, `threadRole`), nor a card
            // they only went to look at, nor a 记住？ already settled. 完整来往 has every line.
            ((item.threadRole.isNotEmpty ? item.threadRole!='activity' :
                !_settled(item) || item.files.isNotEmpty || item.attachments.isNotEmpty) && !_wentToLook(item) && !(item.type == 'remember' && !item.remembering)))).toList();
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
    // What was part way through on a card no longer waiting goes with it (the controller itself is left to the sheet that may still show it).
    final waiting = {for (final item in view.withOlderAsks) if (item.open) item.id};
    _picks.removeWhere((id, _) => !waiting.contains(id));
    _ruleTicks.removeWhere((id) => !waiting.contains(id));
    final asks = {for (final item in view.withOlderAsks) if (item.type == 'ask') item.id};
    _askKeys.removeWhere((id, _) => !asks.contains(id));
    final starts = {for (final item in view.items) if (item.type == 'did' && item.action == 'start') item.id};
    _startKeys.removeWhere((id, _) => !starts.contains(id));
    // Words nothing has read yet (排队, or 插话 not read): above the box ([_unreadDock]), where they can still be moved or taken
    // back; in the thread once read, where they were read. Words taken back are never shown.
    final unread = _fullHistory ? <LeadItem>[] : shown.where((i) => i.type == 'user' && (i.queued || i.steering)).toList();
    final unreadIds = {for (final item in unread) item.id};
    final turns = view.activeIn(_channel).where((t)=>!shown.any((i)=>i.id==t.id && i.queued)).toList();
    shown.removeWhere((i) => unreadIds.contains(i.id) || i.withdrawn);
    final visible = shown.map((item) => item.id).toSet();
    shown.insertAll(0, turns.where((t) => !visible.contains(t.id)).map((t) => t.owner).whereType<LeadItem>());
    // Lines new since the user began reading further up wait below ([_keepPlace]); the pages of 看更早的记录 come in as asked.
    if (_heldChannel != _channel) _held = null;
    final held = _held, earlierPages = {for (final item in lead.older) item.id};
    var heldBack = 0;
    if (held != null) {
      final news = shown.where((item) => !held.contains(item.id) && !earlierPages.contains(item.id)).map((item) => item.id).toSet();
      heldBack = news.length;
      shown.removeWhere((item) => news.contains(item.id));
    }
    // (Every line received so far, not only those shown: lines kept out of this view, as 领航's activity, are not new when 完整来往 shows them.)
    _lastShown = {for (final item in shown) item.id, for (final item in lead.thread) item.id, ...?held};
    final active = turns.isNotEmpty;
    _stoppingGoing.removeWhere((run) => !view.going.any((entry) => entry.run == run) && !turns.any((t)=>t.run==run));
    final reconnecting = lead.error != null && !lead.unauthorized;
    final going = view.going.where((e)=>_channel.isEmpty || e.channel==_channel).toList();
    final thread = _thread(shown, turns, reconnecting);
    // A run on a task whose chip is in the thread shows there, once: the chip says where it stands (领航在核对) and has its 停止
    // beside it ([_ticket]). The strip is for what has no line here.
    final background = view.board == null || _fullHistory ? going : _unchipped(going);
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
      ...thread,
      // With a board, what goes on in the background is one quiet strip above the box ([_backgroundStrip]), not lines in the
      // conversation: it never pushes what the user is reading. An older backend (no board) keeps its rows at the end.
      if (view.board == null || _fullHistory) for(final entry in background) _goingRow(entry),
    ].reversed.toList();
    final typing = MediaQuery.viewInsetsOf(context).bottom > 0;
    // The ledger gives its room to the thread and the box whenever the box is in use: the keyboard up, a card being
    // answered in it, or something typed or attached (on a small phone the box alone can take most of the page).
    final calm = !typing && _replyTo.isEmpty && input.text.trim().isEmpty && attachments.isEmpty;
    return LayoutBuilder(builder: (_, box) => Column(children: [
      if (lead.error != null && !(active && reconnecting))
        Container(width: double.infinity, color: context.soft.emberSoft, padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
            child: Text(reconnecting ? '正在重连' : lead.error!, style: TextStyle(color: palette.amber, fontSize: 13))),
      if (view.board==null && view.enabled && calm) _ledgerLine(palette, view),
      // (The pill floats over the thread's foot: coming and going it changes nothing of the thread's room, so nothing moves or stops a glide.)
      Expanded(child: Stack(fit: StackFit.expand, children: [
        Listener(onPointerDown: (_) => _fingers++, onPointerUp: (_) => _fingers = max(0, _fingers - 1),
          onPointerCancel: (_) => _fingers = max(0, _fingers - 1), child: Align(alignment: Alignment.topCenter, child: ListView(
          key: _threadKey, controller: scroller, reverse: true, shrinkWrap: true, keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 8), children: rows,
        ))),
        if (heldBack > 0) Positioned(left: 0, right: 0, bottom: 4, child: _newLinesPill(palette, heldBack)),
      ])),
      if (view.board != null && !_fullHistory && background.isNotEmpty) _backgroundStrip(palette, background),
      if (unread.isNotEmpty) _unreadDock(palette, unread, active),
      _composer(palette, view, room: box.maxHeight),
    ]));
  }

  /// Words said while 领航 answers that nothing has read yet, a row each above the box (as the desktop's `unreadDock`): 插话中 (put
  /// into the run going on) or 排队中 (a run of their own after it). Each can be moved to the other, taken back into the box to
  /// edit, or taken back; read meanwhile, the backend says so and nothing changes.
  Widget _unreadDock(Palette palette, List<LeadItem> items, bool running) {
    final soft = context.soft;
    // The move to the other side stays a word (it is what the row is for); taking back to edit and deleting are icons.
    Widget link(String key, String label, Future<void> Function() run) => TextButton(key: ValueKey(key), onPressed: () => act(run),
        style: TextButton.styleFrom(minimumSize: const Size(44, 36), padding: const EdgeInsets.symmetric(horizontal: 8), visualDensity: VisualDensity.compact),
        child: Text(label, style: TextStyle(color: palette.text2, fontSize: 13)));
    Widget icon(String key, IconData glyph, String tip, Future<void> Function() run) => IconButton(key: ValueKey(key), tooltip: tip, onPressed: () => act(run),
        visualDensity: VisualDensity.compact, constraints: const BoxConstraints(minWidth: 36, minHeight: 36), icon: Icon(glyph, size: 17, color: palette.text3));
    Widget chip(bool steering) {
      final color = steering ? palette.accent : palette.text2;
      return Container(padding: const EdgeInsets.fromLTRB(7, 2, 8, 2),
        decoration: BoxDecoration(color: steering ? soft.accentSoft : palette.fill, borderRadius: BorderRadius.circular(99)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Container(width: 6, height: 6, decoration: BoxDecoration(shape: BoxShape.circle, color: steering ? color : null, border: steering ? null : Border.all(color: color, width: 1.4))),
          const SizedBox(width: 5),
          Text(steering ? '插话中' : '排队中', style: TextStyle(color: color, fontSize: 11.5, height: 1.3)),
        ]));
    }
    Future<void> edit(LeadItem item) async {
      final text = await widget.client.leadWithdraw(item.id);
      if (!mounted || text.isEmpty) return;
      input.text = [text, input.text].where((part) => part.isNotEmpty).join('\n');
      input.selection = TextSelection.collapsed(offset: input.text.length);
    }
    // A tray on top of the box, the way a coding CLI shows what it has not read yet.
    return Padding(key: const ValueKey('leadUnread'), padding: const EdgeInsets.fromLTRB(22, 0, 22, 0), child: Container(
      padding: const EdgeInsets.fromLTRB(10, 4, 2, 4),
      decoration: BoxDecoration(color: soft.block, borderRadius: const BorderRadius.vertical(top: Radius.circular(SoftLook.blockRadius))),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        for (final item in items) Row(key: ValueKey('unread:${item.id}'), children: [
          chip(item.steering),
          const SizedBox(width: 8),
          Expanded(child: Text(item.text.isEmpty ? '（附件）' : item.text, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 13.5))),
          if (item.steering) link('queue:${item.id}', '改为排队', () => widget.client.leadRoute(item.id, 'queue'))
          else if (running) link('steer:${item.id}', '插话', () => widget.client.leadRoute(item.id, 'steer')),
          if (item.attachments.isEmpty) icon('edit:${item.id}', Icons.edit_outlined, '编辑', () => edit(item)),
          icon('withdraw:${item.id}', Icons.close_rounded, '删除', () => widget.client.leadWithdraw(item.id)),
        ]),
      ]),
    ));
  }

  /// N 条新消息: lines that came while the user read further up; a tap brings them in and goes to them.
  Widget _newLinesPill(Palette palette, int count) => Padding(padding: EdgeInsets.zero, child: Center(child: Semantics(container: true, button: true,
    label: '$count 条新消息，到最新', onTap: _toEnd, excludeSemantics: true, child: Material(color: palette.surface, elevation: 1, shape: const StadiumBorder(), child: InkWell(
      key: const ValueKey('newLines'), customBorder: const StadiumBorder(), onTap: _toEnd,
      child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 32), child: Padding(padding: const EdgeInsets.fromLTRB(12, 6, 10, 6), child: Row(mainAxisSize: MainAxisSize.min, children: [
        Flexible(child: Text('$count 条新消息', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.accent, fontSize: 13, fontWeight: FontWeight.w600))),
        const SizedBox(width: 2),
        Icon(Icons.arrow_downward, size: 15, color: palette.accent),
      ]))))))));

  /// What 领航 is doing in the background (events it handles by itself), as one line above the box: a spinner, how many, and the
  /// first one's step. A tap opens them in a sheet, each with its own 停止. It changes in place and never moves the thread.
  Widget _backgroundStrip(Palette palette, List<LeadGoing> background) {
    final first = background.first;
    final name = first.conversation.isNotEmpty ? first.conversation : first.task.isNotEmpty ? first.task : _lead;
    return Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 2), child: Align(alignment: Alignment.centerLeft, child: Semantics(container: true, button: true,
      label: '领航后台在处理 ${background.length} 件', onTap: _openBackground, excludeSemantics: true, child: Material(color: palette.surface.withValues(alpha: .72), shape: const StadiumBorder(), child: InkWell(
      key: const ValueKey('leadBackground'), customBorder: const StadiumBorder(), onTap: () => _openBackground(),
      child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 32), child: Padding(padding: const EdgeInsets.fromLTRB(10, 6, 8, 6), child: Row(mainAxisSize: MainAxisSize.min, children: [
        SizedBox(width: 10, height: 10, child: CircularProgressIndicator(strokeWidth: 1.4, color: palette.accent)),
        const SizedBox(width: 8),
        Flexible(child: Text.rich(TextSpan(children: [
          TextSpan(text: '后台 ${background.length} 件', style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600)),
          TextSpan(text: '  ·  $name ${first.step.isEmpty ? '在想…' : '${first.step}…'}'),
        ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12.5))),
        const SizedBox(width: 2),
        Icon(Icons.expand_less, size: 16, color: palette.text3),
      ]))),
    )))));
  }

  /// The background runs in a sheet: each with what it is on, its own steps folded, and 停止 for it alone.
  void _openBackground() => showModalBottomSheet<void>(context: context, isScrollControlled: true, useSafeArea: true, showDragHandle: true, builder: (sheet) =>
      ListenableBuilder(listenable: Listenable.merge([lead, _pageTick]), builder: (context, _) {
        final list = _unchipped([...?lead.view?.going.where((e) => _channel.isEmpty || e.channel == _channel)]);
        if (list.isEmpty) WidgetsBinding.instance.addPostFrameCallback((_) { if (sheet.mounted && (ModalRoute.of(sheet)?.isCurrent ?? false)) Navigator.of(sheet).pop(); });
        return SafeArea(child: ListView(shrinkWrap: true, padding: const EdgeInsets.fromLTRB(16, 0, 16, 16), children: [
          Padding(padding: const EdgeInsets.only(bottom: 4), child: Text('领航在后台处理', style: _sheetTitle(context))),
          Padding(padding: const EdgeInsets.only(bottom: 8), child: Text('这些是对话停下后领航自己在跟的事，不用你等；要你定的会出现在对话里。',
              style: TextStyle(color: context.palette.text3, fontSize: 12.5, height: 1.45))),
          for (final entry in list) _goingRow(entry),
        ]));
      }));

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
      words: item.type == 'seen' ? _seenSaid : _didSaid(item), chips: _sentChips(item),
      open: _groups.contains('one:${item.id}'), onToggle: () => _toggle('one:${item.id}'), onOpen: () => openConversation(item.conversationId));

  /// Questions from 领航 itself go directly to the user.
  _Flow _flowIn(LeadItem item, {bool both = false}) => item.kind == 'projectChoice' || item.kind == 'project' || item.kind == 'schedule' || item.kind == 'grant' || item.kind == 'tool' || item.kind == 'budget'
      ? const _Flow(from: _lead, to: _you)
      : _Flow(from: item.conversation, fromColour: _colour(item.projectId), to: _lead, arrow: both ? '⇄' : '→');

  /// The task a reply is about, as one small chip under its words: where it stands (a dot and a word) and its short title; a tap opens
  /// the task. Nothing the reply already says is repeated here: the summary, steps and results are on the task's page.
  /// A run of 领航's on the task (it checks what came back) is this chip's state, not a second line in the 后台 strip: its 停止 sits
  /// beside the chip.
  Widget _ticket(String id, {bool top = false}) {
    final task=lead.view?.board?.tasks.where((t)=>t.id==id).firstOrNull;
    if(task==null) return const SizedBox.shrink();
    final runs = [...?lead.view?.going.where((e) => e.taskId == id)];
    final stopping = runs.isNotEmpty && runs.every((e) => _stoppingGoing.contains(e.run));
    return Padding(padding: top ? const EdgeInsets.only(bottom: 6) : const EdgeInsets.only(top: 6), child: Row(children: [
      Flexible(child: TaskChip(key: ValueKey('ticket:$id'), task: task, onTap: () => _showTask(id))),
      if (runs.isNotEmpty) Tooltip(message: '停下领航在这件事上的处理', child: TextButton(key: ValueKey('ticketStop:$id'),
          onPressed: stopping ? null : () { for (final e in runs) { stopGoing(e.run); } },
          style: TextButton.styleFrom(minimumSize: const Size(44, 36), padding: const EdgeInsets.symmetric(horizontal: 8), foregroundColor: context.palette.text2),
          child: Text(stopping ? '正在停止…' : '停止', style: const TextStyle(fontSize: 13)))),
    ]));
  }

  /// Tasks whose chip the thread shows now (set as [_thread] lays it out).
  Set<String> _chipped = const {};
  Set<String> _recentUiIds = const {};
  /// The runs with no chip in the thread: what the 后台 strip and its sheet list.
  List<LeadGoing> _unchipped(List<LeadGoing> going) => going.where((e) => e.taskId.isEmpty || !_chipped.contains(e.taskId)).toList();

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
    final compact = view.board != null && !_fullHistory;
    final active = view.activeIn(_channel).any((t) => t.id == item.id);
    final running = item.progress.where((s) => s.tool.status == ToolStatus.running);
    final folded = (compact || !active && running.isEmpty) &&
        (view.hasChatTurns || view.items.any((line) => line.requestId == item.id));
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
  Widget _item(LeadItem item, {List<LeadItem> cards = const [], bool showTask = false, List<LeadItem> earlier = const [], List<LeadItem> decided = const [], bool brief = false}) {
    if (item.type == 'lead') return _reply(item, cards: cards, showTask: showTask, earlier: earlier, decided: decided);
    final row = _row(item, cards: cards, showTask: showTask, brief: brief);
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

  /// 领航's reply: its words (no 领航 → 你 head: in this thread what it says is said to the user; only words it said unasked are marked
  /// 简报 / 巡查 / 闹钟), what its run opened, the task it is about as one chip, and one faint footer: time, copy, what its run did,
  /// and the earlier updates of the same task. A report nobody asked for (a task's update) shows its first lines and opens whole on a tap.
  Widget _reply(LeadItem item, {List<LeadItem> cards = const [], bool showTask = false, List<LeadItem> earlier = const [], List<LeadItem> decided = const []}) {
    final palette = context.palette;
    final tag = const {'brief': '简报', 'patrol': '巡查', 'alarm': '闹钟'}[item.proactive] ?? '';
    final stepsKey = 'steps:${item.id}', earlierKey = 'updates:${item.taskId}';
    final stepsOpen = _groups.contains(stepsKey), earlierOpen = _groups.contains(earlierKey);
    // Unasked (a task's update or hand-back): folded to its first lines when it takes more room than that as laid out, at this width
    // and text size (the whole stays one tap away in a dialog of its own, and on the task's page; closing it leaves the thread folded
    // as it was, so nothing stays open with no way back). Not by how many characters or lines it has: four short paragraphs on a
    // narrow phone with large text are as tall as many words.
    final foldable = item.requestId.isEmpty && item.taskId.isNotEmpty;
    final taskCard = foldable && item.proactive.isEmpty;
    final folded = foldable && _tall.contains(item.id);
    Widget words = WholeMessage(text: item.text, child: StreamingAnswer(immediate: true, key: _replyWords[item.id] ?? const ValueKey('words'), text: item.text, live: false, onConversation: openConversation));
    if (foldable) {
      final room = MediaQuery.sizeOf(context).height;
      final cap = max(108.0, room * .25 - (taskCard ? 20.0 : 0.0));
      words = _HeightFold(limit: min(112 * MediaQuery.textScalerOf(context).scale(1), cap), open: false,
          onTall: (tall) { if (mounted && tall != _tall.contains(item.id)) setState(() => tall ? _tall.add(item.id) : _tall.remove(item.id)); },
          child: folded ? IgnorePointer(child: words) : words);
      if (folded) {
        words = Semantics(button: true, label: '展开全文', onTap: () => _showWhole(item), child: GestureDetector(key: ValueKey('fold:${item.id}'), behavior: HitTestBehavior.opaque, onTap: () => _showWhole(item),
          child: ShaderMask(blendMode: BlendMode.dstIn, shaderCallback: (rect) => const LinearGradient(begin: Alignment.topCenter, end: Alignment.bottomCenter,
              colors: [Colors.black, Colors.black, Colors.transparent], stops: [0, .62, 1]).createShader(rect), child: words)));
      }
    }
    final whole = !folded;
    Widget foot(String label, VoidCallback onTap, {Key? key, bool? open, bool flushLeft = false}) => Semantics(button: true, expanded: open, child: InkWell(key: key, borderRadius: BorderRadius.circular(6), onTap: onTap,
        child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 32), child: Padding(padding: flushLeft ? const EdgeInsets.only(right: 6) : const EdgeInsets.symmetric(horizontal: 6), child: Row(mainAxisSize: MainAxisSize.min, children: [
          Text(label, style: TextStyle(color: palette.text3, fontSize: 12)),
          if (open != null) Icon(open ? Icons.expand_more : Icons.chevron_right, size: 14, color: palette.text3),
        ])))));
    return _LeadMark(key: ValueKey(item.id), card: taskCard, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (tag.isNotEmpty) Align(alignment: Alignment.centerLeft, child: Container(
        key: const ValueKey('leadOwn'), margin: const EdgeInsets.only(bottom: 4), padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: context.soft.accentSoft, borderRadius: BorderRadius.circular(999)),
        child: Text(tag, style: TextStyle(color: palette.accent, fontSize: 11.5, fontWeight: FontWeight.w600)))),
      if (taskCard && showTask) _ticket(item.taskId, top: true),
      if (earlierOpen) ...[
        // Each whole, as a reply of its own (its links, its time and its 执行过程), set off by a faint rule as the task's history.
        for (final old in earlier) Container(key: ValueKey('earlier:${old.id}'), margin: const EdgeInsets.only(bottom: 6), padding: const EdgeInsets.only(left: 10),
            decoration: BoxDecoration(border: Border(left: BorderSide(color: palette.line, width: 2))), child: _item(old)),
      ],
      // What the user decided on this task's cards before these words: faint lines, each opening its card.
      for (final card in decided) _DecidedLine(key: ValueKey('decided:${card.id}'), item: card, onOpen: () => _openCard(card.id)),
      words,
      if (!whole) Align(alignment: Alignment.centerLeft, child: foot('展开全文', () => _showWhole(item), key: ValueKey('more:${item.id}'), flushLeft: true)),
      if (item.ui != null)
        RichUiPanel(
          spec: item.ui!,
          stateKey: item.run.isNotEmpty ? 'run:${item.run}' : item.id,
          store: _richUiState,
          onConversation: openConversation,
          onTask: _showTask,
          onAsk: _openCard,
          onDraft: _fillDraft,
          onRefreshLive: widget.client.leadUiLive,
          collapsible: item.ui!['blocks'] is List && (item.ui!['blocks'] as List).length >= 3,
          collapsedByDefault: item.ui!['blocks'] is List && (item.ui!['blocks'] as List).length >= 3 && !_recentUiIds.contains(item.id),
        ),
      for (final card in cards) _item(card, brief: true),
      if (!taskCard && showTask) _ticket(item.taskId),
      // The footer: its time, then copy, then what its run did and the task's earlier updates (each opens in place).
      Padding(padding: EdgeInsets.only(top: taskCard ? 0 : 2), child: Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
        if (item.at case final at?) MessageTime(at),
        CopyButton(text: item.text, tooltip: '复制', inLine: true),
        if (item.memoryRefs.isNotEmpty && lead.view != null)
          foot('本轮记忆', () => _rules(lead.view!, tab: 'memory', memoryRefs: item.memoryRefs)),
        if (item.steps.isNotEmpty) foot('执行过程 · ${leadStepsCount(item.steps)}', () => _toggle(stepsKey), key: ValueKey(stepsKey), open: stepsOpen),
        if (earlier.isNotEmpty) foot('更早 ${earlier.length} 条进展', () => _toggle(earlierKey), key: ValueKey(earlierKey), open: earlierOpen),
      ])),
      if (stepsOpen && item.steps.isNotEmpty) _stepsBody(item.steps),
    ]));
  }

  void _fillDraft(String text) {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return;
    final next = input.text.trim().isEmpty ? trimmed : '${input.text}\n$trimmed';
    setState(() {
      _inputRevision += 1;
      input.value = TextEditingValue(text: next, selection: TextSelection.collapsed(offset: next.length));
      _drafts[_channel] = next;
    });
  }

  /// A folded report whole, in a dialog that scrolls: closed by ✕, a tap beside it, Esc or back (the thread under it stays folded).
  void _showWhole(LeadItem item) => showDialog<void>(context: context, barrierLabel: '关闭', builder: (dialog) {
    final palette = dialog.palette;
    return Dialog(key: ValueKey('whole:${item.id}'), insetPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 32),
      child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 720), child: Semantics(scopesRoute: true, namesRoute: true, explicitChildNodes: true, label: '全文',
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(padding: const EdgeInsets.fromLTRB(20, 8, 6, 0), child: Row(children: [
            Expanded(child: Semantics(header: true, child: Text('全文', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700, color: palette.text)))),
            IconButton(key: const ValueKey('wholeClose'), tooltip: '关闭', icon: const Icon(Icons.close), onPressed: () => Navigator.of(dialog).pop()),
          ])),
          Flexible(child: SingleChildScrollView(key: const ValueKey('wholeScroll'), padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              WholeMessage(text: item.text, child: StreamingAnswer(immediate: true, text: item.text, live: false, onConversation: (id) { Navigator.of(dialog).pop(); openConversation(id); })),
              if (item.ui != null)
                RichUiPanel(
                  spec: item.ui!,
                  stateKey: item.run.isNotEmpty ? 'run:${item.run}' : item.id,
                  store: _richUiState,
                  onConversation: (id) { Navigator.of(dialog).pop(); openConversation(id); },
                  onTask: (id) { Navigator.of(dialog).pop(); _showTask(id); },
                  onAsk: (id) { Navigator.of(dialog).pop(); _openCard(id); },
                  onDraft: (text) { Navigator.of(dialog).pop(); _fillDraft(text); },
                  onRefreshLive: widget.client.leadUiLive,
                ),
            ]))),
        ]))));
  });

  /// [cards]: under a reply, the conversations the same run opened (their blocks, between its words and its time).
  Widget _row(LeadItem item, {List<LeadItem> cards = const [], bool showTask = false, bool brief = false}) {
    final key = ValueKey(item.id);
    return switch (item.type) {
      // The user's time is a line under the bubble, on their side (as in a conversation).
      'user' => Padding(key: key, padding: const EdgeInsets.only(top: 4),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          // (柔卡: the user's bubble is a white card on the grey canvas; a hairline border keeps it crisp in dark mode.)
          Theme(data: _bubbleTheme(context), child: UserMessage(
            text: item.text,
            images: item.attachments,
            cache: images,
            time: item.at,
            label: item.queued ? '已排队' : item.into.isNotEmpty ? '插话' : null,
            bubbleBorder: Border.all(
              color: Theme.of(context).brightness == Brightness.dark ? context.palette.line : context.palette.line.withValues(alpha: 0.55),
              width: Theme.of(context).brightness == Brightness.dark ? 0.75 : 0.5,
            ),
          )),
          if (item.ciStatus.isNotEmpty)
            Text(item.ciStatus, style: TextStyle(color: context.palette.text2, fontSize: 13)),
          for (final row in item.relays)
            TextButton(onPressed: () => openConversation(row.conversationId, turnId: row.turnId),
              child: Text('${row.conversation} · ${row.label}')),
          ..._progress(item),
        ])),
      // A reply's time is under its words, on its side (as under a conversation's answer); its head says only whose words go to whom.
      'lead' => _reply(item, cards: cards, showTask: showTask),
      'note' when item.failed && item.partial.isNotEmpty => _LeadMark(key: key, child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Answer(text: item.partial, onConversation: openConversation),
          _FailNote(item: item),
        ])),
      'note' when item.partial.isNotEmpty => _LeadMark(key: key, child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Answer(text: item.partial, onConversation: openConversation),
          Text(item.text, style: TextStyle(color: context.palette.text2, fontSize: 13)),
        ])),
      'note' when item.failed => _FailNote(key: key, item: item),
      'note' => Padding(key: key, padding: const EdgeInsets.symmetric(vertical: 6), child: Center(child: Wrap(alignment: WrapAlignment.center, crossAxisAlignment: WrapCrossAlignment.center, spacing: 6, children: [
          Text(item.text, textAlign: TextAlign.center, style: TextStyle(color: context.palette.text3, fontSize: 12.5)),
          if (_stamp(item.at) case final time?) _Time(time),
        ]))),
      // A conversation it opened: a block of its own. What it settled and cannot be taken back: one row. What can: whole, with 撤回.
      'did' when item.action == 'start' => KeyedSubtree(key: key, child: _StartBlock(key: _startKeys.putIfAbsent(item.id, GlobalKey.new), item: item, images: images, client: widget.client, brief: brief,
          colour: _colour(item.projectId), onOpen: () => openConversation(item.conversationId), onUndo: () => act(() => widget.client.leadUndo(item.id)))),
      'did' when _settled(item) => _quietLine(item, key),
      'did' => _DidRow(key: key, item: item, images: images, colour: _colour(item.projectId), onOpen: () => openConversation(item.conversationId),
          onUndo: () => act(() => widget.client.leadUndo(item.id))),
      'seen' => _quietLine(item, key),
      'remember' => _rememberRow(item, key: key),
      // Once settled: one flat row that opens the card whole. Still open (waved off or not): its line, whose bar opens 等你's sheet at it.
      // An operation that did not run (nobody answered its card in time, or it was refused elsewhere): said, never folded.
      'ask' when item.resolved != null && item.alert.isNotEmpty => _AlertRow(key: key, item: item, onOpen: item.conversationId.isEmpty ? null : () => openConversation(item.conversationId)),
      // Answered, in the main thread: one faint line saying what was decided.
      'ask' when item.resolved != null && lead.view?.board != null && !_fullHistory && _decidedCard(item) =>
          _DecidedLine(key: key, item: item, colour: _colour(item.projectId), conversation: item.conversation, onOpen: () => _openCard(item.id)),
      'ask' when item.resolved != null => KeyedSubtree(key: key, child: _ResolvedRow(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, colour: _colour(item.projectId),
          chips: _sentChips(item), flash: _flash == item.id, onOpen: () => _openCard(item.id))),
      // 批准调用 an outside tool: answered right here (only the user approves a call).
      'ask' when item.kind == 'tool' => KeyedSubtree(key: key, child: _ToolCard(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, flow: _flowIn(item),
          flash: _flash == item.id, onAnswer: (answer) => act(() => widget.client.leadAnswer(item.id, answer: answer)))),
      // An outside tool 领航 called: one line; a tap shows what it was called with.
      'tool' when item.tool != null => _ToolLine(key: key, item: item, open: _groups.contains('one:${item.id}'), onToggle: () => _toggle('one:${item.id}')),
      'ask' => KeyedSubtree(key: key, child: _AskLine(key: _askKeys.putIfAbsent(item.id, GlobalKey.new), item: item, fromLead: _flowIn(item).from == _lead, colour: _colour(item.projectId), files: _turnFiles(item),
          onAnswer: (answer) async {
            final done = await act(() => widget.client.leadAnswer(item.id, answer: answer));
            if (done && mounted && answer == leadMine && item.conversationId.isNotEmpty) openConversation(item.conversationId);
          },
          onPickProject: (project) async {
            await act(() => widget.client.leadAnswer(item.id, answers: {'project': project}));
          },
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
  List<Widget> _thread(List<LeadItem> shown, List<LeadRequest> turns, bool reconnecting) {
    final previous = <String,List<LeadItem>>{};
    if (lead.view?.board!=null && !_fullHistory) {
      final groups = <String,List<LeadItem>>{};
      for(final item in shown) {
        if(item.threadRole.isNotEmpty ? item.threadRole=='update' : item.type=='lead' && item.requestId.isEmpty && item.proactive.isEmpty && item.taskId.isNotEmpty &&
           item.files.isEmpty && item.attachments.isEmpty && item.steps.every((s)=>s.tool.status!=ToolStatus.failed)) {
          (groups[item.taskId]??=[]).add(item);
        }
      }
      final hidden = <String>{};
      for(final group in groups.values.where((g)=>g.length>1)) {
        previous[group.last.id]=group.sublist(0,group.length-1);
        hidden.addAll(previous[group.last.id]!.map((i)=>i.id));
      }
      shown=shown.where((i)=>!hidden.contains(i.id)).toList();
    }
    // What the user decided on a task's cards goes under that task's latest words when those come after it (they are what came
    // of the decision); with none yet it stays a line where it was answered (the desktop's `timeline`, ui/js/lead.js).
    final decided = <String,List<LeadItem>>{};
    if (lead.view?.board!=null && !_fullHistory) {
      final tasks = lead.view!.board!.tasks;
      String taskOf(LeadItem i) => i.taskId.isNotEmpty ? i.taskId : i.conversationId.isEmpty ? '' : (tasks.where((t)=>t.conversations.contains(i.conversationId)).firstOrNull?.id ?? '');
      final latest = <String,int>{};
      for (final (at, i) in shown.indexed) { if (i.type=='lead' && i.taskId.isNotEmpty && i.requestId.isEmpty && i.proactive.isEmpty) latest[i.taskId]=at; }
      for (final (at, i) in shown.indexed) {
        if (!_decidedCard(i)) continue;
        final last = latest[taskOf(i)];
        if (last != null && last > at) (decided[shown[last].id]??=[]).add(i);
      }
      final moved = {for (final list in decided.values) for (final i in list) i.id};
      shown=shown.where((i)=>!moved.contains(i.id)).toList();
    }
    // Supplements can arrive after another request has started.
    for(final i in shown.where((i)=>!_fullHistory && i.type=='user' && i.into.isNotEmpty).toList()) {
      final owner=shown.indexWhere((o)=>o.id==i.into);
      if(owner<0) continue;
      shown.remove(i);
      var at=owner+1;
      while(at<shown.length && shown[at].into==i.into) {at++;}
      shown.insert(at,i);
    }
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
    final tasks = {for (final task in lead.view?.board?.tasks ?? const <LeadTask>[]) task.id};
    _chipped = {for (final id in latest.keys) if (tasks.contains(id)) id};
    final uiReplies = [for (final entry in items) if (!entry.$2 && entry.$1.type == 'lead' && entry.$1.ui != null) entry.$1.id];
    _recentUiIds = uiReplies.length <= 2 ? uiReplies.toSet() : uiReplies.sublist(uiReplies.length - 2).toSet();
    final replyOf = <String, LeadItem>{for (final entry in items) if (!entry.$2 && entry.$1.type == 'lead' && entry.$1.run.isNotEmpty) entry.$1.run: entry.$1};
    final under = <String, List<LeadItem>>{}, underDraft = <String,List<LeadItem>>{};
    for (final (at, entry) in items.indexed) {
      final card = entry.$1;
      if (entry.$2 || card.type != 'did' || card.action != 'start' || card.run.isEmpty) continue;
      final reply = replyOf[card.run];
      if (reply != null && items.indexWhere((other) => !other.$2 && other.$1.id == reply.id) > at) {
        (under[reply.id] ??= []).add(card);
      } else if (reply == null && turns.any((t)=>t.draft.isNotEmpty && t.liveRun==card.run)) {
        (underDraft[card.run]??=[]).add(card);
      }
    }
    // Who holds a run's words: its draft while no reply is kept for it, then that reply (a run no longer shown lets its key go).
    final drafting = {for (final turn in turns)
      if (turn.draft.isNotEmpty && turn.liveRun.isNotEmpty && replyOf[turn.liveRun]==null) turn.liveRun};
    for (final run in drafting) { _words.putIfAbsent(run, GlobalKey.new); }
    _words.removeWhere((run, _) => !drafting.contains(run) && replyOf[run] == null);
    _replyWords = {for (final MapEntry(key: run, value: key) in _words.entries) if (replyOf[run] case final reply?) reply.id: key};
    final moved = {for (final cards in [...under.values, ...underDraft.values]) for (final card in cards) card.id};
    items.removeWhere((entry) => !entry.$2 && moved.contains(entry.$1.id));
    bool quiet((LeadItem, bool) entry) => !entry.$2 && (_settled(entry.$1) || (_elsewhere(entry.$1) && entry.$1.alert.isEmpty));
    final rows = <Widget>[];
    final replyCounts = <String,int>{};
    final anchors = {for(final item in shown) if(item.type=='user') (item.into.isEmpty ? item.id : item.into) : item.id};
    final groupReplies = !_fullHistory && (lead.view?.board != null ||
        lead.view?.requests != null || lead.view?.hasChatTurns == true || anchors.length > 1);
    void place(String owner, Widget row) {
      final anchor = owner.isEmpty ? null : anchors[owner];
      final at = anchor == null || !groupReplies ? -1 : rows.indexWhere((w) => w.key == ValueKey(anchor));
      if(at<0) { rows.add(row); return; }
      final offset=(replyCounts[owner]??0)+1;
      rows.insert(at+offset,row);
      replyCounts[owner]=offset;
    }
    for (var index = 0; index < items.length; index++) {
      final item = items[index].$1;
      if (items[index].$2) {
        rows.add(_answered(item));
        continue;
      }
      if (item.type == 'lead') {
        place(item.requestId, _item(item, cards: under[item.id] ?? const [], showTask: latest[item.taskId] == item, earlier: previous[item.id] ?? const [], decided: decided[item.id] ?? const []));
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
    for (final t in turns) {
      final stopping = t.phase == 'stopping' || _stoppingRun == t.run || _stoppingGoing.contains(t.run);
      final thinking = !reconnecting && !stopping && t.draft.isEmpty && (t.phase == 'thinking' ||
          (t.phase.isEmpty && t.step.isEmpty && (t.id.isNotEmpty || lead.view?.working=='你的话')));
      final status = reconnecting ? '正在重连' : stopping ? '正在停止…' : thinking ? '思考中…'
          : t.phase=='summarizing' && t.draft.isEmpty ? '已转发 · 正在整理本轮总结'
          : t.phase.isNotEmpty || t.draft.isNotEmpty || (lead.view!.progressVersion>0 && t.step.isNotEmpty) ? null
          : t.step.isEmpty ? '领航正在处理…' : t.step.startsWith('在读对话「') ? '领航${t.step}…' : '领航正在使用工具…';
      if (t.draft.isNotEmpty || t.draftUi != null) {
        // (No 领航 → 你 head, as on the reply it becomes: nothing moves when it is kept.)
        place(t.id,_LeadMark(key:ValueKey(turns.length==1?'draft':'draft:${t.id}'),child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          if (t.draft.isNotEmpty)
            WholeMessage(text:t.draft,child:StreamingAnswer(immediate:true,key:drafting.contains(t.liveRun)?_words[t.liveRun]:const ValueKey('words'),
                text:t.draft,live:true,onConversation:openConversation)),
          if (t.draftUi != null)
            RichUiPanel(
              spec: t.draftUi!,
              stateKey: t.liveRun.isNotEmpty ? 'run:${t.liveRun}' : 'draft:${t.id}',
              store: _richUiState,
              onConversation: openConversation,
              onTask: _showTask,
              onAsk: _openCard,
              onDraft: _fillDraft,
              onRefreshLive: widget.client.leadUiLive,
            ),
          for(final card in underDraft[t.liveRun] ?? const <LeadItem>[]) _item(card, brief: true),
        ])));
      }
      if(status!=null) place(t.id,_Working(key:ValueKey(turns.length==1?'working':'working:${t.id}'),text:status,thinking:thinking));
      if(turns.length>1 && t.run.isNotEmpty) {
        place(t.id,Align(alignment:Alignment.centerLeft,child:TextButton(key:ValueKey('stop:${t.run}'),
            onPressed:stopping?null:()=>stopGoing(t.run),child:const Text('停止这条请求'))));
      }
    }
    return _spaceRows(rows);
  }

  /// Inserts calm static rhythm between adjacent thread rows:
  /// - consecutive plain 领航 replies get a hairline rule with breathing room (matching desktop `.lead-msg + .lead-msg`);
  /// - compact secondary rows (decisions / quiet lines) stay tight;
  /// - distinct blocks (replies, task report cards, user turns, standalone action blocks) get an even gap without doubling
  ///   internal bottom padding (e.g. [UserMessage] already carries 10pt bottom padding).
  List<Widget> _spaceRows(List<Widget> rows) {
    if (rows.length <= 1) return rows;
    bool plainLead(Widget w) => w is _LeadMark && !w.card;
    bool tightRow(Widget w) => w is _DecidedLine || w is _QuietLine || w is _Working || w is Align;
    bool isUser(Widget w) => w is Padding && w.child is Column;
    final palette = context.palette;
    final out = <Widget>[rows.first];
    for (var i = 1; i < rows.length; i++) {
      final prev = rows[i - 1], next = rows[i];
      if (plainLead(prev) && plainLead(next)) {
        out.add(Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Divider(height: 0.5, thickness: 0.5, color: palette.line),
        ));
      } else if (next is _Working || next is Align) {
        out.add(const SizedBox(height: 4));
      } else if (tightRow(prev) && tightRow(next)) {
        out.add(const SizedBox(height: 4));
      } else if (isUser(prev)) {
        // UserMessage already includes 10pt bottom padding.
        out.add(const SizedBox(height: 4));
      } else {
        out.add(const SizedBox(height: 10));
      }
      out.add(next);
    }
    return out;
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
    final last = !(lead.view?.cardsIn(_channel).any((entry) => entry.open && !entry.archived && entry.id != item.id && (!entry.dismissed || entry.id == _panelItem)) ?? false);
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
    final last = !(lead.view?.cardsIn(_channel).any((entry) => entry.waiting && entry.id != item.id) ?? false);
    if (last && sheet.mounted && (ModalRoute.of(sheet)?.isCurrent ?? false)) Navigator.of(sheet).pop();
  }

  /// Typing an answer happens in the one box: it answers this card until sent or let go.
  void _startReply(LeadItem item, BuildContext sheet) {
    Navigator.of(sheet).pop();
    setState(() { _tab = '对话'; _replyTo = item.id; });
    _updateSidebar();
    inputFocus.requestFocus();
  }

  Widget _sheet(BuildContext sheet, List<Widget> Function(BuildContext context) children) => DraggableScrollableSheet(
      expand: false, initialChildSize: 0.8, minChildSize: 0.4, maxChildSize: 0.95, builder: (context, controller) => ListView(
            controller: controller, padding: EdgeInsets.fromLTRB(16, 0, 16, 20 + MediaQuery.paddingOf(context).bottom + MediaQuery.viewInsetsOf(context).bottom), children: children(context)));

  /// 等你 N: what waits, in a sheet from the bottom; one card unfolded ([id], or the first), the others a line each.
  /// It follows the thread, so an answer from elsewhere shows in it at once.
  void _openPanel([String id = '']) {
    _panelItem = id;
    showModalBottomSheet<void>(context: context, isScrollControlled: true, useSafeArea: true, showDragHandle: true, builder: (sheet) =>
        ListenableBuilder(listenable: lead, builder: (context, _) => StatefulBuilder(builder: (context, redraw) {
          // What waits, and the card the sheet was opened at even if it was waved off with 我知道了 (it no longer counts, but is still answered).
          final palette = context.palette, look = context.soft, list = [...?lead.view?.cardsIn(_channel).where((item) => item.open && !item.archived && (!item.dismissed || item.id == _panelItem))];
          // What 等你 counts: not the one waved off it was opened at (shown, still answerable, but neither counted nor listed).
          final ready = lead.view?.readyIn(_channel) ?? const <LeadTask>[];
          final waiting = lead.view?.board == null ? list.where((item) => !item.dismissed).length : lead.view!.countIn(_channel);
          // The card unfolded was answered: the one that took its place unfolds.
          if (!list.any((item) => item.id == _panelItem)) _panelItem = list.isEmpty ? '' : list[min(_panelIndex, list.length - 1)].id;
          _panelIndex = max(0, list.indexWhere((item) => item.id == _panelItem));
          // Conversations 等你 N counts without a card here (the user said 我去看 and it still waits there): a row each, to open it.
          final there = [...?lead.view?.watching.where((row) => lead.view!.includesConversation(_channel,row.id,row.projectId) && row.waiting && !list.any((item) => item.conversationId == row.id))];
          // And the ones the backend counts that 领航 has no row for (a conversation it does not follow, work the user stopped).
          final others = [...?lead.view?.waitingList.where((row) => lead.view!.includesConversation(_channel,row.id,row.projectId) && !list.any((item) => item.conversationId == row.id) && !there.any((item) => item.id == row.id))];
          final advised = [...list.where((item) => item.advised && !item.dismissed)];
          return _sheet(sheet, (context) => [
            if (ready.isNotEmpty || list.isNotEmpty || (there.isEmpty && others.isEmpty))
              Padding(padding: const EdgeInsets.fromLTRB(2, 0, 2, 12), child: Row(children: [
                Expanded(child: waiting == 0
                    ? Text('没有等你的事了', style: TextStyle(color: palette.text3, fontWeight: FontWeight.w600, fontSize: 16))
                    : Text.rich(TextSpan(children: [
                        TextSpan(text: '等你', style: TextStyle(color: palette.text, fontWeight: FontWeight.w700, fontSize: 18, letterSpacing: -0.3)),
                        TextSpan(text: ' $waiting', style: TextStyle(color: palette.amber, fontWeight: FontWeight.w700, fontSize: 16, fontFeatures: const [FontFeature.tabularFigures()])),
                      ]))),
                // 这 N 件都按建议办: the cards whose view names an answer they take, answered with it at once; what could not be is said.
                if (advised.length > 1)
                  FilledButton.tonal(
                    key: const ValueKey('followAll'),
                    style: _waitSubtleStyle(context),
                    onPressed: _batchBusy ? null : () async {
                      redraw(() => _batchBusy = true);
                      try {
                        final ids = [...advised.map((item) => item.id)];
                        List<String> left = const [];
                        // A ticked card takes its tick along, as its own button would.
                        final done = await act(() async { left = await widget.client.leadFollow(ids, ticked: [...ids.where(_ruleTicks.contains)]); });
                        if (!done || !mounted) return;
                        if (left.isNotEmpty) showMessage(this.context, '${left.length} 件没办成：${left.first}');
                        final last = lead.view?.countIn(_channel) == 0;
                        if (last && sheet.mounted && (ModalRoute.of(sheet)?.isCurrent ?? false)) Navigator.of(sheet).pop();
                      } finally {
                        if (mounted) redraw(() => _batchBusy = false);
                      }
                    },
                    child: Text(_batchBusy ? '正在处理…' : '这 ${advised.length} 件都按建议办')),
              ])),
            for (final task in ready)
              Padding(padding: const EdgeInsets.only(bottom: 8), child: Material(
                color: look.block,
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(SoftLook.rowRadius), side: BorderSide(color: palette.line, width: 0.75)),
                child: InkWell(
                  borderRadius: BorderRadius.circular(SoftLook.rowRadius),
                  onTap: () {
                    Navigator.of(sheet).pop();
                    _showTask(task.id);
                  },
                  child: Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12), child: Row(children: [
                    Container(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                        decoration: BoxDecoration(color: look.emberSoft, borderRadius: BorderRadius.circular(6)),
                        child: Text('待验收', style: TextStyle(color: palette.amber, fontSize: 11, fontWeight: FontWeight.w600))),
                    const SizedBox(width: 8),
                    Expanded(child: Text('验收 · ${task.title}', maxLines: 1, overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: palette.text, fontSize: 14, fontWeight: FontWeight.w500))),
                    Icon(Icons.chevron_right, size: 18, color: palette.text3),
                  ])),
                ),
              )),
            for (final item in list)
              // A tool card is answered in the thread itself: here a line that goes there.
              if (_ownButtons(item))
                _PanelRow(key: ValueKey('row:${item.id}'), item: item, colour: _colour(item.projectId), onTap: () {
                  Navigator.of(sheet).pop();
                  _jumpToAsk(item.id);
                })
              else if (item.id == _panelItem)
                _AskCard(key: ValueKey('card:${item.id}'), item: item, colour: _colour(item.projectId), picked: _picks.putIfAbsent(item.id, () => {}), files: _turnFiles(item),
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
              Padding(padding: const EdgeInsets.fromLTRB(2, 14, 2, 6), child: Text('在原对话里等你 ${there.length + others.length}',
                  style: TextStyle(color: palette.text3, fontWeight: FontWeight.w600, fontSize: 12.5))),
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
                  borderRadius: BorderRadius.circular(10),
                  onTap: () {
                    Navigator.of(sheet).pop();
                    openConversation(row.id);
                  },
                  child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 10), child: Row(children: [
                    Expanded(child: Text(row.name.isEmpty ? '未命名对话' : row.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14.5, color: palette.text))),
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
    final look = sheet.soft;
    final label = Theme.of(sheet).textTheme.labelLarge?.copyWith(fontSize: 13, fontWeight: FontWeight.w600);
    ButtonStyle style(bool lead) => (lead
        ? FilledButton.styleFrom(backgroundColor: palette.ink, foregroundColor: palette.inkText, minimumSize: const Size(0, 34), padding: const EdgeInsets.symmetric(horizontal: 14), textStyle: label)
        : OutlinedButton.styleFrom(backgroundColor: look.raised, foregroundColor: palette.text, side: BorderSide(color: palette.line), minimumSize: const Size(0, 34), padding: const EdgeInsets.symmetric(horizontal: 14), textStyle: label))
        .copyWith(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap, shape: const WidgetStatePropertyAll(StadiumBorder()));
    Widget button(String label, bool lead, VoidCallback run, {String key = ''}) => lead
        ? FilledButton(key: ValueKey('quick:${item.id}$key'), style: style(true), onPressed: run, child: Text(label))
        : OutlinedButton(key: ValueKey('quick:${item.id}$key'), style: style(false), onPressed: run, child: Text(label));
    if (item.kind == 'projectChoice') {
      final projectLean = _projectLeanOf(item);
      final ordered = _projectOrder(item);
      final visible = ordered.take(_projectInlineLimit).toList();
      return [
        for (final id in visible)
          button(id == projectLean ? '按 $id 项目' : id, id == projectLean, () => _answerCard(item, answers: {'project': id}, sheet: sheet), key: ':p:$id'),
        if (ordered.length > _projectInlineLimit)
          button('选择项目', projectLean.isEmpty, () async {
            final project = await _pickExecutionProject(sheet, item);
            if (project != null && sheet.mounted) await _answerCard(item, answers: {'project': project}, sheet: sheet);
          }),
        button('取消', false, () => _answerCard(item, answer: '取消', sheet: sheet), key: ':cancel'),
      ];
    }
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
      final cards = [for (final item in view.withOlderAsks) if (item.waiting) item];
      final shelved = [for (final item in view.withOlderAsks) if (item.open && !item.archived && item.dismissed) item];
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
            Row(children: [
              Expanded(child: Padding(key: const ValueKey('waitHead'), padding: const EdgeInsets.only(top: 2), child: Text.rich(TextSpan(children: [
                TextSpan(text: '等你', style: TextStyle(color: palette.text, fontWeight: FontWeight.w700, fontSize: 18, letterSpacing: -0.3)),
                TextSpan(text: ' $waits', style: TextStyle(color: waits > 0 ? palette.amber : palette.text3, fontWeight: FontWeight.w700, fontSize: 16, fontFeatures: const [FontFeature.tabularFigures()])),
              ])))),
              // 这 N 件都按建议办: the cards whose view names an answer they take, answered with it at once; what could not be is said.
              if (advised.length > 1)
                FilledButton.tonal(
                  key: const ValueKey('followAll'),
                  style: _waitSubtleStyle(context),
                  onPressed: _batchBusy ? null : () async {
                    redraw(() => _batchBusy = true);
                    try {
                      List<String> left = const [];
                      // A ticked card takes its tick along, as its own button would.
                      final done = await act(() async { left = await widget.client.leadFollow(advised, ticked: [...advised.where(_ruleTicks.contains)]); });
                      if (done && mounted && left.isNotEmpty) showMessage(this.context, '${left.length} 件没办成：${left.first}');
                    } finally {
                      if (mounted) redraw(() => _batchBusy = false);
                    }
                  },
                  child: Text(_batchBusy ? '正在处理…' : '这 ${advised.length} 件都按建议办')),
            ]),
            grey(waits == 0 ? '没有等你的事了。' : '按建议一按就回；要看全、打字或收起提醒，点「其他回法」。'),
            for (final item in myRemember) Padding(padding: const EdgeInsets.only(bottom: 8), child: _rememberRow(item, key: ValueKey('panelRemember:${item.id}'))),
            for (final item in myCards)
              _QuickCard(key: ValueKey('todo:${item.id}'), item: item, colour: _colour(item.projectId), answers: _ownButtons(item) ? const [] : _quickAnswers(item, sheet, palette),
                  onOther: () => whole(item.id), onOpen: item.conversationId.isEmpty ? null : () => open(item.conversationId),
                  // A tool card: only 看看 ›, to the card in the thread, where its buttons are.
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
        final item = lead.view?.withOlderAsks.where((entry) => entry.id == id).firstOrNull;
        if (item == null) return SizedBox(height: 160, child: Center(child: Text('这张卡片已经不在了', style: TextStyle(color: context.palette.text3))));
        return _sheet(sheet, (context) => [
          _AskCard(key: ValueKey('card:$id'), item: item, colour: _colour(item.projectId), picked: _picks.putIfAbsent(id, () => {}), files: _turnFiles(item),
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
              decoration: BoxDecoration(color: context.soft.block, borderRadius: BorderRadius.circular(SoftLook.blockRadius)),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('$value', style: TextStyle(color: palette.text, fontSize: 22, fontWeight: FontWeight.w700, letterSpacing: -0.4)),
                Text(label, style: TextStyle(color: palette.text3, fontSize: 12)),
              ])));
        Widget line(String text, {bool faint = false}) => Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
            child: Text(faint ? text : '· $text', style: TextStyle(color: faint ? palette.text3 : palette.text, fontSize: faint ? 12.5 : 14, height: 1.5)));
        return _sheet(sheet, (context) => [
          Padding(padding: const EdgeInsets.fromLTRB(4, 0, 4, 8), child: Text('今天的账', style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 15))),
          if (view.board != null)
            SwitchListTile(title: const Text('完整来往'), value: _fullHistory,
              onChanged: (value) {
                setState(() => _fullHistory = value);
                Navigator.of(sheet).pop();
              }),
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
          head('规矩'),
          InkWell(
            key: const ValueKey('ledgerRules'), borderRadius: BorderRadius.circular(9),
            onTap: () {
              Navigator.of(sheet).pop();
              _rules(view, tab: 'rules');
            },
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 7), child: Text('它照着办的规矩、记忆和打法，点开看、直接改 ›', style: TextStyle(color: palette.text, height: 1.5)))),
          for (final item in view.limits) Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: _limitRow(context, view, item)),
          Padding(padding: const EdgeInsets.fromLTRB(4, 12, 4, 0), child: Text('想加规矩或改一条，点开「规矩」直接改，或者跟它说「记成规矩：…」。', style: TextStyle(color: palette.text3, fontSize: 12.5))),
        ]);
      }));

  /// [room] is the page's height under the bar; on a short screen with the keyboard up the box's text gets at most part of it
  /// and scrolls inside, so the row with the button is never pushed under the keyboard.
  Widget _composer(Palette palette, LeadView view, {required double room}) {
    final notice = !view.configured
        ? ('领航要用模型来判断', view.problem.isNotEmpty ? view.problem : '先在「设置 → 模型与用途」里添加一个。')
        : !view.enabled
            ? ('领航还没开始', '在「设置 → 领航开关」开启自动推进后，只跟进已委托的任务。')
            : null;
    final ready = view.configured && !sending;
    final content = input.text.trim().isNotEmpty || !attachments.isEmpty;
    // Answering a card: the box says so in its outline, the line above it, its hint and its button. An answer needs words.
    final target = _replyTarget(view);
    final canSend = ready && !attachments.uploading && (target == null ? content : input.text.trim().isNotEmpty);
    // Only a single visible request can be stopped from the composer.
    final active = view.activeIn(_channel);
    final running = active.singleOrNull?.run;
    final hint = view.requests != null && active.isNotEmpty ? (view.busyEnter == 'queue' ? '排到这一轮之后，或问进度' : '插话，领航下一步就会看到') : leadPlaceholder;
    if (_stoppingRun != null && _stoppingRun != running) _stoppingRun = null;
    final pending=_outgoing.values.where((m)=>m.channel==_channel).lastOrNull;
    final failed=_unconfirmed[_channel];
    final run = content || sending || pending!=null || running=='' ? null : running;
    return SafeArea(top: false, bottom: false, child: Padding(padding: composerPadding(context), child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (notice != null)
        Container(margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
            decoration: BoxDecoration(color: Color.alphaBlend(context.soft.emberSoft, palette.surface), borderRadius: BorderRadius.circular(SoftLook.blockRadius)),
            child: Text.rich(TextSpan(children: [
              TextSpan(text: '${notice.$1}  ', style: const TextStyle(fontWeight: FontWeight.w600)),
              TextSpan(text: notice.$2),
            ]), style: TextStyle(color: palette.amber, fontSize: 13, height: 1.45))),
      // Sent and on its way (the box is free again at once, so the next words can follow): one faint line.
      if(pending!=null)
        Padding(padding: const EdgeInsets.fromLTRB(14, 0, 14, 4), child: Row(children: [
          SizedBox(width: 9, height: 9, child: CircularProgressIndicator(strokeWidth: 1.3, color: palette.text3)), const SizedBox(width: 7),
          Expanded(child: Text('发送中 · ${pending.text}',maxLines:1,overflow:TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12.5))),
        ])),
      if(failed!=null && failed.isNotEmpty && target==null)
        Align(alignment: Alignment.centerLeft, child: TextButton.icon(onPressed:()=>setState((){
          input.text=[if(input.text.isNotEmpty) input.text,failed.removeAt(0)].join('\n');
          _inputRevision++;
        // No answer came back: it may have landed or not (the thread shows it if it did), so 未确认, not 没发出去.
        }), icon: Icon(Icons.help_outline, size: 15, color: palette.amber),
          label:Text('未确认 · 放回输入框 · ${failed.first}',maxLines:1,overflow:TextOverflow.ellipsis, style: TextStyle(color: palette.amber, fontSize: 12.5)))),
      Glass(
        // Glass paints the 1.5 border without adding it to the layout.
        padding: const EdgeInsets.all(7.5),
        border: target == null ? null : palette.amber,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (target != null || !attachments.isEmpty)
            Padding(padding: const EdgeInsets.fromLTRB(6, 0, 0, 0), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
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
            Expanded(child: ConstrainedBox(constraints: BoxConstraints(maxHeight: max(32, room * 0.4 - (attachments.isEmpty ? 0 : 68) - (target == null ? 0 : 30))), child: TextField(
              onChanged: (_) => _inputRevision++,
              controller: input, focusNode: inputFocus, minLines: 1, maxLines: 6, enabled: view.configured, textInputAction: TextInputAction.newline,
              decoration: InputDecoration(
                hintText: target == null ? hint : '回复「${target.conversation}」…', hintMaxLines: 1,
                border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, disabledBorder: InputBorder.none,
                filled: false, contentPadding: const EdgeInsets.symmetric(vertical: 8),
              ),
            ))),
            const SizedBox(width: 4),
            if (sending)
              const Tooltip(message: '发送中…', child: SizedBox.square(dimension: 40,
                  child: Padding(padding: EdgeInsets.all(10), child: CircularProgressIndicator(strokeWidth: 2, semanticsLabel: '发送中'))))
            else if (run != null)
              Tooltip(message: _stoppingRun != null ? '正在停止…' : '停止', child: Material(
                color: palette.ink.withValues(alpha: _stoppingRun != null ? 0.45 : 1), shape: const CircleBorder(),
                child: InkWell(customBorder: const CircleBorder(), onTap: _stoppingRun != null ? null : () => stopRun(run), child: SizedBox(width: 40, height: 40,
                    child: Center(child: Container(width: 12, height: 12, decoration: BoxDecoration(color: palette.inkText, borderRadius: BorderRadius.circular(2.5)))))),
              ))
            else if (target != null)
              Tooltip(message: '回复「${target.conversation}」', child: Material(
                color: canSend ? palette.amber : palette.fill, borderRadius: BorderRadius.circular(20),
                child: InkWell(borderRadius: BorderRadius.circular(20), onTap: canSend ? () => reply(target) : null,
                    child: Container(height: 40, padding: const EdgeInsets.symmetric(horizontal: 15), alignment: Alignment.center,
                        child: Text('回它', style: TextStyle(color: canSend ? (Theme.of(context).brightness == Brightness.dark ? const Color(0xFF141519) : Colors.white) : palette.text3, fontWeight: FontWeight.w600, fontSize: 13.5)))),
              ))
            else
              Tooltip(message: '发送', child: Material(
                color: canSend ? palette.ink : palette.fill, shape: const CircleBorder(),
                child: InkWell(customBorder: const CircleBorder(), onTap: canSend ? say : null,
                    child: SizedBox(width: 40, height: 40, child: Icon(Icons.arrow_upward_rounded, size: 20, color: canSend ? palette.inkText : palette.text3))),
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

/// A small outlined button at the end of a list row; null [onPressed] shows it greyed out.
class _RowButton extends StatelessWidget {
  const _RowButton({required this.label, required this.onPressed});
  final String label;
  final VoidCallback? onPressed;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.only(left: 6), child: OutlinedButton(
      onPressed: onPressed,
      style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact, minimumSize: const Size(0, 30),
          padding: const EdgeInsets.symmetric(horizontal: 12), foregroundColor: context.palette.text2, textStyle: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500)),
      child: Text(label)));
}

/// How long a change of look takes: none when the system asks for less motion.
Duration _motion(BuildContext context, int milliseconds) => MediaQuery.disableAnimationsOf(context) ? Duration.zero : Duration(milliseconds: milliseconds);

/// A sheet's own headings (模型, 思考量, 规矩), as the 柔卡 sheets have them.
TextStyle _sheetTitle(BuildContext context) => TextStyle(color: context.palette.text, fontSize: 16, fontWeight: FontWeight.w700, height: 1.4);

/// The user's bubble in the thread is a white card on the grey canvas (its own widget paints [Palette.fill]).
ThemeData _bubbleTheme(BuildContext context) {
  final theme = Theme.of(context), p = context.palette;
  final white = Palette(canvas: p.canvas, surface: p.surface, fill: p.surface, line: p.line, text: p.text, text2: p.text2, text3: p.text3, ink: p.ink,
      inkText: p.inkText, accent: p.accent, green: p.green, red: p.red, amber: p.amber, code: p.code);
  return theme.copyWith(extensions: [...theme.extensions.values.where((item) => item is! Palette), white]);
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
  const _QuietLine({super.key, required this.item, required this.colour, required this.words, required this.open, required this.onToggle, required this.onOpen, required this.images, required this.client, this.chips});
  final LeadItem item;
  final Color colour;
  final String words;
  final bool open;
  final VoidCallback onToggle, onOpen;
  final UploadCache images;
  final BackendClient client;
  final Widget? chips;
  /// What it went by, compact.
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
      if (chips != null) Padding(padding: const EdgeInsets.only(left: 14, bottom: 6), child: chips),
      if (open) _under(context, [
        if (own.isNotEmpty && item.projectId.isNotEmpty) _TurnFiles(item: item, client: client, ownOnly: true),
        if (item.type == 'did') _Grounds(item: item, images: images),
        _link(context, '打开对话', onOpen),
      ]),
    ]);
  }
}

/// A run that failed (`note` with `failed`): the backend's reason, as an alert that is never folded.
class _FailNote extends StatelessWidget {
  const _FailNote({super.key, required this.item});
  final LeadItem item;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Semantics(container: true, child: Container(
      padding: const EdgeInsets.fromLTRB(12, 9, 8, 9),
      decoration: BoxDecoration(color: palette.red.withValues(alpha: .1), borderRadius: BorderRadius.circular(SoftLook.rowRadius)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(top: 2, right: 8), child: Icon(Icons.warning_amber_rounded, size: 16, color: palette.red)),
        Expanded(child: Text(item.text, style: TextStyle(color: palette.text, fontSize: 13.5, height: 1.4))),
        if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 2, top: 1), child: _Time(time)),
      ]),
    )));
  }
}

/// A card that is settled, as one flat row that opens the card whole: the conversation and when, what was asked (one line), then who
/// settled it and with what (你说 / 你按建议定了 / 领航转过去; one dealt with in its own conversation only says so), and under it what the AI sent back.
/// An operation that did not run because of how its card closed ([LeadItem.alert], the backend's words): tinted, with the way to its conversation.
class _AlertRow extends StatelessWidget {
  const _AlertRow({super.key, required this.item, this.onOpen});
  final LeadItem item;
  final VoidCallback? onOpen;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Semantics(container: true, child: Container(
      padding: const EdgeInsets.fromLTRB(12, 9, 8, 9),
      decoration: BoxDecoration(color: palette.red.withValues(alpha: .1), borderRadius: BorderRadius.circular(SoftLook.rowRadius)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Padding(padding: const EdgeInsets.only(top: 2, right: 8), child: Icon(Icons.warning_amber_rounded, size: 16, color: palette.red)),
        Expanded(child: Text(item.alert, style: TextStyle(color: palette.text, fontSize: 13.5, height: 1.4))),
        if (onOpen != null) InkWell(key: ValueKey('alertOpen:${item.id}'), borderRadius: BorderRadius.circular(6), onTap: onOpen,
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2), child: Text('打开对话', style: TextStyle(color: palette.text2, fontSize: 12.5)))),
        if (_stamp(item.resolved?.at ?? item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 2, top: 1), child: _Time(time)),
      ]),
    )));
  }
}

/// A card answered, in the main thread: one faint line, what was decided (the desktop's `decidedLine`, ui/js/lead.js). Not the
/// question again, not the command an approval was about (why it was asked says what it was). [conversation]: said when the line
/// stands alone; under its task's words it need not be. Opens the card as it was.
class _DecidedLine extends StatelessWidget {
  const _DecidedLine({super.key, required this.item, required this.onOpen, this.colour, this.conversation = ''});
  final LeadItem item;
  final VoidCallback onOpen;
  final Color? colour;
  final String conversation;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, resolved = item.resolved!;
    final answer = _plain(leadPicked(item)), approval = item.kind == 'approval';
    final verb = approval ? (answer == leadDeny ? '你拒了' : resolved.byLead ? '我按你的话批了' : '你批了') : resolved.who == '你说' ? '你定了' : resolved.who;
    final asked = _plain(item.why.isNotEmpty ? item.why : item.title.isNotEmpty ? item.title : _saidOf(item));
    final what = approval ? asked : answer.isNotEmpty ? answer : _saidOf(item);
    return Semantics(button: true, child: InkWell(borderRadius: BorderRadius.circular(8), onTap: onOpen, child: Padding(padding: const EdgeInsets.symmetric(vertical: 5), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      if (colour case final dot?) ...[Padding(padding: const EdgeInsets.only(top: 6), child: _Dot(colour: dot)), const SizedBox(width: 6)],
      Expanded(child: Text.rich(TextSpan(children: [
        if (conversation.isNotEmpty) TextSpan(text: '$conversation  ', style: TextStyle(color: palette.text2)),
        TextSpan(text: '$verb：'),
        TextSpan(text: what, style: TextStyle(color: palette.text2)),
      ]), maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.4))),
      if (_stamp(resolved.at ?? item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 8), child: _Time(time)),
    ]))));
  }
}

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
    final look = context.soft;
    final who = Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
      decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
      child: Text(resolved.who, style: TextStyle(color: palette.text2, fontSize: 11.5)),
    );
    // (柔卡: settled, a card is a plain white row; just jumped to, it is tinted for a moment. The white reaches [_rowBleed] past the
    // thread's edge so the dot still starts at that edge, where every other row of the thread starts.)
    return Padding(padding: const EdgeInsets.symmetric(vertical: 3), child: Stack(clipBehavior: Clip.none, children: [
      Positioned(left: -_rowBleed, right: -_rowBleed, top: 0, bottom: 0, child: AnimatedContainer(duration: _motion(context, 250),
          decoration: BoxDecoration(color: flash ? Color.alphaBlend(look.emberSoft, palette.surface) : Colors.transparent, borderRadius: BorderRadius.circular(SoftLook.rowRadius)))),
      Material(type: MaterialType.transparency, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Semantics(button: true, child: InkWell(
        key: ValueKey('resolved:${item.id}'), borderRadius: BorderRadius.circular(SoftLook.rowRadius), onTap: onOpen,
        child: Padding(padding: const EdgeInsets.fromLTRB(0, 9, 0, 9), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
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
      if (chips != null) Padding(padding: const EdgeInsets.fromLTRB(14, 0, 0, 10), child: chips),
    ])),
    ]));
  }
}

/// How far a white row of the thread reaches past the thread's edge on each side (the thread's padding is 16).
const double _rowBleed = 10;

/// A conversation 领航 opened, as a block of its own: 已开新对话, then the conversation's name (a tap opens it) and what it was told;
/// under the block its time and what can be done with it, 撤回 last and apart.
class _StartBlock extends StatefulWidget {
  const _StartBlock({super.key, required this.item, required this.images, required this.client, required this.colour, required this.onOpen, required this.onUndo, this.brief = false});
  final LeadItem item;
  /// Under a reply that says what was handed over: the words it went with only under 查了什么.
  final bool brief;
  /// What it went by.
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
    final name = TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 13.5, height: 1.4, decoration: item.undone ? TextDecoration.lineThrough : null);
    final undo = _link(context, '撤回', busy ? null : () async {
      setState(() => busy = true);
      await widget.onUndo();
      if (mounted) setState(() => busy = false);
    }, colour: palette.red);
    // (Under a reply that already says what was handed over, keep it flat and one line; standing alone in the thread,
    // give it a soft tinted container matching desktop `.lead-attach.start` so it separates cleanly from adjacent replies.)
    final content = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      // One line where it fits (the name gives way, cut short); only when its label, its links and some of the name cannot share
      // a line (a narrow screen, large text) do 查了什么 and 撤回 go to the next one, never over the edge.
      LayoutBuilder(builder: (context, box) {
        final scaler = MediaQuery.textScalerOf(context);
        final base = DefaultTextStyle.of(context).style;
        double width(String text, {FontWeight? weight}) => (TextPainter(text: TextSpan(text: text, style: base.merge(TextStyle(fontSize: 12.5, fontWeight: weight))),
            textDirection: TextDirection.ltr, textScaler: scaler, locale: Localizations.maybeLocaleOf(context), maxLines: 1)..layout()).width;
        final links = <Widget>[
          if (widget.brief) _link(context, open ? '收起' : '查了什么', () => setState(() => open = !open)),
          if (widget.brief && item.canUndo) undo,
        ];
        final linksWidth = !widget.brief ? 0.0 : width(open ? '收起' : '查了什么') + 16 + (item.canUndo ? width('撤回') + 16 : 0);
        final fits = 19 + width('已开新对话', weight: FontWeight.w600) + 8 + 20 + width('一二三四五六') + (item.undone ? width('已撤回') + 6 : 0) + 4 + linksWidth <= box.maxWidth;
        final head = <Widget>[
          Icon(Icons.subdirectory_arrow_right_rounded, size: 15, color: palette.accent), const SizedBox(width: 4),
          Text('已开新对话', maxLines: 1, softWrap: false, style: TextStyle(color: palette.accent, fontWeight: FontWeight.w600, fontSize: 12.5)),
          const SizedBox(width: 8),
          Flexible(child: InkWell(
            key: const ValueKey('startedConversation'), borderRadius: BorderRadius.circular(6), onTap: widget.onOpen,
            child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 32), child: Row(mainAxisSize: MainAxisSize.min, children: [
              _Dot(colour: widget.colour), const SizedBox(width: 5),
              Flexible(child: Text(item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis, style: name)),
            ])),
          )),
          if (item.undone) Padding(padding: const EdgeInsets.only(left: 6), child: Text('已撤回', style: TextStyle(color: palette.text3, fontSize: 12))),
        ];
        // Under a reply (whose footer has the time): 查了什么 and 撤回 end this same line.
        if (fits) return Row(children: [...head, if (links.isNotEmpty) const SizedBox(width: 4), ...links]);
        return Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 4, children: [
          ConstrainedBox(constraints: BoxConstraints(maxWidth: box.maxWidth), child: Row(mainAxisSize: MainAxisSize.min, children: head)),
          ...links,
        ]);
      }),
      if (!widget.brief && (item.said.isNotEmpty || item.attachments.isNotEmpty)) Padding(padding: const EdgeInsets.only(left: 19, top: 2, bottom: 2), child: Text(
          '${_clip(item.said, 140)}${item.attachments.isEmpty ? '' : '（带了 ${item.attachments.length} 个附件）'}', maxLines: 2, overflow: TextOverflow.ellipsis,
          style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45))),
      if (!widget.brief) Row(children: [
        if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(right: 4), child: _Time(time)),
        _link(context, open ? '收起' : '查了什么', () => setState(() => open = !open)),
        const Spacer(),
        if (item.canUndo) undo,
      ]),
      if (open) _under(context, [_Grounds(item: item, images: widget.images)]),
    ]);
    if (widget.brief) return Padding(padding: const EdgeInsets.only(top: 4), child: content);
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 8, 10, 4),
      decoration: BoxDecoration(
        color: context.soft.accentSoft,
        borderRadius: BorderRadius.circular(SoftLook.rowRadius),
        border: Border.all(color: palette.accent.withValues(alpha: dark ? 0.22 : 0.14), width: 0.5),
      ),
      child: content,
    );
  }
}

/// What 领航 settled by itself and can still be taken back (or was): whose words went to whom, what it did, and under it its time,
/// 查了什么, the way to the conversation and 撤回.
class _DidRow extends StatefulWidget {
  const _DidRow({super.key, required this.item, required this.images, required this.colour, required this.onOpen, required this.onUndo});
  final LeadItem item;
  /// What it went by.
  final UploadCache images;
  final Color colour;
  final VoidCallback onOpen;
  final Future<bool> Function() onUndo;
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

const _projectInlineLimit = 6;
const _projectWhyFallback = '这句话没指明用哪个项目，请直接点选要在哪个项目执行。';

String _projectWhyOf(LeadItem item) {
  final why = _old(item) ? '' : item.why;
  if (why.isNotEmpty) return why;
  return item.kind == 'projectChoice' ? _projectWhyFallback : '';
}

String _projectLeanOf(LeadItem item) {
  final lean = _plain(item.lean);
  return lean.isNotEmpty && item.options.contains(lean) ? lean : '';
}

List<String> _projectOrder(LeadItem item) {
  final lean = _projectLeanOf(item);
  if (lean.isEmpty) return item.options;
  return [lean, for (final id in item.options) if (id != lean) id];
}

Future<String?> _pickExecutionProject(BuildContext context, LeadItem item) {
  var query = '';
  final ordered = _projectOrder(item);
  final lean = _projectLeanOf(item);
  final why = _projectWhyOf(item);
  return showAdaptiveSheet<String>(
    context: context, useSafeArea: true, isScrollControlled: true, showDragHandle: true,
    maxWidth: 480, maxHeight: 580,
    builder: (sheet) {
      final body = StatefulBuilder(builder: (context, update) {
        final palette = context.palette;
        final projects = ordered.where((id) => id.toLowerCase().contains(query)).toList();
        return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 4),
            child: Text(item.asked, style: Theme.of(context).textTheme.titleMedium)),
          if (why.isNotEmpty) Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
            child: Text(why, style: TextStyle(color: palette.text3, fontSize: 12.5, height: 1.4))),
          Padding(padding: const EdgeInsets.symmetric(horizontal: 16),
            child: TextField(decoration: const InputDecoration(hintText: '搜索项目', prefixIcon: Icon(Icons.search)),
              onChanged: (value) => update(() => query = value.trim().toLowerCase()))),
          Expanded(child: projects.isEmpty ? const Center(child: Text('没有匹配的项目')) : ListView.builder(
            key: const ValueKey('executionProjects'), itemCount: projects.length,
            itemBuilder: (_, index) {
              final id = projects[index];
              final isLean = id == lean;
              return ListTile(
                leading: Icon(Icons.folder_outlined, size: 18, color: isLean ? palette.ink : palette.text3),
                title: Row(children: [
                  Flexible(child: Text(id, overflow: TextOverflow.ellipsis)),
                  if (isLean) ...[
                    const SizedBox(width: 8),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                      decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(4)),
                      child: Text('建议', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: palette.text2)),
                    ),
                  ],
                ]),
                onTap: () => Navigator.pop(sheet, id),
              );
            })),
        ]);
      });
      return SafeArea(
        top: false,
        child: Padding(
          padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(sheet).bottom),
          child: hasRail(sheet) ? body : FractionallySizedBox(heightFactor: 0.68, child: body),
        ),
      );
    },
  );
}

/// Every question has 领航's view: its first option is the one it would pick.
bool _leaning(LeadItem item) => item.kind != 'question' && item.questions.isNotEmpty && item.questions.every((question) => question.lean.isNotEmpty);
/// Its view on every question, picked.
Map<String, String> _leanAnswers(LeadItem item) => {for (final question in item.questions) question.question: question.options.first.label};

/// A card whole, in a sheet. One shape for every kind: each part shows when the card has it, and the answers are the ones the card gives;
/// an answer typed goes through the page's one box ([onType]). What is picked belongs to the page ([picked]): it stays when the sheet closes.
class _AskCard extends StatefulWidget {
  const _AskCard({super.key, required this.item, required this.colour, required this.picked, required this.onOpen, required this.onAnswer, required this.onAgree, this.onType, this.onJump, this.onKnown, this.files, this.ruleTicked = false, this.onRule});
  final LeadItem item;
  /// What its view went by.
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
    if (busy) return;
    setState(() => busy = true);
    await widget.onAnswer(answer: answer, answers: answers);
    if (mounted) setState(() => busy = false);
  }

  Future<void> _agree() async {
    if (busy) return;
    setState(() => busy = true);
    try {
      await widget.onAgree();
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  static const _badges = {'projectChoice': '选项目', 'approval': '待批准', 'job': '待确认', 'failed': '失败了', 'project': '建项目', 'schedule': '定时', 'grant': '待授权', 'tool': '外部工具', 'budget': '预算用完'};

  @override
  Widget build(BuildContext context) {
    final palette = context.palette, look = context.soft, item = widget.item;
    final old = _old(item);
    // Grant and budget cards are 领航's own questions, even on older records without the own flag.
    final own = item.kind == 'grant' || item.kind == 'budget' || item.own;
    final isProject = item.kind == 'projectChoice';
    final projectLean = isProject ? _projectLeanOf(item) : '';
    final original = old ? item.asked : item.quote ?? '';
    final why = isProject ? _projectWhyOf(item) : (old ? '' : item.why);
    final waits = item.open && !item.dismissed;
    final badgeText = item.open && item.dismissed ? '已收起' : _badges[item.kind];
    final badgeIsError = waits && item.kind == 'failed';
    final headline = TextStyle(color: palette.text, fontSize: 16, fontWeight: FontWeight.w600, height: 1.42, letterSpacing: -0.15);
    final labelBase = Theme.of(context).textTheme.labelLarge;
    final primaryStyle = FilledButton.styleFrom(
      backgroundColor: palette.ink, foregroundColor: palette.inkText,
      disabledBackgroundColor: palette.fill, disabledForegroundColor: palette.text3,
      minimumSize: const Size(0, 38), padding: const EdgeInsets.symmetric(horizontal: 16),
      textStyle: labelBase?.copyWith(fontSize: 13.5, fontWeight: FontWeight.w600),
    ).copyWith(shape: const WidgetStatePropertyAll(StadiumBorder()), tapTargetSize: MaterialTapTargetSize.shrinkWrap);
    final secondaryStyle = OutlinedButton.styleFrom(
      backgroundColor: look.raised, foregroundColor: palette.text, side: BorderSide(color: palette.line),
      minimumSize: const Size(0, 38), padding: const EdgeInsets.symmetric(horizontal: 16),
      textStyle: labelBase?.copyWith(fontSize: 13.5, fontWeight: FontWeight.w600),
    ).copyWith(shape: const WidgetStatePropertyAll(StadiumBorder()), tapTargetSize: MaterialTapTargetSize.shrinkWrap);
    final linkStyle = TextButton.styleFrom(
      foregroundColor: palette.text2, minimumSize: const Size(0, 32), padding: const EdgeInsets.symmetric(horizontal: 4),
      visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      textStyle: labelBase?.copyWith(fontSize: 13, fontWeight: FontWeight.w500),
    );
    final knownStyle = OutlinedButton.styleFrom(
      backgroundColor: Colors.transparent, foregroundColor: palette.text2, side: BorderSide(color: palette.line),
      minimumSize: const Size(0, 30), padding: const EdgeInsets.symmetric(horizontal: 12),
      visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap,
      textStyle: labelBase?.copyWith(fontSize: 12, fontWeight: FontWeight.w500),
    ).copyWith(shape: const WidgetStatePropertyAll(StadiumBorder()));

    Widget toggle(String label, bool on, VoidCallback onTap) => Align(alignment: Alignment.centerLeft, child: TextButton.icon(
          onPressed: onTap, icon: Icon(on ? Icons.expand_less : Icons.expand_more, size: 15), label: Text(label, style: const TextStyle(fontSize: 12.5)),
          style: TextButton.styleFrom(foregroundColor: palette.text3, padding: const EdgeInsets.symmetric(horizontal: 2), minimumSize: const Size(0, 28), visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap),
        ));
    Widget mine(String title, String body) => Padding(padding: const EdgeInsets.only(top: 10), child: Text.rich(TextSpan(children: [
          TextSpan(text: '$title：', style: TextStyle(fontWeight: FontWeight.w600, color: palette.text, fontSize: 12.5)),
          TextSpan(text: body),
        ]), style: TextStyle(color: palette.text2, fontSize: 13, height: 1.5)));
    Widget leanNote(String prefix, String body) => Container(
          margin: const EdgeInsets.only(top: 10),
          padding: const EdgeInsets.fromLTRB(10, 6, 10, 6),
          decoration: BoxDecoration(
            color: palette.surface.withValues(alpha: 0.55),
            borderRadius: const BorderRadius.only(topRight: Radius.circular(8), bottomRight: Radius.circular(8)),
            border: Border(left: BorderSide(color: palette.text3.withValues(alpha: 0.45), width: 2.5)),
          ),
          child: Text.rich(TextSpan(children: [
            TextSpan(text: prefix, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text, fontSize: 12.5)),
            TextSpan(text: body),
          ]), style: TextStyle(color: palette.text2, fontSize: 13, height: 1.5)),
        );

    final showProject = item.projectId.isNotEmpty && !item.conversation.contains(item.projectId);
    final metaRow = Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
      Expanded(child: Align(alignment: Alignment.centerLeft, child: item.conversation.isNotEmpty
          ? InkWell(
              onTap: item.conversationId.isEmpty ? null : widget.onOpen, borderRadius: BorderRadius.circular(6),
              child: Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: Row(mainAxisSize: MainAxisSize.min, children: [
                if (showProject) ...[
                  Text(item.projectId, style: TextStyle(color: palette.text3, fontSize: 12.5, fontWeight: FontWeight.w500)),
                  Text(' · ', style: TextStyle(color: palette.text3, fontSize: 12.5)),
                ],
                Flexible(child: Text('「${item.conversation}」', maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600, fontSize: 12.5))),
                if (item.conversationId.isNotEmpty) Icon(Icons.chevron_right, size: 15, color: palette.text3),
              ])),
            )
          : item.projectId.isNotEmpty
              ? Text(item.projectId, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12.5, fontWeight: FontWeight.w500))
              : const SizedBox.shrink())),
      if (badgeText != null) ...[
        const SizedBox(width: 8),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
          decoration: BoxDecoration(
            color: !waits ? palette.fill : badgeIsError ? palette.red.withValues(alpha: 0.14) : look.emberSoft,
            borderRadius: BorderRadius.circular(6),
          ),
          child: Text(badgeText, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600,
              color: !waits ? palette.text3 : badgeIsError ? palette.red : palette.amber)),
        ),
      ],
      if (item.at != null) ...[
        const SizedBox(width: 8),
        Text(relativeTime(item.at!), style: TextStyle(color: palette.text3, fontSize: 11.5)),
      ],
    ]);

    final body = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      metaRow,
      const SizedBox(height: 8),
      // 领航's plain words lead when it wrote them; what the conversation itself wanted waits folded below (它原本要做的).
      if (item.title.isNotEmpty) SelectableText(item.title, style: headline) else SelectableText(_askedOf(item), style: headline.copyWith(fontSize: 15, fontWeight: FontWeight.w500)),
      if (own && item.title.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: SelectableText(_askedOf(item), style: TextStyle(color: palette.text2, fontSize: 13.5, height: 1.55))),
      if (widget.files case final files?) Padding(padding: const EdgeInsets.only(top: 10), child: files),
      if (why.isNotEmpty) mine(item.open ? '为什么问你' : '当时为什么问你', why),
      if (item.impact.isNotEmpty) leanNote('影响范围：', item.impact),
      if (item.lean.isNotEmpty && projectLean.isEmpty) leanNote('我的建议：', item.lean),
      if (isProject && item.open && item.options.length > _projectInlineLimit)
        Padding(padding: const EdgeInsets.only(top: 8),
          child: Text('共 ${item.options.length} 个可选项目，点「选择项目」可搜索全部',
            style: TextStyle(color: palette.text3, fontSize: 12, height: 1.4))),
      if (item.open && item.questions.isNotEmpty) ..._questions(palette, look),
      // What the tick offers, whole: recorded only when the user gives the answer it belongs to with it ticked.
      if (item.tick case final tick? when item.open && widget.onRule != null)
        Padding(padding: const EdgeInsets.only(top: 10), child: Semantics(
          checked: widget.ruleTicked,
          child: InkWell(
            key: const ValueKey('ruleTick'), borderRadius: BorderRadius.circular(8), onTap: busy ? null : () => widget.onRule!(!widget.ruleTicked),
            child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(padding: const EdgeInsets.only(top: 2, right: 8), child: Icon(widget.ruleTicked ? Icons.check_box : Icons.check_box_outline_blank, size: 18, color: widget.ruleTicked ? palette.ink : palette.text3)),
              Expanded(child: Text.rich(TextSpan(children: [
                TextSpan(text: tick.lead, style: TextStyle(fontWeight: FontWeight.w600, color: palette.text)),
                TextSpan(text: tick.text),
                if (tick.note.isNotEmpty) TextSpan(text: '\n${tick.note}', style: TextStyle(color: palette.text3, fontSize: 12)),
              ]), style: TextStyle(color: palette.text2, fontSize: 12.5, height: 1.5))),
            ])),
          ),
        )),
      if (item.title.isNotEmpty && !own) ...[
        const SizedBox(height: 6),
        toggle('它原本要做的', raw, () => setState(() => raw = !raw)),
        if (raw) Padding(padding: const EdgeInsets.only(top: 4), child: SelectableText(_askedOf(item), style: TextStyle(color: palette.text2, fontSize: 13, height: 1.5))),
      ],
      if (original.isNotEmpty) ...[
        const SizedBox(height: 4),
        toggle('它的原话', quote, () => setState(() => quote = !quote)),
        if (quote) Padding(padding: const EdgeInsets.only(top: 4), child: Answer(text: original)),
      ],
      // 统一交付: the one merge decision, whole (target, candidate, what lands and what does not); answering decides exactly this.
      if (item.delivery case final d?) _deliveryBlock(palette, d),
      // A job's card: what the independent reviewer wrote, open, since it is what the user decides on.
      if (item.review.isNotEmpty) ...[
        Padding(padding: const EdgeInsets.only(top: 10, bottom: 2), child: Text('复审意见', key: const ValueKey('reviewHead'), style: TextStyle(color: palette.text2, fontWeight: FontWeight.w600, fontSize: 13))),
        Answer(text: item.review),
      ],
      if (item.evidence.isNotEmpty) ...[
        const SizedBox(height: 4),
        toggle('我看了项目里 ${item.evidence.length} 处', evidence, () => setState(() => evidence = !evidence)),
        if (evidence) _Evidence(list: item.evidence),
      ],
      if (item.resolved != null)
        Padding(padding: const EdgeInsets.only(top: 10), child: Text(item.resolved!.by == 'elsewhere' ? '已经在对话里处理了' : '${item.resolved!.who}：${item.resolved!.answer}',
            style: TextStyle(color: palette.text3, fontSize: 13, fontWeight: FontWeight.w500))),
      if (widget.onJump != null)
        Padding(padding: const EdgeInsets.only(top: 6), child: Align(alignment: Alignment.centerLeft, child: TextButton(
          onPressed: widget.onJump,
          style: TextButton.styleFrom(foregroundColor: palette.text3, padding: const EdgeInsets.symmetric(horizontal: 2), minimumSize: const Size(0, 28), visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap),
          child: const Text('跳到对话里那一句', style: TextStyle(fontSize: 12.5))))),
    ]);

    final primaryActions = <Widget>[];
    final secondaryLinks = <Widget>[];
    if (item.open) {
      final answers = _answers(), count = item.questions.length;
      final given = item.options.where((option) => option != leadMine).toList();
      Widget fitText(String label) => FittedBox(fit: BoxFit.scaleDown, child: Text(label, maxLines: 1));
      Widget action(Widget child, VoidCallback run, {required bool primary}) => primary
          ? FilledButton(style: primaryStyle, onPressed: busy ? null : run, child: child)
          : OutlinedButton(style: secondaryStyle, onPressed: busy ? null : run, child: child);
      Widget plain(String label, VoidCallback run) => action(fitText(label), run, primary: false);
      // 领航's view is one of the answers: that one says so (建议), and there is no second button for it.
      final lean = _plain(item.lean);
      bool leansTo(String option) => lean.isNotEmpty && lean.startsWith(option);
      Widget label(String option, {required bool primary}) => leansTo(option)
          ? FittedBox(fit: BoxFit.scaleDown, child: Row(mainAxisSize: MainAxisSize.min, children: [
              Text(option, maxLines: 1),
              const SizedBox(width: 6),
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                decoration: BoxDecoration(
                  color: primary ? palette.inkText.withValues(alpha: 0.16) : palette.fill,
                  borderRadius: BorderRadius.circular(4),
                ),
                child: Text('建议', style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: primary ? palette.inkText : palette.text2)),
              ),
            ]))
          : fitText(option);
      primaryActions.addAll([
        if (count > 0)
          FilledButton(style: primaryStyle, onPressed: busy || answers.length != count ? null : () => _answer(answers: answers),
              child: fitText(count > 1 ? '提交回答（${answers.length}/$count）' : '就这样回它')),
        // The first answer the card gives leads, unless its questions do; 我去看 never does.
        if (item.kind == 'projectChoice') ...[
          for (final id in _projectOrder(item).take(_projectInlineLimit))
            id == projectLean
                ? FilledButton(style: primaryStyle, onPressed: busy ? null : () => _answer(answers: {'project': id}),
                    child: FittedBox(fit: BoxFit.scaleDown, child: Row(mainAxisSize: MainAxisSize.min, children: [
                      Text('按 $id 项目', maxLines: 1),
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                        decoration: BoxDecoration(color: palette.inkText.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(4)),
                        child: Text('建议', style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: palette.inkText)),
                      ),
                    ])))
                : OutlinedButton(style: secondaryStyle, onPressed: busy ? null : () => _answer(answers: {'project': id}),
                    child: fitText(id)),
          if (item.options.length > _projectInlineLimit)
            action(
              const FittedBox(fit: BoxFit.scaleDown, child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(Icons.search, size: 15),
                SizedBox(width: 5),
                Text('选择项目', maxLines: 1),
              ])),
              () async {
                final project = await _pickExecutionProject(context, item);
                if (project != null && mounted) await _answer(answers: {'project': project});
              },
              primary: projectLean.isEmpty,
            ),
          plain('取消', () => _answer(answer: '取消')),
        ] else for (final (index, option) in given.indexed)
          action(label(option, primary: index == 0 && count == 0), () => _answer(answer: option), primary: index == 0 && count == 0),
        // 领航's own view carried out: by picking what it leans to, or by taking its view as the answer (`follow`).
        if (_leaning(item)) plain('都按你说的办', () => _answer(answers: _leanAnswers(item)))
        // 按建议办 only where the card gives no answer of its own but 我去看 (as the backend takes `follow`): where it does, the view is one of those.
        else if (item.free && item.lean.isNotEmpty && count == 0 && given.isEmpty) action(fitText('按建议办'), _agree, primary: true),
      ]);
      if (widget.onType != null) secondaryLinks.add(TextButton(style: linkStyle, onPressed: busy ? null : widget.onType, child: const Text('打字回它')));
      if (item.options.contains(leadMine)) secondaryLinks.add(TextButton(style: linkStyle, onPressed: busy ? null : () => _answer(answer: leadMine), child: const Text(leadMine)));
    }

    final known = item.open && widget.onKnown != null;
    final hasFooter = primaryActions.isNotEmpty || secondaryLinks.isNotEmpty || known;
    return Opacity(
      opacity: item.open ? 1 : 0.72,
      child: Container(
        margin: const EdgeInsets.only(top: 2, bottom: 10),
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        decoration: BoxDecoration(
          color: look.block,
          borderRadius: BorderRadius.circular(18),
          border: Border.all(color: palette.line, width: 0.75),
        ),
        child: Theme(data: softOnBlock(Theme.of(context)), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          body,
          if (hasFooter) ...[
            Padding(padding: const EdgeInsets.only(top: 14, bottom: 12), child: Divider(height: 1, thickness: 0.75, color: palette.line)),
            if (primaryActions.length == 1)
              SizedBox(width: double.infinity, child: primaryActions.single)
            else if (primaryActions.length == 2)
              Row(children: [
                Expanded(child: primaryActions[0]),
                const SizedBox(width: 8),
                Expanded(child: primaryActions[1]),
              ])
            else if (primaryActions.isNotEmpty)
              Wrap(spacing: 8, runSpacing: 8, children: primaryActions),
            if (secondaryLinks.isNotEmpty)
              Padding(
                padding: EdgeInsets.only(top: primaryActions.isEmpty ? 0 : 8),
                child: Wrap(spacing: 12, runSpacing: 4, alignment: WrapAlignment.start, children: secondaryLinks),
              ),
            // 我知道了 stands apart from the answers, under a subtle rule, saying what it does: it only puts the reminder away.
            if (known) ...[
              if (primaryActions.isNotEmpty || secondaryLinks.isNotEmpty)
                Padding(padding: const EdgeInsets.only(top: 10, bottom: 10), child: Divider(height: 1, thickness: 0.75, color: palette.line)),
              Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
                OutlinedButton(key: ValueKey('known:${item.id}'), style: knownStyle, onPressed: busy ? null : widget.onKnown, child: const Text('我知道了')),
                const SizedBox(width: 10),
                Expanded(child: Text('只收起提醒，不算办完；它有新动静会再提醒你，收起后在「已收起」里还能回。',
                    style: TextStyle(color: palette.text3, fontSize: 11.5, height: 1.4))),
              ]),
            ],
          ],
        ])),
      ),
    );
  }

  Map<String, String> _answers() => {
        for (final question in widget.item.questions)
          if (picked[question.question]?.isNotEmpty ?? false) question.question: picked[question.question]!.join(', '),
      };

  Widget _deliveryBlock(Palette palette, DeliveryCard d) {
    final small = TextStyle(color: palette.text2, fontSize: 12.5, height: 1.45);
    const mono = TextStyle(fontFamily: 'monospace', fontSize: 12);
    String short(String sha) => sha.length < 7 ? sha : sha.substring(0, 7);
    return Container(
      key: const ValueKey('deliveryBlock'), margin: const EdgeInsets.only(top: 10), padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
      decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(12), border: Border.all(color: palette.line)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text.rich(TextSpan(children: [
          TextSpan(text: d.only ? '只交成果，不入库' : '合并到 '),
          if (!d.only) TextSpan(text: d.target, style: const TextStyle(fontWeight: FontWeight.w700)),
        ]), style: TextStyle(color: palette.text, fontSize: 14)),
        Text('分支 ${d.branch} 从 ${d.start}@${short(d.base)} 起', style: small),
        Text('候选版本 ${short(d.head)} · ${d.review}', style: small),
        if (!d.only) ...[
          const SizedBox(height: 4),
          Text.rich(TextSpan(children: [
            TextSpan(text: '入库 ${d.landing.files.length} 个文件', style: const TextStyle(fontWeight: FontWeight.w600)),
            TextSpan(text: ' +${d.landing.added}', style: TextStyle(color: palette.green)), TextSpan(text: ' −${d.landing.removed}', style: TextStyle(color: palette.red)),
          ]), style: TextStyle(color: palette.text, fontSize: 13)),
          for (final f in d.landing.files.take(12)) Text('${f.path}  +${f.added} −${f.removed}', style: mono.copyWith(color: palette.text2)),
          if (d.landing.files.length > 12) Text('还有 ${d.landing.files.length - 12} 个', style: small),
        ],
        if (d.loose.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text('不入库（留在工作目录，发出的已归档）：${d.loose.join('、')}', style: small)),
        Padding(padding: const EdgeInsets.only(top: 6), child: Text('只对这个目标、这个版本、这些改动有效；有变化这张卡作废，核对后再给新的。', style: TextStyle(color: palette.text3, fontSize: 11.5))),
      ]),
    );
  }

  List<Widget> _questions(Palette palette, SoftLook look) => [
        Padding(padding: const EdgeInsets.only(top: 14), child: Divider(height: 1, thickness: 0.75, color: palette.line)),
        for (final (qIndex, question) in widget.item.questions.indexed) ...[
          if (qIndex > 0)
            Padding(padding: const EdgeInsets.only(top: 16), child: Divider(height: 1, thickness: 0.75, color: palette.line)),
          if (question.header.isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 14), child: Text(question.header,
                style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w600, letterSpacing: 0.2))),
          Padding(padding: EdgeInsets.only(top: question.header.isEmpty ? 14 : 4, bottom: 8),
              child: Text(question.question, style: TextStyle(color: palette.text, fontSize: 14.5, fontWeight: FontWeight.w600, height: 1.45))),
          if (question.lean.isNotEmpty)
            Container(
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.only(left: 10),
              decoration: BoxDecoration(border: Border(left: BorderSide(color: palette.text3.withValues(alpha: 0.4), width: 2))),
              child: Text.rich(TextSpan(children: [
                TextSpan(text: '我的建议  ', style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 12)),
                TextSpan(text: question.lean),
              ]), style: TextStyle(color: palette.text2, fontSize: 12.5, height: 1.5)),
            ),
          Wrap(spacing: 8, runSpacing: 8, children: [
            for (final (index, option) in question.options.indexed) () {
              final selected = picked[question.question]?.contains(option.label) ?? false;
              final recommended = question.lean.isNotEmpty && index == 0;
              return ChoiceChip(
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
                side: selected ? BorderSide.none : BorderSide(color: recommended ? palette.text3.withValues(alpha: 0.45) : palette.line, width: 1),
                backgroundColor: look.raised,
                selectedColor: palette.ink,
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                labelPadding: EdgeInsets.zero,
                materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                visualDensity: VisualDensity.compact,
                labelStyle: (Theme.of(context).textTheme.labelLarge ?? const TextStyle()).copyWith(
                  fontSize: 13.5,
                  fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                  color: selected ? palette.inkText : palette.text,
                ),
                // Its first option is the one 领航 would pick, when it has a view on this question: marked so, as on the desktop.
                label: recommended
                    ? Row(mainAxisSize: MainAxisSize.min, children: [
                        Flexible(child: Text(option.label)),
                        const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                          decoration: BoxDecoration(
                            color: selected ? palette.inkText.withValues(alpha: 0.16) : palette.fill,
                            borderRadius: BorderRadius.circular(4),
                          ),
                          child: Text('建议', style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: selected ? palette.inkText : palette.text2)),
                        ),
                      ])
                    : Text(option.label),
                tooltip: option.description.isEmpty ? null : option.description,
                selected: selected,
                onSelected: busy ? null : (isSelected) => setState(() {
                  final set = picked.putIfAbsent(question.question, () => {});
                  if (!question.multiSelect) set.clear();
                  if (isSelected) { set.add(option.label); } else { set.remove(option.label); }
                }),
              );
            }(),
          ]),
        ],
      ];
}

/// Restrained secondary pill for 这 N 件都按建议办 (stays a FilledButton without stealing primary-CTA contrast).
ButtonStyle _waitSubtleStyle(BuildContext context) {
  final palette = context.palette, look = context.soft;
  return FilledButton.styleFrom(
    backgroundColor: look.block, foregroundColor: palette.text, side: BorderSide(color: palette.line),
    minimumSize: const Size(0, 32), padding: const EdgeInsets.symmetric(horizontal: 12),
    visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap,
    textStyle: Theme.of(context).textTheme.labelLarge?.copyWith(fontSize: 12.5, fontWeight: FontWeight.w600),
  ).copyWith(shape: const WidgetStatePropertyAll(StadiumBorder()));
}

/// A thing that waits, in 等你 / 在跑's sheet: whose it is, what it asks, 领航's view, the answers one tap gives, and 其他回法 ›.
class _QuickCard extends StatelessWidget {
  const _QuickCard({super.key, required this.item, required this.colour, required this.answers, required this.onOther, this.onOpen, this.onLook});
  final LeadItem item;
  /// What its view went by, compact.
  final Color colour;
  final List<Widget> answers;
  /// 其他回法: the card whole, in place of this sheet.
  final VoidCallback onOther;
  /// The conversation it is about (null for a card about none).
  final VoidCallback? onOpen;
  /// 看看 ›: the card in the thread, in place of every answer here (a tool card is answered only there).
  final VoidCallback? onLook;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, look = context.soft;
    final lean = _plain(item.lean);
    final kind = _kindOf(item);
    final showProject = item.projectId.isNotEmpty && !item.conversation.contains(item.projectId);
    final labelBase = Theme.of(context).textTheme.labelLarge;
    return Container(
      margin: const EdgeInsets.only(bottom: 10), padding: const EdgeInsets.fromLTRB(16, 13, 16, 12),
      decoration: BoxDecoration(color: look.block, borderRadius: BorderRadius.circular(16), border: Border.all(color: palette.line, width: 0.75)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: InkWell(onTap: onOpen, borderRadius: BorderRadius.circular(6), child: Row(mainAxisSize: MainAxisSize.min, children: [
            if (showProject) ...[
              Text(item.projectId, style: TextStyle(color: palette.text3, fontSize: 12, fontWeight: FontWeight.w500)),
              Text(' · ', style: TextStyle(color: palette.text3, fontSize: 12)),
            ],
            Flexible(child: Text(item.conversation.isEmpty ? '领航' : item.conversation, maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: palette.text2, fontSize: 12.5, fontWeight: FontWeight.w600))),
          ]))),
          if (kind != null) ...[
            const SizedBox(width: 8),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
              decoration: BoxDecoration(color: item.kind == 'failed' ? palette.red.withValues(alpha: 0.14) : look.emberSoft, borderRadius: BorderRadius.circular(6)),
              child: Text(kind, style: TextStyle(color: item.kind == 'failed' ? palette.red : palette.amber, fontSize: 11, fontWeight: FontWeight.w600)),
            ),
          ],
          if (item.at != null) ...[
            const SizedBox(width: 8),
            Text(relativeTime(item.at!), style: TextStyle(color: palette.text3, fontSize: 11.5)),
          ],
        ]),
        Padding(padding: const EdgeInsets.only(top: 7), child: Text(item.title.isNotEmpty ? item.title : _clip(_saidOf(item), 120),
            maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontSize: 15, fontWeight: FontWeight.w600, height: 1.42))),
        if (lean.isNotEmpty)
          Container(
            margin: const EdgeInsets.only(top: 8),
            padding: const EdgeInsets.only(left: 10),
            decoration: BoxDecoration(border: Border(left: BorderSide(color: palette.text3.withValues(alpha: 0.4), width: 2))),
            child: Text.rich(TextSpan(children: [
              TextSpan(text: '建议  ', style: TextStyle(color: palette.text, fontWeight: FontWeight.w600, fontSize: 12)),
              TextSpan(text: lean),
            ]), maxLines: 3, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 12.5, height: 1.48)),
          ),
        SizedBox(height: answers.isEmpty && onLook == null ? 6 : 12),
        Theme(data: softOnBlock(Theme.of(context)), child: Row(children: [
          Expanded(child: Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
            if (onLook != null)
              TextButton(key: ValueKey('look:${item.id}'), onPressed: onLook,
                  style: TextButton.styleFrom(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap, minimumSize: const Size(0, 32), padding: const EdgeInsets.symmetric(horizontal: 8), foregroundColor: palette.text2,
                      textStyle: labelBase?.copyWith(fontSize: 13, fontWeight: FontWeight.w500)),
                  child: const Text('看看 ›'))
            else ...answers,
          ])),
          if (onLook == null)
            TextButton(key: ValueKey('other:${item.id}'), onPressed: onOther,
                style: TextButton.styleFrom(visualDensity: VisualDensity.compact, tapTargetSize: MaterialTapTargetSize.shrinkWrap, minimumSize: const Size(0, 32), padding: const EdgeInsets.symmetric(horizontal: 8), foregroundColor: palette.text2,
                    textStyle: labelBase?.copyWith(fontSize: 12.5, fontWeight: FontWeight.w500)),
                child: const Text('其他回法 ›')),
        ])),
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
    final palette = context.palette, look = context.soft;
    final kind = _kindOf(item);
    return Padding(padding: const EdgeInsets.only(bottom: 8), child: Material(
      color: look.block,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(SoftLook.rowRadius), side: BorderSide(color: palette.line, width: 0.75)),
      child: InkWell(
        onTap: onTap, borderRadius: BorderRadius.circular(SoftLook.rowRadius),
        child: Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12), child: Row(children: [
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(_clip(_saidOf(item), 64), maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(color: palette.text, fontSize: 14, fontWeight: FontWeight.w500, height: 1.35)),
            const SizedBox(height: 3),
            Text.rich(TextSpan(children: [
              if (item.conversation.isNotEmpty) TextSpan(text: item.conversation),
              if (kind != null) ...[
                if (item.conversation.isNotEmpty) const TextSpan(text: ' · '),
                TextSpan(text: kind, style: TextStyle(color: item.kind == 'failed' ? palette.red : palette.amber, fontWeight: FontWeight.w600)),
              ],
              if (item.at != null) ...[
                if (item.conversation.isNotEmpty || kind != null) const TextSpan(text: ' · '),
                TextSpan(text: relativeTime(item.at!)),
              ],
            ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12)),
          ])),
          const SizedBox(width: 8),
          Icon(Icons.chevron_right, size: 18, color: palette.text3),
        ])),
      ),
    ));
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
/// When [card] is true (unasked task progress/review reports), it sits in a soft-card container with a subtle hairline border
/// (and a faint lift in light mode) so asynchronous task reports separate cleanly from direct conversational replies.
class _LeadMark extends StatelessWidget {
  const _LeadMark({super.key, required this.child, this.card = false});
  final Widget child;
  final bool card;
  @override
  Widget build(BuildContext context) {
    if (!card) return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: child);
    final palette = context.palette;
    final dark = Theme.of(context).brightness == Brightness.dark;
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 11, 14, 6),
      decoration: BoxDecoration(
        color: palette.surface,
        borderRadius: BorderRadius.circular(SoftLook.blockRadius),
        border: Border.all(color: palette.line, width: dark ? 0.75 : 0.5),
        boxShadow: dark ? null : [BoxShadow(color: context.soft.shadow, blurRadius: 12, offset: const Offset(0, 2))],
      ),
      child: child,
    );
  }
}

/// Something that waits for the user, where it came up: one card, said once. Its head says what is wanted and from which conversation
/// (or 领航 itself), then the question in a line or three, why in a fainter line, and the answers on their own row under the words,
/// so a button never squeezes them. A plain choice (批准 / 拒绝, 再给 12 轮 / 先停下 …) is answered right here ([onAnswer]); anything
/// that needs more (several questions, a rule to tick, typed words) opens 等你's sheet with 处理. Once settled it is a [_ResolvedRow].
class _AskLine extends StatefulWidget {
  const _AskLine({super.key, required this.item, required this.colour, required this.onOpen, this.onAnswer, this.onPickProject, this.flash = false, this.files, this.fromLead = false});
  final LeadItem item;
  /// The files of the turn it is about.
  final Widget? files;
  /// Just jumped to: marked for a moment.
  final bool flash;
  /// Asked by 领航 itself (no conversation behind it).
  final bool fromLead;
  final Color colour;
  final VoidCallback onOpen;
  /// Answers with one of the card's own options; null when the card is answered only in the sheet.
  final Future<void> Function(String answer)? onAnswer;
  /// Answers a projectChoice card directly with the picked project ID.
  final Future<void> Function(String project)? onPickProject;

  static const _marks = {'projectChoice': Icons.folder_outlined, 'approval': Icons.shield_outlined, 'question': Icons.help_outline, 'finished': Icons.help_outline, 'job': Icons.call_merge, 'failed': Icons.error_outline, 'project': Icons.create_new_folder_outlined, 'schedule': Icons.alarm, 'budget': Icons.hourglass_bottom};

  /// Kinds answered on the card itself with one of their options as the answer: what to do next in work already allowed. Anything
  /// that grants something (批准 an operation, a project or a schedule with its account and rights, a grant, more budget, a tool, a
  /// merge) is answered only in the sheet, with all it would allow in front of the user (as on the desktop, lead.js `answersInline`).
  /// A question is not one of them: the backend takes its picks as `answers`, question by question, which only the sheet sends.
  static const _inlineKinds = {'finished', 'failed'};

  /// Whether its options can be answered on the card itself: one of [_inlineKinds], a few short options, nothing to tick, no questions,
  /// no words needed, and all of what was asked fits on the card (nothing in a quote, evidence or files that only the sheet shows).
  static bool inline(LeadItem item) => !item.archived && item.delivery == null && _inlineKinds.contains(item.kind) && item.questions.isEmpty && item.tick == null &&
      (item.quote ?? '').isEmpty && item.evidence.isEmpty && item.files.isEmpty && _askedOf(item).length <= 240 &&
      item.options.isNotEmpty && item.options.length <= 3 && item.options.every((option) => option.length <= 8) &&
      // Only 我去看 offered: the answer is words (处理 opens the box for them), not a button here.
      item.options.any((option) => option != leadMine);

  @override
  State<_AskLine> createState() => _AskLineState();
}

class _AskLineState extends State<_AskLine> {
  /// The answer on its way: its buttons wait, so a second tap sends nothing.
  bool _sending = false;

  Future<void> _answer(String option) async {
    if (_sending) return;
    setState(() => _sending = true);
    try { await widget.onAnswer!(option); } finally { if (mounted) setState(() => _sending = false); }
  }

  Future<void> _pickProject(String project) async {
    if (_sending) return;
    setState(() => _sending = true);
    try { await widget.onPickProject!(project); } finally { if (mounted) setState(() => _sending = false); }
  }

  @override
  Widget build(BuildContext context) {
    final item = widget.item, fromLead = widget.fromLead, colour = widget.colour, onOpen = widget.onOpen, files = widget.files, flash = widget.flash;
    final palette = context.palette, look = context.soft;
    final resting = item.archived || item.dismissed;
    final isProject = item.kind == 'projectChoice' && !resting && widget.onPickProject != null;
    final why = item.kind == 'projectChoice' ? _projectWhyOf(item) : (_old(item) ? '' : item.why);
    final mark = resting ? palette.text3 : item.kind == 'failed' ? palette.red : palette.amber;
    final kind = item.archived ? '对话已归档' : item.dismissed ? '已收起' : _kindOf(item) ?? '等你';
    final from = fromLead ? _lead : item.conversation;
    final answers = widget.onAnswer != null && _AskLine.inline(item) && !resting;
    // The one filled: what 领航 suggests, else the first.
    final lean = _plain(item.lean);
    final projectLean = isProject ? _projectLeanOf(item) : '';
    final orderedProjects = isProject ? _projectOrder(item) : const <String>[];
    final hasMoreProjects = orderedProjects.length > _projectInlineLimit;
    final leanAt = item.options.indexWhere((option) => lean.isNotEmpty && lean.startsWith(option));
    final primary = leanAt < 0 ? 0 : leanAt;
    // The words: 领航's own line (title) or what was asked, once; the conversation's name is in the head, not again here.
    final said = _clip(_saidOf(item), 160);
    final head = Row(children: [
      Icon(_AskLine._marks[item.kind] ?? Icons.flag_outlined, size: 15, color: mark),
      const SizedBox(width: 6),
      Text(kind, style: TextStyle(color: mark, fontSize: 12.5, fontWeight: FontWeight.w700)),
      if (from.isNotEmpty) ...[
        Padding(padding: const EdgeInsets.symmetric(horizontal: 6), child: Text('·', style: TextStyle(color: palette.text3, fontSize: 12.5))),
        if (!fromLead) Padding(padding: const EdgeInsets.only(right: 5), child: _Dot(colour: colour)),
        Flexible(child: Text(from, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 12.5, fontWeight: FontWeight.w500))),
      ] else const Spacer(),
      if (_stamp(item.at) case final time?) Padding(padding: const EdgeInsets.only(left: 8), child: _Time(time)),
    ]);
    final compact = _compactOf(context);
    final buttons = <Widget>[
      if (isProject) ...[
        for (final id in orderedProjects.take(_projectInlineLimit))
          id == projectLean
              ? FilledButton(
                  key: ValueKey('project:${item.id}:$id'),
                  onPressed: _sending ? null : () => _pickProject(id),
                  style: compact,
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Text('按 $id 项目'),
                    const SizedBox(width: 6),
                    Container(
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                      decoration: BoxDecoration(color: palette.inkText.withValues(alpha: 0.16), borderRadius: BorderRadius.circular(4)),
                      child: Text('建议', style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w600, color: palette.inkText)),
                    ),
                  ]),
                )
              : OutlinedButton(
                  key: ValueKey('project:${item.id}:$id'),
                  onPressed: _sending ? null : () => _pickProject(id),
                  style: compact,
                  child: Text(id),
                ),
        if (hasMoreProjects)
          projectLean.isEmpty
              ? FilledButton(
                  key: ValueKey('pickProject:${item.id}'),
                  onPressed: _sending ? null : () async {
                    final picked = await _pickExecutionProject(context, item);
                    if (picked != null && mounted) await _pickProject(picked);
                  },
                  style: compact,
                  child: const Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.search, size: 15),
                    SizedBox(width: 5),
                    Text('选择项目'),
                    Icon(Icons.keyboard_arrow_down, size: 16),
                  ]),
                )
              : OutlinedButton(
                  key: ValueKey('pickProject:${item.id}'),
                  onPressed: _sending ? null : () async {
                    final picked = await _pickExecutionProject(context, item);
                    if (picked != null && mounted) await _pickProject(picked);
                  },
                  style: compact,
                  child: const Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.search, size: 15),
                    SizedBox(width: 5),
                    Text('选择项目'),
                    Icon(Icons.keyboard_arrow_down, size: 16),
                  ]),
                ),
        if (widget.onAnswer != null)
          TextButton(
            key: ValueKey('cancel:${item.id}'),
            onPressed: _sending ? null : () => _answer('取消'),
            style: compact.copyWith(foregroundColor: WidgetStatePropertyAll(palette.text2)),
            child: const Text('取消'),
          ),
      ] else ...[
        if (answers)
          for (final (index, option) in item.options.indexed)
            index == primary
                ? FilledButton(key: ValueKey('answer:${item.id}:$option'), onPressed: _sending ? null : () => _answer(option), style: compact, child: Text(option))
                : OutlinedButton(key: ValueKey('answer:${item.id}:$option'), onPressed: _sending ? null : () => _answer(option), style: compact, child: Text(option)),
        answers
            ? TextButton(key: ValueKey('open:${item.id}'), onPressed: onOpen, style: compact.copyWith(foregroundColor: WidgetStatePropertyAll(palette.text2)), child: const Text('详情'))
            : FilledButton.tonal(key: ValueKey('open:${item.id}'), onPressed: onOpen, style: compact, child: Text(item.archived ? '打开对话' : '处理')),
      ],
    ];
    return AnimatedContainer(duration: _motion(context, 250), margin: const EdgeInsets.symmetric(vertical: 6),
      decoration: BoxDecoration(color: flash ? Color.alphaBlend(look.emberSoft, palette.surface) : palette.surface, borderRadius: BorderRadius.circular(SoftLook.blockRadius),
          border: Border(left: BorderSide(color: mark, width: 3))),
      child: Material(type: MaterialType.transparency, child: InkWell(onTap: onOpen, borderRadius: BorderRadius.circular(SoftLook.blockRadius),
        child: Padding(padding: const EdgeInsets.fromLTRB(13, 10, 12, 10), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          head,
          const SizedBox(height: 6),
          // Said once: the kind is in the head, so the words go without a lead-in.
          // Answered here: all that was asked, unclipped (under 领航's own line when it has one); else a few lines and 处理 for the rest.
          Text(answers ? (item.title.isNotEmpty ? said : _askedOf(item).trim()) : said, maxLines: answers ? null : 4, overflow: answers ? null : TextOverflow.ellipsis,
              style: TextStyle(color: resting ? palette.text2 : palette.text, fontSize: 15, height: 1.5)),
          if (answers && item.title.isNotEmpty && _askedOf(item).trim().isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2),
              child: Text(_askedOf(item).trim(), style: TextStyle(color: palette.text2, fontSize: 13.5, height: 1.5))),
          if (why.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(_clip(why, 140), maxLines: isProject ? 3 : 2, overflow: TextOverflow.ellipsis,
              style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45))),
          if (isProject && hasMoreProjects) Padding(padding: const EdgeInsets.only(top: 3), child: Text('共 ${orderedProjects.length} 个可选项目，点「选择项目」可搜索全部',
              style: TextStyle(color: palette.text3, fontSize: 12, height: 1.4))),
          if (item.impact.isNotEmpty) Text(item.impact, style: TextStyle(color: context.palette.text2, fontSize: 13)),
          if (item.lean.isNotEmpty && answers) Padding(padding: const EdgeInsets.only(top: 2), child: Text('建议：${_clip(item.lean, 80)}', maxLines: 2, overflow: TextOverflow.ellipsis,
              style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45))),
          if (files != null) Padding(padding: const EdgeInsets.only(top: 6), child: files),
          const SizedBox(height: 10),
          Wrap(spacing: 8, runSpacing: 8, children: buttons),
        ])),
      )));
  }
}

/// The buttons on a card in the thread: pills a little lower than a sheet's (on the App's own label font, so CJK falls back as elsewhere).
ButtonStyle _compactOf(BuildContext context) => ButtonStyle(minimumSize: const WidgetStatePropertyAll(Size(0, 36)), padding: const WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal: 16)),
    tapTargetSize: MaterialTapTargetSize.padded, visualDensity: VisualDensity.compact,
    textStyle: WidgetStatePropertyAll(Theme.of(context).textTheme.labelLarge?.copyWith(fontSize: 13.5, fontWeight: FontWeight.w600)));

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
    void open(String path) => openFile(
          context,
          name: path.split('/').last,
          load: () => client.sentFilePreview(item.turnId, path),
          read: () => client.sentFile(item.turnId, path),
          download: (onProgress, cancel) => client.downloadSentFile(item.turnId, path, onProgress: onProgress, cancel: cancel),
        );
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

/// A text in the 规矩 sheet with its box: [kept] the words the box began from and [base] their version (what a save is checked
/// against). It is an edit once the box holds other words.
class _TextEdit {
  _TextEdit(String text, this.base) : kept = text, controller = TextEditingController(text: text);
  final TextEditingController controller;
  String base, kept;
  bool saving = false;
  bool get changed => controller.text != kept;
  /// The box takes these words (the text as kept now, or as just saved): no edit any more.
  void reset(String text, String version) {
    kept = text;
    base = version;
    controller.text = text;
  }
}

/// The key of the box a new playbook is written in.
const _newPlaybook = 'playbook:';

/// The 规矩 sheet's tabs: one row, each with a count when there is something to count; the open one raised on the surface colour, as on the desktop (.lead-tabs).
class _RulesTabs extends StatelessWidget {
  const _RulesTabs({required this.tabs, required this.selected, required this.onSelected});
  final List<(String key, String label, int count)> tabs;
  final String selected;
  final ValueChanged<String> onSelected;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SoftTrack(children: [
      for (final (key, label, count) in tabs)
        Expanded(child: Semantics(key: ValueKey('rulesTab:$key'), selected: key == selected, button: true, child: SoftTab(
          selected: key == selected, onTap: () => onSelected(key),
          child: FittedBox(fit: BoxFit.scaleDown, child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4), child: Text.rich(TextSpan(children: [
            TextSpan(text: label, style: TextStyle(fontSize: 13.5, color: key == selected ? palette.text : palette.text2, fontWeight: key == selected ? FontWeight.w600 : FontWeight.w400)),
            if (count > 0) TextSpan(text: ' $count', style: TextStyle(fontSize: 11.5, color: palette.text3)),
          ])))),
        ))),
    ]);
  }
}

/// 记住？ by where its line would go: what the row asks, its yes, what it says once kept, and the note under it.
const _rememberWords = {
  'memory': (asks: '记住？', yes: '记住', kept: '记住了：', note: '记进「记忆」，只用来帮我判断，不当授权。'),
  'rules': (asks: '记成规矩？', yes: '记成规矩', kept: '记成规矩了：', note: '记进「规矩」后，这类事我以后直接照它办。'),
  // (A playbook an older version drafted and the user had not settled yet.)
  'playbook': (asks: '存成打法？', yes: '存下', kept: '存下了打法：', note: '只是做法，不当授权：批准、合并、推送还是照规矩来。'),
};
({String asks, String yes, String kept, String note}) _rememberOf(LeadItem item) => _rememberWords[item.target] ?? _rememberWords['memory']!;
/// What a 记住？ row would write, in a line: its words; a playbook's name (its first line).
String _rememberLine(LeadItem item) => item.target == 'playbook' ? item.text.split('\n').first.replaceFirst(RegExp(r'^#\s*'), '') : item.text;

/// 记住？: a line 领航 offers to add to 记忆 or 规矩 (or a playbook to keep): the line as it would be written, where it came from and
/// holds, and its yes / 不用. Nothing is written until the yes; what it says can be changed afterwards, in the text itself.
class _RememberRow extends StatelessWidget {
  const _RememberRow({required this.item, required this.busy, required this.scope, required this.onSave, required this.onSkip});
  final LeadItem item;
  final bool busy;
  /// The project it holds for, in words (所有项目 for every one).
  final String scope;
  final VoidCallback onSave, onSkip;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, words = _rememberOf(item);
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 4), padding: const EdgeInsets.fromLTRB(12, 10, 12, 8),
      decoration: BoxDecoration(color: Color.alphaBlend(context.soft.accentSoft, palette.surface), borderRadius: BorderRadius.circular(SoftLook.blockRadius)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text.rich(TextSpan(children: [
          TextSpan(text: words.asks, style: TextStyle(color: palette.accent, fontWeight: FontWeight.w700, fontSize: 13)),
          if (item.fromText.isNotEmpty) TextSpan(text: '  来自「${item.fromText}」', style: TextStyle(color: palette.text3, fontSize: 12)),
        ]), maxLines: 1, overflow: TextOverflow.ellipsis),
        const SizedBox(height: 4),
        Text(item.text, key: ValueKey('rememberWords:${item.id}'), maxLines: item.target == 'playbook' ? 12 : null, overflow: item.target == 'playbook' ? TextOverflow.ellipsis : null,
            style: TextStyle(color: palette.text, fontSize: item.target == 'playbook' ? 13 : 14.5, fontWeight: item.target == 'playbook' ? FontWeight.w400 : FontWeight.w600, height: 1.45)),
        if (item.why.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(item.why, style: TextStyle(color: palette.text3, fontSize: 13, height: 1.45))),
        const SizedBox(height: 6),
        Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
          FilledButton(key: ValueKey('rememberSave:${item.id}'), onPressed: busy ? null : onSave, style: FilledButton.styleFrom(visualDensity: VisualDensity.compact), child: Text(words.yes)),
          OutlinedButton(key: ValueKey('rememberSkip:${item.id}'), onPressed: busy ? null : onSkip, style: OutlinedButton.styleFrom(visualDensity: VisualDensity.compact), child: const Text('不用')),
          if (item.target == 'memory') Text(scope, style: TextStyle(color: palette.text3, fontSize: 12)),
        ]),
        Text(words.note, style: TextStyle(color: palette.text3, fontSize: 11.5)),
      ]),
    );
  }
}

/// A 记住？ settled: one quiet line, 记住了：… / 记成规矩了：… / 存下了打法：…, or 没记：….
class _RememberedLine extends StatelessWidget {
  const _RememberedLine({super.key, required this.item});
  final LeadItem item;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final saved = item.done == 'saved';
    return Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text.rich(TextSpan(children: [
      TextSpan(text: saved ? _rememberOf(item).kept : '没记：', style: TextStyle(color: saved ? palette.accent : palette.text3, fontWeight: FontWeight.w600)),
      TextSpan(text: _rememberLine(item)),
    ]), maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13, height: 1.45)));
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
        style: TextButton.styleFrom(visualDensity: VisualDensity.compact, minimumSize: const Size(0, 36), padding: const EdgeInsets.symmetric(horizontal: 10), tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            foregroundColor: colour ?? palette.text2),
        child: Text(label, style: const TextStyle(fontSize: 13)));
    return Container(
      margin: const EdgeInsets.only(top: 8), padding: const EdgeInsets.fromLTRB(14, 10, 8, 12),
      decoration: BoxDecoration(color: context.soft.block, borderRadius: BorderRadius.circular(SoftLook.blockRadius)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text.rich(TextSpan(children: [
            TextSpan(text: item.name, style: TextStyle(color: item.enabled ? palette.text : palette.text3, fontSize: 14.5, fontWeight: FontWeight.w600)),
            if (!item.enabled) TextSpan(text: '  已停用', style: TextStyle(color: palette.amber, fontSize: 12, fontWeight: FontWeight.w600)),
          ]), key: ValueKey('toolName:${item.id}'))),
          if (item.enabled) ...[
            small('停用', onDisable, key: ValueKey('toolDisable:${item.id}')),
            const SizedBox(width: 8),
          ],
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
            Theme(data: softOnBlock(Theme.of(context)), child: Wrap(spacing: 6, runSpacing: 4, children: [
              for (final key in order)
                ChoiceChip(key: ValueKey('toolTier:${item.id}:${tool.name}:$key'), visualDensity: VisualDensity.compact, selected: tool.tier == key,
                    label: Text(tiers[key] ?? key, style: const TextStyle(fontSize: 12.5)),
                    onSelected: (_) {
                      if (tool.tier != key) onTier(tool.name, key);
                    }),
            ])),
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
    final look = context.soft;
    return AnimatedContainer(duration: _motion(context, 250),
        decoration: BoxDecoration(color: widget.flash ? look.emberSoft : Colors.transparent, borderRadius: BorderRadius.circular(SoftLook.rowRadius)),
        child: _LeadMark(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          widget.flow,
          Container(
            margin: const EdgeInsets.only(top: 4), padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
            decoration: BoxDecoration(color: palette.surface, borderRadius: BorderRadius.circular(SoftLook.cardRadius), boxShadow: look.lift),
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
                  width: double.infinity, padding: const EdgeInsets.fromLTRB(10, 8, 10, 8),
                  decoration: BoxDecoration(color: look.block, borderRadius: BorderRadius.circular(12)),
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


/// Lays its child out at its full height and, unless [open], shows only [limit] of it when that full height is well over [limit]
/// (a fold that hides a line or two saves nothing). [onTall] hears whether it is, after the frame, whenever that changes.
class _HeightFold extends SingleChildRenderObjectWidget {
  const _HeightFold({required this.limit, required this.open, required this.onTall, super.child});
  final double limit;
  final bool open;
  final ValueChanged<bool> onTall;
  @override
  _RenderHeightFold createRenderObject(BuildContext context) => _RenderHeightFold(limit, open, onTall);
  @override
  void updateRenderObject(BuildContext context, _RenderHeightFold box) => box..limit = limit..open = open..onTall = onTall;
}

class _RenderHeightFold extends RenderProxyBox {
  _RenderHeightFold(this._limit, this._open, this.onTall);
  double _limit;
  bool _open;
  ValueChanged<bool> onTall;
  bool? _tall;
  set limit(double value) { if (value != _limit) { _limit = value; markNeedsLayout(); } }
  set open(bool value) { if (value != _open) { _open = value; markNeedsLayout(); } }
  bool get _clipped => (_tall ?? false) && !_open;

  @override
  void performLayout() {
    final child = this.child;
    if (child == null) { size = constraints.smallest; return; }
    child.layout(constraints.copyWith(minHeight: 0, maxHeight: double.infinity), parentUsesSize: true);
    final tall = child.size.height > _limit * 1.4;
    if (tall != _tall) {
      _tall = tall;
      final tell = onTall;
      SchedulerBinding.instance.addPostFrameCallback((_) => tell(tall));
    }
    size = constraints.constrain(Size(child.size.width, _clipped ? _limit : child.size.height));
  }

  @override
  void paint(PaintingContext context, Offset offset) {
    if (!_clipped) return super.paint(context, offset);
    layer = context.pushClipRect(needsCompositing, offset, Offset.zero & size, super.paint, oldLayer: layer as ClipRectLayer?);
  }

  @override
  Rect? describeApproximatePaintClip(RenderObject child) => _clipped ? Offset.zero & size : null;
}
