// Home: the backend's conversations in sections (waiting for you, today,
// yesterday, earlier), each with its state and the line its latest answer ended
// on, a page at a time (more as the list is scrolled to its end); pulling down
// refreshes; search runs on the backend; a new conversation starts from a
// project picker; 领航's thread opens from the top bar.
import 'dart:async';

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:url_launcher/url_launcher.dart';

import '../backend.dart';
import '../models.dart';
import '../notifications.dart';
import '../state.dart';
import 'chat_screen.dart';
import 'connect_screen.dart';
import 'lead_screen.dart';
import 'schedules_screen.dart';
import 'theme.dart';
import '../clock.dart';
import '../version.dart';

class ConversationsScreen extends StatefulWidget {
  const ConversationsScreen({super.key, required this.state, this.feedWait = const Duration(seconds: 25), this.notifier});
  final AppState state;
  final Duration feedWait;
  final Notifier? notifier;
  @override
  State<ConversationsScreen> createState() => _ConversationsScreenState();
}

class _ConversationsScreenState extends State<ConversationsScreen> with WidgetsBindingObserver {
  ConversationFeed? feed;
  /// The search (GET search, the desktop's too): while it has words, the list shows its results instead.
  Search? search;
  bool searching = false;
  Timer? _typing;
  bool _chatOpen = false;
  late final BackgroundWatch? _watch = widget.notifier == null ? null : BackgroundWatch(widget.notifier!);
  StreamSubscription<String>? _taps;
  String? _pendingOpen;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _attach();
    _taps = widget.notifier?.taps.listen(_openTapped);
    unawaited(widget.notifier?.init().catchError((_) {}));
  }

  @override
  void didUpdateWidget(covariant ConversationsScreen old) {
    super.didUpdateWidget(old);
    if (feed?.client != widget.state.client) _attach();
  }

  void _attach() {
    _watch?.stop();
    feed?.removeListener(_openPending);
    feed?.dispose();
    search?.dispose();
    _typing?.cancel();
    searching = false;
    final client = widget.state.client;
    feed = client == null ? null : (ConversationFeed(client, wait: widget.feedWait)..addListener(_openPending)..start());
    search = client == null ? null : Search(client);
  }

  Future<void> _refresh() async {
    await (feed?.refresh() ?? Future<void>.value());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _watch?.stop();
      _chatOpen ? feed?.stop() : feed?.start();
    } else if (state == AppLifecycleState.paused) {
      // In the background the list keeps polling (as long as the OS lets the app run) to notify.
      if (_watch == null) {
        feed?.stop();
      } else if (feed != null) {
        // Searching, the list is not on screen: watch all of it, starting from its next answer.
        final shown = !searching;
        _endSearch();
        _watch.start(feed!, current: !_chatOpen && shown);
        if (_chatOpen) feed!.resync();
        feed!.start();
      }
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _taps?.cancel();
    _typing?.cancel();
    _watch?.stop();
    feed?.dispose();
    search?.dispose();
    super.dispose();
  }

  /// Searches once typing pauses, so each letter is not a request.
  void _search(String value) {
    _typing?.cancel();
    _typing = Timer(const Duration(milliseconds: 250), () => search?.search(value.trim()));
  }

  void _endSearch() {
    _typing?.cancel();
    search?.search('');
    if (searching && mounted) setState(() => searching = false);
  }

  /// A tapped notification: back to the list, then into its conversation once the list has it.
  void _openTapped(String conversationId) {
    if (!mounted) return;
    Navigator.of(context).popUntil((route) => route.isFirst);
    // A 定时 that did not start has no conversation: its page says why.
    if (conversationId.startsWith(schedulePayload)) { _schedules(); return; }
    // What notified is among the latest conversations, which a search may hide.
    _endSearch();
    _pendingOpen = conversationId;
    _openPending();
  }

  void _openPending() {
    final id = _pendingOpen, current = feed;
    if (id == null || current == null || !current.loaded || current.pending || !mounted) return;
    _pendingOpen = null;
    final conversation = current.conversations.where((item) => item.id == id).firstOrNull;
    if (conversation == null) {
      showMessage(context, '这个对话已不存在，或不在当前后端上');
      return;
    }
    _open(conversation: conversation);
  }

  /// A search result: its conversation (as the list holds it, else as the hit tells it), at the matching turn when
  /// a message matched, at its end when only the name did.
  void _openHit(SearchHit hit) {
    final held = feed?.conversations.where((item) => item.id == hit.conversationId).firstOrNull;
    _open(conversation: held ?? hit.conversation, revealTurn: hit.message?.turnId);
  }

  /// 全部项目 or one project to search in, as the desktop's project line.
  Future<void> _pickProject(ConversationFeed current, Search search) async {
    final projects = current.projects.where((item) => item.canChat).toList()..sort((a, b) => a.name.compareTo(b.name));
    final picked = await showModalBottomSheet<String>(context: context, builder: (sheet) => SafeArea(child: ListView(shrinkWrap: true, children: [
      ListTile(leading: Icon(search.project.isEmpty ? Icons.check : Icons.layers_outlined), title: const Text('全部项目'), onTap: () => Navigator.pop(sheet, '')),
      for (final item in projects)
        ListTile(leading: Icon(search.project == item.id ? Icons.check : Icons.folder_outlined), title: Text(item.name), onTap: () => Navigator.pop(sheet, item.id)),
    ])));
    if (picked != null) search.scope(project: picked);
  }

  void _open({Conversation? conversation, Project? project, String? account, String? revealTurn}) {
    final client = widget.state.client, current = feed;
    if (client == null || current == null) return;
    feed?.stop();
    _chatOpen = true;
    Navigator.of(context)
        .push(MaterialPageRoute(builder: (_) => ChatScreen(client: client, feed: current, conversation: conversation, projectId: project?.id ?? conversation!.projectId, account: account, revealTurn: revealTurn)))
        .then((_) {
          _chatOpen = false;
          if (mounted) feed?.start();
        });
  }

  /// 我知道了: the reminder leaves 等你处理 for the day's section, until something newer happens there.
  Future<void> _dismiss(Conversation conversation) async {
    final client = widget.state.client, current = feed;
    if (client == null || current == null) return;
    try {
      await client.leadDismiss(conversation.id, conversation.reminder);
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    }
    await current.refresh();
  }

  /// 定时, as on the desktop; a run's conversation opens from there as from the list.
  void _schedules() {
    final client = widget.state.client;
    if (client == null) return;
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => SchedulesScreen(client: client, onConversation: (id) {
      final known = feed?.conversations.where((item) => item.id == id).firstOrNull;
      if (known != null) { _open(conversation: known); return; }
      // Not on the list's page yet (just opened): once the list has it.
      _pendingOpen = id;
      unawaited(feed?.refresh());
    })));
  }

  /// 领航's thread; like a conversation, the list stops polling while it is open.
  void _lead() {
    final client = widget.state.client, current = feed;
    if (client == null || current == null) return;
    current.stop();
    _chatOpen = true;
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => LeadScreen(client: client, feed: current, wait: widget.feedWait))).then((_) {
      _chatOpen = false;
      if (mounted) feed?.start();
    });
  }

  Future<void> _newChat() async {
    final current = feed;
    if (current == null) return;
    if (current.projects.isEmpty) await current.refreshProjects().catchError((_) {});
    if (!mounted) return;
    final projects = current.projects.where((item) => item.canChat).toList()
      ..sort((a, b) => a.running != b.running ? (a.running ? -1 : 1) : a.name.compareTo(b.name));
    final picked = await showModalBottomSheet<Project>(context: context, isScrollControlled: true, builder: (context) => ProjectPicker(projects: projects));
    if (picked == null || !mounted) return;
    // A project with several accounts: the conversation is with one of them, chosen here.
    if (picked.choices.isEmpty) return _open(project: picked);
    final account = await showModalBottomSheet<ProjectAccount>(context: context, isScrollControlled: true, builder: (context) => AccountPicker(project: picked));
    if (account != null) _open(project: picked, account: account.name);
  }

  void _backends() {
    final state = widget.state;
    showModalBottomSheet<void>(context: context, builder: (sheet) {
      final palette = sheet.palette;
      return SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
        for (final profile in state.profiles)
          ListTile(
            leading: Icon(profile.id == state.current?.id ? Icons.check_circle : Icons.circle_outlined, color: profile.id == state.current?.id ? palette.green : palette.text3),
            title: Text(profile.name),
            subtitle: Text(profile.addresses.join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12)),
            onTap: () { Navigator.pop(sheet); state.switchTo(profile); },
            trailing: IconButton(icon: const Icon(Icons.more_horiz), onPressed: () { Navigator.pop(sheet); _editBackend(profile); }),
          ),
        ListTile(leading: const Icon(Icons.add), title: const Text('添加后端'), onTap: () {
          Navigator.pop(sheet);
          Navigator.of(context).push(MaterialPageRoute(builder: (_) => ConnectScreen(state: state, canClose: true)));
        }),
      ]));
    });
  }

  Future<void> _editBackend(Profile profile) async {
    final addresses = [...profile.addresses];
    final input = TextEditingController();
    // The address this phone is on now, when this is the backend in use.
    final inUse = profile.id == widget.state.current?.id ? widget.state.client?.address : null;
    // What is typed in the field joins the list; false (and the reason shown) when it is not an address a phone may use.
    bool take() {
      if (input.text.trim().isEmpty) return true;
      try {
        final url = checkAddress(input.text);
        if (!addresses.contains(url)) addresses.add(url);
        input.clear();
        return true;
      } on BackendError catch (failure) {
        showMessage(context, failure.message);
        return false;
      }
    }
    final saved = await showModalBottomSheet<bool>(context: context, isScrollControlled: true, builder: (sheet) => StatefulBuilder(builder: (sheet, setSheet) {
      final palette = sheet.palette;
      return Padding(
        padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(sheet).viewInsets.bottom),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(profile.name, style: Theme.of(sheet).textTheme.titleMedium),
          const SizedBox(height: 4),
          Text('先试最上面的，不通就自动换下一个；用着的时候网络变了也会自动换。按住拖动可以调整顺序。', style: TextStyle(color: palette.text3, fontSize: 12.5)),
          const SizedBox(height: 8),
          ReorderableListView(shrinkWrap: true, buildDefaultDragHandles: true, onReorderItem: (from, to) => setSheet(() {
            addresses.insert(to, addresses.removeAt(from));
          }), children: [
            for (final address in addresses)
              ListTile(key: ValueKey(address), dense: true, contentPadding: EdgeInsets.zero, title: Text(address, style: mono),
                  subtitle: address == addresses.first || address == inUse
                      ? Text([if (address == addresses.first) '优先', if (address == inUse) '正在用'].join(' · '), style: TextStyle(color: palette.text3, fontSize: 11.5))
                      : null,
                  trailing: IconButton(icon: const Icon(Icons.close, size: 18), onPressed: addresses.length > 1 ? () => setSheet(() => addresses.remove(address)) : null)),
          ]),
          Row(children: [
            Expanded(child: TextField(controller: input, keyboardType: TextInputType.url, autocorrect: false, decoration: const InputDecoration(hintText: '添加地址'))),
            const SizedBox(width: 8),
            OutlinedButton(onPressed: () => setSheet(take), child: const Text('添加')),
          ]),
          const SizedBox(height: 16),
          // Typed but not yet added: saving takes it too, so a filled field is never dropped (as on the desktop).
          FilledButton(onPressed: () { if (take()) { Navigator.pop(sheet, true); } else { setSheet(() {}); } }, child: const Text('保存')),
          TextButton(onPressed: () async {
            Navigator.pop(sheet, false);
            await widget.state.remove(profile);
          }, child: Text('从手机上移除', style: TextStyle(color: palette.red))),
        ]),
      );
    }));
    if (saved == true) await widget.state.update(profile.copyWith(addresses: addresses));
  }

  /// A search: its scope (project, 含已归档), then the backend's results in its order, as on the desktop.
  Widget _searchList(ConversationFeed current, Search search) {
    final palette = context.palette;
    final small = TextStyle(color: palette.text3, fontSize: 13);
    final note = search.error != null ? '搜不了：${search.error}'
        : search.indexing != null ? '还在整理历史消息（${search.indexing!.$1}/${search.indexing!.$2}），结果可能不全。'
        : search.hits.isEmpty ? (search.loading ? '正在搜…' : '没有匹配的对话或消息。') : null;
    final chosen = current.project(search.project)?.name ?? search.project;
    return ListView(padding: const EdgeInsets.only(bottom: 24), keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag, children: [
      Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 0), child: Wrap(spacing: 8, children: [
        ActionChip(key: const ValueKey('searchProject'), avatar: Icon(search.project.isEmpty ? Icons.layers_outlined : Icons.folder_outlined, size: 16),
            label: Text(search.project.isEmpty ? '全部项目' : chosen), onPressed: () => unawaited(_pickProject(current, search))),
        FilterChip(key: const ValueKey('searchArchived'), label: const Text('含已归档'), selected: search.archived, onSelected: (on) => search.scope(archived: on)),
      ])),
      if (note != null) Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: Text(note, style: small)),
      for (final (index, hit) in search.hits.indexed) ...[
        if (index > 0) Padding(padding: const EdgeInsets.only(left: 16), child: Divider(color: palette.line)),
        _HitRow(hit: hit, project: current.project(hit.projectId)?.name ?? hit.projectId, onTap: () => _openHit(hit)),
      ],
      if (search.next.isNotEmpty)
        Center(child: TextButton(onPressed: search.loading ? null : search.more, child: Text(search.loading ? '正在加载…' : '再看更多'))),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final current = feed;
    return Scaffold(
      appBar: AppBar(
        title: searching
            ? TextField(autofocus: true, decoration: const InputDecoration(hintText: '搜索对话', border: InputBorder.none, filled: false), onChanged: _search)
            : GestureDetector(onTap: _backends, child: Row(mainAxisSize: MainAxisSize.min, children: [
                Text(widget.state.current?.name ?? 'CoderFleet'),
                const SizedBox(width: 4),
                Icon(Icons.expand_more, size: 20, color: palette.text3),
              ])),
        actions: [
          IconButton(icon: Icon(searching ? Icons.close : Icons.search), onPressed: () => searching ? _endSearch() : setState(() => searching = true)),
          if (!searching) IconButton(icon: const Icon(Icons.explore_outlined), tooltip: '领航', onPressed: _lead),
          if (!searching) IconButton(key: const ValueKey('schedules'), icon: const Icon(Icons.alarm), tooltip: '定时', onPressed: _schedules),
          if (!searching) IconButton(icon: const Icon(Icons.edit_outlined), tooltip: '新对话', onPressed: _newChat),
        ],
      ),
      body: current == null
          ? const SizedBox()
          : ListenableBuilder(listenable: Listenable.merge([current, search]), builder: (context, _) {
              if (current.unauthorized) {
                return _Notice(icon: Icons.lock_outline, title: '这台手机已被移除', text: current.error ?? '', action: ('重新连接', () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ConnectScreen(state: widget.state, canClose: true)))));
              }
              if (!current.loaded) {
                return current.error != null
                    ? _Notice(icon: Icons.wifi_off, title: '连不上后端', text: '${current.error}\n会自动重试。也可以检查手机的网络，或在后端设置里调整地址。', action: ('后端设置', _backends))
                    : const Center(child: CircularProgressIndicator.adaptive());
              }
              final list = current.conversations;
              final notice = updateNotice(appVersion, current.updates, ios: defaultTargetPlatform == TargetPlatform.iOS);
              return Column(children: [
                if (notice != null && !current.closedNotices.contains(notice.key))
                  _UpdateBar(notice: notice, onClose: () => current.closeNotice(notice.key)),
                if (current.error != null)
                  Container(width: double.infinity, color: palette.amber.withValues(alpha: 0.12), padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                      child: Text('连接中断，正在重连…', style: TextStyle(color: palette.amber, fontSize: 13))),
                Expanded(child: searching && search != null && search!.query.isNotEmpty
                    ? _searchList(current, search!)
                    : list.isEmpty
                    ? const _Notice(icon: Icons.chat_bubble_outline, title: '还没有对话', text: '点右上角的笔，选一个项目开始。')
                    : RefreshIndicator.adaptive(
                        onRefresh: _refresh,
                        child: ListView.builder(
                            physics: const AlwaysScrollableScrollPhysics(),
                            padding: const EdgeInsets.only(bottom: 24),
                            itemCount: list.length + (current.hasMore ? 1 : 0),
                            itemBuilder: (context, index) {
                              // The row after the last conversation: reaching it asks for the next page.
                              if (index == list.length) return _More(onShown: current.loadMore);
                              final item = list[index], now = currentTime();
                              final section = _section(item, now), first = index == 0 || _section(list[index - 1], now) != section;
                              return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                                if (first)
                                  Padding(padding: EdgeInsets.fromLTRB(16, index == 0 ? 8 : 20, 16, 4),
                                      child: Text(section, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: item.waits ? palette.amber : palette.text3)))
                                else
                                  Padding(padding: const EdgeInsets.only(left: 16), child: Divider(color: palette.line)),
                                _Row(conversation: item, project: _place(current.project(item.projectId), item), onTap: () => _open(conversation: item),
                                    onDismiss: item.waits && item.reminder.isNotEmpty ? () => _dismiss(item) : null),
                              ]);
                            }))),
              ]);
            }),
    );
  }
}

/// A spinner at the end of a list that has more: `onShown` runs when it scrolls into view.
class _More extends StatefulWidget {
  const _More({required this.onShown});
  final VoidCallback onShown;
  @override
  State<_More> createState() => _MoreState();
}

class _MoreState extends State<_More> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) widget.onShown(); });
  }

  @override
  Widget build(BuildContext context) => const Padding(padding: EdgeInsets.symmetric(vertical: 16), child: Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator.adaptive(strokeWidth: 2))));
}

/// The section a conversation is listed under, by 轮到谁 as on the desktop: what waits for the user, what is at work, the rest by day.
String _section(Conversation conversation, DateTime now) {
  if (conversation.waits) return '等你回';
  if (conversation.working) return '在跑';
  final local = wallTime(conversation.updatedAt), today = wallDay(wallTime(now));
  if (!local.isBefore(today)) return '今天';
  if (!local.isBefore(today.subtract(const Duration(days: 1)))) return '昨天';
  return '更早';
}

/// One conversation: its name and time, the line its latest answer ended on, then its state (in words) and project.
class _Row extends StatelessWidget {
  const _Row({required this.conversation, required this.project, required this.onTap, this.onDismiss});
  final Conversation conversation;
  final String project;
  final VoidCallback onTap;
  /// 我知道了, on what only tells the user something.
  final VoidCallback? onDismiss;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    // Two dots only, as on the desktop: amber when the next move is the user's, blue when it is at work; the words say what.
    final (Color? color, String label) = conversation.waits
        ? (palette.amber, conversation.standing)
        : conversation.working ? (palette.accent, conversation.standing) : (null, '');
    final small = TextStyle(color: palette.text3, fontSize: 12.5);
    return InkWell(onTap: onTap, child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
          Expanded(child: Text(conversation.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w500, color: palette.text))),
          const SizedBox(width: 12),
          Text(relativeTime(conversation.updatedAt), style: small),
        ]),
        if (conversation.preview.isNotEmpty)
          Padding(padding: const EdgeInsets.only(top: 3), child: Text(conversation.preview, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13.5))),
        Padding(padding: const EdgeInsets.only(top: 4), child: Row(children: [
          if (color != null) ...[
            Container(width: 7, height: 7, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
            const SizedBox(width: 5),
            Text(label, style: small.copyWith(color: color, fontWeight: FontWeight.w600)),
            Text(' · ', style: small),
          ],
          // Opened by a 定时 (the desktop's clock mark): which one.
          if (conversation.schedule.isNotEmpty) ...[
            Icon(Icons.alarm, size: 13, color: palette.text3, semanticLabel: '定时开的'),
            const SizedBox(width: 3),
          ],
          Expanded(child: Text(conversation.schedule.isEmpty ? project : '$project · ${conversation.schedule}', maxLines: 1, overflow: TextOverflow.ellipsis, style: small)),
          if (onDismiss != null) DismissButton(onPressed: onDismiss!),
        ])),
      ]),
    ));
  }
}

/// Where a conversation runs: its project, and which account when the project holds several.
String _place(Project? project, Conversation conversation) {
  if (project == null) return conversation.projectId;
  final account = project.accounts.length > 1 ? project.account(conversation.account) : null;
  return account == null ? project.name : '${project.name} · ${account.shortType}';
}

/// Which of the project's accounts a new conversation is with; the one used last comes checked.
class AccountPicker extends StatelessWidget {
  const AccountPicker({super.key, required this.project});
  final Project project;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return SafeArea(child: Column(mainAxisSize: MainAxisSize.min, children: [
      Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 8), child: Text('用哪个账号？', style: Theme.of(context).textTheme.titleMedium)),
      for (final account in project.choices)
        ListTile(
          title: Text(account.typeLabel, style: TextStyle(color: palette.text)),
          subtitle: Text(account.note, style: TextStyle(color: palette.text3, fontSize: 12.5)),
          trailing: account.name == project.defaultAccount ? Icon(Icons.check, size: 20, color: palette.accent) : null,
          onTap: () => Navigator.pop(context, account),
        ),
    ]));
  }
}

class ProjectPicker extends StatefulWidget {
  const ProjectPicker({super.key, required this.projects});
  final List<Project> projects;
  @override
  State<ProjectPicker> createState() => _ProjectPickerState();
}

class _ProjectPickerState extends State<ProjectPicker> {
  String query = '';
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final list = widget.projects.where((item) => query.isEmpty || item.name.toLowerCase().contains(query)).toList();
    return SafeArea(child: ConstrainedBox(
      constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.7),
      child: Column(mainAxisSize: MainAxisSize.min, children: [
        Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 8), child: Text('在哪个项目里对话？', style: Theme.of(context).textTheme.titleMedium)),
        if (widget.projects.length > 6)
          Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: TextField(
              decoration: const InputDecoration(prefixIcon: Icon(Icons.search), hintText: '搜索项目'), onChanged: (value) => setState(() => query = value.trim().toLowerCase()))),
        Flexible(child: list.isEmpty
            ? Padding(padding: const EdgeInsets.all(24), child: Text('没有能对话的项目。在电脑上新建项目后再试。', style: TextStyle(color: palette.text3)))
            : ListView(shrinkWrap: true, children: [
                for (final project in list)
                  ListTile(
                    leading: Container(width: 8, height: 8, decoration: BoxDecoration(shape: BoxShape.circle, color: project.running ? palette.green : palette.line)),
                    title: Text(project.name, style: TextStyle(color: project.running ? palette.text : palette.text2)),
                    trailing: Text(project.running ? _types(project) : '${_types(project)} · 容器未运行', style: TextStyle(color: palette.text3, fontSize: 12.5)),
                    onTap: () => Navigator.pop(context, project),
                  ),
              ])),
      ]),
    ));
  }
}

String _types(Project project) => project.accounts.length > 1 ? project.accounts.map((item) => item.shortType).join(' + ') : project.typeLabel;

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.title, required this.text, this.action});
  final IconData icon;
  final String title, text;
  final (String, VoidCallback)? action;
  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Center(child: Padding(padding: const EdgeInsets.all(32), child: Column(mainAxisSize: MainAxisSize.min, children: [
      Icon(icon, size: 36, color: palette.text3),
      const SizedBox(height: 12),
      Text(title, style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: palette.text)),
      if (text.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: palette.text2, height: 1.5))),
      if (action != null) Padding(padding: const EdgeInsets.only(top: 16), child: OutlinedButton(onPressed: action!.$2, child: Text(action!.$1))),
    ])));
  }
}

/// A conversation with messages matching the search: its name, how many match, the matching words marked in its latest one.
class _HitRow extends StatelessWidget {
  const _HitRow({required this.hit, required this.project, required this.onTap});
  final SearchHit hit;
  final String project;
  final VoidCallback onTap;

  /// [text] with [ranges] marked.
  static List<TextSpan> _marked(String text, List<(int, int)> ranges, TextStyle mark) {
    final spans = <TextSpan>[];
    var at = 0;
    for (final (start, end) in ranges) {
      if (start < at || end > text.length) continue;
      if (start > at) spans.add(TextSpan(text: text.substring(at, start)));
      spans.add(TextSpan(text: text.substring(start, end), style: mark));
      at = end;
    }
    spans.add(TextSpan(text: text.substring(at)));
    return spans;
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final small = TextStyle(color: palette.text3, fontSize: 12.5);
    final mark = TextStyle(color: palette.accent, backgroundColor: palette.accent.withValues(alpha: 0.12));
    final message = hit.message;
    final when = relativeTime(hit.at);
    return InkWell(onTap: onTap, child: Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.baseline, textBaseline: TextBaseline.alphabetic, children: [
          Expanded(child: Text.rich(TextSpan(children: _marked(hit.name, hit.titleHighlights ?? const [], mark)), maxLines: 1, overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 16, fontWeight: FontWeight.w500, color: palette.text))),
          const SizedBox(width: 12),
          Text(message != null && message.hits > 1 ? '${message.hits} 处 · $when' : when, style: small),
        ]),
        if (message != null)
          Padding(padding: const EdgeInsets.only(top: 3), child: Text.rich(
              TextSpan(children: [if (message.role == 'user') TextSpan(text: '你：', style: TextStyle(color: palette.text3)), ..._marked(message.snippet, message.highlights, mark)]),
              maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text2, fontSize: 13.5))),
        Padding(padding: const EdgeInsets.only(top: 4), child: Text(hit.archived ? '$project · 已归档' : project, maxLines: 1, overflow: TextOverflow.ellipsis, style: small)),
      ]),
    ));
  }
}

/// 检查新版本 on the phone: one line above the conversations, with where to get it (when there is somewhere) and a
/// way to close it. It never covers the list or asks to be answered.
class _UpdateBar extends StatelessWidget {
  const _UpdateBar({required this.notice, required this.onClose});
  final UpdateNotice notice;
  final VoidCallback onClose;

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    final uri = Uri.tryParse(notice.url);
    return Container(
      width: double.infinity, color: palette.accent.withValues(alpha: 0.10), padding: const EdgeInsets.only(left: 16, right: 4),
      child: Row(children: [
        Expanded(child: Padding(padding: const EdgeInsets.symmetric(vertical: 10), child: Text(notice.text, style: TextStyle(color: palette.text, fontSize: 13)))),
        if (notice.action.isNotEmpty && uri != null && uri.isScheme('https'))
          TextButton(onPressed: () => launchUrl(uri, mode: LaunchMode.externalApplication).ignore(), child: Text(notice.action)),
        IconButton(icon: const Icon(Icons.close, size: 18), tooltip: '知道了', visualDensity: VisualDensity.compact, onPressed: onClose),
      ]),
    );
  }
}

