// 定时 on the phone, as on the desktop's 定时 page (node-app/ui/js/schedules.js): to start a new conversation, or to send one
// more message into an existing one (接着某个对话); once (一次), or again and again. The list with each one's rule, next time
// and its latest runs as marks (what became of each, in the backend's words); a row opens that 定时's own screen
// ([ScheduleScreen]): what it does in full, on/off, edit, 立即跑一次 and delete, and every run kept, by day. Writing or
// changing one shows, before 确认并保存, what the user confirms in the backend's words (`schedules/preview`, the lines
// 领航's card shows): when it runs, what it does, on which project and account, how its work is taken in and what its
// tools may do. Deleting asks first.
import 'dart:async';

// One Material keeps one theme (see conversations_screen.dart).
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../clock.dart';
import '../models.dart';
import 'glass.dart';
import 'sidebar.dart';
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

/// 还有 25 分钟 · 还有 3 小时 10 分 · 还有 2 天 5 小时: how long until a 一次 falls (the desktop's timeLeft).
String timeLeft(DateTime at) {
  final minutes = (at.difference(currentTime()).inSeconds / 60).round();
  if (minutes < 1) return '马上';
  if (minutes < 60) return '还有 $minutes 分钟';
  final hours = minutes ~/ 60;
  if (hours < 24) return '还有 $hours 小时${minutes % 60 > 0 ? ' ${minutes % 60} 分' : ''}';
  return '还有 ${hours ~/ 24} 天${hours % 24 > 0 ? ' ${hours % 24} 小时' : ''}';
}

/// How its rule reads: a 一次 by the day as near times read (一次 今天 20:00), the rest in the backend's words.
String ruleText(Schedule item) {
  final at = item.rule.kind == 'once' ? DateTime.tryParse(item.rule.at) : null;
  return at != null ? '一次 ${nearTime(at)}' : item.label;
}

/// Under its rule: when it next falls, how long until a 一次, or that it is off or has fired.
String whenLine(Schedule item) {
  final next = item.nextAt;
  if (item.rule.kind == 'once') return item.enabled && next != null ? timeLeft(next) : item.fired ? '已触发' : '已关';
  return item.enabled && next != null ? '下次 ${nearTime(next)}' : '已关';
}

/// `2026-12-11T09:00` from a [wallTime]: the backend reads it on the workspace's clock.
String _reading(DateTime wall) {
  String two(int value) => value.toString().padLeft(2, '0');
  return '${wall.year}-${two(wall.month)}-${two(wall.day)}T${two(wall.hour)}:${two(wall.minute)}';
}

class SchedulesScreen extends StatefulWidget {
  const SchedulesScreen({super.key, required this.client, required this.onConversation, this.drawer});
  final BackendClient client;
  /// Opens a conversation a run started (the list's own way in, so it is the same screen as from the list).
  final void Function(String conversationId) onConversation;
  final Widget? drawer;
  @override
  State<SchedulesScreen> createState() => _SchedulesScreenState();
}

/// What the list and a 定时's own screen both do: say a word, write or change one, and the project names.
mixin _ScheduleActions<T extends StatefulWidget> on State<T> {
  BackendClient get client;
  List<Project> projects = [];

  Future<void> reload({bool quiet = false});

  // A newer word replaces the one showing (正在检查… gives way to why it did not run), not queued behind it.
  void say(String text) => showMessage(context, text);

  Future<void> act(Future<void> Function() action) async {
    try { await action(); } on BackendError catch (failure) { if (mounted) say(failure.message); }
    await reload(quiet: true);
  }

  String projectName(String id) => projects.where((item) => item.id == id).firstOrNull?.name ?? id;

  Future<void> edit({Schedule? item, SchedulePreset? preset}) async {
    final usable = projects.where((project) => project.canChat).toList();
    if (usable.isEmpty) { say('先在「项目」里新建一个能对话的项目'); return; }
    final saved = await Navigator.of(context).push<bool>(MaterialPageRoute(fullscreenDialog: true,
        builder: (_) => ScheduleEditor(client: client, projects: usable, item: item, preset: preset)));
    if (saved == true) await reload();
  }
}

class _SchedulesScreenState extends State<SchedulesScreen> with _ScheduleActions {
  List<Schedule>? items;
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
      if (projects.isEmpty) projects = await widget.client.projects();
      if (mounted) setState(() { items = list; error = null; });
    } on BackendError catch (failure) {
      if (mounted && !quiet) setState(() => error = failure.endpointMissing ? '电脑上的后端太旧，还不能在手机上管定时，先更新电脑上的 App' : failure.message);
    }
  }

  Future<void> _show(Schedule item) async {
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ScheduleScreen(client: widget.client, id: item.id, projects: projects,
        onConversation: widget.onConversation)));
    await reload(quiet: true);
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final list = items;
    final zone = workspaceZone.isEmpty ? '手机的时区' : ' $workspaceZone ';
    final ios = iosGlass(context);
    return WorkspaceScaffold(
      drawer: widget.drawer,
      hideTabs: !hasRail(context),
      backgroundColor: ios && !hasRail(context) ? phoneCanvas(context) : null,
      appBar: (rail) => iosSubpageAppBar(
        context,
        rail: rail,
        leading: rail
            ? SidebarToggle.maybe(context)
            : widget.drawer != null
            ? phoneBarGroup(context, const SidebarButton())
            : null,
        title: const Text('定时'),
        actions: [
          if (list != null && list.isNotEmpty)
            IconButton(
              key: const ValueKey('newSchedule'),
              icon: Icon(ios ? CupertinoIcons.add : Icons.add),
              tooltip: '新建定时',
              onPressed: () => edit(),
            ),
        ],
      ),
      body: RefreshIndicator.adaptive(onRefresh: reload, child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
        Padding(padding: const EdgeInsets.fromLTRB(16, 4, 16, 8), child: Text('到点开一个新对话去做，或接着某个对话发一条；时间按$zone。点一行看它的详情和每次运行。', style: TextStyle(color: palette.text3, fontSize: 13))),
        if (error != null) Padding(padding: const EdgeInsets.all(16), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(error!, style: TextStyle(color: palette.red)),
          const SizedBox(height: 10),
          OutlinedButton(onPressed: reload, child: const Text('重试')),
        ])),
        if (list == null && error == null) const Padding(padding: EdgeInsets.all(32), child: Center(child: CircularProgressIndicator.adaptive())),
        if (list != null && list.isEmpty) _empty(palette),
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
        Text('把每天、每周都要做的事交给它，到点自己开一个新对话去做；也可以让某个对话「1 小时后接着做」。', textAlign: TextAlign.center, style: TextStyle(color: palette.text3, fontSize: 13.5)),
        const SizedBox(height: 14),
        Wrap(spacing: 8, runSpacing: 8, alignment: WrapAlignment.center, children: [
          for (final example in _examples) ActionChip(label: Text(example.text), onPressed: () => edit(preset: example)),
        ]),
        const SizedBox(height: 16),
        FilledButton.icon(key: const ValueKey('newSchedule'), onPressed: () => edit(), icon: const Icon(Icons.add), label: const Text('新建定时')),
      ]));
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
    final busy = run.dot == 'busy';
    final colour = held ? Colors.transparent
        : run.tone == 'bad' ? palette.red
        : run.result == 'skipped' || run.result == 'missed' || run.tone == 'warn' ? palette.amber
        : busy ? palette.accent
        : palette.green;
    final label = '${nearTime(run.at)}${run.manual ? ' · 手动' : ''} · ${run.text}';
    return Semantics(
      label: label,
      child: Tooltip(message: label, child: Container(
        width: 10, height: 10,
        decoration: BoxDecoration(
          color: colour,
          shape: busy ? BoxShape.circle : BoxShape.rectangle,
          borderRadius: busy ? null : BorderRadius.circular(3),
          border: held ? Border.all(color: palette.text3, width: 1.5) : null,
        ),
      )),
    );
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
    final tag = [if (item.here) '接着对话', if (item.check.isNotEmpty) '先检查', if (item.job) '独立分支'].join(' · ');
    final where = item.here ? '「${item.conversationGone ? '对话已删除' : item.conversationName}」' : project + (item.account.isNotEmpty ? ' · ${item.account}' : '');
    final last = item.last;
    return InkWell(onTap: onTap, child: Padding(padding: const EdgeInsets.fromLTRB(16, 12, 8, 12), child: Row(children: [
      Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(item.heading, maxLines: item.name.isNotEmpty ? 1 : 2, overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 15.5, fontWeight: FontWeight.w600, color: item.enabled ? palette.text : palette.text2)),
        // The prompt under the title, as body text: a short preview (the whole of it on the 定时's own screen).
        if (item.promptApart) Padding(padding: const EdgeInsets.only(top: 2), child: Text(item.prompt.replaceAll(RegExp(r'\s+'), ' '), key: const ValueKey('schedulePromptPreview'),
            maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 13.5, height: 1.4, color: item.enabled ? palette.text2 : palette.text3))),
        const SizedBox(height: 3),
        Text([where, if (tag.isNotEmpty) tag].join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: small),
        const SizedBox(height: 6),
        Text.rich(TextSpan(children: [
          TextSpan(text: ruleText(item), style: TextStyle(color: item.enabled ? palette.text : palette.text2, fontWeight: FontWeight.w600)),
          TextSpan(text: '  ${whenLine(item)}', style: TextStyle(color: item.enabled ? palette.text3 : palette.text2, fontWeight: item.enabled ? FontWeight.w400 : FontWeight.w600)),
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
    ])));
  }
}

/// The prompt, whole, as body text: folded to a few lines when long, opened by 展开全部.
class _PromptBlock extends StatefulWidget {
  const _PromptBlock({super.key, required this.prompt, this.here = false});
  final String prompt;
  /// Sent into an existing conversation: said as such.
  final bool here;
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
      Text(widget.here ? '到点发的话（发进那个对话）' : '要做的事（每次发给 AI 的内容）', style: TextStyle(color: palette.text3, fontSize: 12.5)),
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
  bool _running = false;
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
      content: Text([...item.summary.take(3), item.here ? '以后不再往那个对话发。对话本身不受影响。' : '以后不再自动开始。它已经开过的对话都会保留。'].join('\n'), style: TextStyle(color: palette.text2, fontSize: 14, height: 1.5)),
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
    if (_running) return;
    if (item.busy) { say('上一次还在做，等它结束再跑'); return; }
    setState(() => _running = true);
    say(item.check.isNotEmpty ? '正在检查…' : item.here ? '正在发…' : '正在开始…');
    String opened = '';
    try {
      await act(() async { opened = await widget.client.runSchedule(item.id); });
    } finally {
      if (mounted) setState(() => _running = false);
    }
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
    return WorkspaceScaffold(
      hideTabs: true,
      backgroundColor: iosGlass(context) && !hasRail(context) ? phoneCanvas(context) : null,
      appBar: (rail) => iosSubpageAppBar(context, rail: rail, title: const Text('定时')),
      body: item == null
          ? Center(child: error != null
              ? Padding(padding: const EdgeInsets.all(24), child: Column(mainAxisSize: MainAxisSize.min, children: [
                  Text(error!, textAlign: TextAlign.center, style: TextStyle(color: palette.red)),
                  const SizedBox(height: 12),
                  OutlinedButton(onPressed: reload, child: const Text('重试')),
                ]))
              : const CircularProgressIndicator.adaptive())
          : RefreshIndicator.adaptive(onRefresh: reload, child: ListView(padding: const EdgeInsets.fromLTRB(16, 4, 16, 32), children: [
              SelectableText(item.heading, style: TextStyle(fontSize: 19, fontWeight: FontWeight.w600, height: 1.4, color: palette.text)),
              const SizedBox(height: 8),
              Text.rich(TextSpan(children: [
                TextSpan(text: ruleText(item), style: TextStyle(color: palette.text, fontWeight: FontWeight.w600)),
                TextSpan(text: '，${whenLine(item)}'),
              ]), style: TextStyle(color: palette.text2, fontSize: 13.5)),
              const SizedBox(height: 2),
              Text(projectName(item.projectId) + (item.account.isNotEmpty ? ' · ${item.account}' : ''), style: TextStyle(color: palette.text2, fontSize: 13.5)),
              if (!item.here) Text(item.job ? '独立分支，做完等你说合并或丢掉' : '直接在项目里做', style: TextStyle(color: palette.text2, fontSize: 13.5))
              else if (item.conversationGone) Text('接着对话（已删除）', style: TextStyle(color: palette.text2, fontSize: 13.5))
              else InkWell(key: const ValueKey('scheduleConversation'), onTap: () => widget.onConversation(item.conversationId), child: Padding(padding: const EdgeInsets.symmetric(vertical: 2),
                  child: Text.rich(TextSpan(children: [const TextSpan(text: '接着对话 '), TextSpan(text: '「${item.conversationName}」 ›', style: TextStyle(color: palette.accent))]),
                      style: TextStyle(color: palette.text2, fontSize: 13.5)))),
              if (item.promptApart || item.here) _PromptBlock(key: ValueKey('schedulePromptFull-${item.id}'), prompt: item.prompt, here: item.here),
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
                Semantics(
                  label: item.enabled ? '关闭定时' : '开启定时',
                  child: Switch.adaptive(key: const ValueKey('scheduleSwitch'), value: item.enabled, onChanged: (on) => act(() => widget.client.switchSchedule(item.id, on))),
                ),
                const SizedBox(width: 8),
                Expanded(child: OutlinedButton(key: const ValueKey('scheduleEdit'), onPressed: () => edit(item: item), child: const Text('编辑'))),
                const SizedBox(width: 8),
                Expanded(flex: 2, child: FilledButton(key: const ValueKey('scheduleRun'), onPressed: _running ? null : () => _run(item), child: Text(_running ? '正在执行…' : item.check.isNotEmpty ? '检查并跑一次' : item.here ? '现在就发' : '立即跑一次'))),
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

/// A quick pick for when a 一次 falls: [fields] go to the backend as they are; null for 自己选 (a date and a time).
typedef _OncePick = ({String key, String label, Map<String, dynamic>? fields});

/// New ([item] null, maybe from a [preset]) or edit: the fields, then what the user confirms (the backend's lines), and 确认并保存.
/// 到点在哪做: a new conversation each time, or 接着某个对话 (chosen here; fixed once saved, as on the desktop). 什么时候: 一次
/// (a quick pick or a date and time of the user's own, on the workspace's clock), or again and again.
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
  late final ScheduleRule _start = item?.rule ?? widget.preset?.rule ?? const ScheduleRule(kind: 'daily');
  late bool here = item?.here ?? false;
  late String project = item?.projectId ?? widget.projects.first.id;
  late String account = item?.account ?? _usual(project);
  // The title is only how it is shown; the prompt is what each run is told.
  late final TextEditingController title = TextEditingController(text: item?.title ?? widget.preset?.title ?? '');
  late final TextEditingController prompt = TextEditingController(text: item?.prompt ?? widget.preset?.text ?? '');
  late final TextEditingController check = TextEditingController(text: item?.check ?? '');
  late String kind = _start.kind;
  late String time = _start.time;
  late Set<int> days = {..._start.days};
  late final TextEditingController hours = TextEditingController(text: '${_start.hours}');
  // 一次: an existing one starts on its own time.
  late String pick = _start.kind == 'once' ? 'custom' : 'h1';
  late DateTime custom = DateTime.tryParse('${item?.atLocal ?? ''}Z') ?? wallDay(wallTime(currentTime())).add(const Duration(days: 1, hours: 9));
  late bool job = item?.job ?? widget.preset?.job ?? false;
  /// 接着某个对话 on a new one: the conversations to choose from (null until loaded), newest first, and the one chosen.
  List<Conversation>? conversations;
  String? chosen;
  final search = TextEditingController();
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

  String _projectName(String id) => widget.projects.where((entry) => entry.id == id).firstOrNull?.name ?? id;

  List<_OncePick> get _picks {
    final now = wallTime(currentTime());
    final today = wallDay(now);
    return [
      (key: 'm30', label: '30 分钟后', fields: {'inMinutes': 30}),
      (key: 'h1', label: '1 小时后', fields: {'inHours': 1}),
      (key: 'h3', label: '3 小时后', fields: {'inHours': 3}),
      if (now.hour < 19) (key: 'tonight', label: '今晚 20:00', fields: {'at': _reading(today.add(const Duration(hours: 20)))}),
      (key: 'morning', label: '明早 09:00', fields: {'at': _reading(today.add(const Duration(days: 1, hours: 9)))}),
      (key: 'custom', label: '自己选…', fields: null),
    ];
  }

  ScheduleRule get _rule => kind == 'once'
      ? ScheduleRule(kind: kind, fields: pick == 'custom' ? {'at': _reading(custom)} : _picks.where((entry) => entry.key == pick).firstOrNull?.fields ?? {'inHours': 1})
      : ScheduleRule(kind: kind, time: time, days: days.toList(), hours: int.tryParse(hours.text.trim()) ?? 0);

  /// The rule as the item has it: an untouched 一次 (its own time) is not sent again (a fired one would be refused as past).
  bool get _sameRule {
    final was = item;
    if (was == null) return false;
    if (kind == 'once') return was.rule.kind == 'once' && pick == 'custom' && _reading(custom) == was.atLocal;
    return _rule == was.rule;
  }

  /// What would be saved: an edit sends only what it changes (an unchanged rule would count the next time from now again).
  /// On a conversation: its project and account are the conversation's, and there is no branch of its own.
  Map<String, dynamic> _fields() {
    final was = item;
    final all = here
        ? <String, dynamic>{'title': title.text.trim(), if (was == null) 'conversation': chosen ?? '', 'prompt': prompt.text.trim(), 'check': check.text.trim()}
        : <String, dynamic>{'title': title.text.trim(), 'projectId': project, 'account': account, 'prompt': prompt.text.trim(), 'check': check.text.trim(), 'job': job};
    if (was == null) return {...all, 'rule': _rule.toJson()};
    final before = <String, dynamic>{'title': was.title, 'projectId': was.projectId, 'account': was.account, 'prompt': was.prompt, 'check': was.check, 'job': was.job};
    return {for (final entry in all.entries) if ('${entry.value}' != '${before[entry.key]}') entry.key: entry.value, if (!_sameRule) 'rule': _rule.toJson()};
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
    search.dispose();
    super.dispose();
  }

  void _changed() {
    _typing?.cancel();
    _typing = Timer(const Duration(milliseconds: 300), () => unawaited(_preview()));
    setState(() {});
  }

  /// 接着某个对话: the conversations, newest first; the newest chosen.
  Future<void> _load() async {
    try {
      final page = await widget.client.conversationChanges('', wait: Duration.zero, limit: 100);
      final list = [...page?.conversations ?? const <Conversation>[]]..sort((left, right) => right.updatedAt.compareTo(left.updatedAt));
      if (!mounted) return;
      setState(() { conversations = list; chosen ??= list.firstOrNull?.id; });
      await _preview();
    } on BackendError catch (failure) {
      if (mounted) setState(() { conversations = const []; problem = failure.message; });
    }
  }

  Future<void> _target(bool on) async {
    setState(() { here = on; preview = null; problem = null; });
    if (on && conversations == null) { await _load(); } else { await _preview(); }
  }

  Future<void> _preview() async {
    final mine = ++_asked;
    if (here && item == null && chosen == null) {
      setState(() { preview = null; problem = conversations == null ? null : '还没有对话，先开一个'; });
      return;
    }
    try {
      final result = await widget.client.schedulePreview({..._fields(), if (!(kind == 'once' && _sameRule)) 'rule': _rule.toJson()}, id: item?.id);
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

  void _choose(String key) {
    pick = key;
    _changed();
    if (key == 'custom') unawaited(_pickCustom());
  }

  /// 自己选: a date (today to 30 days ahead), then a time, on the workspace's clock.
  Future<void> _pickCustom() async {
    final today = wallDay(wallTime(currentTime()));
    final day = await showDatePicker(context: context, initialDate: wallDay(custom).isBefore(today) ? DateTime(today.year, today.month, today.day) : DateTime(custom.year, custom.month, custom.day),
        firstDate: DateTime(today.year, today.month, today.day), lastDate: DateTime(today.year, today.month, today.day + 30), helpText: '哪一天');
    if (day == null || !mounted) return;
    final picked = await showTimePicker(context: context, initialTime: TimeOfDay(hour: custom.hour, minute: custom.minute), helpText: '几点',
        builder: (context, child) => MediaQuery(data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: true), child: child!));
    if (!mounted) return;
    custom = DateTime.utc(day.year, day.month, day.day, picked?.hour ?? custom.hour, picked?.minute ?? custom.minute);
    _changed();
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final label = TextStyle(color: palette.text2, fontSize: 13, fontWeight: FontWeight.w600);
    final accounts = (_project?.accounts ?? const <ProjectAccount>[]).where((entry) => entry.chat).toList();
    final current = preview;
    final confirm = current?.confirm ?? true;
    final was = item;
    // An unchanged rule is not sent: its own next time stands.
    final nextAt = current?.nextAt ?? (current != null ? was?.nextAt : null);
    final ruleLabel = current == null ? '' : current.label.isNotEmpty ? current.label : was?.label ?? '';
    final words = search.text.trim().toLowerCase();
    final shown = (conversations ?? const <Conversation>[])
        .where((entry) => words.isEmpty || '${entry.name} ${_projectName(entry.projectId)}'.toLowerCase().contains(words)).take(30).toList();
    Widget field(String title, Widget child) => Padding(padding: const EdgeInsets.only(top: 14), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, style: label), const SizedBox(height: 6), child]));
    return WorkspaceScaffold(
      hideTabs: true,
      backgroundColor: iosGlass(context) && !hasRail(context) ? phoneCanvas(context) : null,
      appBar: (rail) => iosSubpageAppBar(context, rail: rail, title: Text(was == null ? '新建定时' : '编辑定时')),
      // Built whole (not lazily): what the user confirms is always there to scroll to.
      body: SafeArea(child: SingleChildScrollView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 24), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('到点开一个新对话去做，或接着某个对话发一条；可以只一次，也可以反复。', style: TextStyle(color: palette.text3, fontSize: 13)),
        if (was == null)
          field('到点在哪做', SegmentedButton<bool>(key: const ValueKey('scheduleTarget'), showSelectedIcon: false,
              segments: const [ButtonSegment(value: false, label: Text('开新对话')), ButtonSegment(value: true, label: Text('接着某个对话'))],
              selected: {here}, onSelectionChanged: (value) => unawaited(_target(value.first))))
        else if (was.here)
          field('接着哪个对话', Container(key: const ValueKey('scheduleFixedConversation'), width: double.infinity, padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(10)),
              child: Text('${was.conversationGone ? '（对话已删除）' : was.conversationName} · ${_projectName(was.projectId)}', style: TextStyle(color: palette.text, fontWeight: FontWeight.w600)))),
        if (was == null && here)
          field('接着哪个对话', conversations == null ? const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator.adaptive())) : Column(children: [
            TextField(key: const ValueKey('scheduleConversationSearch'), controller: search, onChanged: (_) => setState(() {}),
                decoration: const InputDecoration(hintText: '搜对话名或项目', prefixIcon: Icon(Icons.search), isDense: true)),
            const SizedBox(height: 6),
            Container(
              constraints: const BoxConstraints(maxHeight: 240),
              decoration: BoxDecoration(border: Border.all(color: palette.line), borderRadius: BorderRadius.circular(10)),
              child: shown.isEmpty
                  ? Padding(padding: const EdgeInsets.all(14), child: Text(conversations!.isEmpty ? '还没有对话，先开一个' : '没有对得上的对话', style: TextStyle(color: palette.text3)))
                  : ListView(shrinkWrap: true, padding: const EdgeInsets.all(4), children: [
                for (final entry in shown)
                  ListTile(
                    key: ValueKey('scheduleConversation:${entry.id}'),
                    dense: true, selected: entry.id == chosen, selectedTileColor: palette.accent.withValues(alpha: 0.10),
                    shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8)),
                    title: Text(entry.name.isEmpty ? '新对话' : entry.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text, fontWeight: FontWeight.w600)),
                    subtitle: Text(_projectName(entry.projectId), style: TextStyle(color: palette.text3, fontSize: 12)),
                    onTap: () { chosen = entry.id; _changed(); },
                  ),
              ]),
            ),
          ])),
        field('标题', TextField(key: const ValueKey('scheduleTitle'), controller: title, maxLength: 60, textInputAction: TextInputAction.next,
            // Left empty: how it will be shown (the backend's stand-in from the prompt).
            decoration: InputDecoration(hintText: current != null && current.name.isNotEmpty && title.text.trim().isEmpty ? '不填就显示为「${current.name}」' : '例如：每日 PR 审查',
                helperText: '列表里显示的名字', counterText: ''),
            onChanged: (_) => _changed())),
        field(here ? '到点发的话' : '要做的事', TextField(key: const ValueKey('schedulePrompt'), controller: prompt, minLines: 3, maxLines: 8,
            decoration: InputDecoration(hintText: here ? '例如：到点了，看看 CI 过了没有，没过就接着修' : '例如：看看昨天的提交有没有问题，有就列出来',
                helperText: here ? '每次到点发进那个对话' : '每次运行时发给 AI 的内容'), onChanged: (_) => _changed())),
        if (!here)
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
          // Four on a phone's width: tight padding keeps 每隔几小时 on one line.
          SegmentedButton<String>(key: const ValueKey('scheduleKind'), showSelectedIcon: false,
              style: const ButtonStyle(padding: WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal: 4)), visualDensity: VisualDensity.compact),
              segments: const [
                ButtonSegment(value: 'once', label: FittedBox(fit: BoxFit.scaleDown, child: Text('一次', maxLines: 1))),
                ButtonSegment(value: 'daily', label: FittedBox(fit: BoxFit.scaleDown, child: Text('每天', maxLines: 1))),
                ButtonSegment(value: 'weekly', label: FittedBox(fit: BoxFit.scaleDown, child: Text('每周', maxLines: 1))),
                ButtonSegment(value: 'every', label: FittedBox(fit: BoxFit.scaleDown, child: Text('每隔几小时', maxLines: 1))),
              ],
              selected: {kind}, onSelectionChanged: (value) { kind = value.first; _changed(); }),
          const SizedBox(height: 8),
          if (kind == 'once') ...[
            Wrap(spacing: 8, runSpacing: 4, children: [
              for (final entry in _picks)
                ChoiceChip(key: ValueKey('oncePick:${entry.key}'), label: Text(entry.label), selected: pick == entry.key, onSelected: (_) => _choose(entry.key)),
            ]),
            if (pick == 'custom')
              Padding(padding: const EdgeInsets.only(top: 6), child: OutlinedButton.icon(key: const ValueKey('onceCustom'), onPressed: _pickCustom,
                  icon: const Icon(Icons.event_outlined, size: 18), label: Text(_reading(custom).replaceFirst('T', ' ')))),
          ],
          if (kind == 'weekly') Wrap(spacing: 6, children: [
            for (final (day, name) in _weekdays) FilterChip(label: Text(name), selected: days.contains(day), onSelected: (on) { on ? days.add(day) : days.remove(day); _changed(); }),
          ]),
          if (kind == 'daily' || kind == 'weekly') OutlinedButton.icon(key: const ValueKey('scheduleTime'), onPressed: _pickTime, icon: const Icon(Icons.schedule, size: 18), label: Text(time)),
          if (kind == 'every') Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 6, runSpacing: 6, children: [
            const Text('每隔'),
            SizedBox(width: 72, child: TextField(controller: hours, keyboardType: TextInputType.number, textAlign: TextAlign.center, onChanged: (_) => _changed())),
            const Text('小时，从保存时算起'),
          ]),
          if (nextAt != null)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text(key: const ValueKey('scheduleNext'),
                kind == 'once' ? '${nearTime(nextAt)} ${here ? '发出' : '开始'}（${timeLeft(nextAt)}）' : '$ruleLabel，下次：${nearTime(nextAt)}',
                style: TextStyle(color: kind == 'once' ? palette.text : palette.text3, fontSize: 12.5, fontWeight: kind == 'once' ? FontWeight.w600 : null))),
        ])),
        if (!here) ...[
          field('用哪个账号跑', DropdownButton<String>(key: const ValueKey('scheduleAccount'), isExpanded: true, value: account,
              items: [
                if (account.isEmpty) const DropdownMenuItem(value: '', child: Text('没指定（旧定时，用项目当时用的账号）')),
                if (account.isNotEmpty && !accounts.any((entry) => entry.name == account)) DropdownMenuItem(value: account, child: Text('$account（已不在项目里）')),
                for (final entry in accounts) DropdownMenuItem(value: entry.name, child: Text('${entry.name} · ${entry.typeLabel}')),
              ],
              onChanged: (value) { if (value == null) return; account = value; _changed(); })),
          const SizedBox(height: 6),
          SwitchListTile.adaptive(key: const ValueKey('scheduleJob'), contentPadding: EdgeInsets.zero, value: job, title: const Text('在独立分支上做'),
              subtitle: const Text('每次在自己的分支上做，做完停在分支上，你在那个对话里说合并或丢掉'), onChanged: (on) { job = on; _changed(); }),
        ],
        if (here) Padding(padding: const EdgeInsets.only(top: 12), child: Text('那时对话正忙或在等你批准，就排到它之后再发。', style: TextStyle(color: palette.text3, fontSize: 12.5))),
        field('保存前确认：它会这样做', Container(
          key: const ValueKey('scheduleSummary'), width: double.infinity, padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(10)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (current == null && problem == null) Text('正在核对…', style: TextStyle(color: palette.text3)),
            for (final line in current?.summary ?? const <String>[])
              Padding(padding: const EdgeInsets.only(bottom: 4), child: Text('· $line', style: TextStyle(color: palette.text, fontSize: 13.5, height: 1.45))),
            if (was != null && (current?.changes.isNotEmpty ?? false))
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
