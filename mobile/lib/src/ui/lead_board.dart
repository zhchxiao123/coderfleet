// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../models.dart';
import '../state.dart';
import 'file_view.dart';
import 'theme.dart';

const _labels = {
  'wait': '等你决定',
  'run': '正在做',
  'suggested': '领航建议',
  'later': '稍后',
  'done': '已完成',
};

Future<String?> _choose(
  BuildContext context,
  String title,
  Map<String, String> choices,
) => showModalBottomSheet<String>(
  context: context,
  useSafeArea: true,
  showDragHandle: true,
  builder: (sheet) => SafeArea(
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
  ),
);

Future<String?> _prompt(
  BuildContext context,
  String title, {
  String initial = '',
  String label = '确定',
  String? hint,
  int? limit,
}) {
  var value = initial;
  return showDialog<String>(
    context: context,
    builder: (dialog) => AlertDialog(
      title: Text(title),
      content: TextFormField(
        initialValue: initial,
        maxLength: limit,
        decoration: hint == null
            ? null
            : InputDecoration(helperText: hint, helperMaxLines: 3),
        autofocus: true,
        minLines: 1,
        maxLines: 5,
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
      showMessage(context, '已关联「${current.title}」 · ${current.summary}');
      return;
    }
    final key = await _choose(context, '关联任务 · 保留原对话和跟进设置', {
      '': '转为新任务',
      for (final t in tasks) t.id: '加入 · ${t.title}',
    });
    if (key == null || !context.mounted) return;
    final result = await client.leadBoard({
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

class LeadBoardPanel extends StatefulWidget {
  const LeadBoardPanel({
    super.key,
    required this.feed,
    required this.initialTask,
    required this.channel,
    required this.tab,
    required this.chat,
    required this.onTab,
    required this.onChannel,
    required this.open,
    required this.decide,
  });
  final LeadFeed feed;
  final String channel, tab, initialTask;
  final Widget Function() chat;
  final ValueChanged<String> onTab, onChannel, open, decide;
  @override
  State<LeadBoardPanel> createState() => _LeadBoardPanelState();
}

class _LeadBoardPanelState extends State<LeadBoardPanel> {
  String bucket = '当前', detail = '';
  @override
  void initState() {
    super.initState();
    if (widget.initialTask.isEmpty) return;
    final task = board.tasks.where((t) => t.id == widget.initialTask).firstOrNull;
    if (task != null) {
      detail = task.id;
      bucket = task.group;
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

  Future<void> _create() async {
    var value = '';
    final start = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: const Text('新任务'),
        content: TextField(
          autofocus: true,
          minLines: 2,
          maxLines: 5,
          decoration: const InputDecoration(hintText: '一句话记下要做的事…'),
          onChanged: (v) => value = v,
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: const Text('先记下'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            child: const Text('交给领航'),
          ),
        ],
      ),
    );
    if (start == null || !mounted) return;
    final id = await _change('create', {
      'goal': value,
      'channel': widget.channel,
    });
    if (!mounted) return;
    setState(() {
      detail = id;
      bucket = '稍后';
    });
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
          : await _choose(context, '选择执行项目', {for (final p in projects) p: p});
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
      bucket = next.group;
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
  Future<void> _memory(String value, {String? task}) async {
    final note = await _prompt(
      context,
      task == null ? '频道记忆' : '任务记忆',
      initial: value,
      label: '保存',
      hint: '只作参考，不改变权限。清空后保存即可忘记。',
      limit: 300,
    );
    if (note != null && mounted) {
      await _change('note', {
        if (task == null) 'channel': widget.channel else 'id': task,
        'note': note,
      });
    }
  }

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
        content: const Text('新对话会在原项目接收目标、分工、任务记忆、最近结果和文件路径。原对话保留为记录。'),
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

  Widget _assessment(TaskAssessment review) => Container(
    margin: const EdgeInsets.symmetric(vertical: 8),
    padding: const EdgeInsets.all(12),
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.surfaceContainerHigh,
      borderRadius: BorderRadius.circular(10),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          {'ready': '已核对', 'gap': '待补充'}[review.verdict] ?? '待确认',
          style: Theme.of(context).textTheme.labelLarge,
        ),
        Text(review.summary),
        if (review.evidence.isNotEmpty) SelectableText(review.evidence),
        if (review.next.isNotEmpty) Text('建议 · ${review.next}'),
      ],
    ),
  );

  Widget _worker(LeadTask t, TaskWorker w) {
    final review = w.assessment;
    final ask = widget.feed.view?.items
        .where((i) => i.waiting && i.conversationId == w.id)
        .firstOrNull;
    final client = widget.feed.client;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(w.name, style: Theme.of(context).textTheme.titleSmall),
            Text(
              [
                w.project,
                w.account,
                if (w.previous) '已交接',
              ].where((s) => s.isNotEmpty).join(' · '),
            ),
            for (final (index, step) in w.steps.indexed)
              Text('${index + 1}. $step'),
            if (w.check.isNotEmpty) Text('验收要求 · ${w.check}'),
            if (w.failure.isNotEmpty)
              Text(w.failure, style: TextStyle(color: context.palette.amber)),
            if (review != null) _assessment(review),
            if (!w.previous && ask != null)
              FilledButton(
                onPressed: () => widget.decide(ask.id),
                child: const Text('处理决定'),
              ),
            if (w.canHandoff && t.active && !t.arranging)
              _button('交接到新对话', () => _handoff(t, w)),
            if (w.question.isNotEmpty)
              Text(w.question, style: TextStyle(color: context.palette.amber)),
            if (w.result.isNotEmpty) SelectableText(w.result),
            for (final path in w.files)
              TextButton.icon(
                icon: const Icon(Icons.description_outlined),
                label: Text(path),
                onPressed: () {
                  final turn = w.fileTurns[path];
                  if (turn is! String) {
                    widget.open(w.id);
                    return;
                  }
                  openFile(
                    context,
                    name: path.split('/').last,
                    load: () => client.sentFilePreview(turn, path),
                    read: () => client.sentFile(turn, path),
                  );
                },
              ),
            if (w.state != 'missing')
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  onPressed: () => widget.open(w.id),
                  child: const Text('打开对话'),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _detail(LeadTask t) => ListView(
    key: ValueKey(t.id),
    padding: const EdgeInsets.all(16),
    children: [
      Row(
        children: [
          IconButton(
            tooltip: '返回列表',
            onPressed: () => setState(() => detail = ''),
            icon: const Icon(Icons.arrow_back),
          ),
          Text(_labels[t.status] ?? ''),
          const Spacer(),
          _button(t.pinned ? '取消置顶' : '置顶', () => _act(t, 'pin')),
          _button('改名', () async {
            final title = await _prompt(context, '修改任务名称', initial: t.title);
            if (title != null && mounted) {
              await _act(t, 'rename', {'title': title});
            }
          }),
          _button('移动', () async {
            final channel = await _choose(context, '移动到频道 · 原执行项目不变', channels);
            if (channel != null && mounted) {
              await _act(t, 'move', {'channel': channel});
            }
          }),
        ],
      ),
      Text(t.title, style: Theme.of(context).textTheme.titleLarge),
      if (t.goal != t.title) Text(t.goal),
      if (t.assessment != null)
        _assessment(t.assessment!)
      else
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Text(t.summary),
        ),
      if (t.autoLimit > 0)
        Wrap(
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            _button(
              t.note.isEmpty ? '任务记忆' : '查看任务记忆',
              () => _memory(t.note, task: t.id),
            ),
            if (t.active) ...[
              _button(
                t.paused ? '恢复自动推进' : '暂停自动推进',
                () => _act(t, 'pause', {'paused': !t.paused}),
              ),
              Text(
                t.paused
                    ? '当前执行继续，结束后等你'
                    : '已自动跟进 ${t.autoUsed} 次，上限 ${t.autoLimit} 次',
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ],
          ],
        ),
      if (!t.arranging)
        Wrap(
          children: [
            if (t.status == 'done')
              _button('重新打开', () => _act(t, 'reopen'), primary: true)
            else ...[
              if (t.workers.isEmpty)
                _button('交给领航', () => _start(t), primary: true)
              else if (t.status == 'later')
                _button('恢复跟进', () => _act(t, 'resume'), primary: true),
              if (t.active)
                _button('发给领航', () async {
                  final words = await _prompt(
                    context,
                    '补充要求或追问进展',
                    label: '发送',
                  );
                  if (words != null && mounted) {
                    await _act(t, 'reply', {'text': words});
                  }
                }),
              if (t.active && t.canVerify)
                _button('核对整体结果', () => _act(t, 'verify')),
              if (t.status != 'later' &&
                  !t.workers.any((w) => !w.previous && w.running))
                _button('放到稍后', () => _act(t, 'later')),
              if (t.status == 'suggested')
                _button('忽略', () => _act(t, 'ignore'))
              else if (!t.workers.any((w) => !w.previous && w.running))
                _button('确认完成', () => _act(t, 'done')),
            ],
          ],
        ),
      for (final worker in t.workers.where((w) => !w.previous))
        _worker(t, worker),
      for (final worker in t.workers.where((w) => w.previous))
        _worker(t, worker),
      const Divider(),
      const Text('进展'),
      for (final note in t.history)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: note.evidence.isEmpty
              ? Text(note.text)
              : ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  title: Text(note.text),
                  subtitle: const Text('查看当时的依据'),
                  children: [SelectableText(note.evidence)],
                ),
        ),
    ],
  );
  Widget _list(List<LeadTask> tasks) {
    final results = widget.tab == '成果';
    final visible = results
        ? tasks
              .where(
                (t) => t.workers.any(
                  (w) => w.result.isNotEmpty || w.files.isNotEmpty,
                ),
              )
              .toList()
        : [
            for (final status in _labels.keys)
              ...tasks.where((t) => t.group == bucket && t.status == status),
          ];
    return ListView(
      padding: const EdgeInsets.symmetric(horizontal: 12),
      children: [
        if (!results)
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              for (final b in ['当前', '稍后', '历史'])
                ChoiceChip(
                  label: Text('$b ${tasks.where((t) => t.group == b).length}'),
                  selected: bucket == b,
                  showCheckmark: false,
                  onSelected: (_) => setState(() => bucket = b),
                ),
              IconButton(
                tooltip: '新任务',
                icon: const Icon(Icons.add),
                onPressed: () => _run(_create),
              ),
            ],
          ),
        if (visible.isEmpty)
          Padding(
            padding: const EdgeInsets.all(32),
            child: Center(
              child: Text(results ? '任务的回复和文件会显示在这里' : '暂无任务，点 ＋ 记下一件事'),
            ),
          ),
        for (final (i, t) in visible.indexed) ...[
          if (!results && (i == 0 || visible[i - 1].status != t.status))
            Padding(
              padding: const EdgeInsets.all(10),
              child: Text(
                _labels[t.status]!,
                style: Theme.of(context).textTheme.labelLarge,
              ),
            ),
          ListTile(
            title: Text(t.title),
            leading: t.pinned ? const Icon(Icons.push_pin_outlined) : null,
            subtitle: Text(
              [board.channel(t.channel)?.name, t.summary].nonNulls.join(' · '),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => setState(() => detail = t.id),
          ),
        ],
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = board.channel(widget.channel);
    final tasks = board.tasks
        .where((t) => widget.channel.isEmpty || t.channel == widget.channel)
        .toList();
    final current = tasks.where((t) => t.id == detail).firstOrNull;
    final byId = {for (final t in tasks) t.id: t};
    final brief = board.brief.map((id) => byId[id]).nonNulls.toList();
    return Column(
      children: [
        Row(
          children: [
            Expanded(
              child: TextButton(
                onPressed: busy
                    ? null
                    : () async {
                        final key = await _choose(context, '切换频道', {
                          ...channels,
                          '+': '＋ 新建频道',
                          if (c != null && board.accounts.isNotEmpty)
                            'memory': '频道记忆',
                          if (c != null && !c.automatic) 'edit': '编辑频道',
                        });
                        if (!mounted || key == null) return;
                        if (key == 'memory' && c != null) {
                          await _run(() => _memory(c.note));
                          return;
                        }
                        if (key == '+' || key == 'edit') {
                          await _run(() => _channel(key == '+' ? null : c));
                          return;
                        }
                        setState(() => detail = '');
                        widget.onChannel(key);
                      },
                child: Text(
                  '${c?.name ?? '全部'} ▾',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            ),
            for (final tab in ['对话', '任务', '成果'])
              TextButton(
                onPressed: () {
                  setState(() => detail = '');
                  widget.onTab(tab);
                },
                child: Text(
                  tab,
                  style: TextStyle(
                    color: tab == widget.tab ? null : context.palette.text3,
                    fontWeight: tab == widget.tab
                        ? FontWeight.bold
                        : FontWeight.normal,
                  ),
                ),
              ),
          ],
        ),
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
        if (widget.tab == '对话' &&
            brief.isNotEmpty &&
            MediaQuery.viewInsetsOf(context).bottom == 0)
          ListTile(
            dense: true,
            tileColor: Theme.of(context).colorScheme.primaryContainer
                .withValues(alpha: 0.35),
            title: Text(
              '领航简报 · ${brief.length}　${brief.first.title}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            subtitle: Text(
              brief.first.summary,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: () {
              setState(() {
                detail = brief.first.id;
                bucket = brief.first.group;
              });
              widget.onTab('任务');
            },
          ),
        Expanded(
          child: widget.tab == '对话'
              ? widget.chat()
              : SafeArea(
                  top: false,
                  child: current == null ? _list(tasks) : _detail(current),
                ),
        ),
      ],
    );
  }
}
