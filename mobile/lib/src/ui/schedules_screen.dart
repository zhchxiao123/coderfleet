// 定时 on the phone, as on the desktop's 定时 page (node-app/ui/js/schedules.js): the list with each one's rule, next time
// and its latest runs as marks (what became of each, in the backend's words); a row opens that 定时's own screen
// ([ScheduleScreen]): what it does in full, on/off, edit, 立即跑一次 and delete, and every run kept, by day. Writing or
// changing one shows, before 确认并保存, what the user confirms in the backend's words (`schedules/preview`, the lines
// 领航's card shows): when it runs, what it does, on which project and account, how its work is taken in and what its
// tools may do. Deleting asks first.
import 'dart:async';

// One Material keeps one theme (see conversations_screen.dart).
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../clock.dart';
import '../models.dart';
import 'theme.dart';

const _weekdays = [(1, '一'), (2, '二'), (3, '三'), (4, '四'), (5, '五'), (6, '六'), (0, '日')];
/// A 定时 to start from: its title, what it does, when, and on its own branch or not.
typedef SchedulePreset = ({String title, String text, ScheduleRule rule, bool job});
const _examples = <SchedulePreset>[
  (title: '每日提交检查', text: '每天早上看看昨天的提交有没有问题', rule: ScheduleRule(kind: 'daily', time: '09:00'), job: false),
  (title: '每周依赖升级', text: '每周一升级依赖，测试都过了再交给我', rule: ScheduleRule(kind: 'weekly', days: [1], time: '10:00'), job: true),
  (title: '定期跑测试', text: '每隔 6 小时跑一遍测试，失败了告诉我原因', rule: ScheduleRule(kind: 'every', hours: 6), job: false),
];

/// 今天 09:00 · 明天 09:00 · 昨天 09:00 · 周三 03:00 (within the week ahead) · 12-01 09:00, on the workspace's clock (the desktop's CF.nearTime).
String nearTime(DateTime time) {
  final wall = wallTime(time), today = wallDay(wallTime(currentTime()));
  final day = wallDay(wall).difference(today).inDays;
  String two(int value) => value.toString().padLeft(2, '0');
  final clock = '${two(wall.hour)}:${two(wall.minute)}';
  if (day == 0) return '今天 $clock';
  if (day == 1) return '明天 $clock';
  if (day == -1) return '昨天 $clock';
  if (day > 1 && day < 7) return '周${'日一二三四五六'[wall.weekday % 7]} $clock';
  return '${two(wall.month)}-${two(wall.day)} $clock';
}

class SchedulesScreen extends StatefulWidget {
  const SchedulesScreen({super.key, required this.client, required this.onConversation});
  final BackendClient client;
  /// Opens a conversation a run started (the list's own way in, so it is the same screen as from the list).
  final void Function(String conversationId) onConversation;
  @override
  State<SchedulesScreen> createState() => _SchedulesScreenState();
}

/// What the list and a 定时's own screen both do: say a word, write or change one, and the project names.
mixin _ScheduleActions<T extends StatefulWidget> on State<T> {
  BackendClient get client;
  List<Project> projects = [];

  Future<void> reload({bool quiet = false});

  // A newer word replaces the one showing (正在检查… gives way to why it did not run), not queued behind it.
  void say(String text) => ScaffoldMessenger.of(context)..hideCurrentSnackBar()..showSnackBar(SnackBar(content: Text(text)));

  Future<void> act(Future<void> Function() action) async {
    try { await action(); } on BackendError catch (failure) { if (mounted) say(failure.message); }
    await reload(quiet: true);
  }

  String projectName(String id) => projects.where((item) => item.id == id).firstOrNull?.name ?? id;

  Future<void> edit({Schedule? item, SchedulePreset? preset}) async {
    final usable = projects.where((project) => project.canChat).toList();
    if (usable.isEmpty) { say('先在电脑上新建一个能对话的项目'); return; }
    final saved = await Navigator.of(context).push<bool>(MaterialPageRoute(fullscreenDialog: true,
        builder: (_) => ScheduleEditor(client: client, projects: usable, item: item, preset: preset)));
    if (saved == true) await reload();
  }
}

class _SchedulesScreenState extends State<SchedulesScreen> with _ScheduleActions {
  List<Schedule>? items;
  List<Continuation> wakes = const [];
  String? error;
  Timer? _timer;

  @override
  BackendClient get client => widget.client;

  @override
  void initState() {
    super.initState();
    unawaited(reload());
    // Runs move on by themselves (started, done): the page follows while it is open.
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => unawaited(reload(quiet: true)));
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Future<void> reload({bool quiet = false}) async {
    try {
      final list = await widget.client.schedules();
      var pending = <Continuation>[];
      try { pending = await widget.client.continuations(); } on BackendError catch (_) { /* older backend: no 续聊 yet */ }
      if (projects.isEmpty) projects = await widget.client.projects();
      if (mounted) setState(() { items = list; wakes = pending; error = null; });
    } on BackendError catch (failure) {
      if (mounted && !quiet) setState(() => error = failure.endpointMissing ? '电脑上的后端太旧，还不能在手机上管定时，先更新电脑上的 App' : failure.message);
    }
  }

  Future<void> _show(Schedule item) async {
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ScheduleScreen(client: widget.client, id: item.id, projects: projects,
        onConversation: widget.onConversation)));
    await reload(quiet: true);
  }

  Future<void> _cancelWake(Continuation item) async {
    final ok = await showDialog<bool>(context: context, builder: (context) => AlertDialog(
      title: const Text('取消这条续聊？'),
      content: Text('${item.heading}\n${item.when.isNotEmpty ? item.when : nearTime(item.at)}\n到点会说：${item.text}'),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('返回')),
        FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('取消续聊')),
      ],
    ));
    if (ok != true) return;
    await act(() async {
      await widget.client.deleteContinuation(item.id);
      if (mounted) say('已取消续聊');
    });
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final list = items;
    final zone = workspaceZone.isEmpty ? '手机的时区' : ' $workspaceZone ';
    final hasAnything = (list?.isNotEmpty ?? false) || wakes.isNotEmpty;
    return Scaffold(
      appBar: AppBar(title: const Text('定时'), actions: [
        if (hasAnything) IconButton(key: const ValueKey('newSchedule'), icon: const Icon(Icons.add), tooltip: '新建定时', onPressed: () => edit()),
      ]),
      body: RefreshIndicator.adaptive(onRefresh: reload, child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 8), child: Text('到点自己开一个新对话去做；也可以设一次「过一会儿续某个对话」。时间按$zone。', style: TextStyle(color: palette.text3, fontSize: 13))),
        if (error != null) Padding(padding: const EdgeInsets.all(16), child: Text(error!, style: TextStyle(color: palette.red))),
        if (list == null && error == null) const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator.adaptive())),
        if (list != null && list.isEmpty && wakes.isEmpty) _empty(palette),
        if (wakes.isNotEmpty) ...[
          Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text('待续聊', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: palette.text2))),
          for (final (index, item) in wakes.indexed) ...[
            if (index > 0) Divider(height: 1, indent: 16, color: palette.line),
            _ContinuationRow(item: item, project: projectName(item.projectId),
                onOpen: item.gone ? null : () => widget.onConversation(item.conversationId),
                onCancel: () => _cancelWake(item)),
          ],
          Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text('到点往已有对话再发一条，只触发一次。这里可以取消。', style: TextStyle(color: palette.text3, fontSize: 12.5))),
          if (list != null && list.isNotEmpty)
            Padding(padding: const EdgeInsets.fromLTRB(16, 16, 16, 4), child: Text('周期定时', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: palette.text2))),
        ],
        if (list != null)
          for (final (index, item) in list.indexed) ...[
            if (index > 0) Divider(height: 1, indent: 16, color: palette.line),
            _ScheduleRow(item: item, project: projectName(item.projectId), onTap: () => _show(item)),
          ],
        if (list != null && list.isNotEmpty)
          Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 0), child: Text('后端没开着的时候到点不会跑；回来以后只补最近的一次，晚了超过一天就不补。上一次还没做完时，这一次会跳过。',
              style: TextStyle(color: palette.text3, fontSize: 12.5))),
      ])),
    );
  }

  Widget _empty(Palette palette) => Padding(padding: const EdgeInsets.fromLTRB(24, 32, 24, 0), child: Column(children: [
        Icon(Icons.schedule, size: 32, color: palette.accent),
        const SizedBox(height: 12),
        Text('还没有定时', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: palette.text)),
        const SizedBox(height: 6),
        Text('把每天、每周都要做的事交给它：到点自己开一个新对话去做，做完你再来看。', textAlign: TextAlign.center, style: TextStyle(color: palette.text3, fontSize: 13.5)),
        const SizedBox(height: 14),
        Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
          for (final example in _examples) ActionChip(label: Text(example.text), onPressed: () => edit(preset: example)),
        ]),
        const SizedBox(height: 16),
        FilledButton.icon(key: const ValueKey('newSchedule'), onPressed: () => edit(), icon: const Icon(Icons.add), label: const Text('新建定时')),
      ]));
}

class _ContinuationRow extends StatelessWidget {
  const _ContinuationRow({required this.item, required this.project, this.onOpen, required this.onCancel});
  final Continuation item;
  final String project;
  final VoidCallback? onOpen;
  final VoidCallback onCancel;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return InkWell(onTap: onOpen, child: Padding(padding: const EdgeInsets.fromLTRB(16, 12, 8, 12), child: Row(children: [
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(item.heading + (item.gone ? '（对话已不在）' : ''), maxLines: 1, overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: palette.text)),
        const SizedBox(height: 2),
        Text('$project · 续聊一次', style: TextStyle(color: palette.text3, fontSize: 12.5)),
        Padding(padding: const EdgeInsets.only(top: 2), child: Text(item.text.replaceAll(RegExp(r'\s+'), ' '),
            maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, height: 1.4, color: palette.text2))),
      ])),
      Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
        Text(item.when.isNotEmpty ? item.when : nearTime(item.at), style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: palette.text)),
        TextButton(onPressed: onCancel, child: const Text('取消')),
      ]),
    ])));
  }
}

/// The colour of what became of a run, in the backend's words (its tone, or under way).
Color _toneColour(Palette palette, ScheduleRun run) =>
    run.tone == 'bad' ? palette.red : run.tone == 'warn' ? palette.amber : run.dot == 'busy' ? palette.accent : palette.text2;

/// A run as one mark, as the desktop draws it: held (not this time) an empty square, skipped or waiting on the user amber,
/// failed red, under way accent, a conversation opened green.
class _Pip extends StatelessWidget {
  const _Pip({required this.run});
  final ScheduleRun run;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final held = run.result == 'held';
    final colour = held ? Colors.transparent
        : run.tone == 'bad' ? palette.red
        : run.result == 'skipped' || run.result == 'missed' || run.tone == 'warn' ? palette.amber
        : run.dot == 'busy' ? palette.accent
        : palette.green;
    return Tooltip(message: '${nearTime(run.at)}${run.manual ? ' · 手动' : ''} · ${run.text}', child: Container(width: 10, height: 10,
        decoration: BoxDecoration(color: colour, borderRadius: BorderRadius.circular(3), border: held ? Border.all(color: palette.text3, width: 1.5) : null)));
  }
}

class _ScheduleRow extends StatelessWidget {
  const _ScheduleRow({required this.item, required this.project, required this.onTap});
  final Schedule item;
  final String project;
  final VoidCallback onTap;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final small = TextStyle(color: palette.text3, fontSize: 12.5);
    final tag = [if (item.check.isNotEmpty) '先检查', if (item.job) item.merge ? '独立分支 · 领航可合并' : '独立分支'].join(' · ');
    final last = item.last;
    return InkWell(onTap: onTap, child: Opacity(opacity: item.enabled ? 1 : 0.55, child: Padding(padding: const EdgeInsets.fromLTRB(16, 12, 8, 12), child: Row(children: [
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(item.heading, maxLines: item.name.isNotEmpty ? 1 : 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: palette.text)),
        // The prompt under the title, as body text: a short preview (the whole of it on the 定时's own screen).
        if (item.promptApart) Padding(padding: const EdgeInsets.only(top: 2), child: Text(item.prompt.replaceAll(RegExp(r'\s+'), ' '), key: const ValueKey('schedulePromptPreview'),
            maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, height: 1.4, color: palette.text2))),
        const SizedBox(height: 3),
        Text([project + (item.account.isNotEmpty ? ' · ${item.account}' : ''), if (tag.isNotEmpty) tag].join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
        const SizedBox(height: 6),
        Text.rich(TextSpan(children: [
          TextSpan(text: item.label, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600)),
          TextSpan(text: '  ${item.enabled && item.nextAt != null ? '下次 ${nearTime(item.nextAt!)}' : '已关'}', style: TextStyle(color: palette.text3)),
        ]), style: const TextStyle(fontSize: 13)),
        const SizedBox(height: 6),
        if (last == null) Text('还没有跑过', style: small) else ...[
          if (item.recent.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 5), child: Wrap(spacing: 4, children: [for (final run in item.recent) _Pip(run: run)])),
          Text.rich(TextSpan(children: [
            TextSpan(text: '${nearTime(last.at)}${last.manual ? ' · 手动' : ''} · '),
            TextSpan(text: last.text, style: TextStyle(color: _toneColour(palette, last))),
          ]), maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
        ],
      ])),
      Icon(Icons.chevron_right, color: palette.text3, size: 20),
    ]))));
  }
}

/// The prompt, whole, as body text: folded to a few lines when long, opened by 展开全部.
class _PromptBlock extends StatefulWidget {
  const _PromptBlock({super.key, required this.prompt});
  final String prompt;
  @override
  State<_PromptBlock> createState() => _PromptBlockState();
}

class _PromptBlockState extends State<_PromptBlock> {
  bool open = false;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    // Folded by the same rule as the desktop's (schedules.js promptBlock).
    final long = widget.prompt.length > 160 || '\n'.allMatches(widget.prompt).length > 3;
    final style = TextStyle(fontSize: 15, height: 1.6, color: palette.text);
    return Padding(padding: const EdgeInsets.only(top: 12), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text('要做的事（每次发给 AI 的内容）', style: TextStyle(color: palette.text3, fontSize: 12.5)),
      const SizedBox(height: 4),
      if (!long || open) SelectableText(widget.prompt, key: const ValueKey('schedulePromptText'), style: style)
      else Text(widget.prompt, key: const ValueKey('schedulePromptText'), maxLines: 4, overflow: TextOverflow.ellipsis, style: style),
      if (long) TextButton(key: const ValueKey('schedulePromptMore'), style: TextButton.styleFrom(padding: EdgeInsets.zero, minimumSize: const Size(0, 32), tapTargetSize: MaterialTapTargetSize.shrinkWrap),
          onPressed: () => setState(() => open = !open), child: Text(open ? '收起' : '展开全部')),
    ]));
  }
}

/// One 定时's own screen: what it does, in full; on/off, edit, 立即跑一次 and delete; every run kept, newest first, by day.
class ScheduleScreen extends StatefulWidget {
  const ScheduleScreen({super.key, required this.client, required this.id, required this.projects, required this.onConversation});
  final BackendClient client;
  final String id;
  final List<Project> projects;
  final void Function(String conversationId) onConversation;
  @override
  State<ScheduleScreen> createState() => _ScheduleScreenState();
}

class _ScheduleScreenState extends State<ScheduleScreen> with _ScheduleActions {
  Schedule? item;
  String? error;
  Timer? _timer;

  @override
  BackendClient get client => widget.client;

  @override
  void initState() {
    super.initState();
    projects = widget.projects;
    unawaited(reload());
    _timer = Timer.periodic(const Duration(seconds: 15), (_) => unawaited(reload(quiet: true)));
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Future<void> reload({bool quiet = false}) async {
    try {
      final value = await widget.client.schedule(widget.id);
      if (mounted) setState(() { item = value; error = null; });
    } on BackendError catch (failure) {
      if (!mounted) return;
      // Deleted elsewhere: back to the list, saying so.
      if (failure.status == 404 && !failure.endpointMissing) { say('这个定时已经不在了'); Navigator.of(context).pop(); return; }
      if (!quiet) setState(() => error = failure.message);
    }
  }

  Future<void> _delete(Schedule item) async {
    final palette = context.palette;
    final sure = await showDialog<bool>(context: context, builder: (dialog) => AlertDialog(
      title: const Text('删除这个定时？'),
      content: Text([...item.summary.take(3), '以后不再自动开始。它已经开过的对话都会保留。'].join('\n'), style: TextStyle(color: palette.text2, fontSize: 14, height: 1.5)),
      actions: [
        TextButton(onPressed: () => Navigator.pop(dialog, false), child: const Text('取消')),
        TextButton(key: const ValueKey('confirmDelete'), onPressed: () => Navigator.pop(dialog, true), child: Text('删除', style: TextStyle(color: palette.red))),
      ],
    ));
    if (sure != true) return;
    try { await widget.client.deleteSchedule(item.id); } on BackendError catch (failure) { if (mounted) say(failure.message); return; }
    if (mounted) Navigator.of(context).pop();
  }

  Future<void> _run(Schedule item) async {
    if (item.busy) { say('上一次还在做，等它结束再跑'); return; }
    say(item.check.isNotEmpty ? '正在检查…' : '正在开始…');
    String opened = '';
    await act(() async { opened = await widget.client.runSchedule(item.id); });
    if (opened.isNotEmpty && mounted) widget.onConversation(opened);
  }

  /// The day a run falls on, on the workspace's clock: 今天 · 昨天 · 12-05 周五.
  static String _dayOf(DateTime time) {
    final wall = wallTime(time);
    final ago = wallDay(wallTime(currentTime())).difference(wallDay(wall)).inDays;
    if (ago == 0) return '今天';
    if (ago == 1) return '昨天';
    String two(int value) => value.toString().padLeft(2, '0');
    return '${two(wall.month)}-${two(wall.day)} 周${'日一二三四五六'[wall.weekday % 7]}';
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final item = this.item;
    return Scaffold(
      appBar: AppBar(title: const Text('定时')),
      body: item == null
          ? Center(child: error != null ? Padding(padding: const EdgeInsets.all(16), child: Text(error!, style: TextStyle(color: palette.red))) : const CircularProgressIndicator.adaptive())
          : RefreshIndicator.adaptive(onRefresh: reload, child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 32), children: [
              SelectableText(item.heading, style: TextStyle(fontSize: 19, fontWeight: FontWeight.w600, height: 1.4, color: palette.text)),
              const SizedBox(height: 8),
              Text.rich(TextSpan(children: [
                TextSpan(text: item.label, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600)),
                TextSpan(text: item.enabled && item.nextAt != null ? '，下次 ${nearTime(item.nextAt!)}' : '，已关'),
              ]), style: TextStyle(color: palette.text2, fontSize: 13.5)),
              const SizedBox(height: 2),
              Text(projectName(item.projectId) + (item.account.isNotEmpty ? ' · ${item.account}' : ''), style: TextStyle(color: palette.text2, fontSize: 13.5)),
              Text(item.job ? (item.merge ? '独立分支，领航可合并' : '独立分支，每次等你收下') : '直接在项目里做', style: TextStyle(color: palette.text2, fontSize: 13.5)),
              if (item.promptApart) _PromptBlock(key: ValueKey('schedulePromptFull-${item.id}'), prompt: item.prompt),
              if (item.check.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Text('先检查', style: TextStyle(color: palette.text2, fontSize: 13)),
                Container(padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2), decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(6)),
                    child: SelectableText(item.check, style: TextStyle(fontFamily: 'monospace', fontSize: 12.5, color: palette.text))),
                Text('退出 0 才开始', style: TextStyle(color: palette.text2, fontSize: 13)),
              ])),
              Theme(data: Theme.of(context).copyWith(dividerColor: Colors.transparent, listTileTheme: const ListTileThemeData(minLeadingWidth: 0, horizontalTitleGap: 4)), child: ExpansionTile(
                key: const ValueKey('scheduleHow'), tilePadding: EdgeInsets.zero, dense: true, childrenPadding: const EdgeInsets.only(bottom: 8),
                expandedCrossAxisAlignment: CrossAxisAlignment.start, controlAffinity: ListTileControlAffinity.leading,
                title: Text('它会这样做（确认过的内容）', style: TextStyle(color: palette.text3, fontSize: 13)),
                children: [for (final line in item.summary) Padding(padding: const EdgeInsets.only(bottom: 3), child: Text('• $line', style: TextStyle(color: palette.text2, fontSize: 13, height: 1.5)))],
              )),
              Row(children: [
                Switch.adaptive(key: const ValueKey('scheduleSwitch'), value: item.enabled, onChanged: (on) => act(() => widget.client.switchSchedule(item.id, on))),
                const SizedBox(width: 8),
                Expanded(child: OutlinedButton(key: const ValueKey('scheduleEdit'), onPressed: () => edit(item: item), child: const Text('编辑'))),
                const SizedBox(width: 8),
                Expanded(flex: 2, child: FilledButton(key: const ValueKey('scheduleRun'), onPressed: () => _run(item), child: Text(item.check.isNotEmpty ? '检查并跑一次' : '立即跑一次'))),
                PopupMenuButton<String>(key: const ValueKey('scheduleMore'), tooltip: '更多', onSelected: (_) => _delete(item), itemBuilder: (_) => [
                  PopupMenuItem(value: 'delete', child: Text('删除', style: TextStyle(color: palette.red))),
                ]),
              ]),
              const SizedBox(height: 22),
              Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
                Text('运行记录', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: palette.text)),
                const Spacer(),
                Text('最多留最近 50 次', style: TextStyle(color: palette.text3, fontSize: 12)),
              ]),
              const SizedBox(height: 8),
              if (item.runs.isEmpty) Text('还没有跑过。', style: TextStyle(color: palette.text3)),
              ..._runs(item.runs, palette),
            ])),
    );
  }

  List<Widget> _runs(List<ScheduleRun> runs, Palette palette) {
    final out = <Widget>[];
    var day = '';
    String two(int value) => value.toString().padLeft(2, '0');
    for (final run in runs) {
      final date = _dayOf(run.at);
      if (date != day) out.add(Padding(padding: const EdgeInsets.only(top: 12, bottom: 4), child: Text(date, style: TextStyle(color: palette.text3, fontSize: 12))));
      day = date;
      final wall = wallTime(run.at);
      // Keyed by its time: a fold opened stays open when a newer run comes in above it.
      out.add(Padding(key: ValueKey('run-${run.at.toIso8601String()}'), padding: const EdgeInsets.symmetric(vertical: 6), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SizedBox(width: 48, child: Text('${two(wall.hour)}:${two(wall.minute)}', style: TextStyle(color: palette.text3, fontSize: 13.5))),
        Padding(padding: const EdgeInsets.only(top: 4, right: 12), child: _Pip(run: run)),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Wrap(spacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
            Text(run.text, style: TextStyle(color: run.tone.isEmpty && run.dot != 'busy' ? palette.text : _toneColour(palette, run), fontSize: 14, fontWeight: FontWeight.w500)),
            if (run.manual) Container(padding: const EdgeInsets.symmetric(horizontal: 5), decoration: BoxDecoration(border: Border.all(color: palette.line), borderRadius: BorderRadius.circular(4)),
                child: Text('手动', style: TextStyle(color: palette.text3, fontSize: 11))),
          ]),
          if (run.link) InkWell(onTap: () => widget.onConversation(run.conversationId), child: Padding(padding: const EdgeInsets.symmetric(vertical: 4),
              child: Text('${run.name.isEmpty ? '打开对话' : run.name} ›', style: TextStyle(color: palette.accent, fontSize: 13.5)))),
          if (run.check case final check?) _CheckDetail( check: check, open: run.tone == 'bad'),
        ])),
      ])));
    }
    return out;
  }
}

/// What a run's 先检查 ran and printed, folded under its line (open when it went wrong).
class _CheckDetail extends StatelessWidget {
  const _CheckDetail({required this.check, this.open = false});
  final ScheduleCheck check;
  final bool open;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final mono = TextStyle(fontFamily: 'monospace', fontSize: 12, color: palette.text, height: 1.4);
    final seconds = (check.ms / 100).round() / 10;
    return Theme(data: Theme.of(context).copyWith(dividerColor: Colors.transparent, listTileTheme: const ListTileThemeData(minLeadingWidth: 0, horizontalTitleGap: 4)), child: ExpansionTile(
      tilePadding: EdgeInsets.zero, dense: true, visualDensity: VisualDensity.compact, childrenPadding: const EdgeInsets.only(bottom: 8),
      initiallyExpanded: open, controlAffinity: ListTileControlAffinity.leading,
      expandedCrossAxisAlignment: CrossAxisAlignment.start,
      title: Text('检查：退出码 ${check.exitCode ?? '无'}${check.timedOut ? '（超时）' : ''} · $seconds 秒', style: TextStyle(color: palette.text3, fontSize: 12.5)),
      children: [
        SelectableText(check.command, style: mono),
        const SizedBox(height: 6),
        Container(width: double.infinity, padding: const EdgeInsets.all(8), decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(6)),
            child: SelectableText(check.output.trim().isEmpty ? '（没有输出）' : check.output.trim(), style: mono)),
      ],
    ));
  }
}

/// New ([item] null, maybe from a [preset]) or edit: the fields, then what the user confirms (the backend's lines), and 确认并保存.
class ScheduleEditor extends StatefulWidget {
  const ScheduleEditor({super.key, required this.client, required this.projects, this.item, this.preset});
  final BackendClient client;
  final List<Project> projects;
  final Schedule? item;
  final SchedulePreset? preset;
  @override
  State<ScheduleEditor> createState() => _ScheduleEditorState();
}

class _ScheduleEditorState extends State<ScheduleEditor> {
  late final Schedule? item = widget.item;
  late String project = item?.projectId ?? widget.projects.first.id;
  late String account = item?.account ?? _usual(project);
  // The title is only how it is shown; the prompt is what each run is told.
  late final TextEditingController title = TextEditingController(text: item?.title ?? widget.preset?.title ?? '');
  late final TextEditingController prompt = TextEditingController(text: item?.prompt ?? widget.preset?.text ?? '');
  late final TextEditingController check = TextEditingController(text: item?.check ?? '');
  late String kind = (item?.rule ?? widget.preset?.rule ?? const ScheduleRule(kind: 'daily')).kind;
  late String time = (item?.rule ?? widget.preset?.rule ?? const ScheduleRule(kind: 'daily')).time;
  late Set<int> days = {...(item?.rule ?? widget.preset?.rule ?? const ScheduleRule(kind: 'daily')).days};
  late final TextEditingController hours = TextEditingController(text: '${(item?.rule ?? widget.preset?.rule ?? const ScheduleRule(kind: 'daily')).hours}');
  late bool job = item?.job ?? widget.preset?.job ?? false;
  late bool merge = item?.merge ?? false;
  SchedulePreview? preview;
  String? problem;
  bool saving = false;
  int _asked = 0;
  Timer? _typing;

  Project? get _project => widget.projects.where((entry) => entry.id == project).firstOrNull;
  String _usual(String id) {
    final found = widget.projects.where((entry) => entry.id == id).firstOrNull;
    return found == null ? '' : found.defaultAccount.isNotEmpty ? found.defaultAccount : found.accounts.where((entry) => entry.chat).firstOrNull?.name ?? '';
  }

  ScheduleRule get _rule => ScheduleRule(kind: kind, time: time, days: days.toList(), hours: int.tryParse(hours.text.trim()) ?? 0);

  /// What would be saved: an edit sends only what it changes (an unchanged rule would count the next time from now again).
  Map<String, dynamic> _fields() {
    final all = <String, dynamic>{'title': title.text.trim(), 'projectId': project, 'account': account, 'prompt': prompt.text.trim(), 'check': check.text.trim(), 'rule': _rule.toJson(), 'job': job, 'merge': job && merge};
    final was = item;
    if (was == null) return all;
    final before = <String, dynamic>{'title': was.title, 'projectId': was.projectId, 'account': was.account, 'prompt': was.prompt, 'check': was.check, 'rule': was.rule.toJson(), 'job': was.job, 'merge': was.merge};
    return {for (final entry in all.entries) if ('${entry.value}' != '${before[entry.key]}') entry.key: entry.value};
  }

  @override
  void initState() {
    super.initState();
    unawaited(_preview());
  }

  @override
  void dispose() {
    _typing?.cancel();
    title.dispose();
    prompt.dispose();
    check.dispose();
    hours.dispose();
    super.dispose();
  }

  void _changed() {
    _typing?.cancel();
    _typing = Timer(const Duration(milliseconds: 300), () => unawaited(_preview()));
    setState(() {});
  }

  Future<void> _preview() async {
    final mine = ++_asked;
    try {
      final result = await widget.client.schedulePreview({..._fields(), 'rule': _rule.toJson()}, id: item?.id);
      if (mine == _asked && mounted) setState(() { preview = result; problem = null; });
    } on BackendError catch (failure) {
      if (mine == _asked && mounted) setState(() { preview = null; problem = failure.message; });
    }
  }

  Future<void> _save() async {
    setState(() { saving = true; problem = null; });
    try {
      final fields = _fields();
      if (item != null && fields.isEmpty) { if (mounted) Navigator.pop(context, false); return; }
      await widget.client.saveSchedule(fields, id: item?.id);
      if (mounted) Navigator.pop(context, true);
    } on BackendError catch (failure) {
      if (mounted) setState(() { saving = false; problem = failure.message; });
    }
  }

  Future<void> _pickTime() async {
    final parts = time.split(':');
    final picked = await showTimePicker(context: context, initialTime: TimeOfDay(hour: int.tryParse(parts.first) ?? 9, minute: int.tryParse(parts.last) ?? 0),
        builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: true), child: child!));
    if (picked == null) return;
    time = '${picked.hour.toString().padLeft(2, '0')}:${picked.minute.toString().padLeft(2, '0')}';
    _changed();
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final label = TextStyle(color: palette.text2, fontSize: 13, fontWeight: FontWeight.w600);
    final accounts = (_project?.accounts ?? const <ProjectAccount>[]).where((entry) => entry.chat).toList();
    final current = preview;
    final confirm = current?.confirm ?? true;
    Widget field(String title, Widget child) => Padding(padding: const EdgeInsets.only(top: 14), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, style: label), const SizedBox(height: 6), child]));
    return Scaffold(
      appBar: AppBar(title: Text(item == null ? '新建定时' : '编辑定时')),
      // Built whole (not lazily): what the user confirms is always there to scroll to.
      body: SafeArea(child: SingleChildScrollView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 24), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('到点自己开一个新对话去做，不用你在场。', style: TextStyle(color: palette.text3, fontSize: 13)),
        field('标题', TextField(key: const ValueKey('scheduleTitle'), controller: title, maxLength: 60, textInputAction: TextInputAction.next,
            // Left empty: how it will be shown (the backend's stand-in from the prompt).
            decoration: InputDecoration(hintText: current != null && current.name.isNotEmpty && title.text.trim().isEmpty ? '不填就显示为「${current.name}」' : '例如：每日 PR 审查',
                helperText: '列表里显示的名字', counterText: ''),
            onChanged: (_) => _changed())),
        field('要做的事', TextField(key: const ValueKey('schedulePrompt'), controller: prompt, minLines: 3, maxLines: 8,
            decoration: const InputDecoration(hintText: '例如：看看昨天的提交有没有问题，有就列出来', helperText: '每次运行时发给 AI 的内容'), onChanged: (_) => _changed())),
        field('项目', DropdownButton<String>(key: const ValueKey('scheduleProject'), isExpanded: true, value: project,
            items: [for (final entry in widget.projects) DropdownMenuItem(value: entry.id, child: Text(entry.name))],
            onChanged: (value) { if (value == null) return; project = value; account = _usual(value); _changed(); })),
        field('先检查（可选）', Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          TextField(key: const ValueKey('scheduleCheck'), controller: check, autocorrect: false, enableSuggestions: false, style: const TextStyle(fontFamily: 'monospace', fontSize: 14),
              decoration: const InputDecoration(hintText: '例如：./scripts/has-new-commits.sh（不填就到点直接开始）'), onChanged: (_) => _changed()),
          if (current != null && current.checkHint.isNotEmpty)
            Padding(padding: const EdgeInsets.only(top: 4), child: Text(current.checkHint, style: TextStyle(color: palette.text3, fontSize: 12.5))),
        ])),
        field('什么时候', Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SegmentedButton<String>(segments: const [ButtonSegment(value: 'daily', label: Text('每天')), ButtonSegment(value: 'weekly', label: Text('每周')), ButtonSegment(value: 'every', label: Text('每隔几小时'))],
              selected: {kind}, onSelectionChanged: (value) { kind = value.first; _changed(); }),
          const SizedBox(height: 8),
          if (kind == 'weekly') Wrap(spacing: 6, children: [
            for (final (day, name) in _weekdays) FilterChip(label: Text(name), selected: days.contains(day), onSelected: (on) { on ? days.add(day) : days.remove(day); _changed(); }),
          ]),
          if (kind != 'every') OutlinedButton.icon(key: const ValueKey('scheduleTime'), onPressed: _pickTime, icon: const Icon(Icons.schedule, size: 18), label: Text(time)),
          if (kind == 'every') Row(children: [
            const Text('每隔 '),
            SizedBox(width: 72, child: TextField(controller: hours, keyboardType: TextInputType.number, textAlign: TextAlign.center, onChanged: (_) => _changed())),
            const Text(' 小时，从保存时算起'),
          ]),
          if (current != null && current.label.isNotEmpty && current.nextAt != null)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text('${current.label}，下次：${nearTime(current.nextAt!)}', style: TextStyle(color: palette.text3, fontSize: 12.5))),
        ])),
        field('用哪个账号跑', DropdownButton<String>(key: const ValueKey('scheduleAccount'), isExpanded: true, value: account,
            items: [
              if (account.isEmpty) const DropdownMenuItem(value: '', child: Text('没指定（旧定时，用项目当时用的账号）')),
              if (account.isNotEmpty && !accounts.any((entry) => entry.name == account)) DropdownMenuItem(value: account, child: Text('$account（已不在项目里）')),
              for (final entry in accounts) DropdownMenuItem(value: entry.name, child: Text('${entry.name} · ${entry.typeLabel}')),
            ],
            onChanged: (value) { if (value == null) return; account = value; _changed(); })),
        const SizedBox(height: 6),
        SwitchListTile.adaptive(key: const ValueKey('scheduleJob'), contentPadding: EdgeInsets.zero, value: job, title: const Text('在独立分支上做'),
            subtitle: const Text('每次在自己的分支上做，做完独立复审，再等收下'), onChanged: (on) { job = on; if (!on) merge = false; _changed(); }),
        SwitchListTile.adaptive(key: const ValueKey('scheduleMerge'), contentPadding: EdgeInsets.zero, value: job && merge, title: const Text('允许领航自己合并'),
            subtitle: const Text('复审通过、改动不超过门槛、没删文件时；不开就每次等你定'), onChanged: job ? (on) { merge = on; _changed(); } : null),
        field('保存前确认：它会这样做', Container(
          key: const ValueKey('scheduleSummary'), width: double.infinity, padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(10)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (current == null && problem == null) Text('正在核对…', style: TextStyle(color: palette.text3)),
            for (final line in current?.summary ?? const <String>[])
              Padding(padding: const EdgeInsets.only(bottom: 4), child: Text('· $line', style: TextStyle(color: palette.text, fontSize: 13.5, height: 1.45))),
            if (item != null && (current?.changes.isNotEmpty ?? false))
              Text('改了${current!.changes.join('、')}：保存前看一遍上面这些', style: TextStyle(color: palette.amber, fontSize: 12.5)),
          ]),
        )),
        if (problem != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(problem!, style: TextStyle(color: palette.red))),
        const SizedBox(height: 18),
        FilledButton(key: const ValueKey('scheduleSave'), onPressed: saving || current == null ? null : _save, child: Text(saving ? '正在保存…' : confirm ? '确认并保存' : '保存')),
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('取消')),
      ]))),
    );
  }
}
