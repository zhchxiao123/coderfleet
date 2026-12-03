// 任务: the list (groups by status, a one-line project filter, a field that creates a task)
// and one task's page (主题, 状态, 项目, 目标, 验收标准 with boxes to tick, 派发, 进展, 记录).
// Every edit goes through a bottom sheet that owns what is typed, so a refresh
// of the board never takes it away. The rules live in ../taskboard.dart.
import 'dart:async';

import 'package:flutter/foundation.dart' show listEquals;
// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart' hide Thumb;

import '../backend.dart';
import '../taskboard.dart';
import 'theme.dart';
import '../models.dart' show isImageUpload, uploadName;
import 'attachments.dart';
import 'file_view.dart' show openUpload;
import 'turn_view.dart' show Answer, FileChip, Thumb, UploadCache, shortTime;

/// The board as last read, shared by the list and the task pages.
class TaskBoardFeed extends ChangeNotifier {
  TaskBoardFeed(this.client);
  final BackendClient client;
  TaskBoard? board;
  String? error;
  bool _disposed = false;
  /// Bumped by every change applied here: a read started before it is stale.
  int _version = 0;

  Future<void> refresh() async {
    final started = _version;
    try {
      final next = await client.taskBoard();
      if (started != _version) return;
      board = next;
      error = null;
    } on BackendError catch (failure) {
      error = failure.message;
    }
    _notify();
  }

  /// Runs a change; the task it answers with takes its old one's place. Returns the backend's reason when it failed.
  Future<String?> change(Future<Task> Function() call) async {
    try {
      final task = await call();
      _version += 1;
      board = board?.put(task);
      _notify();
      return null;
    } on BackendError catch (failure) {
      return failure.message;
    }
  }

  void removed(String id) {
    _version += 1;
    board = board?.without(id);
    _notify();
  }

  void _notify() { if (!_disposed) notifyListeners(); }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

void _snack(BuildContext context, String text, {SnackBarAction? action}) {
  final messenger = ScaffoldMessenger.maybeOf(context);
  messenger?..hideCurrentSnackBar()..showSnackBar(SnackBar(content: Text(text), action: action));
}

TextStyle _small(BuildContext context) => TextStyle(color: context.palette.text3, fontSize: 12.5);

/// A status as a coloured pill.
class StatusPill extends StatelessWidget {
  const StatusPill(this.status, {super.key});
  final TaskStatus status;
  @override
  Widget build(BuildContext context) {
    final color = statusColor(context, status);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 2),
      decoration: BoxDecoration(color: color.withValues(alpha: 0.13), borderRadius: BorderRadius.circular(20)),
      child: Text(status.label, style: TextStyle(color: color, fontSize: 13, fontWeight: FontWeight.w600)),
    );
  }
}

Color statusColor(BuildContext context, TaskStatus status) {
  final palette = context.palette;
  return switch (status) {
    TaskStatus.doing => palette.accent,
    TaskStatus.done => palette.green,
    TaskStatus.todo => palette.text2,
  };
}

/// The list of tasks.
class TasksScreen extends StatefulWidget {
  const TasksScreen({super.key, required this.client, this.every = const Duration(seconds: 15), this.openConversation, this.attachmentSource = pickAttachments});
  /// Where files for a task's 目标 / 验收标准 are picked from (tests replace it).
  final AttachmentSource attachmentSource;
  final BackendClient client;
  /// Opens a conversation by its ID (from a dispatch's 打开对话); none: the button is not shown.
  final void Function(String id)? openConversation;
  /// How often the board is read again while the list (or a task opened from it) is on screen.
  final Duration every;
  @override
  State<TasksScreen> createState() => _TasksScreenState();
}

class _TasksScreenState extends State<TasksScreen> {
  late final feed = TaskBoardFeed(widget.client);
  final title = TextEditingController();
  /// Folded groups the user opened, by label (定时跑的 has no status).
  final unfolded = <String>{};
  /// In memory only: the list opens on 全部任务 every time.
  TaskFilter filter = TaskFilter.all;
  /// 已移到…: a task opened from here went to a project the filter hides.
  String? _hint;
  Timer? _timer;
  bool _creating = false;

  @override
  void initState() {
    super.initState();
    feed.refresh();
    _timer = Timer.periodic(widget.every, (_) => feed.refresh());
  }

  @override
  void dispose() {
    _timer?.cancel();
    feed.dispose();
    title.dispose();
    super.dispose();
  }

  Future<void> _create(String value) async {
    final text = value.trim();
    if (text.isEmpty || _creating) return;
    _creating = true;
    String? id;
    final failure = await feed.change(() async {
      final task = await widget.client.createTask(text, project: filter.project ?? '');
      id = task.id;
      return task;
    });
    _creating = false;
    if (!mounted) return;
    if (failure != null) return _snack(context, failure);
    title.clear();
    FocusScope.of(context).unfocus();
    _open(id!);
  }

  Future<void> _open(String id) async {
    setState(() => _hint = null);
    var moved = false;
    await Navigator.of(context).push(MaterialPageRoute(builder: (_) => TaskScreen(feed: feed, id: id, onMoved: () => moved = true, openConversation: widget.openConversation, attachmentSource: widget.attachmentSource)));
    final task = feed.board?.task(id);
    if (!mounted || !moved || task == null || filter.matches(task)) return;
    setState(() => _hint = '已移到 ${projectName(task.project)}，当前筛选里看不到它');
  }

  void _filter(TaskFilter value) => setState(() {
        filter = value;
        _hint = null;
      });

  Future<void> _pickFilter() async {
    final picked = await showModalBottomSheet<TaskFilter>(context: context, isScrollControlled: true, useSafeArea: true,
        builder: (_) => ProjectSheet(feed: feed, current: filter));
    if (picked != null && mounted) _filter(picked);
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return ListenableBuilder(listenable: feed, builder: (context, _) {
      final board = feed.board;
      return Scaffold(
        appBar: AppBar(
          title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('任务'),
            if (board != null) Text('${board.count(TaskStatus.doing)} 件进行中', style: _small(context)),
          ]),
        ),
        body: Column(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 2, 12, 8),
            child: TextField(
              controller: title, textInputAction: TextInputAction.done, onSubmitted: _create,
              decoration: InputDecoration(
                hintText: '新任务：写个主题，回车建好', prefixIcon: Icon(Icons.add, color: palette.text3),
                contentPadding: const EdgeInsets.symmetric(vertical: 13),
                border: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
                enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(14), borderSide: BorderSide.none),
              ),
            ),
          ),
          if (board != null)
            Padding(padding: const EdgeInsets.fromLTRB(12, 0, 12, 2), child: Row(children: [
              Flexible(child: _FilterPill(filter: filter, onTap: _pickFilter, onClear: () => _filter(TaskFilter.all))),
            ])),
          Expanded(child: board == null
              ? Center(child: feed.error == null
                  ? const CircularProgressIndicator.adaptive()
                  : Text(feed.error!, textAlign: TextAlign.center, style: TextStyle(color: palette.text2)))
              : RefreshIndicator.adaptive(onRefresh: feed.refresh, child: ListView(
                  key: const PageStorageKey('tasks'),
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.only(bottom: 24),
                  children: [
                    if (feed.error != null)
                      Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 0), child: Text('连接中断，正在重连…', style: TextStyle(color: palette.amber, fontSize: 13))),
                    if (_hint != null)
                      Padding(padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
                          child: Text(_hint!, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13))),
                    ..._groups(board),
                  ],
                ))),
        ]),
      );
    });
  }

  /// 进行中, 待开始, then folded: 定时跑的 and 结束. A group with nothing in it is left out.
  List<Widget> _groups(TaskBoard board) {
    final groups = board.groups(filter: filter);
    if (groups.every((group) => group.tasks.isEmpty)) {
      final empty = switch (filter.project) { null => '还没有任务。在上面写个主题，回车就建好了。', '' => '每个任务都有项目', _ => '这个项目还没有任务' };
      return [Padding(padding: const EdgeInsets.fromLTRB(16, 24, 16, 0), child: Text(empty, textAlign: TextAlign.center, style: TextStyle(color: context.palette.text3, fontSize: 14)))];
    }
    return [for (final group in groups) ..._group(group)];
  }

  List<Widget> _group(TaskGroup group) {
    final palette = context.palette, status = group.status, tasks = group.tasks;
    final heading = TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: palette.text3);
    if (tasks.isEmpty) return const [];
    if (group.folded) {
      final open = unfolded.contains(group.label);
      return [
        InkWell(
          onTap: () => setState(() => open ? unfolded.remove(group.label) : unfolded.add(group.label)),
          child: Padding(padding: const EdgeInsets.fromLTRB(14, 16, 16, 6), child: Row(children: [
            Icon(open ? Icons.expand_more : Icons.chevron_right, size: 18, color: palette.text3),
            const SizedBox(width: 2),
            Text('${group.label} ${tasks.length}', style: heading),
          ])),
        ),
        // 定时跑的 holds every status: each card says its own.
        if (open) for (final task in tasks) _TaskCard(task: task, showStatus: status == null, onTap: () => _open(task.id)),
      ];
    }
    return [
      Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 6), child: Text('${group.label} ${tasks.length}', style: heading)),
      for (final task in tasks) _TaskCard(task: task, onTap: () => _open(task.id)),
    ];
  }
}

/// The list's filter in one line: 全部任务 ▾, 无项目 ▾ or 项目：name, with ✕ to go back to 全部任务.
class _FilterPill extends StatelessWidget {
  const _FilterPill({required this.filter, required this.onTap, required this.onClear});
  final TaskFilter filter;
  final VoidCallback onTap, onClear;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, all = filter == TaskFilter.all;
    return Material(
      color: all ? palette.surface : palette.accent.withValues(alpha: 0.1),
      shape: StadiumBorder(side: BorderSide(color: all ? palette.line : palette.accent.withValues(alpha: 0.35))),
      child: InkWell(
        key: const ValueKey('task-filter'),
        customBorder: const StadiumBorder(), onTap: onTap,
        child: Padding(
          padding: EdgeInsets.fromLTRB(12, 0, all ? 6 : 2, 0),
          child: SizedBox(height: 32, child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(Icons.filter_list, size: 16, color: all ? palette.text3 : palette.accent),
            const SizedBox(width: 6),
            Flexible(child: Text(filter.label, maxLines: 1, overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 13.5, color: all ? palette.text2 : palette.accent, fontWeight: all ? FontWeight.w400 : FontWeight.w600))),
            if (filter.project == null || filter.project!.isEmpty) Icon(Icons.arrow_drop_down, size: 18, color: all ? palette.text3 : palette.accent),
            if (!all)
              IconButton(
                tooltip: '清除筛选', onPressed: onClear, icon: Icon(Icons.close, size: 15, color: palette.accent),
                visualDensity: VisualDensity.compact, padding: EdgeInsets.zero, constraints: const BoxConstraints.tightFor(width: 30, height: 30),
              ),
          ])),
        ),
      ),
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({super.key, required this.label, required this.on, required this.onTap, this.more = false});
  final String label;
  /// Opens a menu: a small arrow after the label.
  final bool on, more;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Material(
      color: on ? palette.ink : palette.surface,
      shape: StadiumBorder(side: BorderSide(color: on ? palette.ink : palette.line)),
      child: InkWell(customBorder: const StadiumBorder(), onTap: onTap, child: Padding(
        padding: EdgeInsets.fromLTRB(14, 6, more ? 8 : 14, 6),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Flexible(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, color: on ? palette.inkText : palette.text2))),
          if (more) Icon(Icons.arrow_drop_down, size: 18, color: palette.text3),
        ]),
      )),
    );
  }
}

/// Picks one task from the board's (or [none]): the parent of a task, or one of the tasks it waits for.
class TaskPickSheet extends StatelessWidget {
  const TaskPickSheet({super.key, required this.title, required this.none, required this.tasks, required this.selected});
  final String title, none;
  final List<({String id, String title})> tasks;
  final Set<String> selected;
  @override
  Widget build(BuildContext context) {
    return SafeArea(child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Padding(padding: const EdgeInsets.fromLTRB(16, 14, 16, 8), child: Text(title, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: context.palette.text))),
      Flexible(child: ListView(shrinkWrap: true, padding: EdgeInsets.zero, children: [
        _PickRow(key: const ValueKey('pick:'), label: none, on: selected.isEmpty, onTap: () => Navigator.pop(context, '')),
        for (final task in tasks)
          _PickRow(key: ValueKey('pick:${task.id}'), label: task.title, on: selected.contains(task.id), onTap: () => Navigator.pop(context, task.id)),
      ])),
    ]));
  }
}

/// 轮到谁, on a card: the user's move stands out.
class _TurnTag extends StatelessWidget {
  const _TurnTag(this.label, this.who);
  final String label, who;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final colour = who == 'you' ? palette.amber : who == 'check' ? palette.accent : palette.text2;
    return Container(
      key: const ValueKey('turn'),
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(color: colour.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(6)),
      child: Text(label, style: TextStyle(color: colour, fontSize: 12.5, fontWeight: who == 'you' ? FontWeight.w600 : FontWeight.w400)),
    );
  }
}

/// 派给 X, on a card.
class _DispatchTag extends StatelessWidget {
  const _DispatchTag(this.name);
  final String name;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(color: palette.accent.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(6)),
      child: Text('派给 $name', style: TextStyle(color: palette.accent, fontSize: 12.5)),
    );
  }
}

class _TaskCard extends StatelessWidget {
  const _TaskCard({required this.task, required this.onTap, this.showStatus = false});
  final Task task;
  final VoidCallback onTap;
  /// Its status after the title (in 定时跑的, which mixes them).
  final bool showStatus;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, closed = task.status.closed;
    final report = task.lastReport, running = task.running;
    return Padding(
      key: ValueKey(task.id),
      padding: const EdgeInsets.fromLTRB(12, 0, 12, 8),
      child: Material(
        color: closed ? Colors.transparent : palette.surface,
        borderRadius: BorderRadius.circular(14),
        child: InkWell(
          borderRadius: BorderRadius.circular(14), onTap: onTap,
          child: Padding(
            padding: EdgeInsets.symmetric(horizontal: 14, vertical: closed ? 8 : 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Row(children: [
                Expanded(child: Text(task.title, maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, fontWeight: closed ? FontWeight.w500 : FontWeight.w600, color: closed ? palette.text3 : palette.text))),
                Padding(padding: const EdgeInsets.only(left: 8), child: Text(createdLabel(task.createdAt), maxLines: 1, softWrap: false,
                    style: _small(context).copyWith(fontSize: 12, fontFeatures: const [FontFeature.tabularFigures()]))),
                if (task.all > 0) Padding(padding: const EdgeInsets.only(left: 8), child: Text('${task.done}/${task.all}', style: _small(context))),
                if (showStatus) Padding(padding: const EdgeInsets.only(left: 8), child: Text(task.status.label,
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: statusColor(context, task.status)))),
              ]),
              if (!closed)
                Padding(padding: const EdgeInsets.only(top: 5), child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  Expanded(child: Text(report == null ? '还没有进展' : firstLine(report.text), maxLines: 2, overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, height: 1.45, color: report == null ? palette.text3 : palette.text2))),
                  if (task.blocked) Padding(padding: const EdgeInsets.only(left: 8), child: Text('被挡着', style: TextStyle(color: palette.text3, fontSize: 12.5))),
                  if (task.turn.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 8), child: _TurnTag(task.turn, task.turnWho)),
                  if (running != null) Padding(padding: const EdgeInsets.only(left: 8), child: _DispatchTag(running.name)),
                ])),
            ]),
          ),
        ),
      ),
    );
  }
}

/// One task opened from outside the list (a conversation's 打开任务): it reads the board itself, as [TasksScreen] does.
class TaskPage extends StatefulWidget {
  const TaskPage({super.key, required this.client, required this.id, this.every = const Duration(seconds: 15)});
  final BackendClient client;
  final String id;
  final Duration every;
  @override
  State<TaskPage> createState() => _TaskPageState();
}

class _TaskPageState extends State<TaskPage> {
  late final feed = TaskBoardFeed(widget.client);
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    feed.refresh();
    _timer = Timer.periodic(widget.every, (_) => feed.refresh());
  }

  @override
  void dispose() {
    _timer?.cancel();
    feed.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TaskScreen(feed: feed, id: widget.id);
}

/// One task.
class TaskScreen extends StatefulWidget {
  const TaskScreen({super.key, required this.feed, required this.id, this.onMoved, this.openConversation, this.attachmentSource = pickAttachments});
  /// Where files for 目标 / 验收标准 are picked from.
  final AttachmentSource attachmentSource;
  final TaskBoardFeed feed;
  final String id;
  /// The task was put in another project here.
  final VoidCallback? onMoved;
  /// Opens a conversation by its ID (a dispatch's 打开对话).
  final void Function(String id)? openConversation;
  @override
  State<TaskScreen> createState() => _TaskScreenState();
}

class _TaskScreenState extends State<TaskScreen> {
  TaskBoardFeed get feed => widget.feed;
  BackendClient get client => feed.client;
  /// What was in the dispatch sheet when sending it failed, for 再改改.
  ({DispatchTarget? target, String brief, String playbook})? _draft;
  /// What each branch dispatch changed, read when its job was in [_changes]'s `state`; kept across refreshes.
  final _changes = <String, ({String state, BranchChanges? changes})>{};
  /// Dispatches whose file list is unfolded.
  final _filesShown = <String>{};
  /// Dispatches with a 收下 or 丢弃 on its way.
  final _settling = <String>{};
  /// Pictures of 目标 / 验收标准, read once each from the task board's uploads.
  late final _images = UploadCache(client, null);

  Future<void> _run(Future<Task> Function() call) async {
    final failure = await feed.change(call);
    if (failure != null && mounted) _snack(context, failure);
  }

  Future<T?> _sheet<T>(WidgetBuilder builder) => showModalBottomSheet<T>(context: context, isScrollControlled: true, useSafeArea: true, builder: builder);

  Future<void> _editText(Task task, String field) async {
    final (label, value, hint, note) = switch (field) {
      'title' => ('主题', task.title, '一行', ''),
      'goal' => ('目标', task.goal, '随便写，支持 Markdown', 'Markdown，格式随意'),
      _ => ('验收标准', task.standard, '写 - [ ] 就是一条能勾的标准', '写成「- [ ] 某件事」就能勾；别的随便写'),
    };
    if (field != 'title') return _editPart(task, field, label: label, value: value, hint: hint, note: note);
    final saved = await _sheet<String>((_) => TextSheet(title: label, initial: value, hint: hint, note: note, multiline: false));
    if (saved == null || saved == value || !mounted) return;
    if (saved.trim().isEmpty) return _snack(context, '主题不能空着');
    await _run(() => client.updateTask(task.id, field, saved));
  }

  /// 目标 or 验收标准 with its files, saved from inside the sheet: the files first (the backend refuses one that did not
  /// upload), then the text. A failure keeps the sheet open with the reason, so nothing reads as saved that was not.
  Future<void> _editPart(Task task, String field, {required String label, required String value, required String hint, required String note}) async {
    final filesField = field == 'goal' ? 'goalFiles' : 'standardFiles';
    final before = field == 'goal' ? task.goalFiles : task.standardFiles;
    final attachments = Attachments(upload: client.uploadTaskFile, cache: _images, saved: before);
    await _sheet<String>((_) => TextSheet(title: label, initial: value, hint: hint, note: note, attachments: attachments, attachmentSource: widget.attachmentSource,
        save: (text) async {
          final paths = attachments.paths;
          if (!listEquals(paths, before)) {
            final failure = await feed.change(() => client.setTaskFiles(task.id, filesField, paths));
            if (failure != null) return '附件没保存：$failure';
          }
          if (text != value) return feed.change(() => client.updateTask(task.id, field, text));
          return null;
        }));
  }

  Future<void> _status(Task task) async {
    final picked = await _sheet<Object>((sheet) => _Options(title: '状态', children: [
          for (final status in TaskStatus.values)
            _Option(on: task.status == status, onTap: () => Navigator.pop(sheet, status), child: Align(alignment: Alignment.centerLeft, child: StatusPill(status))),
          // Only a task that ended can be deleted.
          if (task.status.closed)
            _Option(on: false, onTap: () => Navigator.pop(sheet, 'delete'), child: Row(children: [
              Icon(Icons.delete_outline, size: 18, color: sheet.palette.red),
              const SizedBox(width: 8),
              Text('删除任务…', style: TextStyle(color: sheet.palette.red, fontSize: 15)),
            ])),
        ]));
    if (!mounted) return;
    if (picked is TaskStatus && picked != task.status) return _run(() => client.updateTask(task.id, 'status', picked.name));
    if (picked == 'delete') await _delete(task);
  }

  Future<void> _delete(Task task) async {
    final sure = await showDialog<bool>(context: context, builder: (dialog) => AlertDialog(
          title: Text('删除「${task.title}」？'),
          content: const Text('删除后找不回来，记录也一起删掉。'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
            TextButton(onPressed: () => Navigator.pop(dialog, true), child: Text('删除', style: TextStyle(color: dialog.palette.red))),
          ],
        ));
    if (sure != true) return;
    try {
      await client.deleteTask(task.id);
    } on BackendError catch (failure) {
      if (mounted) _snack(context, failure.message);
      return;
    }
    feed.removed(task.id);
    if (!mounted) return;
    Navigator.of(context).pop();
    _snack(context, '删掉了');
  }

  /// 放到哪个项目: never changes the list's filter.
  Future<void> _project(Task task) async {
    final picked = await _sheet<TaskFilter>((_) => ProjectSheet(feed: feed, current: TaskFilter.project(task.project), move: true));
    final project = picked?.project;
    if (project == null || project == task.project || !mounted) return;
    final failure = await feed.change(() => client.updateTask(task.id, 'project', project));
    if (failure != null) {
      if (mounted) _snack(context, failure);
      return;
    }
    widget.onMoved?.call();
    // The filter's counts are the backend's: read them again.
    unawaited(feed.refresh());
  }

  Future<void> _dropIntegration(Task task) async {
    final sure = await showDialog<bool>(context: context, builder: (dialog) => AlertDialog(
          title: const Text('丢掉这份规格的全部改动？'),
          content: Text('集成分支 ${task.integration} 会删掉，合进去的每张票的改动都找不回来。'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
            TextButton(onPressed: () => Navigator.pop(dialog, true), child: Text('丢弃', style: TextStyle(color: dialog.palette.red))),
          ],
        ));
    if (sure == true && mounted) await _run(() => client.discardIntegration(task.id));
  }

  /// Picks the task's parent (one, or none), or toggles one of the tasks it waits for.
  Future<void> _links(Task task, {required bool parent}) async {
    final waits = [for (final item in task.blockers) item.id];
    final others = [for (final item in feed.board?.tasks ?? const <Task>[]) if (item.id != task.id) (id: item.id, title: item.title)];
    final picked = await _sheet<String>((_) => TaskPickSheet(
          title: parent ? '它是哪个任务的一部分' : '要等哪些任务结束（点一下加上，再点去掉）',
          none: parent ? '不属于别的任务' : '不用等别的任务',
          tasks: others, selected: parent ? {if (task.parent.isNotEmpty) task.parent} : waits.toSet(),
        ));
    if (picked == null || !mounted) return;
    final failure = await feed.change(() => parent
        ? client.setTaskLinks(task.id, parent: picked)
        : client.setTaskLinks(task.id, blockedBy: picked.isEmpty ? [] : waits.contains(picked) ? (waits..remove(picked)) : [...waits, picked]));
    if (failure != null && mounted) _snack(context, failure);
  }

  Future<void> _dispatch(Task task) async {
    final targets = feed.board?.targets.forTask(task.project) ?? const [];
    final draft = _draft;
    _draft = null;
    final sent = await _sheet<({DispatchTarget target, String brief, String playbook})>((_) => DispatchSheet(
          targets: targets,
          playbooks: feed.board?.playbooks ?? const [],
          target: draft?.target,
          playbook: draft?.playbook,
          brief: draft?.brief ?? '**${task.title}**${task.goal.trim().isEmpty ? '' : '\n\n${task.goal}'}',
        ));
    if (sent == null || !mounted) return;
    // Still waiting for other tasks: it goes out only when the user says so here.
    if (task.blocked) {
      final sure = await showDialog<bool>(context: context, builder: (dialog) => AlertDialog(
            title: const Text('它还被挡着'),
            content: Text('${task.waits.replaceFirst('被挡着：', '')}结束。现在就派？'),
            actions: [
              TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
              TextButton(onPressed: () => Navigator.pop(dialog, true), child: const Text('仍然派')),
            ],
          ));
      if (sure != true || !mounted) return;
    }
    final failure = await feed.change(() => client.dispatchTask(task.id, sent.target, sent.brief, playbook: sent.target.branchable ? sent.playbook : '', force: task.blocked));
    if (!mounted) return;
    if (failure == null) {
      final label = targets.where((item) => item.target == sent.target).firstOrNull?.label ?? '';
      return _snack(context, '派给 $label，负责人还是你');
    }
    _draft = sent;
    _snack(context, failure, action: SnackBarAction(label: '再改改', onPressed: () {
      final now = feed.board?.task(widget.id);
      if (now != null && mounted) _dispatch(now);
    }));
  }

  /// Reads what an open branch dispatch changed: once per state its job reaches.
  void _readChanges(Task task) {
    for (final dispatch in task.dispatches) {
      final job = dispatch.job;
      if (job == null || !job.open || _changes[dispatch.id]?.state == job.state) continue;
      _changes[dispatch.id] = (state: job.state, changes: _changes[dispatch.id]?.changes);
      client.dispatchChanges(task.id, dispatch.id).then((changes) {
        if (mounted && _changes[dispatch.id]?.state == job.state) setState(() => _changes[dispatch.id] = (state: job.state, changes: changes));
      }, onError: (Object _) {
        // Read again with the next refresh.
        if (mounted && _changes[dispatch.id]?.state == job.state) _changes[dispatch.id] = (state: '', changes: _changes[dispatch.id]?.changes);
      });
    }
  }

  /// 收下 (merge the branch back) or 丢弃 (after asking: the branch is deleted).
  Future<void> _settle(Task task, TaskDispatch dispatch, {required bool accept}) async {
    if (!accept) {
      final sure = await showDialog<bool>(context: context, builder: (dialog) => AlertDialog(
            content: const Text('丢掉这次改动？分支会删掉，找不回来。'),
            actions: [
              TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
              TextButton(onPressed: () => Navigator.pop(dialog, true), child: Text('丢弃', style: TextStyle(color: dialog.palette.red))),
            ],
          ));
      if (sure != true || !mounted) return;
    }
    setState(() => _settling.add(dispatch.id));
    await _run(() => accept ? client.acceptDispatch(task.id, dispatch.id) : client.discardDispatch(task.id, dispatch.id));
    if (mounted) setState(() => _settling.remove(dispatch.id));
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return ListenableBuilder(listenable: feed, builder: (context, _) {
      final task = feed.board?.task(widget.id);
      if (task != null) _readChanges(task);
      return Scaffold(
        appBar: AppBar(title: const Text('任务')),
        body: task == null
            ? Center(child: Text(feed.board != null ? '这个任务已经不在了' : feed.error ?? '', style: TextStyle(color: palette.text3)))
            : RefreshIndicator.adaptive(onRefresh: feed.refresh, child: ListView(
                key: const PageStorageKey('task'),
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.only(bottom: 32),
                children: _body(task),
              )),
      );
    });
  }

  List<Widget> _body(Task task) {
    final palette = context.palette, small = _small(context);
    final soft = TextStyle(fontSize: 14, height: 1.6, color: palette.text);
    return [
      Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 10), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('主题', style: small),
        InkWell(
          onTap: () => _editText(task, 'title'),
          child: Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: Text(task.title,
              style: TextStyle(fontSize: 22, height: 1.3, fontWeight: FontWeight.w700, color: palette.text))),
        ),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: [
          InkWell(onTap: () => _status(task), borderRadius: BorderRadius.circular(20), child: Row(mainAxisSize: MainAxisSize.min, children: [
            StatusPill(task.status), Icon(Icons.arrow_drop_down, size: 18, color: palette.text3),
          ])),
          ConstrainedBox(constraints: const BoxConstraints(maxWidth: 240),
              child: _Chip(label: projectName(task.project), on: false, more: true, onTap: () => _project(task))),
          ConstrainedBox(constraints: const BoxConstraints(maxWidth: 260),
              child: _Chip(key: const ValueKey('parent'), label: task.parentTitle.isEmpty ? '不属于别的任务' : '属于：${task.parentTitle}', on: false, more: true, onTap: () => _links(task, parent: true))),
          ConstrainedBox(constraints: const BoxConstraints(maxWidth: 300),
              child: _Chip(key: const ValueKey('waits'), label: task.waits, on: false, more: true, onTap: () => _links(task, parent: false))),
          if (task.fromLead) Text('在领航里建的', style: small.copyWith(color: palette.accent)),
          if (task.fromSchedule) Text('定时跑的', style: small.copyWith(color: palette.accent)),
          if (task.all > 0) Row(mainAxisSize: MainAxisSize.min, children: [
            SizedBox(width: 80, child: ClipRRect(borderRadius: BorderRadius.circular(3), child: LinearProgressIndicator(
                value: task.done / task.all, minHeight: 5, color: palette.green, backgroundColor: palette.fill))),
            const SizedBox(width: 8),
            Text('${task.done}/${task.all}', style: small),
          ]),
        ]),
        const SizedBox(height: 6),
        // As on the desktop: when it was created and last changed.
        Text('建于 ${shortTime(task.createdAt)} · 更新于 ${shortTime(task.updatedAt)}', style: small),
      ])),
      if (task.children.isNotEmpty) ...[
        _Heading('它下面的任务 ${task.children.where((item) => item.status == TaskStatus.done).length}/${task.children.length} 结束'),
        _Box(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          for (final child in task.children)
            InkWell(
              key: ValueKey('child:${child.id}'),
              onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => TaskPage(client: client, id: child.id))),
              child: Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Row(children: [
                Expanded(child: Text(child.title, maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 15, color: child.status == TaskStatus.done ? palette.text3 : palette.text))),
                if (child.blocked) Padding(padding: const EdgeInsets.only(left: 8), child: Text('被挡着', style: small)),
                if (child.all > 0) Padding(padding: const EdgeInsets.only(left: 8), child: Text('${child.done}/${child.all}', style: small)),
                Padding(padding: const EdgeInsets.only(left: 8), child: StatusPill(child.status)),
              ])),
            ),
          // 自动往下做: the backend picks the next free ticket, 领航 arranges it, a checked one is merged into the integration branch.
          // (Its own Material: the card around it is a coloured box, which would hide the tile's ink.)
          Material(type: MaterialType.transparency, child: SwitchListTile.adaptive(
            key: const ValueKey('auto'), value: task.auto, contentPadding: EdgeInsets.zero, dense: true,
            onChanged: (on) => _run(() => client.setTaskAuto(task.id, on: on)),
            title: Text('自动往下做', style: TextStyle(fontSize: 15, color: palette.text)),
            subtitle: Text('没被挡着的自动交给领航安排，核对通过先合进集成分支，全部做完你只收一次', style: small),
          )),
          if (task.integration.isNotEmpty) ...[
            Text(task.landing ? '都做完了，等你收下' : '核对通过的任务先合到集成分支 ${task.integration}',
                style: TextStyle(fontSize: 13.5, fontWeight: task.landing ? FontWeight.w600 : FontWeight.w400, color: task.landing ? palette.amber : palette.text2)),
            if (task.landing) Padding(padding: const EdgeInsets.only(top: 6), child: Row(children: [
              OutlinedButton(onPressed: () => _run(() => client.acceptIntegration(task.id)), child: const Text('收下（合并）')),
              const SizedBox(width: 8),
              TextButton(onPressed: () => _dropIntegration(task), child: Text('丢弃', style: TextStyle(color: palette.red))),
            ])),
          ],
        ])),
      ],
      _Heading('目标', action: _EditButton(onTap: () => _editText(task, 'goal'))),
      _Box(child: task.goal.trim().isEmpty && task.goalFiles.isEmpty ? _Empty('还没写。点「编辑」随便写，也可以加附件。')
          : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (task.goal.trim().isNotEmpty) Answer(text: task.goal, style: soft, gap: 0),
              if (task.goalFiles.isNotEmpty) _PartFiles(key: const ValueKey('files:goal'), paths: task.goalFiles, images: _images),
            ])),
      _Heading('验收标准${task.all > 0 ? ' ${task.done}/${task.all}' : ''}', action: _EditButton(onTap: () => _editText(task, 'standard'))),
      _Box(child: task.standard.trim().isEmpty && task.standardFiles.isEmpty
          ? _Empty('还没写。点「编辑」随便写，也可以加附件。')
          : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (final part in standardParts(task.standard))
                part.index < 0
                    ? Answer(text: part.markdown, style: soft, gap: 4)
                    : _CheckRow(key: ValueKey('check:${part.index}'), done: part.done, text: part.text,
                        onTap: () => _run(() => client.checkTask(task.id, part.index, done: !part.done))),
              if (task.standardFiles.isNotEmpty) _PartFiles(key: const ValueKey('files:standard'), paths: task.standardFiles, images: _images),
            ])),
      _Heading('派发', action: _EditButton(icon: Icons.send_outlined, label: '派发', onTap: () => _dispatch(task))),
      _Box(child: task.dispatches.isEmpty
          ? _Empty('还没派给任何人。不派也能自己用。')
          : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (final (index, dispatch) in task.dispatches.reversed.indexed) ...[
                if (index > 0) Divider(height: 20, color: palette.line),
                _DispatchRow(
                  dispatch: dispatch, changes: _changes[dispatch.id]?.changes, filesShown: _filesShown.contains(dispatch.id), busy: _settling.contains(dispatch.id),
                  onFiles: () => setState(() => _filesShown.contains(dispatch.id) ? _filesShown.remove(dispatch.id) : _filesShown.add(dispatch.id)),
                  onRecall: () => _run(() => client.recallDispatch(task.id, dispatch.id)),
                  onOpen: widget.openConversation == null || dispatch.conversationId.isEmpty ? null : () => widget.openConversation!(dispatch.conversationId),
                  onAccept: () => _settle(task, dispatch, accept: true),
                  onDiscard: () => _settle(task, dispatch, accept: false),
                ),
              ],
            ])),
      const _Heading('进展'),
      _Box(child: task.progress.isEmpty
          ? _Empty(task.dispatches.isEmpty ? '派出去以后，执行者会在这里汇报进展' : '执行者还没汇报。')
          : Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              for (final (index, report) in task.progress.reversed.indexed) ...[
                if (index > 0) Divider(height: 16, color: palette.line),
                _NoteHead(at: report.at, by: report.by),
                const SizedBox(height: 2),
                Answer(text: report.text, style: soft, gap: 0),
              ],
            ])),
      const _Heading('记录'),
      _Box(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        for (final (index, entry) in task.log.reversed.indexed) ...[
          if (index > 0) Divider(height: 12, color: palette.line),
          _NoteHead(at: entry.at, by: entry.by),
          Text(entry.text, style: TextStyle(fontSize: 13.5, height: 1.45, color: palette.text2)),
        ],
      ])),
    ];
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.title, {this.action});
  final String title;
  final Widget? action;
  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.fromLTRB(18, 14, 12, action == null ? 6 : 2),
        child: Row(children: [
          Expanded(child: Text(title, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.palette.text3))),
          ?action,
        ]),
      );
}

class _EditButton extends StatelessWidget {
  const _EditButton({required this.onTap, this.icon = Icons.edit_outlined, this.label = '编辑'});
  final VoidCallback onTap;
  final IconData icon;
  final String label;
  @override
  Widget build(BuildContext context) => TextButton.icon(
        onPressed: onTap, icon: Icon(icon, size: 15), label: Text(label),
        style: TextButton.styleFrom(foregroundColor: context.palette.text, visualDensity: VisualDensity.compact,
            textStyle: Theme.of(context).textTheme.labelLarge?.copyWith(fontSize: 14, fontWeight: FontWeight.w600)),
      );
}

class _Box extends StatelessWidget {
  const _Box({required this.child});
  final Widget child;
  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.fromLTRB(12, 0, 12, 4),
        padding: const EdgeInsets.fromLTRB(14, 10, 14, 10),
        decoration: BoxDecoration(color: context.palette.surface, borderRadius: BorderRadius.circular(16)),
        child: child,
      );
}

/// When and by whom, on a line of its own above a report or a log line: a long name is cut, long-press shows it whole.
class _NoteHead extends StatelessWidget {
  const _NoteHead({required this.at, required this.by});
  final DateTime at;
  final String by;
  @override
  Widget build(BuildContext context) {
    final small = _small(context);
    return Row(children: [
      Text('${shortTime(at)} · ', style: small.copyWith(fontFeatures: const [FontFeature.tabularFigures()])),
      Flexible(child: Tooltip(message: by, triggerMode: TooltipTriggerMode.longPress,
          child: Text(by, maxLines: 1, overflow: TextOverflow.ellipsis, style: small.copyWith(color: context.palette.text2, fontWeight: FontWeight.w600)))),
    ]);
  }
}

/// A dispatch's brief: one line when it only says the goal again (看原文 shows it), else its first three lines and 展开全部.
class _Brief extends StatefulWidget {
  const _Brief({super.key, required this.dispatch});
  final TaskDispatch dispatch;
  @override
  State<_Brief> createState() => _BriefState();
}

class _BriefState extends State<_Brief> {
  bool open = false;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final soft = TextStyle(fontSize: 14, height: 1.6, color: palette.text);
    final link = TextButton.styleFrom(minimumSize: const Size(0, 32), padding: const EdgeInsets.symmetric(horizontal: 4), tapTargetSize: MaterialTapTargetSize.shrinkWrap);
    final dispatch = widget.dispatch;
    if (dispatch.briefIsGoal) {
      return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Container(
          padding: const EdgeInsets.fromLTRB(10, 2, 2, 2),
          decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(8)),
          child: Row(children: [
            Expanded(child: Text('交代同目标', style: TextStyle(fontSize: 13.5, color: palette.text2))),
            TextButton(onPressed: () => setState(() => open = !open), style: link, child: Text(open ? '收起' : '看原文')),
          ]),
        ),
        if (open) Padding(padding: const EdgeInsets.only(top: 6), child: Answer(text: dispatch.brief, style: soft, gap: 0)),
      ]);
    }
    return LayoutBuilder(builder: (context, box) {
      // The brief as plain text, three lines of it, decides whether it is long; open, it shows as Markdown.
      final preview = plainLines(dispatch.brief);
      final painter = TextPainter(text: TextSpan(text: preview, style: soft), maxLines: 3, textDirection: TextDirection.ltr, textScaler: MediaQuery.textScalerOf(context))
        ..layout(maxWidth: box.maxWidth);
      final long = painter.didExceedMaxLines;
      painter.dispose();
      if (!long) return Answer(text: dispatch.brief, style: soft, gap: 0);
      return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (open) Answer(text: dispatch.brief, style: soft, gap: 0)
        else Text(preview, maxLines: 3, overflow: TextOverflow.ellipsis, style: soft),
        TextButton(onPressed: () => setState(() => open = !open), style: link, child: Text(open ? '收起' : '展开全部')),
      ]);
    });
  }
}

class _Empty extends StatelessWidget {
  const _Empty(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text(text, style: TextStyle(color: context.palette.text3, fontSize: 14)));
}

/// A checklist line of 验收标准: the round box ticks it without opening the editor.
class _CheckRow extends StatelessWidget {
  const _CheckRow({super.key, required this.done, required this.text, required this.onTap});
  final bool done;
  final String text;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Semantics(
        checked: done, button: true, label: done ? '取消勾选' : '勾选',
        child: InkResponse(onTap: onTap, radius: 20, child: Padding(
          padding: const EdgeInsets.fromLTRB(0, 6, 10, 6),
          child: Icon(done ? Icons.check_circle : Icons.radio_button_unchecked, size: 24, color: done ? palette.green : palette.text3),
        )),
      ),
      Expanded(child: Padding(padding: const EdgeInsets.only(top: 6), child: Answer(text: text.isEmpty ? ' ' : text, gap: 4,
          style: TextStyle(fontSize: 15, height: 1.5, color: done ? palette.text3 : palette.text, decoration: done ? TextDecoration.lineThrough : null)))),
    ]);
  }
}

class _DispatchRow extends StatelessWidget {
  const _DispatchRow({required this.dispatch, required this.onRecall, this.changes, this.filesShown = false, this.busy = false, this.onFiles, this.onAccept, this.onDiscard, this.onOpen});
  final VoidCallback? onOpen;
  final TaskDispatch dispatch;
  final VoidCallback onRecall;
  /// What its branch changed, once read.
  final BranchChanges? changes;
  final bool filesShown, busy;
  final VoidCallback? onFiles, onAccept, onDiscard;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, small = _small(context);
    final soft = TextStyle(fontSize: 14, height: 1.6, color: palette.text);
    final color = switch (dispatch.state) { DispatchState.running => palette.accent, DispatchState.returned => palette.green, DispatchState.recalled => palette.text3 };
    final job = dispatch.job, changes = this.changes;
    final handed = dispatch.waitingToSettle ? dispatch.handedBack : null;
    final open = job != null && job.open;
    final settleable = job != null && job.settleable && !busy;
    final buttonStyle = OutlinedButton.styleFrom(minimumSize: const Size(0, 34), padding: const EdgeInsets.symmetric(horizontal: 14));
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      // The name takes what the state leaves; a long one is cut, never pushed to half the width.
      Row(crossAxisAlignment: CrossAxisAlignment.center, children: [
        Expanded(child: Row(children: [Flexible(child: Text.rich(TextSpan(children: [
          TextSpan(text: dispatch.name, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: palette.text)),
          TextSpan(text: '  ${dispatch.target.kind}', style: small),
        ]), maxLines: 1, overflow: TextOverflow.ellipsis)),
        if (dispatch.branch || dispatch.playbook.isNotEmpty) Padding(padding: const EdgeInsets.only(left: 8), child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
          decoration: BoxDecoration(color: palette.accent.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(6)),
          child: Text(dispatch.playbook.isNotEmpty ? dispatch.playbook : '独立分支', style: TextStyle(color: palette.accent, fontSize: 12)),
        )),
        ])),
        const SizedBox(width: 8),
        Text(dispatch.state.label, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: color)),
      ]),
      const SizedBox(height: 2),
      Text('${shortTime(dispatch.at)} 派出${dispatch.back != null ? ' · ${shortTime(dispatch.back!)} ${dispatch.state.label}' : handed != null ? ' · ${shortTime(handed)} 交回' : ''}', style: small),
      // Branch work handed back while its branch is still open: its result is below, the branch waits for 收下 or 丢弃.
      // One line says both when the branch is open: 交回了 · where it stands (the desktop's rule).
      if (handed != null && (job == null || dispatch.standing.isEmpty))
        Padding(padding: const EdgeInsets.only(top: 4), child: Text('交回了，等你收下或丢弃', style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: palette.amber))),
      if (job != null && dispatch.standing.isNotEmpty)
        Padding(padding: const EdgeInsets.only(top: 4), child: Text('${handed != null ? '交回了 · ' : ''}${dispatch.standing}', style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600,
            color: job.settleable ? palette.amber : palette.accent))),
      if (dispatch.branchNote.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 2), child: Text(dispatch.branchNote, style: small)),
      if (open && changes != null) ...[
        InkWell(
          onTap: changes.files.isEmpty ? null : onFiles,
          child: Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Row(children: [
            Text(changes.files.isEmpty ? '还没改文件' : changes.summary, style: TextStyle(fontSize: 13.5, color: palette.text2)),
            if (changes.files.isNotEmpty) Icon(filesShown ? Icons.expand_less : Icons.expand_more, size: 18, color: palette.text3),
          ])),
        ),
        if (filesShown) ...[
          for (final file in changes.files.take(40)) _FileLine(file: file),
          if (changes.files.length > 40) Text('还有 ${changes.files.length - 40} 个文件', style: small),
          const SizedBox(height: 6),
        ],
      ],
      const SizedBox(height: 4),
      _Brief(key: ValueKey('brief:${dispatch.id}'), dispatch: dispatch),
      if (dispatch.result.isNotEmpty)
        Container(
          margin: const EdgeInsets.only(top: 6),
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(color: palette.green.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(10)),
          child: Answer(text: dispatch.result, style: soft, gap: 0),
        ),
      if (settleable || dispatch.running || onOpen != null)
        Padding(padding: const EdgeInsets.only(top: 6), child: Wrap(spacing: 8, runSpacing: 6, children: [
          if (settleable) ...[
            FilledButton(onPressed: onAccept, style: FilledButton.styleFrom(minimumSize: const Size(0, 34), padding: const EdgeInsets.symmetric(horizontal: 14)), child: const Text('收下（合并）')),
            OutlinedButton(onPressed: onDiscard, style: buttonStyle, child: Text('丢弃', style: TextStyle(color: palette.red))),
          ],
          if (dispatch.running) OutlinedButton(onPressed: onRecall, style: buttonStyle, child: const Text('收回')),
          if (onOpen != null) TextButton(onPressed: onOpen, style: buttonStyle, child: const Text('打开对话')),
        ])),
    ]);
  }
}

/// One file a branch changed: its path, 新/删, +added −removed.
class _FileLine extends StatelessWidget {
  const _FileLine({required this.file});
  final ({String path, int added, int removed, String status}) file;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette, gone = file.status == 'deleted';
    return Padding(padding: const EdgeInsets.symmetric(vertical: 2), child: Row(children: [
      Expanded(child: Text(file.path, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: gone ? palette.text3 : palette.text2,
          decoration: gone ? TextDecoration.lineThrough : null, fontFamilyFallback: const ['monospace']))),
      if (file.status == 'added' || gone) Padding(padding: const EdgeInsets.only(left: 6), child: Text(gone ? '删' : '新', style: _small(context))),
      Padding(padding: const EdgeInsets.only(left: 6), child: Text('+${file.added}', style: TextStyle(fontSize: 12.5, color: palette.green))),
      Padding(padding: const EdgeInsets.only(left: 4), child: Text('−${file.removed}', style: TextStyle(fontSize: 12.5, color: palette.red))),
    ]));
  }
}

/// A sheet of choices; the current one is ticked.
class _Options extends StatelessWidget {
  const _Options({required this.title, required this.children});
  final String title;
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => SafeArea(child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600))),
          for (final (index, child) in children.indexed) ...[if (index > 0) const Divider(), child],
        ]),
      ));
}

class _Option extends StatelessWidget {
  const _Option({required this.on, required this.onTap, required this.child});
  final bool on;
  final VoidCallback onTap;
  final Widget child;
  @override
  Widget build(BuildContext context) => InkWell(onTap: onTap, child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 12),
        child: Row(children: [Expanded(child: child), if (on) Icon(Icons.check, size: 20, color: context.palette.accent)]),
      ));
}

/// Edits one text: pops with what was typed (保存) or nothing (取消).
/// A text to write. With [attachments] (which the sheet then owns and disposes) files are added and removed under it;
/// with [save] it saves from inside: the sheet closes only once that answers null, else it shows the reason and stays.
class TextSheet extends StatefulWidget {
  const TextSheet({super.key, required this.title, required this.initial, this.hint = '', this.note = '', this.multiline = true,
      this.attachments, this.attachmentSource = pickAttachments, this.save});
  final String title, initial, hint, note;
  final bool multiline;
  final Attachments? attachments;
  final AttachmentSource attachmentSource;
  final Future<String?> Function(String text)? save;
  @override
  State<TextSheet> createState() => _TextSheetState();
}

class _TextSheetState extends State<TextSheet> {
  late final text = TextEditingController(text: widget.initial);
  bool saving = false;
  String? failure;

  @override
  void dispose() {
    text.dispose();
    widget.attachments?.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    final save = widget.save;
    if (widget.attachments?.uploading ?? false) return setState(() => failure = '附件还在上传，传完再保存');
    if (save == null) return Navigator.pop(context, text.text);
    setState(() { saving = true; failure = null; });
    final reason = await save(text.text);
    if (!mounted) return;
    if (reason == null) return Navigator.pop(context, text.text);
    setState(() { saving = false; failure = reason; });
  }

  @override
  Widget build(BuildContext context) => _SheetBody(title: widget.title, action: ('保存', saving ? null : _save), children: [
        TextField(
          controller: text, autofocus: true, minLines: widget.multiline ? 6 : 1, maxLines: widget.multiline ? 12 : 1,
          keyboardType: widget.multiline ? TextInputType.multiline : TextInputType.text,
          textInputAction: widget.multiline ? TextInputAction.newline : TextInputAction.done,
          onSubmitted: widget.multiline ? null : (value) => Navigator.pop(context, value),
          style: const TextStyle(fontSize: 15, height: 1.5),
          decoration: InputDecoration(hintText: widget.hint, contentPadding: const EdgeInsets.all(12)),
        ),
        if (widget.note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(widget.note, style: _small(context))),
        if (widget.attachments case final attachments?) ListenableBuilder(listenable: attachments, builder: (context, _) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (!attachments.isEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: AttachmentRow(attachments: attachments)),
              TextButton.icon(onPressed: () => showAttachMenu(context, (from) => attachments.add(context, from, widget.attachmentSource)),
                  icon: const Icon(Icons.attach_file, size: 18), label: const Text('添加附件')),
            ])),
        if (failure case final reason?)
          Padding(padding: const EdgeInsets.only(top: 6), child: Text(reason, key: const ValueKey('sheet-failure'), style: TextStyle(color: context.palette.red, fontSize: 13))),
      ]);
}

/// A part's files under its text: pictures as thumbnails (tap for full screen), other files as chips that open a preview.
class _PartFiles extends StatelessWidget {
  const _PartFiles({super.key, required this.paths, required this.images});
  final List<String> paths;
  final UploadCache images;
  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.only(top: 10), child: Wrap(spacing: 6, runSpacing: 6, children: [
        for (final path in paths)
          isImageUpload(path)
              ? Thumb(path: path, cache: images, size: 72)
              : FileChip(name: uploadName(path), height: 44, onTap: () => openUpload(context, images.client, null, path)),
      ]));
}

/// A search box at the top of a sheet.
class _SearchField extends StatelessWidget {
  const _SearchField({required this.controller, required this.hint});
  final TextEditingController controller;
  final String hint;
  @override
  Widget build(BuildContext context) => TextField(
        key: const ValueKey('sheet-search'), controller: controller, textInputAction: TextInputAction.search,
        decoration: InputDecoration(
          hintText: hint, prefixIcon: const Icon(Icons.search, size: 20), isDense: true, contentPadding: const EdgeInsets.symmetric(vertical: 11),
          suffixIcon: controller.text.isEmpty ? null : IconButton(tooltip: '清空', icon: const Icon(Icons.close, size: 18), onPressed: controller.clear),
        ),
      );
}

/// One row of a picking sheet: a label, an optional count, a tick on the current one.
class _PickRow extends StatelessWidget {
  const _PickRow({super.key, required this.label, required this.on, required this.onTap, this.count, this.muted = false, this.leading});
  final String label;
  final bool on, muted;
  final int? count;
  final Widget? leading;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return InkWell(onTap: onTap, child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 11),
      child: Row(children: [
        ?leading,
        Expanded(child: Text(label, maxLines: 1, overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 15, color: muted ? palette.text2 : palette.text, fontWeight: on ? FontWeight.w600 : FontWeight.w400))),
        if (count != null) Padding(padding: const EdgeInsets.only(left: 8), child: Text('$count', style: _small(context))),
        SizedBox(width: 28, child: on ? Icon(Icons.check, size: 20, color: palette.accent) : null),
      ]),
    ));
  }
}

/// Picks a project from the backend's list, in its order and with its counts.
/// The list's filter (全部任务, 无项目, projects with tasks, then 其他项目 folded), or with [move]
/// 放到哪个项目 (无项目, then every project). Pops with the pick. A search matches every project.
/// What is typed and what is unfolded live here, so a refresh of the board keeps them.
class ProjectSheet extends StatefulWidget {
  const ProjectSheet({super.key, required this.feed, required this.current, this.move = false});
  final TaskBoardFeed feed;
  final TaskFilter current;
  final bool move;
  @override
  State<ProjectSheet> createState() => _ProjectSheetState();
}

class _ProjectSheetState extends State<ProjectSheet> {
  final query = TextEditingController();
  /// 其他项目 unfolded; at first when the current pick is one of them.
  late bool others = widget.feed.board?.projects.any((item) => item.tasks == 0 && item.id == widget.current.project) ?? false;

  @override
  void initState() {
    super.initState();
    query.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    query.dispose();
    super.dispose();
  }

  Widget _row(String label, TaskFilter value, {int? count, bool muted = false}) => _PickRow(
        key: ValueKey('pick:${value.project ?? '*'}'), label: label, count: count, muted: muted,
        on: widget.current == value, onTap: () => Navigator.pop(context, value));

  List<Widget> _rows(TaskBoard board) {
    final typed = query.text.trim();
    final palette = context.palette;
    Widget project(({String id, int tasks}) item) => _row(item.id, TaskFilter.project(item.id), count: item.tasks > 0 ? item.tasks : null);
    if (typed.isNotEmpty) {
      final found = board.projects.where((item) => matchesSearch(item.id, typed)).toList();
      if (found.isEmpty) return [Padding(padding: const EdgeInsets.all(24), child: Center(child: Text('没有匹配的项目', style: TextStyle(color: palette.text3))))];
      return [for (final item in found) project(item)];
    }
    final busy = board.projects.where((item) => item.tasks > 0), rest = board.projects.where((item) => item.tasks == 0).toList();
    return [
      if (!widget.move) _row('全部任务', TaskFilter.all, count: board.tasks.length),
      _row('无项目', TaskFilter.none, count: board.noProject, muted: true),
      for (final item in busy) project(item),
      if (widget.move)
        for (final item in rest) project(item)
      else if (rest.isNotEmpty) ...[
        _PickRow(
          key: const ValueKey('pick:others'), label: '其他项目（${rest.length}）', on: false, muted: true,
          leading: Padding(padding: const EdgeInsets.only(right: 6), child: Icon(others ? Icons.expand_more : Icons.chevron_right, size: 20, color: palette.text3)),
          onTap: () => setState(() => others = !others),
        ),
        if (others) for (final item in rest) project(item),
      ],
    ];
  }

  @override
  Widget build(BuildContext context) {
    final inset = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.only(bottom: inset),
      child: LayoutBuilder(builder: (context, box) {
        final height = (box.maxHeight * 0.85).clamp(0.0, box.maxHeight).toDouble();
        return SizedBox(height: height, child: SafeArea(top: false, child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 8), child: Text(widget.move ? '放到哪个项目' : '筛选任务',
              style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600))),
          Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: _SearchField(controller: query, hint: '搜索项目')),
          const SizedBox(height: 4),
          Expanded(child: ListenableBuilder(listenable: widget.feed, builder: (context, _) {
            final board = widget.feed.board;
            if (board == null) return const SizedBox.shrink();
            return ListView(
              key: const ValueKey('project-sheet'), keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
              padding: const EdgeInsets.fromLTRB(10, 0, 10, 12), children: _rows(board),
            );
          })),
        ])));
      }),
    );
  }
}

/// 派发: whom to, and the brief. Pops with both, or nothing.
/// [targets] come in the order to show them (TaskTargets.forTask); a search narrows them.
class DispatchSheet extends StatefulWidget {
  const DispatchSheet({super.key, required this.targets, required this.brief, this.target, this.playbooks = const [], this.playbook});
  final List<({DispatchTarget target, String label})> targets;
  final String brief;
  final DispatchTarget? target;
  /// The 打法 to pick from, and the one picked as it starts (its id; null: the first that works in a branch).
  final List<Playbook> playbooks;
  final String? playbook;
  @override
  State<DispatchSheet> createState() => _DispatchSheetState();
}

class _DispatchSheetState extends State<DispatchSheet> {
  late final brief = TextEditingController(text: widget.brief);
  final query = TextEditingController();
  late DispatchTarget? target = widget.targets.any((item) => item.target == widget.target) ? widget.target : widget.targets.firstOrNull?.target;
  late Playbook? playbook = widget.playbooks.where((item) => item.id == widget.playbook).firstOrNull
      ?? widget.playbooks.where((item) => item.branch).firstOrNull ?? widget.playbooks.firstOrNull;
  bool get _branchable => (target?.branchable ?? false) && widget.playbooks.isNotEmpty;

  @override
  void initState() {
    super.initState();
    query.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    brief.dispose();
    query.dispose();
    super.dispose();
  }

  void _send() {
    if (target == null) return;
    if (brief.text.trim().isEmpty) return showMessage(context, '写几句交代');
    // The 打法 as left, so 再改改 brings it back; [DispatchTarget.branchable] decides whether it is posted.
    Navigator.pop(context, (target: target!, brief: brief.text, playbook: playbook?.id ?? ''));
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final shown = widget.targets.where((item) => matchesSearch(item.label, query.text)).toList();
    final picked = widget.targets.where((item) => item.target == target).firstOrNull;
    return _SheetBody(title: '派发', action: ('派出去', target == null ? null : _send), children: [
      Text('派给谁都行，负责人仍然是你。对方会拿到这几个工具：读任务、写进展、勾验收标准、交回结果。对方开始做了，任务会变成「进行中」；派出去的都交回了，就变成「结束」。',
          style: TextStyle(color: palette.text2, fontSize: 14, height: 1.5)),
      const SizedBox(height: 12),
      if (widget.targets.isEmpty)
        Text('现在没有能派的执行者：领航没开，也没有能对话的账号。', style: TextStyle(color: palette.text3, fontSize: 14))
      else ...[
        _SearchField(controller: query, hint: '搜索项目、账号或会话'),
        const SizedBox(height: 4),
        ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 232),
          child: shown.isEmpty
              ? Padding(padding: const EdgeInsets.all(16), child: Center(child: Text('没有匹配的执行者', style: TextStyle(color: palette.text3))))
              : ListView(key: const ValueKey('dispatch-targets'), shrinkWrap: true, padding: EdgeInsets.zero, children: [
                  for (final item in shown)
                    _PickRow(key: ValueKey('target:${item.label}'), label: item.label, on: item.target == target, onTap: () => setState(() => target = item.target)),
                ]),
        ),
        // The search hides the one picked: still say whom it goes to.
        if (picked != null && !shown.contains(picked))
          Padding(padding: const EdgeInsets.only(top: 4), child: Text('派给：${picked.label}', maxLines: 1, overflow: TextOverflow.ellipsis, style: _small(context))),
      ],
      if (_branchable)
        Padding(padding: const EdgeInsets.only(top: 12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('打法', style: TextStyle(fontSize: 13, color: palette.text3)),
          const SizedBox(height: 6),
          Wrap(spacing: 8, runSpacing: 6, children: [
            for (final item in widget.playbooks)
              ChoiceChip(
                key: ValueKey('playbook:${item.id}'), label: Text(item.name), selected: item.id == playbook?.id, showCheckmark: false,
                onSelected: (_) => setState(() => playbook = item),
              ),
          ]),
          if ((playbook?.says ?? '').isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text(playbook!.says, style: TextStyle(fontSize: 13, color: palette.text3))),
        ])),
      const SizedBox(height: 12),
      TextField(
        key: const ValueKey('dispatch-brief'),
        controller: brief, minLines: 4, maxLines: 10, keyboardType: TextInputType.multiline,
        style: const TextStyle(fontSize: 14.5, height: 1.5),
        decoration: const InputDecoration(hintText: '交代：随便写，支持 Markdown', contentPadding: EdgeInsets.all(12)),
      ),
    ]);
  }
}

/// A sheet's title, its content, then 取消 and the action.
class _SheetBody extends StatelessWidget {
  const _SheetBody({required this.title, required this.children, required this.action});
  final String title;
  final List<Widget> children;
  final (String, VoidCallback?) action;
  @override
  Widget build(BuildContext context) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
        child: SafeArea(child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600))),
            ...children,
            const SizedBox(height: 14),
            Row(children: [
              Expanded(child: OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('取消'))),
              const SizedBox(width: 8),
              Expanded(child: FilledButton(onPressed: action.$2, child: Text(action.$1))),
            ]),
          ]),
        )),
      );
}
