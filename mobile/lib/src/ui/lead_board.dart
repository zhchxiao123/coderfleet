// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../clock.dart';
import '../models.dart';
import '../state.dart';
import 'file_view.dart';
import 'theme.dart';

typedef _Delivery = ({String path, String turn});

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
  bool number = false,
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
      showMessage(context, '已关联「${current.title}」 · ${current.summary}');
      return;
    }
    final key = await _choose(context, '选择任务', {
      '': '转为新任务',
      for (final t in tasks) t.id: '加入 · ${t.title}',
    });
    if (key == null || !context.mounted) return;
    final mode = await _choose(context, '开启自动推进后，按授权回复、审批和推进', {
      'delegate': '交给领航跟到交付',
      'link': '仅关联，不自动回复',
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
  });
  final LeadFeed feed;
  final String channel, tab, initialTask;
  final Widget Function() chat;
  final ValueChanged<String> openChannel, showTask, onChannel, open, decide;
  @override
  State<LeadBoardPanel> createState() => LeadBoardPanelState();
}

class LeadBoardPanelState extends State<LeadBoardPanel> {
  String bucket = '当前', detail = '';
  @override
  void initState() {
    super.initState();
    if (widget.initialTask.isEmpty) return;
    final task = board.tasks
        .where((t) => t.id == widget.initialTask)
        .firstOrNull;
    if (task != null) {
      detail = task.id;
      bucket = task.group;
    } else {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) showMessage(context, '这件任务已不存在或暂时无法查看');
      });
    }
  }

  bool results = false;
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
  }

  Future<String?> _chooseChannel(LeadChannel? current, {bool search = false}) {
    var query = '';
    return showModalBottomSheet<String>(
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
                    if (current != null && board.accounts.isNotEmpty) 'memory': '频道记忆',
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
      draft.clear();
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
        content: const Text('新对话会在原项目接收目标、分工、任务记忆、最近结果和文件路径。未关闭的任务分支会随交接保留，原对话保留为记录。'),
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

  static const _groups = ['交互原型', '桌面截图', '手机截图', '其他文件'];
  static const _icons = [Icons.code, Icons.desktop_windows_outlined, Icons.phone_iphone, Icons.description_outlined];

  List<List<_Delivery>> _deliveries(Iterable<TaskWorker> workers) {
    final groups = [for (final _ in _groups) <_Delivery>[]];
    final seen = <(String, String)>{};
    for (final w in workers) {
      for (final path in w.files) {
        final turn = w.fileTurns[path];
        if (!seen.add((turn is String ? turn : w.id, path))) continue;
        final lower = path.toLowerCase();
        final image = RegExp(r'\.(png|jpe?g|webp|gif|avif)$').hasMatch(lower);
        final group = RegExp(r'\.html?$').hasMatch(lower) ? 0
            : image && RegExp('desktop|桌面').hasMatch(lower) ? 1
            : image && RegExp('mobile|phone|android|ios[-_./]|手机|移动端').hasMatch(lower) ? 2 : 3;
        groups[group].add((path: path, turn: turn is String ? turn : ''));
      }
    }
    return groups;
  }

  String _manifest(List<List<_Delivery>> groups) {
    const units = ['份', '张', '张', '个'];
    final parts = [
      for (final (i, files) in groups.indexed)
        if (files.isNotEmpty) '${files.length} ${units[i]}${_groups[i]}',
    ];
    return '交付清单列有 ${parts.join('、')}。';
  }

  void _preview(_Delivery file) {
    if (file.turn.isEmpty) {
      showMessage(context, '缺少文件来源，无法预览。请从执行对话查看交付记录。');
      return;
    }
    final client = widget.feed.client;
    openFile(context, name: file.path.split('/').last,
      load: () => client.sentFilePreview(file.turn, file.path),
      read: () => client.sentFile(file.turn, file.path));
  }

  Widget _box(List<Widget> children) => Material(
    color: context.palette.surface,
    clipBehavior: Clip.antiAlias,
    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: context.palette.line)),
    child: Column(children: [
      for (final (i, child) in children.indexed) ...[
        if (i > 0) Divider(height: 1, color: context.palette.line),
        child,
      ],
    ]),
  );

  Widget _kind(IconData icon) {
    final color = icon == Icons.phone_iphone ? context.palette.green : context.palette.accent;
    return Container(width: 34, height: 34,
      decoration: BoxDecoration(color: color.withValues(alpha: .09), borderRadius: BorderRadius.circular(10)),
      child: Icon(icon, size: 18, color: color));
  }

  Widget _hint(String label) => Text(label, style: TextStyle(fontSize: 12, color: context.palette.text2));

  Widget _file(_Delivery file, [int? group]) => ListTile(
    contentPadding: const EdgeInsets.symmetric(horizontal: 12),
    leading: group == null ? null : _kind(_icons[group]),
    dense: true,
    onTap: () => _preview(file),
    title: Text(group == null ? file.path.split('/').last : _groups[group],
      maxLines: 2, overflow: TextOverflow.ellipsis),
    subtitle: group == null ? null : Text(file.path.split('/').last, maxLines: 1, overflow: TextOverflow.ellipsis),
    trailing: _hint(file.turn.isEmpty ? '无法预览' : '预览'),
  );

  Widget _files(List<List<_Delivery>> groups) => _box([
    for (final (i, files) in groups.indexed)
      if (files.length == 1) _file(files.single, i)
      else if (files.isNotEmpty) ExpansionTile(
        key: ValueKey('files:$detail:$i'),
        tilePadding: const EdgeInsets.symmetric(horizontal: 12),
        leading: _kind(_icons[i]),
        title: Text(_groups[i], style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
        subtitle: _hint('${files.length} 个文件'),
        children: [for (final file in files) _file(file)],
      ),
  ]);

  Widget _worker(LeadTask t, TaskWorker w, String? decision) {
    final ask = widget.feed.view?.items.where((i) => i.waiting && i.conversationId == w.id).firstOrNull;
    final operations = [
      if (!w.previous && t.active && ask != null && ask.id != decision)
        TextButton(onPressed: () => widget.decide(ask.id), child: const Text('处理决定')),
      if (w.linkedOnly && !w.previous && t.active && w.state != 'missing')
        _button('交给领航跟进', () => _act(t, 'delegate', {'conversation': w.id})),
      if (w.canHandoff && !w.previous && t.active && !t.arranging)
        _button('交接到新对话', () => _handoff(t, w)),
    ];
    final meta = [
      if (w.branch.isNotEmpty) Text('独立分支 · ${w.branch}'),
      for (final (index, step) in w.steps.indexed) Text('${index + 1}. $step'),
      if (w.check.isNotEmpty) Text('验收要求 · ${w.check}'),
      if (t.active && w.reviewSkipped.isNotEmpty) Text(w.reviewSkipped),
      if (w.previous && w.result.isNotEmpty) SelectableText(w.result),
      if (w.previous && w.files.isNotEmpty) _files(_deliveries([w])),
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

  Future<void> _options(LeadTask t) async {
    final key = await _choose(context, '任务操作', {
      'rename': '改名',
      if (t.status == 'done') 'reopen': '重新打开',
      if (t.budget > 0) 'memory': '任务记忆',
      if (t.budget > 0 && t.status != 'done') 'budget': '改预算',
      if (t.active && t.canVerify && !t.arranging) 'verify': '核对整体结果',
      if (t.status == 'suggested') ...{'later': '先记下','ignore':'忽略'},
      if (t.status != 'suggested' && t.status != 'done' && !t.arranging &&
          !t.workers.any((w) => !w.previous && (w.running || w.question.isNotEmpty || w.state == 'wait' || w.failure.isNotEmpty)))
        'done': '确认完成',
      'move': '移动到频道',
      if (t.active &&
          !t.arranging &&
          !t.workers.any((w) => !w.previous && w.running))
        'later': '放到稍后',
    });
    if (!mounted || key == null) return;
    if (key == 'memory') {
      await _memory(t.note, task:t.id);
    } else if (key == 'budget') {
      // The task's budget, in rounds; the backend checks the number and says what is wrong with it.
      final rounds = await _prompt(context, '这件任务的预算', initial: '${t.budget}', label: '保存', number: true,
          hint: '领航自己最多推进多少轮；用完了会先问你要不要继续。已用 ${t.rounds} 轮。');
      if (mounted && rounds != null) await _act(t, 'budget', {'budget': int.tryParse(rounds.trim()) ?? rounds.trim()});
    } else if (key == 'rename') {
      final title = await _prompt(context, '修改任务名称', initial: t.title);
      if (mounted && title != null) await _act(t, 'rename', {'title': title});
    } else if (key == 'move') {
      final id = await _choose(context, '移动到频道 · 原执行项目不变', channels);
      if (mounted && id != null) await _act(t, 'move', {'channel': id});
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
    return [
      for (final (i, note) in t.history.indexed)
        Padding(
          key: _records.putIfAbsent(keys[i], GlobalKey.new),
          padding: const EdgeInsets.symmetric(vertical: 6),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (DateTime.tryParse(note.at) case final time?)
              _hint(wallTime(time).toString().substring(0, 16)),
            note.evidence.isEmpty
              ? Text(note.text)
              : ExpansionTile(
                  tilePadding: EdgeInsets.zero,
                  title: Text(note.text),
                  subtitle: Text(note.text == '领航建议' ? '看来源' : '查看当时的依据'),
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

  String? _historyId;
  Widget _detail(LeadTask t) {
    final current = t.workers.where((w) => !w.previous).toList();
    final running = current.where((w) => w.running).firstOrNull;
    final pending = current.where((w) => w.question.isNotEmpty || w.failure.isNotEmpty || w.state == 'wait' || w.state == 'missing').firstOrNull;
    final decision = t.active ? widget.feed.view?.items.where((i) => i.waiting && current.any((w) => w.id == i.conversationId)).firstOrNull : null;
    final target = pending ?? running ?? current.firstOrNull;
    final groups = _deliveries(current);
    final count = groups.expand((items) => items).length;
    final proto = groups.first.length == 1 ? groups.first.single : null;
    final done = t.status == 'done';
    final output = count > 0 || current.any((w) => w.result.isNotEmpty || w.assessment != null) || t.assessment != null;
    final title = _taskTitle(t);
    final summary = done ? (count > 0 ? _manifest(groups) : '你已确认完成这项任务。')
        : t.arranging ? '领航正在安排下一步。' : t.summary.isNotEmpty ? t.summary
        : running != null ? '执行对话正在处理任务。'
        : target != null && target.result.isNotEmpty ? target.result
        : t.canVerify ? '执行对话已交回结果。'
        : target != null ? '请查看执行对话的最新情况。' : '还没有执行记录。';
    final p = context.palette;
    final color = done ? p.green : t.status == 'wait' ? p.amber : t.status == 'run' ? p.accent : p.text2;
    void review() => setState(() => results = true);
    Future<void> reply() async {
      final words = await _prompt(context, '补充要求或追问进展', label: '发送');
      if (words != null && mounted) await _act(t, 'reply', {'text': words});
    }
    final String next;
    final String action;
    final VoidCallback run;
    if (done) {
      next = '无需操作，随时可以回看交付物。';
      action = proto != null ? '查看原型文件' : output ? '查看成果' : '重新打开';
      run = proto != null ? () => _preview(proto) : output ? review : () => _run(() => _act(t,'reopen'));
    } else if (t.arranging) {
      next = '等待领航更新任务进展。';
      action = '补充要求';
      run = () => _run(reply);
    } else if (t.status == 'later' && t.workers.isNotEmpty) {
      next = '恢复跟进后继续推进。';
      action = '恢复跟进';
      run = () => _run(() => _act(t,'resume'));
    } else if (t.workers.isEmpty) {
      next = '选择项目后交给领航执行。';
      action = '交给领航';
      run = () => _run(() => _start(t));
    } else if (decision != null) {
      next = '处理当前问题，决定如何继续。';
      action = '处理决定';
      run = () => widget.decide(decision.id);
    } else if (t.awaitingAcceptance && running == null && pending == null) {
      next = '查看交付物和验收依据，再决定是否通过。';
      action = '开始验收';
      run = review;
    } else if (t.canVerify && running == null) {
      next = '请领航根据交付物核对整体结果。';
      action = '核对整体结果';
      run = () => _run(() => _act(t, 'verify'));
    } else if (target != null && target.state != 'missing') {
      next = pending == null ? '等待执行对话交回结果。' : '查看执行对话，处理当前问题。';
      action = '查看执行对话';
      run = () => widget.open(target.id);
    } else {
      next = '向领航补充要求，安排后续工作。';
      action = '补充要求';
      run = () => _run(reply);
    }
    final heading = Theme.of(context).textTheme.titleSmall;
    return ListView(
      key: ValueKey(t.id),
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 20),
      children: [
      Row(
        children: [
          IconButton(
            tooltip: '返回列表',
            onPressed: () => setState(() => detail = ''),
            icon: const Icon(Icons.arrow_back),
          ),
          Expanded(
            child: Text(
              board.channel(t.channel)?.name ?? '未分类',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(color: context.palette.text2),
            ),
          ),
          IconButton(
            tooltip: t.pinned ? '取消置顶' : '置顶',
            onPressed: busy ? null : () => _run(() => _act(t, 'pin')),
            icon: Icon(
              t.pinned ? Icons.push_pin : Icons.push_pin_outlined,
              size: 19,
            ),
          ),
          IconButton(
            tooltip: '任务操作',
            onPressed: busy ? null : () => _run(() => _options(t)),
            icon: const Icon(Icons.more_horiz),
          ),
        ],
      ),
        const SizedBox(height: 12),
        Row(children: [
          Container(
            decoration: BoxDecoration(color: color.withValues(alpha: .1), borderRadius: BorderRadius.circular(18)),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
            child: Text(t.label, style: TextStyle(color: color, fontSize: 13, fontWeight: FontWeight.w600))),
          if (t.updated != null) ...[const SizedBox(width: 10), _hint('${relativeTime(t.updated!)}更新')],
        ]),
        const SizedBox(height: 10),
        Text(title, style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
        const SizedBox(height: 8),
        Text(summary, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.text2)),
        const SizedBox(height: 16),
        _box([Padding(padding: const EdgeInsets.all(14), child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            _hint('下一步'),
            const SizedBox(height: 3),
            Text(next),
            const SizedBox(height: 10),
            FilledButton(onPressed: busy ? null : run, child: Text(action)),
          ]))]),
        if (t.active && t.budget > 0 && !t.arranging) Row(children: [
          Expanded(child: _hint(t.paused ? '当前执行继续，自动回复、审批和后续推进已暂停' : t.budgetLine)),
          _button(t.paused ? '恢复自动推进' : '暂停自动推进', () => _act(t, 'pause', {'paused': !t.paused})),
        ]),
        const SizedBox(height: 14),
        Row(children: [
          Expanded(child: Text('交付物', style: heading)),
          if (output && action != '查看成果' && action != '开始验收')
            TextButton(onPressed: review, child: const Text('查看成果')),
        ]),
        const SizedBox(height: 8),
        if (count > 0)
          _files(groups)
        else
          _hint(output ? '点「${action == '开始验收' ? action : '查看成果'}」查看文字结果和依据。' : '暂无交付文件。'),
        if (t.workers.isNotEmpty) ...[
          const SizedBox(height: 20),
          Text('执行对话', style: heading),
          const SizedBox(height: 8),
          _box([for (final w in [...current, ...t.workers.where((w)=>w.previous)]) _worker(t,w,decision?.id)]),
        ],
        const SizedBox(height: 16),
        const Divider(),
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const Icon(Icons.history, size: 20),
          title: Text('历史记录', style: heading),
          trailing: Row(mainAxisSize: MainAxisSize.min, children: [
            _hint('${t.history.length} 条'),
            Icon(_historyId == t.id ? Icons.expand_more : Icons.chevron_right),
          ]),
          onTap: () => setState(() => _historyId = _historyId == t.id ? null : t.id),
        ),
        if (_historyId == t.id) ...[
          if (t.goal.isNotEmpty && t.goal != title) Text('任务目标 · ${t.goal}'),
          ..._history(t),
        ],
        if (t.active) Wrap(children: [
          if (t.budget > 0) _button(t.note.isEmpty ? '任务记忆' : '查看任务记忆', () => _memory(t.note, task: t.id)),
          if (!t.arranging && action != '补充要求') _button('补充要求', reply),
        ]),
      ],
    );
  }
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

  @override
  void didUpdateWidget(LeadBoardPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.channel != widget.channel || oldWidget.tab != widget.tab) {
      results = false;
      bucket = '当前';
      detail = '';
      _folded.clear();
      _search.clear();
      searching = false;
    }
  }

  Widget _quick() {
    final p = context.palette;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 10),
      padding: const EdgeInsets.fromLTRB(10, 0, 10, 6),
      decoration: BoxDecoration(
        color: p.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: p.line),
      ),
      child: Column(
        children: [
          TextField(
            controller: goal,
            enabled: !busy,
            maxLines: 3,
            minLines: 1,
            decoration:
                InputDecoration.collapsed(
                  hintText: '写下一件事…',
                  hintStyle: TextStyle(color: p.text3),
                ).copyWith(
                  enabledBorder: InputBorder.none,
                  focusedBorder: InputBorder.none,
                  disabledBorder: InputBorder.none,
                  prefixIcon: Tooltip(
                    message: '新任务',
                    child: Icon(Icons.add, size: 19, color: p.text3),
                  ),
                  prefixIconConstraints: const BoxConstraints(
                    minWidth: 28,
                    minHeight: 44,
                  ),
                  contentPadding: const EdgeInsets.symmetric(vertical: 11),
                ),
          ),
          Row(
            children: [
              Expanded(
                child: InkWell(
                  onTap: busy
                      ? null
                      : () async {
                          final dest = await _choose(context, '任务频道', channels);
                          if (dest == null ||
                              !mounted ||
                              dest == widget.channel) {
                            return;
                          }
                          if ((_drafts[dest]?.text ?? '').isNotEmpty) {
                            showMessage(context, '目标频道已有草稿，请先切换频道处理');
                            return;
                          }
                          final original = widget.channel;
                          widget.onChannel(dest);
                          WidgetsBinding.instance.addPostFrameCallback((_) {
                            if (mounted && widget.channel == dest) {
                              goal.text = _drafts[original]?.text ?? '';
                              _drafts[original]?.clear();
                            }
                          });
                        },
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 9),
                    child: Row(
                      children: [
                        Icon(Icons.layers_outlined, color: p.text2, size: 15),
                        const SizedBox(width: 4),
                        Flexible(
                          child: Text(
                            board.channel(widget.channel)?.name ?? '不指定频道',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(color: p.text2, fontSize: 12),
                          ),
                        ),
                        const Icon(Icons.expand_more, size: 14),
                      ],
                    ),
                  ),
                ),
              ),
              OutlinedButton(
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: 9),
                ),
                onPressed: busy ? null : () => _run(() => _create(false)),
                child: const Text('先记下'),
              ),
              const SizedBox(width: 6),
              FilledButton(
                style: FilledButton.styleFrom(
                  minimumSize: const Size(0, 34),
                  padding: const EdgeInsets.symmetric(horizontal: 9),
                ),
                onPressed: busy ? null : () => _run(() => _create(true)),
                child: const Text('交给领航'),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _entry(LeadTask t) {
    final p = context.palette;
    final color = switch (t.status) {
      'wait' => p.amber,
      'done' => p.green,
      'later' => p.text3,
      _ => p.accent,
    };
    final channel = board.channel(t.channel);
    return InkWell(
      onTap: () => setState(() => detail = t.id),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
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
                    : Icons.circle,
                size: t.status == 'wait' ? 9 : 14,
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
                  if (t.status != 'done' && t.summary.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 3),
                      child: Text(
                        t.summary,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(color: p.text2, fontSize: 13),
                      ),
                    ),
                  const SizedBox(height: 4),
                  Text(
                    [
                      if (t.awaitingAcceptance) '待验收',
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
    );
  }

  Widget _group(String status, List<LeadTask> items) {
    final folded = _folded.contains(status), p = context.palette;
    final color = status == 'wait'
        ? p.amber
        : status == 'suggested'
        ? p.accent
        : p.text;
    return Column(
      children: [
        InkWell(
          onTap: () => setState(() {
            if (folded) {
              _folded.remove(status);
            } else {
              _folded.add(status);
            }
          }),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 11),
            child: Row(
              children: [
                Icon(
                  folded ? Icons.chevron_right : Icons.expand_more,
                  size: 16,
                  color: color,
                ),
                Text(
                  '${_labels[status]}  ${items.length}',
                  style: TextStyle(
                    fontWeight: FontWeight.w600,
                    fontSize: 13,
                    color: color,
                  ),
                ),
              ],
            ),
          ),
        ),
        if (!folded)
          Material(
            color: status == 'suggested'
                ? p.accent.withValues(alpha: 0.09)
                : p.surface,
            borderRadius: BorderRadius.circular(14),
            clipBehavior: Clip.antiAlias,
            child: Column(
              children: [
                for (final (i, t) in items.indexed) ...[
                  if (i > 0) const Divider(indent: 34),
                  _entry(t),
                ],
              ],
            ),
          ),
      ],
    );
  }

  Widget _results(LeadTask t) => ListView(
    key:ValueKey('results:${t.id}'),
    padding:const EdgeInsets.all(16),
    children:[
      Align(alignment:Alignment.centerLeft,child:TextButton.icon(
        onPressed:()=>setState(()=>results=false),icon:const Icon(Icons.arrow_back),label:const Text('返回任务'))),
      Text(_taskTitle(t),style:Theme.of(context).textTheme.titleLarge),
      Text(t.awaitingAcceptance?'执行对话已交回，等你验收后确认完成。':t.label),
      if(t.status != 'done' && t.assessment != null) _assessment(t.assessment!),
      if(t.awaitingAcceptance && !t.arranging)
        _button('确认完成', () async {
          await _act(t,'done');
          if(mounted) setState(()=>results=false);
        }, primary:true),
      for(final w in t.workers)...[
        const Divider(height:26),
        Text('${w.name} · ${w.label}',style:Theme.of(context).textTheme.titleSmall),
        if(t.status != 'done' && !w.previous && w.assessment != null) _assessment(w.assessment!),
        if(w.files.isNotEmpty) _files(_deliveries([w])),
        if(w.result.isNotEmpty) ...[
          if (t.status == 'done' || w.previous) _hint('执行对话交回时的记录'),
          SelectableText(w.result),
        ],
      ],
    ],
  );

  bool _inBucket(LeadTask t,String name) => name=='待验收'?t.awaitingAcceptance:t.group==name;

  Widget _list(List<LeadTask> tasks) {
    final pending=widget.feed.view!.items.where((i)=>i.waiting).length;
    final p = context.palette;
    final q = _search.text.toLowerCase().trim();
    final visible = tasks.where(
      (t) =>
          _inBucket(t,bucket) &&
          (q.isEmpty ||
              [
                t.title,
                t.summary,
                t.goal,
                ...t.workers.map((w) => w.name),
              ].any((v) => v.toLowerCase().contains(q))),
    );
    final groups = <String, List<LeadTask>>{};
    for (final task in visible) {
      (groups[task.status] ??= []).add(task);
    }
    return ListView(
      padding: const EdgeInsets.fromLTRB(15, 12, 15, 20),
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      children: [
        Text(
          board.channel(widget.channel)?.name ?? '我的任务',
          style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w700),
        ),
        if(pending>0) ListTile(title:Text('处理待决定事项 · $pending'),onTap:()=>widget.decide('')),
        Row(
          children: [
            for (final b in ['当前','待验收', '稍后', '历史'])
              Expanded(
                child: InkWell(
                  onTap: () => setState(() {
                    bucket = b;
                    _search.clear();
                  }),
                  child: Container(
                    margin: const EdgeInsets.only(right: 3),
                    padding: const EdgeInsets.symmetric(vertical: 10),
                    decoration: BoxDecoration(
                      border: Border(
                        bottom: BorderSide(
                          width: 2,
                          color: b == bucket ? p.accent : Colors.transparent,
                        ),
                      ),
                    ),
                    child: Text(
                      '$b ${tasks.where((t) => _inBucket(t,b)).length}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 14,
                        color: b == bucket ? p.accent : p.text2,
                        fontWeight: b == bucket
                            ? FontWeight.w600
                            : FontWeight.normal,
                      ),
                    ),
                  ),
                ),
              ),
            IconButton(
              tooltip: '搜索任务',
              icon: Icon(searching ? Icons.close : Icons.search, size: 20),
              onPressed: () => setState(() {
                searching = !searching;
                _search.clear();
              }),
            ),
          ],
        ),
        if (searching)
          TextField(
            controller: _search,
            autofocus: true,
            onChanged: (_) => setState(() {}),
            decoration: const InputDecoration(hintText: '搜索任务'),
          ),
        if (bucket != '历史' && bucket!='待验收') _quick(),
        if (groups.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 28),
            child: Center(
              child: Text(
                q.isNotEmpty
                    ? '没有匹配的任务'
                    : switch (bucket) {
                        '待验收' => '暂无待验收成果。',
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
    if(selected!=null) {return ListView(padding:const EdgeInsets.all(16),children:[
      Row(children:[
        IconButton(tooltip:'返回频道',icon:const Icon(Icons.arrow_back),onPressed:()=>widget.onChannel('')),
        Expanded(child:Text(selected.name,style:Theme.of(context).textTheme.titleLarge)),
        if(!selected.automatic) IconButton(tooltip:'编辑频道',icon:const Icon(Icons.edit_outlined),onPressed:()=>_run(()=>_channel(selected))),
      ]),
      if(selected.purpose.isNotEmpty) Text(selected.purpose),
      Text('关联项目 · ${selected.projects.join('、')}'),
      TextButton(onPressed:()=>_run(()=>_memory(selected.note)),child:const Text('频道记忆')),
      FilledButton(onPressed:()=>widget.openChannel(selected.id),child:const Text('在此频道找领航')),
      const SizedBox(height:20),
      const Text('关联任务'),
      for(final t in tasks) ListTile(title:Text(t.title),subtitle:Text(t.label),onTap:()=>widget.showTask(t.id)),
      if(tasks.isEmpty) const Text('这个频道还没有任务'),
    ]);
    }
    return ListView(children:[
      ListTile(leading:const Icon(Icons.layers_outlined),title:const Text('全部频道'),onTap:()=>widget.openChannel('')),
      ListTile(title:const Text('自建频道'),trailing:IconButton(icon:const Icon(Icons.add),tooltip:'新建频道',onPressed:()=>_run(()=>_channel(null)))),
      for(final c in board.channels.where((c)=>!c.automatic)) entry(c),
      const Divider(),
      const ListTile(title:Text('项目频道')),
      for(final c in board.visibleProjects) entry(c),
      ListTile(leading:const Icon(Icons.search),title:const Text('查看全部项目'),onTap:()async{
        final id=await _chooseChannel(null,search:true);
        if(mounted && id!=null) widget.onChannel(id);
      }),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final c = board.channel(widget.channel);
    final tasks = board.tasks
        .where((t) => widget.channel.isEmpty || t.channel == widget.channel)
        .toList();
    final current = tasks.where((t) => t.id == detail).firstOrNull;
    if (current?.id != _historyId) _historyId = null;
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
                  child: current == null ? _list(tasks) : results ? _results(current) : _detail(current),
                ),
        ),
      ],
    );
  }
}
