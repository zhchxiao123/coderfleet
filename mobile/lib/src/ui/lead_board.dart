// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../clock.dart';
import '../models.dart';
import '../state.dart';
import 'file_view.dart';
import 'glass.dart';
import 'liquid_lens.dart';
import 'operation_screen.dart';
import 'sidebar.dart';
import 'streaming_answer.dart';
import 'theme.dart';

part 'phone_tasks.dart';

// The groups of the list, in order: what is the user's (a card, or a result to accept), what stands still, what goes on.
const _labels = {
  'wait': '等你',
  'held': '停着',
  'run': '正在做',
  'suggested': '领航建议',
  'later': '稍后',
  'done': '已完成',
};

Future<String?> _chooseExecutionProject(
  BuildContext context,
  List<String> projects,
) {
  if (projects.length <= 6) {
    return _choose(context, '选择执行项目 · 请点选要在哪个项目开始', {
      for (final p in projects) p: p,
    });
  }
  var query = '';
  return showAdaptiveSheet<String>(
    context: context,
    useSafeArea: true,
    isScrollControlled: true,
    showDragHandle: true,
    maxWidth: 480,
    maxHeight: 580,
    builder: (sheet) {
      final body = StatefulBuilder(
        builder: (context, update) {
          final palette = context.palette;
          final shown = projects
              .where((id) => id.toLowerCase().contains(query))
              .toList();
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 4),
                child: Text(
                  '选择执行项目',
                  style: Theme.of(context).textTheme.titleMedium,
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 8),
                child: Text(
                  '这件任务还没指定执行项目，请点选要在哪个项目开始。',
                  style: TextStyle(color: palette.text3, fontSize: 12.5),
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: TextField(
                  decoration: const InputDecoration(
                    hintText: '搜索项目',
                    prefixIcon: Icon(Icons.search),
                  ),
                  onChanged: (value) =>
                      update(() => query = value.trim().toLowerCase()),
                ),
              ),
              Expanded(
                child: shown.isEmpty
                    ? const Center(child: Text('没有匹配的项目'))
                    : ListView.builder(
                        itemCount: shown.length,
                        itemBuilder: (_, index) => ListTile(
                          leading: Icon(
                            Icons.folder_outlined,
                            size: 18,
                            color: palette.text3,
                          ),
                          title: Text(shown[index]),
                          onTap: () => Navigator.pop(sheet, shown[index]),
                        ),
                      ),
              ),
            ],
          );
        },
      );
      return SafeArea(
        top: false,
        child: Padding(
          padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(sheet).bottom),
          child: hasRail(sheet)
              ? body
              : FractionallySizedBox(heightFactor: 0.68, child: body),
        ),
      );
    },
  );
}

Future<String?> _choose(
  BuildContext context,
  String title,
  Map<String, String> choices,
) => showAdaptiveSheet<String>(
  context: context,
  useSafeArea: true,
  showDragHandle: !iosGlass(context),
  builder: (sheet) {
    final ios = iosGlass(sheet);
    final p = sheet.palette;
    final tones = PhoneTones.of(sheet);
    if (ios) {
      final entries = choices.entries.toList();
      bool isDanger(String key) => key == 'stop' || key == 'ignore' || key == 'yes' && title.contains('删除');
      return SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 14),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 36,
                height: 4,
                margin: const EdgeInsets.only(bottom: 12),
                decoration: ShapeDecoration(shape: const StadiumBorder(), color: p.text3.withValues(alpha: .35)),
              ),
              Padding(
                padding: const EdgeInsets.only(bottom: 12, left: 6, right: 6),
                child: Text(
                  title,
                  textAlign: TextAlign.center,
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: p.text),
                ),
              ),
              Flexible(
                child: Material(
                  color: tones.surface,
                  borderRadius: BorderRadius.circular(20),
                  clipBehavior: Clip.antiAlias,
                  child: ListView.separated(
                    shrinkWrap: true,
                    itemCount: entries.length,
                    separatorBuilder: (_, _) => Divider(height: 1, indent: 16, color: tones.edge),
                    itemBuilder: (_, i) {
                      final e = entries[i];
                      final danger = isDanger(e.key);
                      return ListTile(
                        title: Text(
                          e.value,
                          style: TextStyle(
                            fontSize: 15.5,
                            fontWeight: FontWeight.w500,
                            color: danger ? p.red : p.text,
                          ),
                        ),
                        onTap: () => Navigator.pop(sheet, e.key),
                      );
                    },
                  ),
                ),
              ),
            ],
          ),
        ),
      );
    }
    return SafeArea(
      child: ListView(
        shrinkWrap: true,
        children: [
          ListTile(
            title: Text(title, style: Theme.of(sheet).textTheme.titleMedium),
          ),
          for (final e in choices.entries)
            ListTile(
              title: Text(e.value),
              onTap: () => Navigator.pop(sheet, e.key),
            ),
        ],
      ),
    );
  },
);

Future<String?> _prompt(
  BuildContext context,
  String title, {
  String initial = '',
  String label = '确定',
  String? hint,
  int? limit,
  bool number = false,
}) {
  var value = initial;
  return showDialog<String>(
    context: context,
    builder: (dialog) => AlertDialog(
      title: Text(title),
      scrollable: true,
      content: TextFormField(
        initialValue: initial,
        maxLength: limit,
        decoration: hint == null
            ? null
            : InputDecoration(helperText: hint, helperMaxLines: 3),
        autofocus: true,
        keyboardType: number ? TextInputType.number : null,
        minLines: 1,
        maxLines: number ? 1 : 5,
        onChanged: (s) => value = s,
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.pop(dialog),
          child: const Text('取消'),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(dialog, value.trim()),
          child: Text(label),
        ),
      ],
    ),
  );
}

/// Manually associating a conversation does not change who answers its questions.
Future<void> connectLeadTask(
  BuildContext context,
  BackendClient client,
  String id,
  ValueChanged<String>? openTask,
) async {
  try {
    final board = (await client.leadChanges(
      '',
      wait: Duration.zero,
    ))?.view.board;
    if (!context.mounted) return;
    if (board == null) {
      showMessage(context, '请先更新电脑端以使用任务面板');
      return;
    }
    final tasks = board.tasks.where((t) => t.active || t.status == 'later');
    final current = tasks
        .where((t) => t.workers.any((w) => w.id == id && !w.previous))
        .firstOrNull;
    if (current != null) {
      if (openTask != null) {
        openTask(current.id);
        return;
      }
      showMessage(context, '已关联「${current.title}」 · ${current.label}');
      return;
    }
    final key = await _choose(context, '选择任务', {
      '': '转为新任务',
      for (final t in tasks) t.id: '加入 · ${t.title}',
    });
    if (key == null || !context.mounted) return;
    final mode = await _choose(context, '开启自动推进后，按授权回复、审批和推进', {
      'link': '仅关联，不自动回复',
      'delegate': '交给领航跟到交付',
    });
    if (mode == null || !context.mounted) return;
    final result = await client.leadBoard({
      'delegate': mode == 'delegate',
      'action': key.isEmpty ? 'convert' : 'link',
      'conversation': id,
      'id': key,
    });
    if (context.mounted) {
      if (openTask != null) {
        openTask(result.id);
        return;
      }
      showMessage(
        context,
        '已关联「${result.view.board!.tasks.firstWhere((t) => t.id == result.id).title}」',
      );
    }
  } on BackendError catch (e) {
    if (context.mounted) showMessage(context, e.message);
  }
}

/// Where a task stands, as 柔卡 shows it on the task card and the task page: its word in a tinted capsule after a dot of its colour.
class StatusPill extends StatelessWidget {
  const StatusPill({super.key, required this.label, required this.colour, this.size = 12.5});
  final String label;
  final Color colour;
  final double size;
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.fromLTRB(9, 3, 11, 3),
    decoration: BoxDecoration(color: colour.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(999)),
    child: Row(mainAxisSize: MainAxisSize.min, children: [
      Container(width: 6, height: 6, decoration: BoxDecoration(color: colour, borderRadius: BorderRadius.circular(3))),
      const SizedBox(width: 6),
      Text(label, style: TextStyle(color: colour, fontSize: size, fontWeight: FontWeight.w600)),
    ]),
  );
}

/// The colour of where a task stands, one rule for the chip in the thread, the list and the task page: amber when it is the user's
/// move, red when it failed, grey when it rests (paused, later, held), green when done, the accent while it is being done.
Color taskColour(BuildContext context, LeadTask t) {
  final p = context.palette;
  if (t.needsDecision || t.status == 'wait') return p.amber;
  if (t.status == 'done') return p.green;
  // Red exactly while the label says 执行失败 (`failed`, lead-board.ts), as the desktop's kicker: not from the failure left on its
  // worker, which stays after the user pauses or finishes the task.
  if (t.failed) return p.red;
  if (t.status == 'run') return p.accent;
  return p.text3;
}

/// A task named in the thread: one small capsule with its state (a dot and a word) and its short title; a tap opens the task.
/// It never repeats what the message above it says; the summary, steps and results stay on the task's page.
class TaskChip extends StatelessWidget {
  const TaskChip({super.key, required this.task, required this.onTap});
  final LeadTask task;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final p = context.palette, colour = taskColour(context, task);
    final running = task.status == 'run' && !task.needsDecision;
    final mark = task.status == 'done' ? Icon(Icons.check_circle, size: 14, color: colour)
        : running ? SizedBox(width: 11, height: 11, child: CircularProgressIndicator(strokeWidth: 1.5, color: colour))
        : Container(width: 7, height: 7, decoration: BoxDecoration(color: colour, shape: BoxShape.circle));
    return Semantics(container: true, button: true, label: '查看任务 ${task.title} ${task.label}', onTap: onTap, excludeSemantics: true, child: Material(
      color: context.soft.block, shape: const StadiumBorder(),
      child: InkWell(customBorder: const StadiumBorder(), onTap: onTap, child: ConstrainedBox(constraints: const BoxConstraints(minHeight: 32),
        child: Padding(padding: const EdgeInsets.fromLTRB(10, 5, 8, 5), child: Row(mainAxisSize: MainAxisSize.min, children: [
          mark,
          const SizedBox(width: 7),
          // Both give way only when they cannot share the line (a long label such as 执行中 · 有待决定事项, a narrow screen, large
          // text), the name keeping the larger part, so it is never squeezed out; the whole of both is in what a screen reader says.
          Flexible(flex: 3, child: Text(task.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.text, fontSize: 13, fontWeight: FontWeight.w600))),
          if (task.label.isNotEmpty) Flexible(flex: 2, child: Text('  ${task.label}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: colour, fontSize: 12.5, fontWeight: FontWeight.w500))),
          Icon(Icons.chevron_right, size: 16, color: p.text3),
        ])))),
    ));
  }
}

/// A task's steps as one bar of short segments: done and being done in the accent (the one being done paler), waiting for the
/// user or not passed in ember, the rest grey. It only draws what the step list says in words.
class StepBar extends StatelessWidget {
  const StepBar({super.key, required this.states});
  final List<String> states;
  @override
  Widget build(BuildContext context) {
    final p = context.palette, look = context.soft;
    Color of(String state) => switch (state) {
      'done' || 'check' => p.accent,
      'doing' => p.accent.withValues(alpha: 0.38),
      'you' || 'fail' => look.ember,
      _ => p.line,
    };
    return ExcludeSemantics(child: Row(children: [
      for (final (index, state) in states.indexed) ...[
        if (index > 0) const SizedBox(width: 3),
        Expanded(child: Container(height: 4, decoration: BoxDecoration(color: of(state), borderRadius: BorderRadius.circular(2)))),
      ],
    ]));
  }
}

/// 柔卡's tabs: a grey capsule with the picked one a raised pill in it ([SoftTab] each, laid out by the caller).
class SoftTrack extends StatelessWidget {
  const SoftTrack({super.key, required this.children});
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(3),
    decoration: BoxDecoration(color: context.palette.fill, borderRadius: BorderRadius.circular(999)),
    child: Row(children: children),
  );
}

/// One tab of a [SoftTrack]: 44 high, the picked one raised; [inkKey] is the key its tap target carries.
class SoftTab extends StatelessWidget {
  const SoftTab({super.key, required this.selected, required this.onTap, required this.child, this.inkKey});
  final bool selected;
  final VoidCallback? onTap;
  final Widget child;
  final Key? inkKey;
  @override
  Widget build(BuildContext context) => Semantics(
    button: true,
    selected: selected,
    child: DecoratedBox(
      decoration: ShapeDecoration(shape: const StadiumBorder(), color: selected ? context.soft.raised : null,
          shadows: selected ? [BoxShadow(color: context.soft.shadow, blurRadius: 3, offset: const Offset(0, 1))] : null),
      child: Material(type: MaterialType.transparency, child: InkWell(
        key: inkKey, customBorder: const StadiumBorder(), onTap: onTap,
        child: SizedBox(height: 44, child: Center(child: child)),
      )),
    ),
  );
}

class LeadBoardPanel extends StatefulWidget {
  const LeadBoardPanel({
    super.key,
    required this.feed,
    required this.initialTask,
    required this.channel,
    required this.tab,
    required this.chat,
    required this.openChannel,
    required this.showTask,
    required this.onChannel,
    required this.open,
    required this.decide,
    this.onSelectTask,
  });
  final LeadFeed feed;
  final String channel, tab, initialTask;
  final Widget Function() chat;
  final ValueChanged<String> openChannel, showTask, onChannel, open, decide;
  final ValueChanged<String>? onSelectTask;
  @override
  State<LeadBoardPanel> createState() => LeadBoardPanelState();
}

class LeadBoardPanelState extends State<LeadBoardPanel> {
  String bucket = '进行中', detail = '';
  String _area = '进展';
  bool _writing = false;
  String _bucketOf(LeadTask task) => switch (task.status) {
    'suggested' => '建议', 'later' => '稍后', 'done' => '历史', _ => '进行中',
  };
  @override
  void initState() {
    super.initState();
    if (widget.initialTask.isEmpty) return;
    final task = board.tasks
        .where((t) => t.id == widget.initialTask)
        .firstOrNull;
    if (task != null) {
      _area = '进展';
      detail = task.id;
      bucket = _bucketOf(task);
    } else {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) showMessage(context, '这件任务已不存在或暂时无法查看');
      });
    }
  }

  bool busy = false;
  LeadBoard get board => widget.feed.view!.board!;
  Map<String, String> get channels => {
    '': '全部',
    for (final c in board.channels)
      c.id: c.automatic ? '项目 · ${c.name}' : '# ${c.name}',
  };
  Future<void> chooseChannel() async {
    if (busy) return;
    final c = board.channel(widget.channel);
    var key = await _chooseChannel(c);
    if (mounted && key == 'search') key = await _chooseChannel(c, search: true);
    if (!mounted || key == null) return;
    if (key == '+' || key == 'edit') {
      await _run(() => _channel(key == '+' ? null : c));
      return;
    }
    setState(() => detail = '');
    widget.onChannel(key);
  }

  Future<String?> _chooseChannel(LeadChannel? current, {bool search = false}) {
    var query = '';
    return showAdaptiveSheet<String>(
      context: context,
      useSafeArea: true,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheet) => Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(sheet).bottom),
        child: FractionallySizedBox(
          heightFactor: 0.82,
          child: SafeArea(
            child: StatefulBuilder(builder: (context, update) => ListenableBuilder(
              listenable: widget.feed,
              builder: (context, _) {
                final all = board.channels.where((c) => c.automatic);
                final projects = search
                    ? all.where((c) => c.name.toLowerCase().contains(query)).toList()
                    : board.visibleProjects;
                final entries = <String, String>{
                  if (!search) ...{
                    '': '全部',
                    for (final c in board.channels)
                      if (!c.automatic) c.id: '# ${c.name}',
                    if (all.isNotEmpty) 'search': '查看全部项目',
                  },
                  for (final c in projects) c.id: '项目 · ${c.name}',
                  if (!search) ...{
                    '+': '＋ 新建频道',
                    if (current != null && !current.automatic) 'edit': '编辑频道',
                  },
                }.entries.toList();
                final pins = {if (board.projectShortcuts != null) for (final c in board.channels) c.id: c};
                return Column(children: [
                  if (search)
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      child: TextField(
                        autofocus: true,
                        decoration: const InputDecoration(hintText: '搜索项目名', prefixIcon: Icon(Icons.search)),
                        onChanged: (value) => update(() => query = value.trim().toLowerCase()),
                      ),
                    )
                  else
                    ListTile(title: Text('切换频道', style: Theme.of(sheet).textTheme.titleMedium)),
                  Expanded(child: entries.isEmpty
                      ? const Center(child: Text('没有匹配的项目'))
                      : ListView.builder(
                          itemCount: entries.length,
                          itemBuilder: (context, index) {
                            final entry = entries[index];
                            final project = pins[entry.key];
                            return ListTile(
                              selected: entry.key == widget.channel,
                              title: Text(entry.value, maxLines: 1, overflow: TextOverflow.ellipsis),
                              onTap: () => Navigator.pop(sheet, entry.key),
                              trailing: project == null
                                  ? (entry.key == 'search' ? const Icon(Icons.search) : null)
                                  : IconButton(
                                      tooltip: '${project.pinned ? '取消置顶' : '置顶'} · ${project.name}',
                                      icon: Icon(project.pinned ? Icons.push_pin : Icons.push_pin_outlined, size: 19),
                                      onPressed: () => _run(() async {
                                        await _change(project.automatic?'pinProject':'pinChannel', {'channel': entry.key, 'pinned': !project.pinned});
                                      }),
                                    ),
                            );
                          },
                        )),
                ]);
              },
            )),
          ),
        ),
      ),
    );
  }

  Future<void> _run(Future<void> Function() fn) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      await fn();
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<String> _change(String action, Map<String, dynamic> values) async {
    final result = await widget.feed.client.leadBoard({
      'action': action,
      ...values,
    });
    if (mounted) widget.feed.applyBoard(result.view);
    return result.id;
  }

  Future<void> _channel(LeadChannel? c) async {
    var name = c?.name ?? '',
        purpose = c?.purpose ?? '',
        preferred = c?.preferred ?? '';
    final selected = {...?c?.projects}..retainAll(board.projects);
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialog) => StatefulBuilder(
        builder: (context, redraw) => AlertDialog(
          title: Text(c == null ? '新建频道' : '编辑频道'),
          scrollable: true,
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TextFormField(
                initialValue: name,
                decoration: const InputDecoration(labelText: '频道名称'),
                onChanged: (s) => name = s,
              ),
              TextFormField(
                initialValue: purpose,
                decoration: const InputDecoration(labelText: '用途'),
                onChanged: (s) => purpose = s,
              ),
              const SizedBox(height: 16),
              const Text('关联项目 · 可多选或留空'),
              for (final p in board.projects)
                CheckboxListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text(p),
                  value: selected.contains(p),
                  onChanged: (v) => redraw(() {
                    if (v == true) {
                      selected.add(p);
                    } else {
                      selected.remove(p);
                      if (preferred == p) preferred = '';
                    }
                  }),
                ),
              if (selected.length > 1)
                DropdownButton<String>(
                  isExpanded: true,
                  value: selected.contains(preferred) ? preferred : '',
                  items: [
                    const DropdownMenuItem(value: '', child: Text('执行时选择')),
                    for (final p in selected)
                      DropdownMenuItem(value: p, child: Text('默认 · $p')),
                  ],
                  onChanged: (p) => redraw(() => preferred = p ?? ''),
                ),
            ],
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialog),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialog, true),
              child: const Text('保存'),
            ),
          ],
        ),
      ),
    );
    if (ok != true || !mounted) return;
    final id = await _change('channel', {
      'id': ?c?.id,
      'name': name,
      'purpose': purpose,
      'projects': selected.toList(),
      'defaultProject': selected.contains(preferred) ? preferred : '',
    });
    if (mounted) {
      detail = '';
      widget.onChannel(id);
    }
  }

  Future<void> _create(bool start) async {
    final draft = goal;
    final value = draft.text.trim();
    if (value.isEmpty) {
      showMessage(context, '请先写下要做的事');
      return;
    }
    FocusScope.of(context).unfocus();
    final id = await _change('create', {
      'goal': value,
      'channel': widget.channel,
    });
    if (!mounted) return;
    setState(() {
      if (draft.text.trim() == value) draft.clear();
      _writing = false;
      detail = id;
      _area = '进展';
      bucket = '稍后';
    });
    widget.onSelectTask?.call(id);
    if (start) await _start(board.tasks.firstWhere((t) => t.id == id));
  }

  Future<void> _start(LeadTask t) async {
    final c = board.channel(t.channel);
    final projects = board.projects
        .where((p) => c == null || c.projects.isEmpty || c.projects.contains(p))
        .toList();
    String? project = projects.contains(t.project) ? t.project : c?.preferred;
    if (project == null || !projects.contains(project)) {
      if (projects.isEmpty) {
        showMessage(context, '请先添加可用项目');
        return;
      }
      project = projects.length == 1
          ? projects.first
          : await _chooseExecutionProject(context, projects);
    }
    if (project != null && mounted) {
      await _act(t, 'start', {'project': project});
    }
  }

  Future<void> _act(
    LeadTask t,
    String action, [
    Map<String, dynamic> values = const {},
  ]) async {
    await _change(action, {'id': t.id, ...values});
    if (!mounted) return;
    final next = board.tasks.where((e) => e.id == t.id).firstOrNull;
    if (next == null || action == 'move') {
      detail = '';
    } else {
      bucket = _bucketOf(next);
    }
  }

  Future<void> _finish(LeadTask t) async {
    final result = await widget.feed.client.leadBoard({
      'action': 'done',
      'id': t.id,
      'checkCommit': true,
    });
    if (!mounted) return;
    widget.feed.applyBoard(result.view);
    final prompt = result.commitPrompt;
    if (prompt == null) {
      final next = board.tasks.where((e) => e.id == t.id).firstOrNull;
      if (next == null) {
        detail = '';
      } else {
        bucket = _bucketOf(next);
      }
      return;
    }
    final branchText = prompt.branch.isNotEmpty
        ? '分支 ${prompt.branch}${prompt.hasHead ? '' : '（尚无初始提交）'}'
        : '分离的 HEAD（未指向具体分支）';
    var chosen = prompt.conversation;
    var note = '';
    final decision = await showDialog<({String action, String conversation, String note})>(
      context: context,
      builder: (dialog) => StatefulBuilder(
        builder: (context, redraw) {
          final p = context.palette;
          const mono = TextStyle(fontFamily: 'monospace', fontSize: 12);
          List<Widget> fileSection(String title, List<String> files) => files.isEmpty
              ? const []
              : [
                  const SizedBox(height: 10),
                  Text('$title（${files.length}）', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13)),
                  const SizedBox(height: 4),
                  for (final f in files.take(15)) Text('• $f', style: mono.copyWith(color: p.text2)),
                  if (files.length > 15) Text('其余 ${files.length - 15} 个未展开', style: TextStyle(fontSize: 12, color: p.text3)),
                ];
          return AlertDialog(
            title: const Text('确认完成前有未提交改动'),
            scrollable: true,
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${prompt.project} · $branchText · 共 ${prompt.total} 处未提交改动', style: TextStyle(fontSize: 13, color: p.text2, fontWeight: FontWeight.w600)),
                const SizedBox(height: 8),
                const Text('这件任务直接在项目目录修改了代码，尚未提交到本地 Git。要交回执行对话做本地 commit，还是不提交直接完成？', style: TextStyle(fontSize: 13)),
                ...fileSection('已修改', prompt.tracked),
                ...fileSection('新建 / 未跟踪', prompt.untracked),
                if (prompt.moreProjects.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text('其余相关项目也有未提交改动：${prompt.moreProjects.join('、')}', style: TextStyle(fontSize: 12, color: p.text3)),
                ],
                const SizedBox(height: 12),
                if (prompt.candidates.length > 1)
                  DropdownButton<String>(
                    isExpanded: true,
                    value: prompt.candidates.any((c) => c.id == chosen) ? chosen : prompt.candidates.first.id,
                    items: [
                      for (final c in prompt.candidates)
                        DropdownMenuItem(value: c.id, child: Text('交回对话 · ${c.name}')),
                    ],
                    onChanged: (value) => redraw(() => chosen = value ?? chosen),
                  )
                else
                  Text('执行对话 · ${prompt.conversationName}', style: TextStyle(fontSize: 13, color: p.text2)),
                TextFormField(
                  maxLength: 200,
                  decoration: const InputDecoration(labelText: '提交补充说明（可选）', hintText: '如 commit message 偏好或仅提交范围'),
                  onChanged: (value) => note = value,
                ),
                Text('仅执行本地 git commit，不会推送到远端。', style: TextStyle(fontSize: 12, color: p.text3)),
              ],
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(dialog), child: const Text('取消')),
              OutlinedButton(
                onPressed: () => Navigator.pop(dialog, (action: 'done', conversation: '', note: '')),
                child: const Text('不提交，直接完成'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(dialog, (action: 'commit', conversation: chosen, note: note.trim())),
                child: const Text('交回对话提交'),
              ),
            ],
          );
        },
      ),
    );
    if (!mounted || decision == null) return;
    if (decision.action == 'done') {
      await _act(t, 'done');
    } else if (decision.action == 'commit') {
      await _act(t, 'commit', {
        'conversation': decision.conversation,
        if (decision.note.isNotEmpty) 'note': decision.note,
      });
    }
  }

  Widget _button(
    String label,
    Future<void> Function() fn, {
    bool primary = false,
  }) => primary
      ? FilledButton(
          onPressed: busy ? null : () => _run(fn),
          child: Text(label),
        )
      : TextButton(onPressed: busy ? null : () => _run(fn), child: Text(label));
  Future<void> _handoff(LeadTask t, TaskWorker w) async {
    final accounts = board.accounts[w.project] ?? [];
    if (accounts.isEmpty) {
      showMessage(context, '原项目没有可用账号');
      return;
    }
    final account = await _choose(context, '选择接手账号 · ${w.project}', {
      for (final a in accounts) a: a,
    });
    if (!mounted || account == null) return;
    final accept = await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text('交接给 $account？'),
        content: const Text('新对话会在原项目接收目标、分工、最近结果和文件路径。未关闭的任务分支会随交接保留，原对话保留为记录。'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, true),
            child: const Text('确认交接'),
          ),
        ],
      ),
    );
    if (accept == true && mounted) {
      await _act(t, 'handoff', {'conversation': w.id, 'account': account});
    }
  }

  void _openDeliverable(TaskDeliverable file) {
    final client = widget.feed.client;
    // Archived (统一交付): the task's own copy, which still opens once the branch's worktree is gone.
    if (file.archive.isNotEmpty) {
      openFile(
        context,
        name: file.name,
        load: () => client.archivedPreview(file.archive),
        read: () => client.archivedFile(file.archive),
        download: (onProgress, cancel) => client.downloadArchivedFile(file.archive, onProgress: onProgress, cancel: cancel),
      );
    } else if (file.mine) {
      openFile(
        context,
        name: file.name,
        load: () => client.leadFilePreview(file.path),
        read: () => client.leadFile(file.path),
        download: (onProgress, cancel) => client.downloadLeadFile(file.path, onProgress: onProgress, cancel: cancel),
      );
    } else if (file.turn.isNotEmpty) {
      openFile(
        context,
        name: file.name,
        load: () => client.sentFilePreview(file.turn, file.path),
        read: () => client.sentFile(file.turn, file.path),
        download: (onProgress, cancel) => client.downloadSentFile(file.turn, file.path, onProgress: onProgress, cancel: cancel),
      );
    } else {
      showMessage(context, '找不到这个文件是哪一轮发的，请到执行对话里看');
    }
  }

  Widget _box(List<Widget> children) => Material(
    color: context.palette.surface,
    clipBehavior: Clip.antiAlias,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(SoftLook.cardRadius)),
    child: Column(children: [
      for (final (i, child) in children.indexed) ...[
        if (i > 0) Divider(height: 1, indent: 14, endIndent: 14, color: context.palette.canvas),
        child,
      ],
    ]),
  );

  Widget _kind(IconData icon) {
    final color = context.palette.accent;
    return Container(width: 34, height: 34,
      decoration: BoxDecoration(color: context.soft.accentSoft, borderRadius: BorderRadius.circular(11)),
      child: Icon(icon, size: 18, color: color));
  }

  Widget _hint(String label) => Text(label, style: TextStyle(fontSize: 12, color: context.palette.text2));

  Widget _deliverable(TaskDeliverable file) => ListTile(
    key: ValueKey('deliverable:${file.source}:${file.turn}:${file.path}'),
    contentPadding: const EdgeInsets.symmetric(horizontal: 12),
    dense: true,
    leading: _kind(RegExp(r'\.(png|jpe?g|webp|gif|avif)$', caseSensitive: false).hasMatch(file.name) ? Icons.image_outlined : Icons.description_outlined),
    title: Text(file.name, maxLines: 2, overflow: TextOverflow.ellipsis),
    // Archived first: a long sender's name must not push it out of the one line.
    subtitle: Text([if (file.archive.isNotEmpty) '已归档${file.version.isEmpty ? '' : ' · ${file.version}'}', file.mine ? '${file.by} 写的' : '${file.by} 发的', if (file.at != null) relativeTime(file.at!)].join(' · '),
      maxLines: 1, overflow: TextOverflow.ellipsis),
    trailing: const Icon(Icons.chevron_right, size: 18),
    onTap: () => _openDeliverable(file),
  );

  /// 统一交付: one branch's route (start → target, and the checkout it leaves alone), its stage, its reviews (复审: each opens
  /// its own conversation), what landed or
  /// would land (入库, counted apart from what stays out of git) and the real merge once there is one.
  Widget _delivery(TaskWorker w, bool resultOnly) {
    final d = w.delivery!, p = context.palette;
    final local = resultOnly && d.merged == null;
    final small = TextStyle(fontSize: 12.5, color: p.text2, height: 1.45);
    const mono = TextStyle(fontFamily: 'monospace', fontSize: 12);
    final tone = switch (d.stage) { 'merged' || 'closed' => p.green, 'review-failed' => p.red, 'decide' => p.amber, _ => p.accent };
    final landing = d.landing;
    return Container(
      key: ValueKey('delivery:${w.id}'), margin: const EdgeInsets.only(bottom: 8), padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
      decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(SoftLook.cardRadius)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 6, children: [
          Text('${d.start}${d.base.isEmpty ? '' : '@${d.base.substring(0, d.base.length < 7 ? d.base.length : 7)}'}', style: mono.copyWith(color: p.text2)),
          Icon(Icons.arrow_forward, size: 14, color: p.text3),
          Text(local ? d.branch : d.target, style: const TextStyle(fontWeight: FontWeight.w700)),
        ]),
        if (local) Text(d.head.isEmpty ? '仅交付分支，不合并' : '仅交付分支，不合并 · ${d.head.substring(0, d.head.length < 7 ? d.head.length : 7)}', style: small)
        else Text([d.fromLabel, if (d.checkout.isNotEmpty && d.checkout != d.target) '项目检出的是 ${d.checkout}，不动它'].join('；'), style: small),
        const SizedBox(height: 6),
        // Merged: the real result says it (target, commit, where the target is now), not the stage again.
        if (d.merged == null) Text.rich(TextSpan(children: [
          TextSpan(text: d.stageLabel, style: TextStyle(fontWeight: FontWeight.w700, color: tone)),
          if (d.note.isNotEmpty) TextSpan(text: '　${d.note}'),
        ]), style: small),
        for (final r in d.reviews) InkWell(
          key: ValueKey('review:${r.conversation}'),
          onTap: r.conversation.isEmpty ? null : () => widget.open(r.conversation),
          child: Padding(padding: const EdgeInsets.only(top: 4), child: Text.rich(TextSpan(children: [
            const TextSpan(text: '复审 '),
            TextSpan(text: r.label, style: TextStyle(fontWeight: FontWeight.w600, color: switch (r.state) { 'pass' => p.green, 'changes' || 'failed' || 'void' => p.red, 'unclear' => p.amber, _ => p.accent })),
            TextSpan(text: ' · 版本 ${r.version.substring(0, r.version.length < 7 ? r.version.length : 7)}${r.account.isEmpty ? '' : ' · ${r.account}'}${r.tests.isEmpty ? '' : ' · 测试：${r.tests}'}'),
            if (r.conversation.isNotEmpty) TextSpan(text: '　打开复审对话', style: TextStyle(color: p.accent)),
          ]), style: small)),
        ),
        if (d.merged case final m?) Padding(padding: const EdgeInsets.only(top: 4), child: Text('已合入 ${m.target}：提交 ${m.head.length < 7 ? m.head : m.head.substring(0, 7)}，${m.target} 现在在 ${m.commit.length < 7 ? m.commit : m.commit.substring(0, 7)}',
            key: ValueKey('merged:${w.id}'), style: small.copyWith(color: p.green, fontWeight: FontWeight.w600))),
        if (landing != null) Theme(data: Theme.of(context).copyWith(dividerColor: Colors.transparent), child: ExpansionTile(
          key: ValueKey('landing:${w.id}'), tilePadding: EdgeInsets.zero, childrenPadding: const EdgeInsets.only(bottom: 4), dense: true,
          title: Text.rich(TextSpan(children: [
            TextSpan(text: '${d.stage == 'merged' ? '已入库' : local ? '分支改动' : '入库'} ${landing.count} 个文件', style: const TextStyle(fontWeight: FontWeight.w600)),
            TextSpan(text: ' +${landing.added}', style: TextStyle(color: p.green)), TextSpan(text: ' −${landing.removed}', style: TextStyle(color: p.red)),
            if (d.loose.isNotEmpty) TextSpan(text: '　不入库 ${d.loose.length} 个（截图、脚本等）', style: TextStyle(color: p.text3, fontSize: 12)),
          ]), style: const TextStyle(fontSize: 13)),
          expandedCrossAxisAlignment: CrossAxisAlignment.start,
          children: [
            for (final f in landing.files) Text('${f.path}  +${f.added} −${f.removed}', style: mono),
            if (d.loose.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text('不入库：${d.loose.join('、')}', style: small)),
            if (d.pending.isNotEmpty) Text('改了没提交：${d.pending.join('、')}', style: small.copyWith(color: p.red)),
          ],
        )),
      ]),
    );
  }

  Widget _worker(LeadTask t, TaskWorker w) {
    final ask = widget.feed.view?.withOlderAsks.where((i) => i.waiting && i.conversationId == w.id).firstOrNull;
    final dependency = t.dependencies?.where((entry) => entry['worker'] == w.id).firstOrNull;
    final options = board.tasks.where((other) => other.project == t.project && other.id != t.id);
    final operations = [
      if (!w.previous && t.active && t.dependencies != null && (dependency != null || options.isNotEmpty))
        _button('设置前置任务', () async {
          final choice = await _choose(context, '仅影响这个分工的后续推进', {
            '': '无需等待', for (final other in options) other.id: other.title,
          });
          if (choice != null && mounted) await _act(t, 'depends', {'conversation':w.id, 'dependency':choice});
        }),
      if (!w.previous && t.active && ask != null)
        TextButton(onPressed: () => widget.decide(ask.id), child: const Text('处理决定')),
      if (board.lessons != null && w.delegated && !w.previous && t.active)
        _button('我来接管',()=>_act(t,'takeover',{'conversation':w.id,if(w.control.isNotEmpty)'control':w.control})),
      if (w.linkedOnly && !w.previous && t.active && w.state != 'missing')
        _button('交给领航跟进', () => _act(t, 'delegate', {'conversation': w.id,if(w.control.isNotEmpty)'control':w.control})),
      if (w.canHandoff && !w.previous && t.active && !t.arranging)
        _button('交接到新对话', () => _handoff(t, w)),
    ];
    final meta = [
      if (dependency != null) Text(dependency['reason'] as String),
      if (w.branch.isNotEmpty) Text('独立分支 · ${w.branch}'),
      for (final (index, step) in w.steps.indexed) Text('${index + 1}. $step'),
      if (w.check.isNotEmpty) Text('验收要求 · ${w.check}'),
      if (!w.previous && w.failure.isNotEmpty) Text(w.failure),
      if (w.previous && w.result.isNotEmpty) SelectableText(w.result),
      if (operations.isNotEmpty) Wrap(children: operations),
    ];
    return Column(key: ValueKey('worker:${w.id}'), children: [
      ListTile(
        dense: true, contentPadding: const EdgeInsets.symmetric(horizontal: 12),
        leading: _kind(Icons.forum_outlined),
        title: Text(w.name, maxLines: 2, overflow: TextOverflow.ellipsis),
        subtitle: Text([if (w.dispatched) '领航派发',w.project,w.account].where((s)=>s.isNotEmpty).join(' · '),
          maxLines: 1, overflow: TextOverflow.ellipsis),
        trailing: Row(mainAxisSize: MainAxisSize.min, children: [
          _hint(w.label), if (w.state != 'missing') const Icon(Icons.chevron_right, size: 18),
        ]),
        onTap: w.state == 'missing' ? null : () => widget.open(w.id),
      ),
      if (meta.isNotEmpty) ExpansionTile(
        dense: true, visualDensity: VisualDensity.compact,
        title: _hint('分工与操作'), expandedCrossAxisAlignment: CrossAxisAlignment.stretch,
        childrenPadding: const EdgeInsets.fromLTRB(16, 4, 16, 12), children: meta),
    ]);
  }

  /// 「⋯」: what the user does by hand, so a task never stays stuck on what goes by itself.
  Future<void> _options(LeadTask t) async {
    final done = t.status == 'done', suggestion = t.status == 'suggested';
    final waiting = t.ciWait['status'] == 'waiting';
    final key = await _choose(context, '手工操作', {
      if (t.canFinish && !suggestion && !done) 'done': waiting ? '直接算完成并取消等待' : '直接算完成',
      if (t.active && t.recoverVersion.isNotEmpty) 'recover': '归并失败重试',
      if (t.active && t.canVerify) 'verify': '再核对一次',
      if (!t.waitOnly && t.active && !t.stopped) 'stop': waiting ? '停下任务并取消测试等待' : '停下这件任务（正在跑的对话也停下）',
      if (t.active) 'pause': t.paused ? '恢复自动推进' : '暂停自动推进（正在跑的对话照常做完）',
      if (!t.waitOnly && (t.active || suggestion) && t.running == 0 && !t.arranging) 'later': suggestion ? '先记下' : waiting ? '放到稍后并取消等待' : '放到稍后',
      if (suggestion) 'ignore': '忽略',
      if (done && !t.waitOnly) 'reopen': '重新打开',
      'rename': '改名',
      if (!t.waitOnly) 'move': '移动到频道',
    });
    if (!mounted || key == null) return;
    if (key == 'recover') {
      final workers = t.workers.where((w) => !w.previous);
      final target = workers.where((w) => w.failure.isEmpty).singleOrNull;
      if (target == null) return;
      final failed = workers.where((w) => w.failure.isNotEmpty).map((w) => '${w.name} · ${w.id}').join('\n');
      final decision = await _choose(context,
        '这些对话是同一分工的重复尝试吗？\n$failed\n继续核对：${target.name} · ${target.id}\n'
        '仅归并未开工且分支无改动的尝试。保留分支、记录和验收要求，不合并代码。',
        {'cancel': '取消', 'recover': '确认归并'});
      if (mounted && decision == 'recover') {
        await _act(t, 'recover', {'version': t.recoverVersion});
      }
    } else if (key == 'rename') {
      final title = await _prompt(context, '修改任务名称', initial: t.title);
      if (mounted && title != null) await _act(t, 'rename', {'title': title});
    } else if (key == 'move') {
      final id = await _choose(context, '移动到频道 · 原执行项目不变', channels);
      if (mounted && id != null) await _act(t, 'move', {'channel': id});
    } else if (key == 'done') {
      await _finish(t);
    } else if (key == 'pause') {
      await _act(t, 'pause', {'paused': !t.paused});
    } else if (key == 'stop') {
      final sure = await confirmAction(context, '停下这件任务？', '正在运行中的对话也会被中断，需要时可以之后重新启动或继续。', action: '停下', danger: true);
      if (mounted && sure) await _act(t, 'stop');
    } else {
      await _act(t, key);
    }
  }

  // Each update may prepend a record. Give the same note its tile back, and
  // compensate for content inserted above the reader after layout.
  final _records = <(String, String, int), GlobalKey>{};
  LeadTask? _lastDetail;

  void _holdRecord() {
    for (final key in _records.values) {
      final context = key.currentContext;
      if (context == null) continue;
      final scrollable = Scrollable.of(context);
      final position = scrollable.position;
      if (position.pixels <= 0 || position.isScrollingNotifier.value) return;
      final box = context.findRenderObject() as RenderBox;
      final viewport = scrollable.context.findRenderObject() as RenderBox;
      final top = box.localToGlobal(Offset.zero, ancestor: viewport).dy;
      if (top + box.size.height <= 0 || top >= viewport.size.height) continue;
      final screenY = box.localToGlobal(Offset.zero).dy;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || key.currentContext == null || !box.attached || position.isScrollingNotifier.value) return;
        final delta = box.localToGlobal(Offset.zero).dy - screenY;
        if (delta.abs() > 0.5) {
          position.jumpTo((position.pixels + delta).clamp(position.minScrollExtent, position.maxScrollExtent));
        }
      });
      break;
    }
  }

  static const _kinds = {'you': '你', 'lead': '领航', 'check': '核对'};

  /// 决定与更新: each line with when, by whom, and the evidence a check went by folded under it.
  List<Widget> _history(LeadTask t) {
    if (_lastDetail?.id != t.id) {
      _records.clear();
    } else if (_lastDetail != t) {
      _holdRecord();
    }
    _lastDetail = t;
    final counts = <(String, String), int>{};
    final keys = [
      for (final n in t.history)
        (n.at, n.text, counts.update((n.at, n.text), (i) => i + 1, ifAbsent: () => 0)),
    ];
    final live = keys.toSet();
    _records.removeWhere((key, _) => !live.contains(key));
    final p = context.palette;
    return [
      for (final (i, note) in t.history.indexed)
        Padding(
          key: _records.putIfAbsent(keys[i], GlobalKey.new),
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              if (DateTime.tryParse(note.at) case final time?) _hint(wallTime(time).toString().substring(5, 16)),
              const SizedBox(width: 8),
              Text(_kinds[note.kind] ?? '', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600,
                color: note.kind == 'you' ? p.amber : note.kind == 'check' ? p.accent : p.text2)),
            ]),
            note.evidence.isEmpty
              ? Text(note.text)
              : ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  title: Text(note.text),
                  subtitle: Text(note.text == '领航建议' ? '看来源' : '依据'),
                  children: [SelectableText(note.evidence)],
                ),
          ]),
        ),
    ];
  }

  // Some imported tasks only have a project name as their title.
  String _taskTitle(LeadTask t) {
    if (t.title != t.project && t.title != board.channel(t.channel)?.name) return t.title;
    final worker = t.workers.where((w) => !w.previous).singleOrNull;
    return worker == null || worker.name.isEmpty || worker.state == 'missing' ? t.title : worker.name;
  }

  TextEditingController _draft(String key, [String initial = '']) => _drafts.putIfAbsent(key, () => TextEditingController(text: initial));

  /// What was last said in the task from its page, and its answer: as it is written while the run on it goes on, then as the
  /// task's conversation recorded it (the first of 领航's lines of 决定与更新 after the words).
  Widget? _talk(LeadTask t) {
    final view = widget.feed.view!;
    final said = view.items.where((i) => i.type == 'user' && i.taskId == t.id).lastOrNull;
    if (said == null) return null;
    final turn = view.activeIn('').where((r)=>r.id==(said.into.isNotEmpty ? said.into : said.id)).firstOrNull;
    final answering = turn!=null;
    final at = said.at?.toUtc().toIso8601String() ?? '';
    final request = said.into.isNotEmpty ? said.into : said.id;
    final answer = view.items.where((i) => (i.type == 'lead' || i.type == 'note') && i.requestId == request).lastOrNull;
    final legacy = !view.items.any((i) => i.taskId == t.id && i.requestId.isNotEmpty);
    final live = answering ? turn.draft
        : answer?.text ?? (legacy ? t.history.where((n) => n.kind == 'lead' && n.at.compareTo(at) >= 0 && n.text != said.text).lastOrNull?.text : null);
    final p = context.palette;
    return Padding(
      key: const ValueKey('taskTalk'),
      padding: const EdgeInsets.only(top: 16),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Align(alignment: Alignment.centerRight, child: Container(
          constraints: const BoxConstraints(maxWidth: 300),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(14)),
          child: Text(said.text))),
        if (live != null) ...[
          const SizedBox(height: 8),
          _hint(answering ? '这件任务的会话 · 正在回' : '这件任务的会话'),
          if (answering && live.isEmpty)
            Text(turn.step.isNotEmpty ? turn.step : '在想…')
          else
            StreamingAnswer(text: live, live: answering, immediate: true, onConversation: widget.open),
        ],
      ]),
    );
  }

  Future<void> _watchTask(LeadTask t) async {
    final mode = await _choose(context, '巡查范围 · 需开启领航和巡查', {
      'off': '关闭',
      'observe': '只记录本地进展',
      'read': '只读检查公开 PR 和 CI',
      if (t.resultOnly && t.workers.where((w) => !w.previous && !w.linkedOnly && w.delivery != null).length == 1)
        'repair': '允许原对话在独立分支修复 CI 失败',
    });
    if (mode == null || !mounted) return;
    if (mode == 'off') return _act(t, 'watch', {'mode': mode});
    String? url = '';
    if (mode != 'observe') {
      url = await _prompt(
        context,
        '公开 GitHub PR 地址',
        initial: t.watch['url'] ?? '',
        hint: mode == 'repair' ? '将联网。每个提交最多自动修复一次，消耗任务预算，不授权推送和合并。' : '无凭证访问 GitHub，仅在 8 至 22 点提醒变化。',
      );
      if (url == null || !mounted) return;
    }
    final dep = await _choose(context, '选择关注的任务（仅观察）', {
      '': '无',
      for (final other in board.tasks.where((item) => item.project == t.project && item.id != t.id))
        other.id: other.title,
    });
    if (dep != null && mounted) await _act(t, 'watch', {'mode': mode, 'url': url, 'dependency': dep});
  }

  Future<void> _lesson(LeadTask t, {Map<String, dynamic>? entry, String draft = ''}) async {
    final value = await _prompt(
      context,
      '项目经验',
      initial: entry?['text'] ?? draft,
      limit: 300,
      hint: '保存到本项目，仅用于规划和验收，不授予权限。',
    );
    if (!mounted || value == null || value.isEmpty) return;
    final account = await _choose(context, '派发偏好 · 用户点名和已有设置优先', {
      '': '沿用派发设置',
      for (final a in board.accounts[t.project] ?? const <String>[]) a: a,
    });
    if (account == null || !mounted) return;
    final match = account.isEmpty
        ? (entry?['match'] as String? ?? '')
        : await _prompt(context, '任务匹配词', initial: entry?['match'] ?? '', limit: 60, hint: '命中时优先选择有额度的非按量计费账号');
    if (match == null || !mounted) return;
    final model = account.isEmpty
        ? ''
        : await _prompt(context, '模型 ID（可选）', initial: entry?['model'] ?? '', limit: 120, hint: '留空使用账号默认模型');
    if (model != null && mounted) {
      await _act(t, 'lesson', {
        'text': value,
        'match': match,
        'model': model,
        'account': account,
        if (entry?['id'] == null && entry?['sources'] is List) 'proposal': (entry!['sources'] as List).join(','),
        'lesson': entry?['id'],
        'base': entry?['version'],
      });
    }
  }

  // Connections and automatic read access are granted on desktop. A paired
  // device can inspect the exact target and approve just this one reply.
  Widget _discussion(LeadTask t, Map<String,dynamic> s) {
    Future<void> act(String op,[Map<String,dynamic> data=const {}]) =>
        _act(t,'source.$op',{'source':s['id'],...data});
    final events=(s['events'] as List?) ?? const [];
    return ExpansionTile(
      title: Text("${s['label']} · 外部讨论 ${events.length}"),
      children: [
        if (s['error'] case final String error) _hint(error),
        if (s['url'] case final String url when url.isNotEmpty) _hint(url),
        Wrap(children:[
          _button('同步',()=>act('pull')),
          _button(s['muted']==true?'恢复提醒':'静默记录',()=>act('mute',{'muted':s['muted']!=true})),
          _button('解除关联',()async{
            if(await _choose(context,'同时移除本机的讨论摘要？',{'yes':'解除','no':'取消'})=='yes' && mounted) await act('unbind');
          }),
        ]),
        for (final e in events)
          ExpansionTile(
            title: Text((const {'sent':'已发送','unknown':'发送未确认，请核查','sending':'发送中','dismissed':'已忽略'})[e['status']] ?? e['suggestion']),
            subtitle:Text(e['text'],maxLines:2,overflow:TextOverflow.ellipsis),
            children:[
              SelectableText(e['text']),
              _hint("原线程 · ${e['thread']}"),
              _hint(e['reply']==null?'回复草稿':'回复记录'),
              SelectableText(e['draft']),
              if (e['status']=='new') Wrap(children:[
                _button('忽略',()=>act('dismiss',{'event':e['key'],'version':e['version']})),
                if(e['preview']!=null && !t.paused && !t.stopped)
                  _button('审阅并回复',()async{
                    final target=e['preview'];
                    final server=widget.feed.view?.tools.where((x)=>x.id==target['server']).firstOrNull;
                    final reply=await _prompt(context,'审阅回复',initial:e['draft'],limit:3000,label:'下一步');
                    if(!mounted || reply==null || reply.trim().isEmpty) return;
                    final choice=await _choose(context,"${server?.name??target['server']} · ${target['name']}\n${target['args']}\n$reply",{'cancel':'取消','send':'确认发送'});
                    if(mounted && choice=='send') await act('send',{'event':e['key'],'version':e['version'],'confirm':true,'reply':reply});
                  }),
              ]),
            ],
          ),
      ],
    );
  }

  List<Widget> _followUp(LeadTask t) {
    final lessons = board.lessons?.where((l) => l['project'] == t.project).toList();
    if (lessons == null || t.project.isEmpty) return [];
    final watch = t.watch;
    final kind = watch['repairHeld'] == true ? '修复已暂停' : const {'observe': '仅记录', 'read': '只读', 'repair': '分支修复'}[watch['mode']];
    return [
      for(final source in t.sources) _discussion(t,source),
      if (t.ciWait.isNotEmpty) ...[
        _hint('只读跟进 · ${t.ciWait["result"] ?? t.ciWait["label"]}'),
        if (t.active && t.ciWait['status'] == 'waiting')
          _button('取消等待', () => _act(t, 'cancel-wait', {'wait': t.ciWait['id']})),
      ],
      if (t.active && !t.waitOnly) ...[
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [Text('任务巡查 · ${kind ?? "未设置"}'), _button('设置巡查', () => _watchTask(t))],
        ),
        if (watch['url'] case final String url when url.isNotEmpty) _hint(url),
        if (watch['events'] case final List events)
          for (final e in events) _hint('${e["text"]}\n${e["source"]=="github"?"GitHub":"本地"} · ${e["preview"]}')
        else if (watch['signals'] case final List lines)
          for (final line in lines) _hint(line.toString()),
      ],
      ExpansionTile(
        tilePadding: EdgeInsets.zero,
        title: Text('项目经验 · ${lessons.length}'),
        children: [
          if (t.learning.isNotEmpty)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(t.learning['why'] as String),
              subtitle: Text([t.learning['text'],t.learning['model'],'审阅建议'].whereType<String>().join(' · ')),
              onTap: () => _run(() => _lesson(t, entry:t.learning)),
            ),
          for (final l in lessons)
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(l['text']),
              subtitle: Text(
                [
                  '来自 ${board.tasks.where((x) => x.id == l["source"]).firstOrNull?.title ?? "历史任务"}',
                  if (l['stale'] != null) '已停用 · ${l["stale"]}',
                  if (l['match'] != null) l['match'],
                  if (l['account'] != null) l['account'],
                  if (l['model'] != null) l['model'],
                ].join(' · '),
              ),
              onTap: () => _run(() => _lesson(t, entry: l)),
              trailing: IconButton(
                tooltip: '删除经验',
                icon: const Icon(Icons.delete_outline),
                onPressed: () => _run(() async {
                  final confirmed = await _choose(context, '删除这条项目经验？', {'cancel': '取消', 'yes': '删除'});
                  if (mounted && confirmed == 'yes') {
                    await _act(t, 'lesson', {'lesson': l['id'], 'base': l['version'], 'remove': true});
                  }
                }),
              ),
            ),
          for (final s in t.suggestions.where((s) => !lessons.any((l) => l['text'] == s)))
            ListTile(
              contentPadding: EdgeInsets.zero,
              title: Text(s),
              subtitle: const Text('审阅建议'),
              onTap: () => _run(() => _lesson(t, draft: s)),
            ),
          _button('新增项目经验', () => _lesson(t)),
        ],
      ),
    ];
  }

  List<Widget> _acceptance(LeadTask t) {
    const labels = {
      'manual': '待你确认',
      'pending': '待验证',
      'passed': '已通过',
      'failed': '待修复',
      'deferred': '已延期',
      'open': '待修复',
      'checking': '复核中',
      'verified': '已验证',
      'reopened': '再次出现',
    };
    final passed = t.criteria.where((c) => c['status'] == 'passed').length;
    final total = t.criteria.where((c) => c['status'] != 'deferred').length;
    return [
      if (t.risk.isNotEmpty) _hint('变更风险 · ${t.risk.toSet().join("、")}'),
      if (t.criteria.isNotEmpty)
        ExpansionTile(
          tilePadding: EdgeInsets.zero,
          title: Text('验收清单 · 已通过 $passed / $total'),
          children: [
            for (final c in t.criteria)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('${c["id"]} · ${labels[c["status"]]}　${c["title"]}'),
                subtitle: c['evidence']==null ? null : Text([
                  c['evidence'], if(c['source'] case final Map source) [
                    source['label'], for(final r in (source['runs'] as List? ?? const [])) "${r['test']} · ${r['status']}", if(source['conversation']!=null) source['version'], if(source['conversation']!=null) '查看依据 ›'
                  ].whereType<String>().join(' · ')
                ].join('\n')),
                onTap: c['source']?['conversation'] is String ? ()=>widget.open(c['source']['conversation']) : null,
                trailing: t.active && c['status'] != 'manual'
                    ? _button(
                        c['status'] == 'deferred' ? '恢复验收' : '本轮延期',
                        () => _act(t, 'criterion', {'item': c['id'], 'defer': c['status'] != 'deferred'}),
                      )
                    : null,
              ),
          ],
        ),
      if (t.issues.isNotEmpty)
        ExpansionTile(
          tilePadding: EdgeInsets.zero,
          title: Text('复审问题 · ${t.issues.where((i) => i["status"] != "verified").length} 项待验证'),
          children: [
            for (final i in t.issues)
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('${labels[i["status"]]} · ${i["detail"]}'),
                subtitle: Text(
                  [for (final e in i['events']) '${e["version"]} · ${labels[e["state"]]} ${e["evidence"]}'].join('\n'),
                ),
              ),
          ],
        ),
    ];
  }

  // Changing sections never changes the task, draft, or delivery version.
  Widget _detail(LeadTask t) {
    final current = t.workers.where((w) => !w.previous).toList();
    final done = t.status == 'done', later = t.status == 'later', suggestion = t.status == 'suggested';
    final ask = t.active ? widget.feed.view?.withOlderAsks.where((i) => i.waiting && (i.taskId.isNotEmpty ? i.taskId == t.id : t.conversations.contains(i.conversationId))).firstOrNull : null;
    final p = context.palette;
    final waits = t.needsDecision || t.status == 'wait';
    // One colour for a task wherever it shows (its chip in the thread, its row in the list, here): [taskColour].
    final color = taskColour(context, t);
    final finished = t.steps.where((s) => s.state == 'done').length;
    final meta = [
      if (t.steps.isNotEmpty) '第 ${(finished + 1).clamp(1, t.steps.length)} / ${t.steps.length} 步',
      if (t.active || done) '推进了 ${t.rounds} 轮',
      if (t.cost.isNotEmpty) '花费 ${t.cost}',
      if (t.usage != null && t.usage!.text.isNotEmpty) (t.usage!.text.startsWith('用量') ? t.usage!.text : '用量 ${t.usage!.text}'),
      current.isNotEmpty ? '${current.length} 个对话' : t.active || done ? '领航自己做的' : '',
    ].where((s) => s.isNotEmpty).join(' · ');
    final action = t.primary ?? (t.phase=='ask' ? 'decide' : t.phase=='accept' && t.canFinish ? 'finish'
        : t.phase=='held' && t.paused ? 'resume' : t.phase=='held' && t.canVerify ? 'verify' : '');
    final List<Widget> actions = suggestion ? [_button('忽略', () => _act(t, 'ignore')), _button('交给领航', () => _start(t), primary: true)]
      : t.waitOnly && done ? <Widget>[]
      : t.waitOnly && !t.paused && t.ciWait['status'] == 'waiting'
          ? [_button('取消等待', () => _act(t, 'cancel-wait', {'wait': t.ciWait['id']}))]
      : done ? [_button('重新打开', () => _act(t, 'reopen'))]
      : later ? [t.workers.isNotEmpty || t.summary.isNotEmpty ? _button('恢复跟进', () => _act(t, 'resume'), primary: true) : _button('交给领航', () => _start(t), primary: true)]
      : action=='decide' && t.inbox.isEmpty ? [if (ask != null) FilledButton(onPressed: () => widget.decide(ask.id), child: const Text('处理决定'))
          else if (current.where((w) => w.question.isNotEmpty || w.state == 'wait').firstOrNull case final w?) FilledButton(onPressed: () => widget.open(w.id), child: const Text('查看执行对话'))]
      : action=='finish' ? [_button('确认完成', () => _finish(t), primary: true)]
      : action=='resume' ? [_button('恢复自动推进', () => _act(t, 'pause', {'paused': false}), primary: true)]
      : action=='verify' ? [_button('再核对一次', () => _act(t, 'verify'))]
      : const [];
    final heading = TextStyle(fontSize: 13, color: p.text3, fontWeight: FontWeight.w600);
    final budgetKey = 'budget:${t.id}';
    final editing = _drafts.containsKey(budgetKey);
    final reply = _draft('reply:${t.id}');
    final open = _process.contains(t.id);
    final unconfirmed = t.assessment?.unconfirmed ?? '';
    final evidence = t.assessment?.evidence.trim() ?? '';
    final deliveries = current.where((w) => w.delivery != null);
    final areas = ['进展', if (!suggestion) ...['交付与验收', if (t.workers.isNotEmpty) '执行对话', '管理']];
    final area = areas.contains(_area) ? _area : '进展';
    final talk = t.active && area == '进展' ? _talk(t) : null;
    final iosPhoneDetail = !hasRail(context) && iosGlass(context);
    final tones = PhoneTones.of(context);
    return Column(key: ValueKey(t.id), children: [
      if (!iosPhoneDetail)
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 2, 4, 0),
          child: Row(children: [
            IconButton(tooltip: '返回列表', onPressed: closeDetail, icon: const Icon(Icons.arrow_back)),
            Expanded(child: Text(board.channel(t.channel)?.name ?? '未分类', maxLines: 1, overflow: TextOverflow.ellipsis,
              style: TextStyle(color: context.palette.text2, fontWeight: FontWeight.w500))),
            IconButton(tooltip: t.pinned ? '取消置顶' : '置顶', onPressed: busy ? null : () => togglePin(t),
              icon: Icon(t.pinned ? Icons.push_pin : Icons.push_pin_outlined, size: 19)),
            IconButton(tooltip: '手工操作', onPressed: busy ? null : () => openOptions(t), icon: const Icon(Icons.more_horiz)),
          ]),
        ),
      Expanded(child: ListView(
        key: ValueKey(area),
        padding: const EdgeInsets.fromLTRB(16, 4, 16, 20),
        children: [
          const SizedBox(height: 4),
          Wrap(crossAxisAlignment: WrapCrossAlignment.center, children: [
            StatusPill(label: t.label, colour: color, size: 13),
            if (t.active && t.paused && !t.stopped) ...[const SizedBox(width: 10), Text('自动推进已暂停', style: TextStyle(fontSize: 12, color: p.amber, fontWeight: FontWeight.w600))],
            if (t.updated != null) ...[const SizedBox(width: 10), _hint('${relativeTime(t.updated!)}更新')],
          ]),
          const SizedBox(height: 10),
          Text(_taskTitle(t), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontSize: 25, height: 1.25, fontWeight: FontWeight.w700, letterSpacing: -0.5)),
          if (t.active && t.activity.isNotEmpty)
            _hint([t.deliveryStatus, t.activity, t.needsDecision ? '有待决定事项' : t.ready ? '请验收' : ''].where((s) => s.isNotEmpty).toSet().join(' · ')),
          if (t.outcome.isNotEmpty) Text('交付要求 · ${t.outcome}'),
          if (areas.length > 1) Padding(
            padding: const EdgeInsets.symmetric(vertical: 12),
            child: iosGlass(context)
                ? SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Container(
                      padding: const EdgeInsets.all(3),
                      decoration: BoxDecoration(
                        color: tones.surface,
                        borderRadius: BorderRadius.circular(18),
                        border: Border.all(color: tones.edge, width: .8),
                      ),
                      child: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          for (final name in areas)
                            GlassPress(
                              scale: 0.96,
                              child: Material(
                                color: area == name
                                    ? (tones.dark ? Colors.white.withValues(alpha: .14) : Colors.black.withValues(alpha: .07))
                                    : Colors.transparent,
                                borderRadius: BorderRadius.circular(15),
                                child: InkWell(
                                  borderRadius: BorderRadius.circular(15),
                                  onTap: () => setState(() => _area = name),
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(horizontal: 13, vertical: 7),
                                    child: Text(
                                      name,
                                      style: TextStyle(
                                        fontSize: 13.5,
                                        fontWeight: area == name ? FontWeight.w600 : FontWeight.w500,
                                        color: area == name ? p.text : p.text2,
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                        ],
                      ),
                    ),
                  )
                : Wrap(spacing: 4, runSpacing: 4, children: [
                    for (final name in areas) TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: const Size(0,36),
                        padding: const EdgeInsets.symmetric(horizontal: 9),
                        backgroundColor: area == name ? p.fill : null,
                        foregroundColor: area == name ? p.accent : p.text2,
                        textStyle: const TextStyle(fontSize:13, fontWeight:FontWeight.w600),
                      ),
                      onPressed: () => setState(() => _area = name),
                      child: Text(name),
                    ),
                  ]),
          ),
          if (area == '交付与验收') ...[
          ..._acceptance(t),
          if (t.decisions.isNotEmpty) ExpansionTile(
            tilePadding: EdgeInsets.zero,
            title: Text('后续要求与决定（${t.decisions.length}）'),
            children: [for (final decision in t.decisions) Align(alignment: Alignment.centerLeft, child: Text(decision))],
          ),
          if (t.goal.isNotEmpty && t.goal != t.title && t.goal != t.outcome) _hint(t.goal),
          if (deliveries.isNotEmpty) ...[
            Text('交付', style: heading),
            const SizedBox(height: 8),
            for (final w in deliveries) _delivery(w, t.resultOnly),
            const SizedBox(height: 10),
          ],
          if (evidence.isNotEmpty) _hint(evidence)
          else if (t.criteria.isEmpty && t.issues.isEmpty && t.outcome.isEmpty && deliveries.isEmpty && t.deliverables.isEmpty)
            _hint('还没有可查看的交付记录。'),
          if (t.deliverables.isNotEmpty) _box([for (final file in t.deliverables) _deliverable(file)]),
          ] else if (area == '执行对话') ...[
            _box([for (final w in [...current, ...t.workers.where((w) => w.previous)]) _worker(t, w)]),
          ] else if (area == '管理') ...[
            _hint(meta),
            if (t.usage != null && t.usage!.detail.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 4),
                child: Text(
                  t.usage!.detail,
                  key: const ValueKey('taskUsageDetail'),
                  style: TextStyle(
                    fontSize: 12.5,
                    color: (t.usage!.status == 'missing' || t.usage!.status == 'partial') ? p.amber : p.text2,
                  ),
                ),
              ),
              if (!t.waitOnly && (t.active || later)) ...[
                const SizedBox(height: 16),
                Text('设置', style: heading),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  runSpacing: 6,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    if (!editing) ...[
                      Text('预算 ${t.rounds} / ${t.budget} 轮${t.spent ? '，用完了' : ''}'),
                      if (t.active) TextButton(onPressed: () => setState(() => _draft(budgetKey, '${t.budget}')), child: const Text('改预算')),
                    ] else ...[
                      Text('已用 ${t.rounds} 轮，预算'),
                      SizedBox(width: 68, child: TextField(key: const ValueKey('taskBudget'), controller: _drafts[budgetKey], keyboardType: TextInputType.number)),
                      const Text('轮'),
                      TextButton(onPressed: () => setState(() => _drafts.remove(budgetKey)?.dispose()), child: const Text('取消')),
                      _button('保存', () async {
                        final value = _drafts[budgetKey]?.text.trim() ?? '';
                        await _act(t, 'budget', {'budget': int.tryParse(value) ?? value});
                        if (mounted) setState(() => _drafts.remove(budgetKey)?.dispose());
                      }, primary: true),
                    ],
                  ],
                ),
              ],
            ..._followUp(t),
          ] else ...[
          if (t.outcome.isEmpty && t.goal.isNotEmpty && t.goal != t.title) _hint(t.goal),
      for (final item in t.inbox)
        ListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(item['title'] is String && item['title'].trim().isNotEmpty ? item['title'] : '处理决定'),
          subtitle: Text([item['label'],item['context']].whereType<String>().where((s)=>s.isNotEmpty).join(' · ')),
          onTap: () => widget.decide(item['id']),
        ),
          if (t.summary.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: SelectableText(t.summary, style: const TextStyle(fontSize: 15, height: 1.55))),
          if (unconfirmed.isNotEmpty) Container(
            margin: const EdgeInsets.only(top: 10),
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(SoftLook.blockRadius)),
            child: Text.rich(TextSpan(children: [
              TextSpan(text: '未确认　', style: TextStyle(color: p.amber, fontWeight: FontWeight.w600)),
              TextSpan(text: unconfirmed),
            ]))),
          const SizedBox(height: 14),
          if (actions.isNotEmpty || t.phase == 'held' || t.phase == 'accept') Container(
            key: const ValueKey('taskNext'),
            padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
            decoration: BoxDecoration(color: waits ? Color.alphaBlend(context.soft.emberSoft, p.surface) : p.surface,
              borderRadius: BorderRadius.circular(SoftLook.cardRadius), boxShadow: waits ? null : context.soft.lift),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('下一步', style: TextStyle(fontSize: 12.5, color: waits ? p.amber : p.text3, fontWeight: FontWeight.w700)),
              const SizedBox(height: 3),
              Text(t.guide),
              if (t.phase == 'ask' && t.line.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(t.line, style: const TextStyle(fontWeight: FontWeight.w600))),
              if (t.next.isNotEmpty && (t.active || later)) Padding(padding: const EdgeInsets.only(top: 4), child: _hint('接下来：${t.next}')),
              if (actions.isNotEmpty) ...[const SizedBox(height: 10), Wrap(alignment: WrapAlignment.end, spacing: 8, children: actions)],
            ])),
          const SizedBox(height: 18),
          if (t.deliverables.isNotEmpty) ...[
            Text('成果', style: heading),
            const SizedBox(height: 8),
            _box([for (final file in t.deliverables) _deliverable(file)]),
          ],
          if (!suggestion) ...[
            const SizedBox(height: 12),
            Material(
              color: p.surface,
              borderRadius: BorderRadius.circular(18),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                key: const ValueKey('taskProcess'),
                onTap: () => setState(() => open ? _process.remove(t.id) : _process.add(t.id)),
                child: Padding(padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 13), child: Row(children: [
                  const Text('工作记录', style: TextStyle(fontWeight: FontWeight.w600)),
                  const SizedBox(width: 10),
                  Expanded(child: Text(meta.isEmpty ? '还没有开工' : meta, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13, color: p.text2))),
                  Icon(open ? Icons.expand_more : Icons.chevron_right, size: 18, color: p.text3),
                ])),
              ),
            ),
            if (open) ...[
              if (t.steps.isNotEmpty) ...[
                const SizedBox(height: 16),
                Text('步骤', style: heading),
                const SizedBox(height: 8),
                _box([for (final s in t.steps) ListTile(
                  dense: true,
                  tileColor: s.state == 'you' || s.state == 'fail' ? context.soft.emberSoft : null,
                  leading: Icon(switch (s.state) { 'done' => Icons.check_circle, 'fail' => Icons.cancel_outlined, 'doing' => Icons.timelapse, 'you' => Icons.error_outline, _ => Icons.radio_button_unchecked },
                    size: 20, color: switch (s.state) { 'done' => p.text, 'fail' || 'you' => p.amber, 'doing' => p.accent, _ => p.text3 }),
                  title: Text(s.text, style: TextStyle(fontWeight: s.state == 'todo' ? FontWeight.normal : FontWeight.w600)),
                  subtitle: Text([s.who, if (s.state != 'done') s.label, if (s.note.isNotEmpty) s.note].join(' · ')),
                )]),
              ],
              const SizedBox(height: 16),
              Text('决定与更新', style: heading),
              if (t.history.isEmpty) _hint('还没有记录。') else ..._history(t),
            ],
          ],
          ?talk,
          ],
        ],
      )),
      if (t.active) SafeArea(top: false, child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 6, 16, 10),
        child: iosGlass(context)
            ? Glass(
                radius: 24,
                padding: const EdgeInsets.fromLTRB(16, 3, 5, 3),
                child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  Expanded(child: TextField(
                    key: const ValueKey('taskReply'),
                    controller: reply,
                    minLines: 1, maxLines: 5,
                    decoration: InputDecoration(hintText: '补要求、问进展，直接说', hintStyle: TextStyle(color: p.text3), filled: false,
                      border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, disabledBorder: InputBorder.none,
                      contentPadding: const EdgeInsets.symmetric(vertical: 11)),
                  )),
                  IconButton(tooltip: '发给这件任务', icon: const Icon(Icons.arrow_upward_rounded, size: 20),
                    style: IconButton.styleFrom(backgroundColor: p.ink, foregroundColor: p.inkText, disabledBackgroundColor: p.fill),
                    onPressed: busy ? null : () => _run(() async {
                      final words = reply.text.trim();
                      if (words.isEmpty) return;
                      await _act(t, 'reply', {'text': words});
                      if (mounted && reply.text.trim() == words) reply.clear();
                    })),
                ]),
              )
            : Container(
                padding: const EdgeInsets.fromLTRB(18, 4, 5, 4),
                decoration: BoxDecoration(color: p.surface, borderRadius: BorderRadius.circular(24), boxShadow: context.soft.lift),
                child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                  Expanded(child: TextField(
                    key: const ValueKey('taskReply'),
                    controller: reply,
                    minLines: 1, maxLines: 5,
                    decoration: InputDecoration(hintText: '补要求、问进展，直接说', hintStyle: TextStyle(color: p.text3), filled: false,
                      border: InputBorder.none, enabledBorder: InputBorder.none, focusedBorder: InputBorder.none, disabledBorder: InputBorder.none,
                      contentPadding: const EdgeInsets.symmetric(vertical: 12)),
                  )),
                  IconButton(tooltip: '发给这件任务', icon: const Icon(Icons.arrow_upward_rounded, size: 20),
                    style: IconButton.styleFrom(backgroundColor: p.ink, foregroundColor: p.inkText, disabledBackgroundColor: p.fill),
                    onPressed: busy ? null : () => _run(() async {
                      final words = reply.text.trim();
                      if (words.isEmpty) return;
                      await _act(t, 'reply', {'text': words});
                      if (mounted && reply.text.trim() == words) reply.clear();
                    })),
                ]),
              ),
      )),
    ]);
  }

  void closeDetail() {
    setState(() => detail = '');
    widget.onSelectTask?.call('');
  }

  void togglePin(LeadTask t) {
    if (busy) return;
    _run(() => _act(t, 'pin'));
  }

  void openOptions(LeadTask t, [BuildContext? anchor]) {
    if (busy) return;
    _run(() => _options(t));
  }
  /// The tasks whose 过程 is open, kept while the page lives.
  final _process = <String>{};
  final _drafts = <String, TextEditingController>{};
  final _folded = <String>{};
  final _search = TextEditingController();
  bool searching = false;
  TextEditingController get goal =>
      _drafts.putIfAbsent(widget.channel, () => TextEditingController());

  @override
  void dispose() {
    for (final draft in _drafts.values) {
      draft.dispose();
    }
    _search.dispose();
    super.dispose();
  }

  void selectTask(String id) {
    final task = board.tasks.where((t) => t.id == id).firstOrNull;
    setState(() {
      detail = id;
      _area = '进展';
      if (task != null) bucket = _bucketOf(task);
    });
    widget.onSelectTask?.call(id);
  }

  @override
  void didUpdateWidget(LeadBoardPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.channel != widget.channel || oldWidget.tab != widget.tab) {
      bucket = '进行中';
      detail = '';
      _folded.clear();
      _search.clear();
      searching = false;
    }
    if (widget.tab == '任务' && oldWidget.initialTask != widget.initialTask && widget.initialTask != detail) {
      final task = board.tasks.where((t) => t.id == widget.initialTask).firstOrNull;
      if (task == null) {
        detail = '';
      } else {
        _area = '进展';
        detail = task.id;
        bucket = _bucketOf(task);
      }
    }
  }

  Widget _quick() {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 10),
      child: Column(children: [
        TextField(controller: goal, autofocus: goal.text.isEmpty, enabled: !busy, maxLines: 4, minLines: 1,
          decoration: const InputDecoration(hintText: '写下一件事…')),
        const SizedBox(height: 8),
        Row(mainAxisAlignment:MainAxisAlignment.end,children:[
          _button('先记下', () => _create(false)),
          const SizedBox(width:6),
          _button('交给领航', () => _create(true),primary:true),
        ]),
      ]),
    );
  }

  Widget _entry(LeadTask t) {
    final p = context.palette;
    final color = taskColour(context, t);
    final channel = board.channel(t.channel);
    final suggested = t.status == 'suggested';
    // (柔卡: every task is its own white card; one 领航 only suggests is an outline, not yet a card.)
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(SoftLook.cardRadius),
      side: suggested ? BorderSide(color: p.line, width: 1.2) : BorderSide.none,
    );
    return Padding(padding: const EdgeInsets.only(bottom: 10), child: DecoratedBox(
      decoration: ShapeDecoration(shape: shape, shadows: suggested ? null : context.soft.lift),
      child: Material(color: suggested ? Colors.transparent : p.surface, shape: shape, clipBehavior: Clip.antiAlias, child: InkWell(
      onTap: () {
        setState(() {detail = t.id; _area = '进展';});
        widget.onSelectTask?.call(t.id);
      },
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Padding(
              padding: const EdgeInsets.only(top: 5),
              child: Icon(
                t.pinned
                    ? Icons.push_pin_outlined
                    : t.status == 'done'
                    ? Icons.check_circle_outline
                    : t.status == 'run'
                    ? Icons.timelapse
                    : t.status == 'held'
                    ? Icons.pause_circle_outline
                    : Icons.circle,
                size: t.needsDecision || t.status == 'wait' ? 9 : 14,
                color: color,
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _taskTitle(t),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: p.text,
                      fontWeight: FontWeight.w600,
                      fontSize: 15,
                    ),
                  ),
                  if (t.status != 'done' && (t.label.isNotEmpty || t.line.isNotEmpty))
                    Padding(
                      padding: const EdgeInsets.only(top: 3),
                      child: Text(
                        [t.label, t.line].where((s) => s.isNotEmpty).join(' · '),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.text2, fontSize: 13),
                      ),
                    ),
                  const SizedBox(height: 4),
                  Text(
                    [
                      channel == null ? '未分类' : '# ${channel.name}',
                      if (t.updated != null) relativeTime(t.updated!),
                    ].join('  ·  '),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(color: p.text3, fontSize: 12),
                  ),
                ],
              ),
            ),
            Icon(Icons.chevron_right, size: 18, color: p.text3),
          ],
        ),
      ),
    ))));
  }

  Widget _group(String status, List<LeadTask> items) {
    final folded = _folded.contains(status), p = context.palette;
    final phone = !hasRail(context);
    final featured = phone && status == 'wait';
    final rows = featured ? items.skip(1).toList() : items;
    final color = switch (status) {
      'wait' => p.amber,
      'run' => p.accent,
      _ => p.text2,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (!featured || items.length > 1)
        InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: () => setState(() {
            if (folded) {
              _folded.remove(status);
            } else {
              _folded.add(status);
            }
          }),
          child: Padding(
            padding: EdgeInsets.fromLTRB(2, phone ? 18 : 14, 0, phone ? 12 : 8),
            child: Row(
              children: [
                Icon(
                  folded ? Icons.chevron_right : Icons.expand_more,
                  size: 16,
                  color: color,
                ),
                const SizedBox(width: 2),
                Text(
                  '${_labels[status]}  ${items.length}',
                  style: TextStyle(
                    fontWeight: FontWeight.w700,
                    fontSize: phone ? 17 : 13,
                    color: phone && !featured ? p.text : color,
                  ),
                ),
              ],
            ),
          ),
        ),
        if (!folded || (featured && items.length == 1)) ...[
          if (featured) ...[
            SizedBox(height: items.length == 1 ? 20 : 2),
            _DecisionCard(title: _taskTitle(items.first), task: items.first, onTap: () => selectTask(items.first.id)),
            if (rows.isNotEmpty) const SizedBox(height: 12),
          ],
          if (phone && rows.isNotEmpty) _taskRows(rows),
          if (!phone) for (final t in items) _entry(t),
        ],
      ],
    );
  }

  bool _inBucket(LeadTask t,String name) => _bucketOf(t) == name;

  void toggleSearch() => setState(() {
    searching = !searching;
    _search.clear();
  });

  Widget _list(List<LeadTask> tasks) {
    final phone = !hasRail(context);
    final tones = PhoneTones.of(context);
    final p = context.palette;
    final q = _search.text.toLowerCase().trim();
    final visible = tasks.where(
      (t) =>
          _inBucket(t,bucket) &&
          (q.isEmpty ||
              [
                t.title,
                t.summary,
                t.line,
                t.goal,
                ...t.workers.map((w) => w.name),
              ].any((v) => v.toLowerCase().contains(q))),
    );
    final groups = <String, List<LeadTask>>{};
    for (final task in visible) {
      (groups[task.needsDecision?'wait':task.status] ??= []).add(task);
    }
    return ListView(
      key: PageStorageKey('tasks:${widget.channel}:$bucket'),
      padding: phone
          ? EdgeInsets.fromLTRB(
              18,
              tones.ios ? 8 + MediaQuery.paddingOf(context).top : 8,
              18,
              tones.ios ? 20 + MediaQuery.paddingOf(context).bottom : 20,
            )
          : const EdgeInsets.fromLTRB(15, 12, 15, 20),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      children: [
        Row(children:[
          if (phone) ...[
            Text('任务', key: const ValueKey('taskListTitle'),
              style: TextStyle(fontSize: 31, fontWeight: tones.ios ? FontWeight.w700 : FontWeight.w400)),
            const SizedBox(width: 6),
            Expanded(child: Align(alignment: AlignmentDirectional.centerStart, child: TextButton(
              key: const ValueKey('channelPicker'), onPressed: chooseChannel,
              style: TextButton.styleFrom(foregroundColor: p.text3, padding: const EdgeInsets.symmetric(horizontal: 6)),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Flexible(child: Text(board.channel(widget.channel)?.name ?? '全部', maxLines: 1, overflow: TextOverflow.ellipsis)),
                const Icon(Icons.expand_more, size: 16),
              ]),
            ))),
          ] else Expanded(child: Text(board.channel(widget.channel)?.name ?? '我的任务',
            style: const TextStyle(fontSize: 23, fontWeight: FontWeight.w700))),
          IconButton(tooltip:'新任务',icon:Icon(_writing ? Icons.close : Icons.add),
            onPressed:()=>setState(()=>_writing=!_writing)),
        ]),
        SizedBox(height: phone ? 13 : 10),
        if (phone)
          _PhoneFilter(
            bucket: bucket,
            counts: {
              for (final b in ['进行中','稍后','历史','建议'])
                if (b != '建议' || b == bucket || tasks.any((t) => _inBucket(t,b)))
                  b: tasks.where((t) => _inBucket(t,b)).length,
            },
            select: (b) => setState(() { bucket = b; _search.clear(); }),
          )
        else Row(
          children: [
            Expanded(
              child: tones.ios
                  ? Container(
                      padding: const EdgeInsets.all(3),
                      decoration: ShapeDecoration(color: p.fill, shape: const StadiumBorder()),
                      child: LiquidGlassTrack(
                        count: 4,
                        selectedIndex: const ['进行中', '稍后', '历史', '建议'].indexOf(bucket).clamp(0, 3),
                        height: 36,
                        restingColor: context.soft.raised,
                        restingShadow: tones.dark
                            ? null
                            : [BoxShadow(color: Colors.black.withValues(alpha: .06), blurRadius: 5, offset: const Offset(0, 1))],
                        onSelected: (index) => setState(() {
                          bucket = const ['进行中', '稍后', '历史', '建议'][index];
                          _search.clear();
                        }),
                        itemBuilder: (context, index, highlight) {
                          final b = const ['进行中', '稍后', '历史', '建议'][index];
                          return Center(
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 4),
                              child: Text(
                                '$b ${tasks.where((t) => _inBucket(t, b)).length}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 13.5,
                                  color: Color.lerp(p.text2, p.text, highlight),
                                  fontWeight: highlight > 0.5 ? FontWeight.w600 : FontWeight.normal,
                                ),
                              ),
                            ),
                          );
                        },
                      ),
                    )
                  : SoftTrack(children: [
                      for (final b in ['进行中','稍后','历史','建议'])
                        Expanded(
                          child: SoftTab(
                            selected: b == bucket,
                            onTap: () => setState(() {
                              bucket = b;
                              _search.clear();
                            }),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 2),
                              child: Text(
                                '$b ${tasks.where((t) => _inBucket(t,b)).length}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(
                                  fontSize: 13.5,
                                  color: b == bucket ? p.text : p.text2,
                                  fontWeight: b == bucket
                                      ? FontWeight.w600
                                      : FontWeight.normal,
                                ),
                              ),
                            ),
                          ),
                        ),
                    ]),
            ),
            const SizedBox(width: 4),
            IconButton(
              tooltip: '搜索任务',
              icon: Icon(searching ? Icons.close : Icons.search, size: 20),
              onPressed: toggleSearch,
            ),
          ],
        ),
        if (searching)
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: TextField(
              controller: _search,
              autofocus: true,
              onChanged: (_) => setState(() {}),
              decoration: const InputDecoration(hintText: '搜索任务', prefixIcon: Icon(Icons.search, size: 19)),
            ),
          ),
        if (_writing && !searching) _quick(),
        if (groups.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 28),
            child: Center(
              child: Text(
                q.isNotEmpty
                    ? '没有匹配的任务'
                    : switch (bucket) {
                        '建议' => '暂无建议。',
                        '历史' => '已完成的任务会保留在这里。',
                        '稍后' => '先记下的事会放在这里。',
                        _ => '目前没有要跟进的事。',
                      },
                style: TextStyle(color: p.text3),
              ),
            ),
          ),
        for (final status in _labels.keys)
          if (groups.containsKey(status)) _group(status, groups[status]!),
      ],
    );
  }

  Widget _channels(LeadChannel? selected,List<LeadTask> tasks) {
    Widget entry(LeadChannel c) => ListTile(
      leading:Icon(c.automatic?Icons.folder_outlined:Icons.tag),
      title:Text(c.name,maxLines:1,overflow:TextOverflow.ellipsis),
      selected:selected==c,
      onTap:()=>widget.onChannel(c.id),
      trailing:board.projectShortcuts==null?null:IconButton(
        tooltip:'${c.pinned?'取消置顶':'置顶'} · ${c.name}',
        icon:Icon(c.pinned?Icons.push_pin:Icons.push_pin_outlined),
        onPressed:busy?null:()=>_run(() async{
          await _change(c.automatic?'pinProject':'pinChannel',{'channel':c.id,'pinned':!c.pinned});
        }),
      ),
    );
    if(selected!=null) {
      final iosSub = !hasRail(context) && iosGlass(context);
      return ListView(padding:const EdgeInsets.all(16),children:[
      if (!iosSub)
        Row(children:[
          IconButton(tooltip:'返回频道',icon:const Icon(Icons.arrow_back),onPressed:()=>widget.onChannel('')),
          Expanded(child:Text(selected.name,style:Theme.of(context).textTheme.titleLarge)),
          if(!selected.automatic) IconButton(tooltip:'编辑频道',icon:const Icon(Icons.edit_outlined),onPressed:()=>_run(()=>_channel(selected))),
        ])
      else if (!selected.automatic)
        Align(
          alignment: Alignment.centerRight,
          child: TextButton.icon(
            onPressed: () => _run(() => _channel(selected)),
            icon: const Icon(CupertinoIcons.pencil, size: 16),
            label: const Text('编辑频道'),
          ),
        ),
      if(selected.purpose.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(selected.purpose, style: TextStyle(color: context.palette.text2, height: 1.5))),
      Padding(padding: const EdgeInsets.only(top: 6, bottom: 14), child: Text('关联项目 · ${selected.projects.isEmpty ? '未指定' : selected.projects.join('、')}', style: TextStyle(color: context.palette.text3, fontSize: 13))),
      FilledButton(onPressed:()=>widget.openChannel(selected.id),child:const Text('在此频道找领航')),
      const SizedBox(height:20),
      Text('关联任务', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.palette.text3)),
      const SizedBox(height: 8),
      if (tasks.isNotEmpty)
        _box([for (final t in tasks) ListTile(title: Text(t.title), subtitle: Text(t.label), trailing: const Icon(Icons.chevron_right, size: 18), onTap: () => widget.showTask(t.id))])
      else
        Text('这个频道还没有任务', style: TextStyle(color: context.palette.text3)),
    ]);
    }
    return ListView(padding: const EdgeInsets.fromLTRB(15, 10, 15, 24), children:[
      _box([
        ListTile(leading:const Icon(Icons.layers_outlined),title:const Text('全部频道'),trailing:const Icon(Icons.chevron_right,size:18),onTap:()=>widget.openChannel('')),
      ]),
      const SizedBox(height: 14),
      Padding(
        padding: const EdgeInsets.only(left: 4, bottom: 4),
        child: Row(children: [
          Expanded(child: Text('自建频道', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.palette.text2))),
          IconButton(icon:const Icon(Icons.add),tooltip:'新建频道',onPressed:()=>_run(()=>_channel(null))),
        ]),
      ),
      if (board.channels.where((c)=>!c.automatic).isNotEmpty)
        _box([for(final c in board.channels.where((c)=>!c.automatic)) entry(c)])
      else
        Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6), child: Text('还没有自建频道', style: TextStyle(color: context.palette.text3, fontSize: 13))),
      const SizedBox(height: 14),
      Padding(
        padding: const EdgeInsets.fromLTRB(4, 4, 4, 8),
        child: Text('项目频道', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.palette.text2)),
      ),
      _box([
        for(final c in board.visibleProjects) entry(c),
        ListTile(leading:const Icon(Icons.search),title:const Text('查看全部项目'),trailing:const Icon(Icons.chevron_right,size:18),onTap:()async{
          final id=await _chooseChannel(null,search:true);
          if(mounted && id!=null) widget.onChannel(id);
        }),
      ]),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final c = board.channel(widget.channel);
    final tasks = board.tasks
        .where((t) => widget.channel.isEmpty || t.channel == widget.channel)
        .toList();
    final picked = tasks.where((t) => t.id == detail).firstOrNull;
    final current = picked;
    if(widget.tab=='频道') return _channels(c,tasks);
    return Column(
      children: [
        if (c != null && widget.tab == '对话')
          Text(
            [
              if (c.purpose.isNotEmpty) c.purpose,
              c.projects.isEmpty ? '未关联项目' : c.projects.join('、'),
            ].join(' · '),
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: Theme.of(context).textTheme.bodySmall,
          ),
        Expanded(
          child: widget.tab == '对话'
              ? widget.chat()
              : SafeArea(
                  top: false,
                  bottom: current != null || hasRail(context) || !PhoneTones.of(context).ios,
                  child: current == null ? _list(tasks) : _detail(current),
                ),
        ),
      ],
    );
  }
}
