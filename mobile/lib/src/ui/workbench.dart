import 'dart:async';
import 'dart:convert';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoSlidingSegmentedControl, CupertinoIcons;
import 'package:shared_preferences/shared_preferences.dart';

import '../apns.dart';
import '../backend.dart';
import '../models.dart';
import '../management.dart';
import '../state.dart';
import '../version.dart';
import 'file_view.dart';
import 'native_settings.dart';
import 'operation_screen.dart';
import 'terminal_screen.dart';
import 'theme.dart';
import 'window_controls.dart';
import 'glass.dart';
import 'sidebar.dart';

part 'workspace_settings.dart';
part 'project_manager.dart';
part 'account_manager.dart';
part 'config_rows.dart';

String _pinKey(BackendClient client) => 'cf.pinnedProjects:${client.profile.id}';

Future<List<String>> projectPins(BackendClient client) async {
  if (!client.canManage) return [];
  try {
    return (await SharedPreferences.getInstance()).getStringList(_pinKey(client)) ?? [];
  } catch (_) {
    return [];
  }
}

class Workbench extends StatefulWidget {
  const Workbench({
    super.key,
    required this.sidebar,
    required this.feed,
    required this.servers,
    required this.schedules,
    required this.openChat,
  });
  final WorkspaceDrawer sidebar;
  final ConversationFeed feed;
  final VoidCallback servers, schedules;
  final ValueChanged<Project> openChat;
  @override
  State<Workbench> createState() => _WorkbenchState();
}

class _WorkbenchState extends State<Workbench> {
  BackendClient get api => widget.feed.client;
  Json overview = {};
  List<Json> accounts = [], projects = [];
  bool? leadEnabled;
  bool loading = true, busy = false, leadBusy = false;
  void change(VoidCallback fn) => setState(fn);
  String? error;
  int filter = 0;

  String siteLabel(Json data) => data['hostId'] == null || data['hostId'] == 'local'
      ? '' : " · ${data['availability'] == 'offline' ? data['reason'] : data['hostName']}";

  Future<Json?> chooseSite() async {
    final hosts = records(overview['hosts']).where((item) => item['revoked'] != true).toList();
    if (hosts.length <= 1) return {'id': 'local', 'name': api.profile.name};
    return showDialog<Json>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('选择执行机'),
        children: [
          for (final host in hosts)
            ListTile(
              title: Text(host['name']),
              subtitle: Text(host['availability'] == 'offline'
                  ? host['reason'] : "${host['projectCount']} 个项目 · ${host['accountCount']} 个账号"),
              enabled: host['availability'] == 'online',
              onTap: () => Navigator.pop(context, host),
            ),
        ],
      ),
    );
  }

  Widget filters(List<String> labels) {
    if (iosGlass(context)) {
      return CupertinoSlidingSegmentedControl<int>(
        groupValue: filter,
        children: {
          for (final (index, text) in labels.indexed)
            index: Padding(
              padding: const EdgeInsets.symmetric(vertical: 6),
              child: Text(
                text,
                style: TextStyle(
                  fontSize: 13,
                  color: context.palette.text,
                  fontWeight: filter == index ? FontWeight.w600 : FontWeight.w400,
                ),
              ),
            ),
        },
        onValueChanged: (value) {
          if (value != null) change(() => filter = value);
        },
      );
    }
    return SegmentedButton<int>(
      showSelectedIcon: false,
      segments: [
        for (final (index, text) in labels.indexed)
          ButtonSegment(
            value: index,
            label: Text(text, style: const TextStyle(fontSize: 12)),
          ),
      ],
      selected: {filter},
      onSelectionChanged: (value) => change(() => filter = value.single),
    );
  }

  String query = '';
  List<String> pins = [];
  List<Json> conversations = [];

  Future<void> togglePin(String id) async {
    final prefs = await SharedPreferences.getInstance();
    if (!mounted) return;
    final next = pins.contains(id) ? pins.where((e) => e != id).toList() : [...pins, id];
    if (!await prefs.setStringList(_pinKey(api), next)) throw BackendError('无法保存置顶顺序');
    if (mounted) setState(() => pins = next);
  }

  int generation = 0;
  Timer? poll;
  @override
  void dispose() {
    poll?.cancel();
    super.dispose();
  }

  bool get containersBusy =>
      records(overview['operations'])
          .any((o) => o['status'] == 'running' && ['create', 'start', 'stop', 'restart', 'remove'].contains(o['kind']));
  Json? pendingFor(Json p) =>
      records(overview['operations'])
          .where((o) => o['status'] == 'running' && (o['target'] == p['id'] || o['target'] == '全部容器'))
          .firstOrNull;

  @override
  void initState() {
    super.initState();
    // The phone directory can deep-link to these existing settings sheets.
    load().then((_) {
      if (!mounted || error != null || ModalRoute.of(context)?.isCurrent != true || !api.canManage) return;
      if (widget.sidebar.active == Destination.operations) history();
      if (widget.sidebar.active == Destination.devices && api.owner) devices();
    });
  }

  Future<void> load() async {
    final request = ++generation;
    try {
      final data = await Future.wait([
        api.manage('GET', 'overview'),
        api.manage('GET', 'accounts'),
        api.manage('GET', 'projects'),
        api.manage('GET', 'conversations'),
        projectPins(api),
        api.manage('GET', 'lead').then<bool?>((v) => asMap(v)['enabled'] == true).catchError((Object _) => null),
      ]);
      if (!mounted || request != generation) return;
      setState(() {
        overview = asMap(data[0]);
        accounts = records(data[1]);
        projects = records(data[2]);
        conversations = records(data[3]);
        pins = data[4] as List<String>;
        leadEnabled = data[5] as bool?;
        poll?.cancel();
        if (records(overview['operations']).any((o) => o['status'] == 'running')) {
          poll = Timer(const Duration(seconds: 3), load);
        }
        error = null;
      });
    } catch (e) {
      if (mounted && request == generation) setState(() => error = e.toString());
    } finally {
      if (mounted && request == generation) setState(() => loading = false);
    }
  }

  Future<void> run(Future<void> Function() task) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      await task();
    } catch (e) {
      if (mounted) showMessage(context, e.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> refresh() async {
    if (!mounted) return;
    await load();
    if (mounted) {
      try {
        await widget.feed.refreshProjects();
      } on BackendError catch (e) {
        if (mounted) showMessage(context, '刷新项目信息失败：${e.message}');
      }
    }
  }

  Future<void> mutate(
    String path, {
    String method = 'POST',
    Json? body,
    String? confirm,
    String? confirmTitle,
    String? confirmActionLabel,
    bool operation = false,
    bool? danger,
    String message = '已保存',
  }) => run(() async {
    final isDanger = danger ?? method == 'DELETE';
    if (confirm != null &&
        !await confirmAction(
          context,
          confirmTitle ?? '确认操作',
          confirm,
          action: confirmActionLabel ?? '确认',
          danger: isDanger,
        )) {
      return;
    }
    final data = await api.manage(method, path, body: body);
    if (!mounted) return;
    final done = !operation || await trackOperation(context, api, asMap(data));
    if (done && mounted) showMessage(context, message);
    await refresh();
  });
  Future<void> terminal(String path, String title) async {
    await Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => TerminalScreen(client: api, path: path, title: title),
      ),
    );
    if (mounted) await load();
  }

  Widget row(IconData icon, String title, VoidCallback tap, {String? note, bool danger = false}) => ListTile(
    leading: Icon(icon, color: danger ? context.palette.red : context.palette.text2),
    title: Text(title, style: TextStyle(fontSize: 15, color: danger ? context.palette.red : null)),
    subtitle: note == null ? null : Text(note, style: TextStyle(fontSize: 12.5, color: context.palette.text3)),
    trailing: const Icon(Icons.chevron_right, size: 18),
    onTap: tap,
  );
  Widget group(List<Widget> children) => Card(
    margin: const EdgeInsets.only(bottom: 12),
    color: context.palette.surface,
    elevation: 0,
    clipBehavior: Clip.antiAlias,
    child: Column(children: children),
  );
  Widget label(String s) => Padding(
    padding: const EdgeInsets.fromLTRB(4, 10, 4, 8),
    child: Text(
      s,
      style: TextStyle(color: context.palette.text2, fontWeight: FontWeight.w600),
    ),
  );
  Future<void> menu(String title, List<Widget> Function(void Function() close) items) async {
    await showAdaptiveSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.only(bottom: 12),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 4, 20, 10),
                child: Text(title, style: Theme.of(sheet).textTheme.titleMedium),
              ),
              ...items(() => Navigator.pop(sheet)),
            ],
          ),
        ),
      ),
    );
  }

  Widget banner() {
    final p = context.palette;
    return Container(
      margin: const EdgeInsets.only(bottom: 14),
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        gradient: LinearGradient(colors: [p.surface, Color.alphaBlend(p.accent.withValues(alpha: .14), p.surface)]),
        border: Border.all(color: p.accent.withValues(alpha: .13)),
        borderRadius: BorderRadius.circular(18),
      ),
      child: InkWell(
        onTap: widget.servers,
        child: Row(
          children: [
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      Flexible(
                        child: Text(
                          api.profile.name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(fontSize: 17, fontWeight: FontWeight.bold),
                        ),
                      ),
                      const Icon(Icons.expand_more, size: 19),
                    ],
                  ),
                  Text(api.owner ? 'SSH 隧道 · 完整管理' : 'HTTPS · 完整管理', style: TextStyle(color: p.green, fontSize: 12)),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      for (final entry in {
                        '运行中': '${projects.where(running).length}/${projects.length}',
                        '可用账号': accounts.where(available).length,
                        '进行中': conversations.where((c) => ['starting', 'running'].contains(c['status'])).length,
                        '等你确认': conversations.where((c) => c['turn'] == 'you').length,
                      }.entries)
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Text(
                                  '${entry.value}',
                                  style: const TextStyle(fontWeight: FontWeight.bold, fontSize: 20),
                                ),
                              ),
                              FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Text(entry.key, style: TextStyle(fontSize: 11, color: p.text2)),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
                ],
              ),
            ),
            if (MediaQuery.sizeOf(context).width >= 410) Image.asset('assets/server.png', width: 88),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final projectsTab = widget.sidebar.active == Destination.projects;
    final accountsTab = widget.sidebar.active == Destination.accounts;
    final settingsTab = !projectsTab && !accountsTab;
    final ios = iosGlass(context);
    final rail = hasRail(context);
    final sp = SettingsPalette.of(context);
    final floatingSettingsBar = settingsTab && ios && !rail;
    return WorkspaceScaffold(
      drawer: null,
      hideTabs: !rail,
      extendBodyBehindAppBar: floatingSettingsBar,
      backgroundColor: settingsTab
          ? sp.canvas
          : (ios && !rail ? phoneCanvas(context) : null),
      appBar: (hasWorkspaceRail) => settingsTab
          ? settingsAppBar(
              context,
              title: '设置',
              rail: hasWorkspaceRail,
              closeButton: widget.sidebar.active == Destination.settings,
              actions: [
                IconButton(
                  tooltip: '刷新',
                  icon: Icon(ios ? CupertinoIcons.refresh : Icons.refresh),
                  onPressed: busy ? null : load,
                ),
              ],
            )
          : iosSubpageAppBar(
              context,
              rail: hasWorkspaceRail,
              title: Text(
                projectsTab ? '项目' : '账号',
                style: hasWorkspaceRail ? null : TextStyle(fontSize: ios ? 17 : 22, fontWeight: FontWeight.w600),
              ),
              actions: [
                if (projectsTab)
                  IconButton(
                    tooltip: '全部容器',
                    onPressed: containersBusy || loading || busy || error != null ? null : containers,
                    icon: Icon(ios ? CupertinoIcons.cube : Icons.view_in_ar),
                  ),
                if (projectsTab)
                  IconButton(
                    tooltip: '搜索项目',
                    onPressed: () async {
                      final v = await edit(context, '搜索项目', {'query': '项目名称'}, initial: {'query': query}, save: '搜索');
                      if (v != null && mounted) setState(() => query = v['query'].trim());
                    },
                    icon: Icon(ios ? CupertinoIcons.search : Icons.search),
                  ),
                IconButton(
                  tooltip: '刷新',
                  icon: Icon(ios ? CupertinoIcons.refresh : Icons.refresh),
                  onPressed: busy ? null : load,
                ),
                if (ios && !hasWorkspaceRail)
                  IconButton(
                    tooltip: projectsTab ? '创建项目' : '添加账号',
                    onPressed: busy || loading || error != null
                        ? null
                        : projectsTab
                        ? newProject
                        : addAccount,
                    icon: const Icon(CupertinoIcons.add),
                  )
                else
                  IconButton.filled(
                    tooltip: projectsTab ? '创建项目' : '添加账号',
                    onPressed: busy || loading || error != null
                        ? null
                        : projectsTab
                        ? newProject
                        : addAccount,
                    icon: Icon(Icons.add, color: context.palette.inkText),
                  ),
              ],
            ),
      body: loading
          ? const Center(child: CircularProgressIndicator.adaptive())
          : Stack(
              children: [
                RefreshIndicator.adaptive(
                  edgeOffset: floatingSettingsBar ? MediaQuery.paddingOf(context).top + kToolbarHeight : 0,
                  onRefresh: load,
                  child: ListView(
                    padding: EdgeInsets.fromLTRB(
                      settingsTab ? 16 : 15,
                      floatingSettingsBar ? MediaQuery.paddingOf(context).top + kToolbarHeight + 8 : 10,
                      settingsTab ? 16 : 15,
                      28 + MediaQuery.paddingOf(context).bottom,
                    ),
                    physics: settingsTab && ios
                        ? const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics())
                        : const AlwaysScrollableScrollPhysics(),
                    children: [
                      if (error != null) ...[
                        Text(error!, style: TextStyle(color: context.palette.red)),
                        const SizedBox(height: 10),
                        OutlinedButton(onPressed: load, child: const Text('重试')),
                        TextButton(onPressed: widget.servers, child: const Text('切换服务器')),
                      ] else ...[
                        if (projectsTab) banner(),
                        if (projectsTab) ...projectList() else if (accountsTab) ...accountList() else ...settings(),
                      ],
                    ],
                  ),
                ),
                // Overlay progress without shifting the list down below the floating AppBar.
                if (busy)
                  Positioned(
                    top: floatingSettingsBar ? MediaQuery.paddingOf(context).top + kToolbarHeight : 0,
                    left: 0,
                    right: 0,
                    child: const LinearProgressIndicator(minHeight: 2),
                  ),
              ],
            ),
    );
  }
}

Future<Json?> edit(
  BuildContext context,
  String title,
  Map<String, String> labels, {
  Json initial = const {},
  Map<String, Map<String, String>> choices = const {},
  Set<String> hidden = const {},
  bool Function(String key, Map<String, String> selected)? visible,
  Set<String> multiple = const {},
  String save = '保存',
  Future<String?> Function()? directory,
  String? note,
  Widget Function(Map<String, String> values)? extra,
  Future<void> Function(Json data)? submit,
  String Function(Json data)? validate,
}) async {
  final fields = {for (final key in labels.keys) key: TextEditingController(text: initial[key]?.toString() ?? '')};
  final selected = {
    for (final entry in choices.entries) entry.key: initial[entry.key]?.toString() ?? entry.value.keys.first,
  };
  String problem = '';
  bool saving = false, named = false;
  void suggest(String text) {
    if (directory != null && !named) fields['name']!.text = projectSlug(text);
  }

  return showAdaptiveSheet<Json>(
    context: context,
    isScrollControlled: true,
    useSafeArea: true,
    builder: (ctx) => StatefulBuilder(
      builder: (ctx, update) => PopScope(
        canPop: !saving,
        child: SafeArea(
          child: SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(20, 4, 20, 18 + (hasRail(ctx) ? 0 : MediaQuery.viewInsetsOf(ctx).bottom)),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(title, style: Theme.of(ctx).textTheme.titleLarge),
                if (note != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text(note, style: TextStyle(color: ctx.palette.text2, fontSize: 13.5, height: 1.45))),
                for (final field in labels.entries)
                  if ((visible?.call(field.key, selected) ?? true) &&
                      (field.key != 'start' || selected['mode'] == 'existing') &&
                      (field.key != 'url' || selected['mode'] == 'clone') &&
                      (field.key != 'commit' || selected['mode'] == 'init'))
                    Padding(
                      key: ValueKey(field.key),
                      padding: const EdgeInsets.only(top: 16),
                      child: choices.containsKey(field.key)
                          ? DropdownButtonFormField<String>(
                              initialValue: selected[field.key],
                              isExpanded: true,
                              decoration: InputDecoration(labelText: field.value),
                              items:
                                  <String, String>{
                                        if (!choices[field.key]!.containsKey(selected[field.key]))
                                          selected[field.key]!: selected[field.key]!,
                                        ...choices[field.key]!,
                                      }.entries
                                      .map(
                                        (e) => DropdownMenuItem(
                                          value: e.key,
                                          child: Text(e.value, overflow: TextOverflow.ellipsis),
                                        ),
                                      )
                                      .toList(),
                              onChanged: saving
                                  ? null
                                  : (v) => update(() {
                                      selected[field.key] = v!;
                                      if (field.key == 'mode') suggest(fields[v == 'clone' ? 'url' : 'path']!.text);
                                    }),
                            )
                          : TextField(
                              controller: fields[field.key],
                              enabled: !saving,
                              onChanged: (value) {
                                if (field.key == 'name') named = value.isNotEmpty;
                                if (field.key == 'url' || field.key == 'path' && selected['mode'] != 'clone') {
                                  suggest(value);
                                }
                              },
                              obscureText: hidden.contains(field.key),
                              enableSuggestions: false,
                              autocorrect: false,
                              maxLines: multiple.contains(field.key) ? 6 : 1,
                              decoration: InputDecoration(
                                labelText: field.value,
                                suffixIcon: field.key == 'path' && directory != null
                                    ? IconButton(
                                        icon: const Icon(Icons.folder_open),
                                        tooltip: '选择服务器目录',
                                        onPressed: () async {
                                          final result = await directory();
                                          if (result != null && ctx.mounted) {
                                            fields['path']!.text = result;
                                            if (selected['mode'] != 'clone') suggest(result);
                                          }
                                        },
                                      )
                                    : null,
                              ),
                            ),
                    ),
                if (extra != null) Padding(padding: const EdgeInsets.only(top: 12), child: AbsorbPointer(absorbing: saving, child: extra(selected))),
                if (problem.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 10), child: Text(problem, style: TextStyle(color: ctx.palette.red))),
                const SizedBox(height: 18),
                FilledButton(
                  onPressed: saving
                      ? null
                      : () async {
                          final data = <String, dynamic>{
                            for (final field in fields.entries) field.key: field.value.text,
                            ...selected,
                          };
                          final invalid = validate?.call(data) ?? '';
                          if (invalid.isNotEmpty) {
                            update(() => problem = invalid);
                            return;
                          }
                          update(() {
                            saving = true;
                            problem = '';
                          });
                          try {
                            if (submit != null) await submit(data);
                            if (ctx.mounted && ModalRoute.of(ctx)?.isCurrent == true) Navigator.pop(ctx, data);
                          } catch (e) {
                            if (ctx.mounted) {
                              update(() {
                                saving = false;
                                problem = e.toString();
                              });
                            }
                          }
                        },
                  child: Text(saving ? '正在提交…' : save),
                ),
                TextButton(onPressed: saving ? null : () => Navigator.pop(ctx), child: const Text('取消')),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}
