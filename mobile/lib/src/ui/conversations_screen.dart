// Chat is the starting point. The sidebar and full history reuse the same
// project's feed, permission checks, search and notification handling.
import 'dart:async';

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/foundation.dart';
import 'package:url_launcher/url_launcher.dart';

import '../apns.dart';
import '../backend.dart';
import '../models.dart';
import '../management.dart';
import '../notifications.dart';
import '../state.dart';
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons, CupertinoPageRoute;
import 'glass.dart';
import 'sidebar.dart';
import 'chat_screen.dart';
import 'connect_screen.dart';
import 'lead_screen.dart';
import 'schedules_screen.dart';
import 'theme.dart';
import 'workbench.dart';
import 'operation_screen.dart';
import '../clock.dart';
import '../version.dart';

enum _DraftAction { compose, attach }

/// Counts every page and overlay put in front in the App (pushed, or replacing one, and the phone's drawer, which is no
/// route): an asking that started before one came does not go on after it, even once it is gone again ([_Asking]).
class RouteCount extends NavigatorObserver {
  static final instance = RouteCount();
  int shown = 0;
  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) => shown++;
  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) => shown++;
}

/// Where an asking (a project choice, 设置工作区) started, the one rule for all of them: the page (the feed, the selection,
/// for one from a search that search), the overlay in front of it then (the iPad search, or none) and how many had been
/// put in front by then. It goes on only while all are as they were: another page, a chat opened (a notification tapped),
/// another section, the search closed, the control it was started from gone, or a new overlay (添加后端, the backends, the
/// phone's drawer, even closed again) end it.
class _Asking {
  _Asking(this.screen, this.from, {bool search = false})
      : feed = screen.feed, selection = screen._selection, session = search ? screen._searchSession : null,
        route = ModalRoute.of(from), _shown = RouteCount.instance.shown;
  final _ConversationsScreenState screen;
  /// The control (or page) it was started from: gone or hidden (another layout after a turn of the iPad, the search
  /// closed, the docked list collapsed), it ends.
  final BuildContext from;
  final ConversationFeed? feed;
  final int selection;
  final int? session;
  final ModalRoute<dynamic>? route;
  int _shown;

  bool get still => screen.mounted && _visible(from) && feed != null && screen.feed == feed && selection == screen._selection
      && (session == null || session == screen._searchSession) && (route?.isCurrent ?? true) && _shown == RouteCount.instance.shown;

  /// Whether [context] is still on screen: built, and not hidden (an Offstage over it, as the docked list collapsed, or
  /// its tickers off, as a page under another).
  static bool _visible(BuildContext context) {
    if (!context.mounted || !TickerMode.valuesOf(context).enabled) return false;
    var hidden = false;
    context.visitAncestorElements((element) {
      final widget = element.widget;
      hidden = widget is Offstage && widget.offstage;
      return !hidden;
    });
    return !hidden;
  }

  /// Puts this asking's own sheet (or picker) in front: not one that ends it.
  Future<T?> sheet<T>(Future<T?> Function() show) {
    final shown = show();
    _shown = RouteCount.instance.shown;
    return shown;
  }
}

class ConversationsScreen extends StatefulWidget {
  const ConversationsScreen({super.key, required this.state, this.feedWait = const Duration(seconds: 25), this.notifier});
  final AppState state;
  final Duration feedWait;
  final Notifier? notifier;
  @override
  State<ConversationsScreen> createState() => _ConversationsScreenState();
}

class _ConversationsScreenState extends State<ConversationsScreen> with WidgetsBindingObserver {
  final draft = TextEditingController();
  // Per-connection, memory-only. A sidebar switch must not lose unsent text.
  final threadDrafts = <String, String>{};
  bool browsing = false;
  /// Chats (and 领航) pushed or shown over the main one; with the main chat, what [_inChat] counts.
  int openThreads = 0;
  /// A chat is what the user looks at: what ends in it is seen there, not news for a notification later. The main chat
  /// counts only while it is what shows: not behind a section (设置, 定时), a pushed page or the search.
  bool get _inChat => openThreads > 0 || (!browsing && _active != null && _section == null && (ModalRoute.of(context)?.isCurrent ?? true));
  /// The OS lets the App notify (asked again each time it comes back: the user may have turned them off): without
  /// that, the background is as with no notifications at all.
  bool _notifying = true;
  /// The lists of conversations on screen now (each [_ListPresence]): the full history, the docked or slid-over list
  /// beside a chat, the phone's drawer, the search's recent ones. While one is, the list keeps asking, also with a chat
  /// open beside it (iPad landscape); with none, it stops to save requests.
  final _shownLists = <Object>{};
  bool get _listShown => _shownLists.isNotEmpty;
  /// The app is in the background: the feed runs (or not) for notifications, as [didChangeAppLifecycleState] set it.
  bool _paused = false;
  bool _syncQueued = false;

  /// Runs the list's feed while something shows it, and until what is waiting on it is done: its first answer, the
  /// last chat to reopen, a conversation a notification or a 定时 asked to open.
  void _syncFeed() {
    final current = feed;
    // Paused: the background decides. Refused (this device was removed): nothing more until it is paired again (a new feed).
    if (current == null || _paused || current.unauthorized) return;
    if (_listShown || !current.loaded || _pendingOpen != null || _restoring) {
      current.start();
    } else {
      current.stop();
    }
  }

  /// After this frame (state changed during a build, a list came or went, the feed answered), the feed follows.
  void _queueSync() {
    if (_syncQueued) return;
    _syncQueued = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _syncQueued = false;
      if (mounted) _syncFeed();
    });
    WidgetsBinding.instance.scheduleFrame();
  }

  void _feedChanged() {
    _openPending();
    _queueSync();
  }

  /// A list came on screen or left it. Reported during build, so the feed follows after the frame.
  void _listPresence(Object list, bool shown) {
    final was = _listShown;
    shown ? _shownLists.add(list) : _shownLists.remove(list);
    if (was == _listShown || _syncQueued) return;
    _syncQueued = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _syncQueued = false;
      if (mounted) _syncFeed();
    });
    WidgetsBinding.instance.scheduleFrame();
  }
  // The main chat occupies the root route. Only secondary tools push a route.
  ChatScreen Function()? _active;
  String? _activeId;
  bool _fromHistory = false;
  bool _restoring = false;
  int _selection = 0;
  final _searchText = TextEditingController();
  final _positions = <String, double>{};
  ConversationFeed? feed;

  Future<void> _access(BackendClient client) async {
    try {
      if (await client.checkAccess() && mounted && client == widget.state.client) {
        setState(() {});
        unawaited(ApplePush.refresh(client));
      }
    } on BackendError {
      /* Conversation access and reconnection remain available. */
    }
  }

  /// [asking]: the one that led here (a project picked), its page and overlay still in front.
  Future<void> _startChat(Project project, _Asking asking, {_DraftAction? action}) async {
    if (project.choices.isEmpty) return _open(project: project, action: action);
    final account = await asking.sheet(() => showAdaptiveSheet<ProjectAccount>(
      context: context,
      isScrollControlled: true,
      builder: (context) => AccountPicker(project: project),
    ));
    if (account != null && asking.still) _open(project: project, account: account.name, action: action);
  }

  Future<void> _archive() async {
    final api = widget.state.client!;
    try {
      final entries = records(await api.manage('GET', 'conversations?archived=1'));
      if (!mounted) return;
      final id = await showAdaptiveSheet<String>(
        context: context,
        builder: (ctx) => SafeArea(
          child: ListView(
            shrinkWrap: true,
            children: [
              if (entries.isEmpty) const ListTile(title: Text('还没有归档对话')),
              for (final item in entries)
                ListTile(
                  title: Text(item['name']),
                  subtitle: Text(item['projectId']),
                  trailing: TextButton(onPressed: () => Navigator.pop(ctx, item['id']), child: const Text('恢复')),
                ),
            ],
          ),
        ),
      );
      if (id == null || !mounted) return;
      await api.manage('PUT', 'conversations/$id', body: {'archived': false});
      await _refresh();
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    }
  }

  /// The search (GET search, the desktop's too): while it has words, the list shows its results instead.
  Search? search;
  bool searching = false;
  Timer? _typing;

  /// When the App stopped being in front (inactive, then hidden and paused), until it is in front again, and what the
  /// feed held then (it was in front: never told from the background).
  DateTime? _left;
  Set<String> _held = const {};
  List<Conversation>? _leftList;

  void _leave() {
    if (_left != null) return;
    _left = currentTime();
    _held = feed == null ? const {} : heldEvents(feed!);
    _leftList = feed?.conversations;
  }
  late final BackgroundWatch? _watch = widget.notifier == null ? null : BackgroundWatch(widget.notifier!);
  StreamSubscription<String>? _taps;
  String? _pendingOpen;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _attach();
    ApplePush.listen(_openApple);
    _taps = widget.notifier?.taps.listen(_openTapped);
    unawaited(widget.notifier?.init().catchError((_) {}).then((_) => _checkNotifying()));
  }

  /// Counts the checks: only the latest one's answer counts (an earlier one may come back after it).
  int _notifyCheck = 0;

  Future<void> _checkNotifying() async {
    final notifier = widget.notifier;
    if (notifier == null) return;
    final check = ++_notifyCheck;
    final allowed = await notifier.allowed().catchError((_) => true);
    if (!mounted || check != _notifyCheck) return;
    _notifying = allowed;
    // Said only once the App had gone to the background again: the background follows what the OS says now (watch
    // from now when allowed, stop asking when not).
    if (_paused) _watchInBackground();
  }

  @override
  void didUpdateWidget(covariant ConversationsScreen old) {
    super.didUpdateWidget(old);
    if (feed?.client != widget.state.client) _attach();
  }

  void _attach() {
    _watch?.stop();
    feed?.removeListener(_feedChanged);
    feed?.dispose();
    search?.dispose();
    _typing?.cancel();
    searching = false;
    final client = widget.state.client;
    feed = client == null ? null : (ConversationFeed(client, wait: widget.feedWait)..addListener(_feedChanged)..start());
    search = client == null ? null : Search(client);
    browsing = false;
    _active = null;
    _activeId = null;
    _fromHistory = false;
    _pendingOpen = null;
    _selection++;
    _restoring = client != null;
    if (feed != null) unawaited(_restore(feed!, _selection, initial: true));
    _positions.clear();
    _parkedLead = null;
    _navigateLead = null;
    threadDrafts.clear();
    if (draft.text.isNotEmpty) draft.clear();
    if (client != null && !client.owner && client.profile.addresses.any((s) => s.startsWith('https://'))) unawaited(_access(client));
  }

  Future<void> _refresh() async {
    final client = widget.state.client;
    if (client != null && !client.canManage && client.profile.secureOnly) await _access(client);
    await (feed?.refresh() ?? Future<void>.value());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _left = null;
      _watch?.stop();
      final wasPaused = _paused;
      _paused = false;
      search?.resume();
      final client = widget.state.client;
      if (client != null && !client.canManage && client.profile.secureOnly) unawaited(_access(client));
      // A poll from before the background may hang on a connection the OS dropped: ask afresh now (its answer, when
      // it still comes, is dropped as one from an earlier start). Only inactive (Control Center, a prompt): go on.
      if (wasPaused) feed?.stop();
      _syncFeed();
      unawaited(_checkNotifying());
    } else if (state == AppLifecycleState.inactive || state == AppLifecycleState.hidden) {
      // The way out (app switcher, home) passes here first, a while before paused: from here on is news.
      _leave();
    } else if (state == AppLifecycleState.paused) {
      _paused = true;
      _leave();
      // A search still reading history asks again every few seconds: not from the background.
      search?.pause();
      _watchInBackground();
    }
  }

  /// In the background the list keeps polling (as long as the OS lets the app run) to notify, while notifications are
  /// allowed; also when the OS says so only after the App left (its answer late from the last time in front).
  void _watchInBackground() {
    final watch = _watch;
    if (watch == null || !_notifying) {
      watch?.stop();
      feed?.stop();
    } else if (feed != null && !watch.watching) {
      // A backend that tells its times: what happens from the moment the App left is told (BackgroundWatch places it).
      // One that does not: the next answers are compared with the list as the feed last had it, when the user was on a
      // list or on a page with no chat in front (新对话, search results, 设置: the feed rests there, its list the one the
      // user last had); from a chat (what ended there was seen there) the next answer is the start instead. A search
      // stays as it was (words, pages, filter).
      final known = _listShown || !_inChat;
      watch.start(feed!, current: known, left: _left, held: _held, before: _leftList);
      if (!known) feed!.resync();
      feed!.start();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    ApplePush.listen(null);
    _taps?.cancel();
    final entry = _entry;
    _entry = null;
    entry?.remove();
    _railState.dispose();
    _contextPane.dispose();
    _leadListComing.dispose();
    draft.dispose();
    _searchText.dispose();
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

  /// Counts each search the user closes: what was started from a closed one (a project choice still asking) is dropped.
  int _searchSession = 0;

  void _endSearch() {
    _searchSession++;
    _typing?.cancel();
    _searchText.clear();
    search?.search('');
    if (searching && mounted) setState(() => searching = false);
  }

  Future<void> _openApple(Map<Object?, Object?> data) async {
    if (!mounted) return;
    final client = widget.state.client;
    if (client == null) return;
    final tap = AppleTap.parse(data, client.profile.id);
    if (tap == null) {
      showMessage(context, '请切换到接收这条推送的后端');
      return;
    }
    _openTapped(tap.payload);
    final action = tap.action;
    if (action == null) return;
    try {
      final conversation = Conversation(id: tap.payload, projectId: '', name: '', status: '', attention: true,
        updatedAt: DateTime.fromMillisecondsSinceEpoch(0), turns: 0, waitingId: tap.request);
      final ref = await findApproval(client, conversation, tap.profile);
      if (!mounted || widget.state.client != client) return;
      if (ref == null || !tap.matches(ref)) {
        showMessage(context, '这个请求已经处理过或换了');
        return;
      }
      final label = switch (action) {
        ApprovalAction.approve => '批准',
        ApprovalAction.deny => '拒绝',
        ApprovalAction.reply => '发送回复',
      };
      final detail = action == ApprovalAction.reply ? '${ref.operation}\n\n${tap.reply}' : ref.operation;
      final confirmed = await confirmAction(context, '确认$label', detail, action: label, danger: action == ApprovalAction.approve);
      if (!mounted || widget.state.client != client || !confirmed) return;
      final result = await settleApproval(client, ref, action, text: tap.reply);
      if (mounted && widget.state.client == client) showMessage(context, result.message);
    } on BackendError {
      if (mounted && widget.state.client == client) showMessage(context, '无法核对请求，请在对话中查看');
    }
  }

  /// An explicit notification always wins over a pending cold-start restore.
  void _openTapped(String payload) {
    if (!mounted) return;
    // An approval's notification, or the line that says how its button went: the conversation, on the backend it is on.
    final notified = notifiedConversation(payload);
    if (notified != null && notified.profile != widget.state.client?.profile.id) {
      showMessage(context, '这个对话在另一个后端，请切换后查看');
      return;
    }
    final conversationId = notified?.conversation ?? payload;
    final prefix = taskPrefix(widget.state.client?.profile.id ?? '');
    if (conversationId.startsWith(taskPayload) && !conversationId.startsWith(prefix)) {
      showMessage(context, '这件任务在另一个后端，请切换后查看');
      return;
    }
    // What 领航 said unasked (its brief, what a patrol found): its page, on the backend that said it.
    final own = conversationId.startsWith(leadPayload);
    if (own && !conversationId.startsWith(leadPrefix(widget.state.client?.profile.id ?? ''))) {
      showMessage(context, '这是另一个后端的领航说的，请切换后查看');
      return;
    }
    _returnToChat();
    _cancelRestore();
    if (own) { _lead(); return; }
    if (conversationId.startsWith(prefix)) {
      _lead(conversationId.substring(prefix.length));
      return;
    }
    // A 定时 that did not start has no conversation: its page says why.
    if (conversationId.startsWith(schedulePayload)) { _schedules(); return; }
    if (_active != null && _activeId == conversationId) return;
    _endSearch();
    browsing = false;
    _pendingOpen = conversationId;
    feed?.start();
    _openPending();
  }

  void _cancelRestore() {
    _pendingOpen = null;
    _selection++;
    _restoring = false;
  }

  Future<void> _restore(ConversationFeed current, int selection, {bool initial = false}) async {
    final id = await widget.state.lastChat(current.client.profile.id);
    if (!mounted || selection != _selection) return;
    if (id == null || id.isEmpty) {
      final showList = initial && dockSidebar(context);
      setState(() {
        _restoring = false;
        browsing = showList;
      });
      return;
    }
    _pendingOpen = id;
    _openPending();
  }

  void _openPending() {
    final id = _pendingOpen, current = feed;
    if (id == null || current == null || !current.loaded || current.pending || !mounted) return;
    _pendingOpen = null;
    unawaited(_locate(current, id, _selection));
  }

  Future<void> _locate(ConversationFeed current, String id, int selection) async {
    var match = current.conversations.where((item) => item.id == id).firstOrNull;
    // The last thread (or a notification) can be outside the first 30 results.
    if (match == null && current.hasMore) {
      try {
        match = await current.client.findConversation(id);
      } on BackendError catch (error) {
        if (!mounted || selection != _selection) return;
        if (!_restoring) showMessage(context, error.message);
        setState(() => _restoring = false);
        _syncFeed();
        return;
      }
    }
    if (!mounted || selection != _selection) return;
    if (match == null) {
      if (_restoring) {
        widget.state.rememberChat(current.client.profile.id, null);
      } else {
        showMessage(context, '这个对话已不存在，或不在当前后端上');
      }
      setState(() => _restoring = false);
      _syncFeed();
      return;
    }
    _open(conversation: match);
  }

  /// A search result: its conversation (as the list holds it, else as the hit tells it), at the matching turn when
  /// a message matched, at its end when only the name did.
  void _openHit(SearchHit hit) {
    final held = feed?.conversations.where((item) => item.id == hit.conversationId).firstOrNull;
    _open(conversation: held ?? hit.conversation, revealTurn: hit.message?.turnId);
  }

  /// 全部项目 or one project to search in, as the desktop's project line.
  /// [from]: where the chip is (the search page, or the iPad search over the workspace).
  Future<void> _pickProject(ConversationFeed current, Search search, BuildContext from) async {
    final asking = _Asking(this, from, search: true);
    // The list may be resting (search results hide it): projects added since must be choosable.
    if (current.projectsStale) await current.refreshProjects().catchError((_) {});
    if (!asking.still) return;
    final pins = await projectPins(current.client);
    if (!asking.still) return;
    final eligible = current.projects.where((item) => item.canChat).toList()..sort((a, b) => a.name.compareTo(b.name));
    final projects = pinnedFirst(eligible, pins, (item) => item.id);
    final picked = await asking.sheet(() => showAdaptiveSheet<String>(context: context, builder: (sheet) => SafeArea(child: ListView(shrinkWrap: true, children: [
      ListTile(leading: Icon(search.project.isEmpty ? Icons.check : Icons.layers_outlined), title: const Text('全部项目'), onTap: () => Navigator.pop(sheet, '')),
      for (final item in projects)
        ListTile(leading: Icon(search.project == item.id ? Icons.check : Icons.folder_outlined), title: Text(item.name), onTap: () => Navigator.pop(sheet, item.id)),
    ]))));
    if (picked != null && asking.still) search.scope(project: picked);
  }

  Future<void> _pickListProject(ConversationFeed current) async {
    final asking = _Asking(this, context);
    final pins = await projectPins(current.client);
    if (!asking.still) return;
    final eligible = current.projects.where((item) => item.canChat).toList()..sort((a, b) => a.name.compareTo(b.name));
    final projects = pinnedFirst(eligible, pins, (item) => item.id);
    final picked = await asking.sheet(() => showAdaptiveSheet<String>(context: context, builder: (sheet) => SafeArea(child: ListView(shrinkWrap: true, children: [
      ListTile(leading: Icon(_projectScope.isEmpty ? Icons.check : Icons.layers_outlined), title: const Text('全部项目'), onTap: () => Navigator.pop(sheet, '')),
      for (final item in projects)
        ListTile(leading: Icon(_projectScope == item.id ? Icons.check : Icons.folder_outlined), title: Text(item.name), onTap: () => Navigator.pop(sheet, item.id)),
    ]))));
    if (picked != null && asking.still) setState(() => _projectScope = picked);
  }

  void _open({Conversation? conversation, Project? project, String? account, String? revealTurn, _DraftAction? action}) {
    final client = widget.state.client, current = feed;
    if (client == null || current == null) return;
    _cancelRestore();
    final secondary = _section != null || ModalRoute.of(context)?.isCurrent == false;
    final fromList = browsing && !secondary;
    final useDraft = action != null;
    final initialText = useDraft ? draft.text : threadDrafts[conversation?.id] ?? '';
    if (useDraft) draft.clear();
    FocusScope.of(context).unfocus();
    void remember(String? id) {
      if (mounted && feed == current) widget.state.rememberChat(client.profile.id, id);
    }
    final key = UniqueKey();
    ChatScreen screen() => ChatScreen(
      key: key, client: client, feed: current, conversation: conversation, onTask: _lead,
      projectId: project?.id ?? conversation!.projectId, account: account, revealTurn: revealTurn,
      initialText: initialText, attachOnOpen: action == _DraftAction.attach,
      onDraft: (id, text) {
        if (!mounted || feed != current) return;
        if (id != null) {
          if (text.isEmpty) {
            threadDrafts.remove(id);
          } else {
            threadDrafts[id] = text;
          }
        } else if (useDraft && draft.text.isEmpty && text.isNotEmpty) {
          draft.text = text;
        }
      },
      initialOffset: revealTurn == null ? _positions[conversation?.id] ?? 0 : 0,
      onScroll: (id, offset) {
        if (mounted && feed == current) _positions[id] = offset;
      },
      onCreated: (id) {
        if (!secondary) _activeId = id;
        remember(id);
      },
      onFork: secondary ? null : (created) => _open(conversation: created),
      onRemoved: secondary ? null : () {
        if (fromList) remember(null);
        _select(fromList ? Destination.history : Destination.compose);
      },
      onHistory: fromList ? _showHistory : null,
      // The phone's drawer shows the list too: open, it keeps the list asking (also across a resize that closes it).
      drawer: secondary ? null : (active) => _drawer(current),
      onCompose: secondary ? null : () => _select(Destination.compose),
    );
    remember(conversation?.id);
    if (secondary) {
      openThreads++;
      _syncFeed();
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => screen())).then((_) {
        openThreads--;
        if (mounted) _syncFeed();
      });
      return;
    }
    setState(() {
      browsing = false;
      _fromHistory = fromList;
      _active = screen;
      _activeId = conversation?.id;
    });
    _syncFeed();
  }

  void _showHistory() {
    _cancelRestore();
    setState(() {
      _active = null;
      browsing = true;
    });
    feed?.start();
  }

  void _leaveHistory() {
    _endSearch();
    setState(() {
      browsing = false;
      _restoring = true;
    });
    unawaited(_restore(feed!, ++_selection));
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

  Future<void> _conversationActions(ConversationFeed current, Conversation item) async {
    final ios = iosGlass(context);
    final action = await showAdaptiveSheet<String>(
      context: context,
      builder: (sheet) {
        final p = sheet.palette;
        return SafeArea(
          child: ListView(
            shrinkWrap: true,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 8),
                child: Text(
                  item.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: p.text2),
                ),
              ),
              ListTile(
                leading: Icon(
                  item.pinned
                      ? (ios ? CupertinoIcons.pin_slash : Icons.push_pin)
                      : (ios ? CupertinoIcons.pin : Icons.push_pin_outlined),
                ),
                title: Text(item.pinned ? '取消置顶' : '置顶对话'),
                onTap: () => Navigator.pop(sheet, 'pin'),
              ),
              ListTile(
                leading: const Icon(Icons.edit_outlined),
                title: const Text('重命名'),
                onTap: () => Navigator.pop(sheet, 'rename'),
              ),
              if (current.client.canManage) ...[
                ListTile(
                  leading: const Icon(Icons.archive_outlined),
                  title: const Text('归档对话'),
                  onTap: () => Navigator.pop(sheet, 'archive'),
                ),
                ListTile(
                  leading: Icon(Icons.delete_outline_rounded, color: p.red),
                  title: Text('删除对话', style: TextStyle(color: p.red)),
                  onTap: () => Navigator.pop(sheet, 'delete'),
                ),
              ],
            ],
          ),
        );
      },
    );
    if (action == null || !mounted || feed != current) return;
    if (action == 'pin') {
      final next = !item.pinned;
      try {
        await current.client.setPinned(item.id, next);
        current.applyPinned(item.id, next);
        if (mounted) showMessage(context, next ? '已置顶' : '已取消置顶');
      } on BackendError catch (error) {
        if (mounted) showMessage(context, error.message);
      }
      return;
    }
    if (action == 'rename') {
      final controller = TextEditingController(text: item.name);
      final name = await showDialog<String>(
        context: context,
        builder: (dialog) => AlertDialog(
          title: const Text('重命名对话'),
          content: TextField(controller: controller, autofocus: true, maxLength: 100),
          actions: [
            TextButton(onPressed: () => Navigator.pop(dialog), child: const Text('取消')),
            FilledButton(onPressed: () => Navigator.pop(dialog, controller.text.trim()), child: const Text('保存')),
          ],
        ),
      );
      if (name == null || name.isEmpty || !mounted || feed != current) return;
      try {
        await current.client.rename(item.id, name);
        current.syncNow();
      } on BackendError catch (error) {
        if (mounted) showMessage(context, error.message);
      }
      return;
    }
    final remove = action == 'delete';
    if (remove && !await confirmAction(context, '删除对话', '将永久删除此对话记录，无法恢复。', action: '删除')) return;
    if (!mounted || feed != current) return;
    try {
      await current.client.manage(remove ? 'DELETE' : 'PUT', 'conversations/${item.id}', body: remove ? null : {'archived': true});
      if (!mounted || feed != current) return;
      if (_activeId == item.id) {
        widget.state.rememberChat(current.client.profile.id, null);
        setState(() {
          _active = null;
          _activeId = null;
        });
      }
      current.syncNow();
    } on BackendError catch (error) {
      if (mounted) showMessage(context, error.message);
    }
  }

  /// 定时, as on the desktop; a run's conversation opens from there as from the list.
  void _schedules() {
    final client = widget.state.client, current = feed;
    if (client == null || current == null) return;
    void openConv(String id) {
      final known = feed?.conversations.where((item) => item.id == id).firstOrNull;
      if (known != null) { _open(conversation: known); return; }
      // Not on the list's page yet (just opened): once the list has it.
      _pendingOpen = id;
      feed?.start();
      unawaited(feed?.refresh());
    }
    if (hasRail(context)) {
      _showSection(
        SchedulesScreen(key: UniqueKey(), client: client, onConversation: openConv),
        Destination.schedules,
        contextList: null,
        onLeave: () {},
      );
      return;
    }
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => SchedulesScreen(client: client, onConversation: openConv)));
  }

  // Keep the chat mounted behind a primary section. Details and sheets still
  // use the full navigator, but changing a section never slides the rail.
  Widget? _section;
  LocalHistoryEntry? _entry;
  final _railState = ValueNotifier<({Destination active, LeadBoard? board})>((active: Destination.history, board: null));
  final _contextPane = ValueNotifier<Widget?>(null);
  // 领航's first request for its board has no answer yet: until it has, its column keeps its place, empty.
  final _leadListComing = ValueNotifier(false);
  String _projectScope = '';

  void _returnToChat() {
    Navigator.of(context).popUntil((route) => route.isFirst);
    _entry?.remove();
  }

  void _showSection(
    Widget child,
    Destination active, {
    LeadBoard? board,
    Widget? contextList,
    required VoidCallback onLeave,
  }) {
    _entry?.remove();
    _entry = LocalHistoryEntry(onRemove: () {
      if (_entry == null) return;
      _entry = null;
      if (!mounted) return;
      setState(() => _section = null);
      _railState.value = (active: Destination.history, board: _railState.value.board);
      _contextPane.value = null;
      onLeave();
    });
    ModalRoute.of(context)!.addLocalHistoryEntry(_entry!);
    _railState.value = (active: active, board: board ?? _railState.value.board);
    _contextPane.value = contextList;
    setState(() => _section = child);
  }

  // On a tab switch keep the active task, its draft and scroll position in
  // the tree. The hidden lead page suspends its feed until selected again.
  ({LeadScreen screen, Destination page, Widget? pane})? _parkedLead;
  ValueChanged<Destination>? _navigateLead;

  void _phoneTab(Destination page) {
    final current = feed;
    if (current == null || page == _railState.value.active) return;
    WorkspaceLayout.pageChosenFrom(context);
    FocusScope.of(context).unfocus();
    _cancelRestore();
    final section = _section;
    if (section is LeadScreen) {
      if (page == Destination.tasks && _navigateLead != null) {
        _navigateLead!(page);
        return;
      }
      _parkedLead = (screen: section, page: _railState.value.active, pane: _contextPane.value);
    }
    if (page == Destination.history) {
      _entry?.remove();
    } else {
      _select(page);
    }
  }

  void _showLead(LeadScreen screen, Destination page, {Widget? pane}) {
    openThreads++;
    _syncFeed();
    _showSection(screen, page, contextList: pane, onLeave: () {
      if (_parkedLead == null) _navigateLead = null;
      openThreads--;
      _syncFeed();
    });
  }

  void _lead([String task = '', Destination page = Destination.lead, String channel = '']) {
    final client = widget.state.client, current = feed;
    if (client == null || current == null) return;
    final parked = _parkedLead;
    _parkedLead = null;
    if (parked != null && parked.screen.feed == current && task.isEmpty && channel.isEmpty &&
        (parked.page == page || _navigateLead != null)) {
      _showLead(parked.screen, parked.page, pane: parked.pane);
      if (parked.page != page) _navigateLead!(page);
      return;
    }
    _navigateLead = null;
    late final LeadScreen screen;
    screen = LeadScreen(
      key: UniqueKey(), client: client, feed: current, wait: widget.feedWait, initialTask: task,
      initialPage: page, initialChannel: channel, select: _select,
      drawerBuilder: (active, board, ch, sel, openCh) => _Covering(
        child: _ListPresence(
          onShown: _listPresence,
          always: true,
          child: _menu(current, active: active, board: board, channel: ch, select: sel, openChannel: openCh),
        ),
      ),
      onWorkspace: (active, board, contextList, settled, navigate) {
        if (mounted && _section == screen) {
          _navigateLead = navigate;
          _railState.value = (active: active, board: board ?? _railState.value.board);
          _contextPane.value = contextList;
          _leadListComing.value = !settled;
        }
      },
    );
    _leadListComing.value = true;
    _showLead(screen, task.isEmpty ? page : Destination.tasks);
  }

  void _workbench(ConversationFeed current) {
    _showSection(
      PhoneWorkbench(
        feed: current,
        drawer: _drawer(current),
        select: _select,
      ),
      Destination.workbench,
      onLeave: () {},
    );
  }

  void _manage(ConversationFeed current, Destination destination) {
    final menu = _menu(current, active: destination);
    Workbench buildScreen(BuildContext source) => Workbench(
      key: ValueKey((current.client, destination)), feed: current, servers: _backends,
      schedules: _schedules, openChat: (project) => unawaited(_startChat(project, _Asking(this, source))), sidebar: menu,
    );
    if (_section is PhoneWorkbench && !hasRail(context)) {
      // The account picker must return to the visible project route, not the hub underneath.
      final route = iosGlass(context)
          ? CupertinoPageRoute<void>(
              fullscreenDialog: destination == Destination.settings,
              builder: buildScreen,
            )
          : MaterialPageRoute<void>(builder: buildScreen);
      Navigator.of(context).push(route).then((_) {
        if (mounted && feed == current) unawaited(current.refreshProjects().catchError((_) {}));
      });
      return;
    }
    final screen = buildScreen(context);
    if (_section is Workbench) {
      _railState.value = (active: destination, board: _railState.value.board);
      _contextPane.value = null;
      setState(() => _section = screen);
      return;
    }
    _showSection(screen, destination, contextList: null, onLeave: () {
      if (feed == current && current.client == widget.state.client) {
        unawaited(current.refreshProjects().then((_) {
          if (mounted && feed == current) setState(() {});
        }).catchError((_) {}));
      }
    });
  }

  /// 设置工作区 was offered because no project could chat when the page last knew: the feed rests on this page, so ask
  /// again first. One became usable meanwhile (enabled elsewhere): choose it for the draft instead.
  Future<void> _setupOrChoose() async {
    final current = feed, asking = _Asking(this, context);
    if (current == null) return;
    await current.refreshProjects().catchError((_) {});
    if (!asking.still) return;
    if (current.projects.any((project) => project.canChat)) {
      await _newChat(action: _DraftAction.compose, asking: asking);
    } else {
      _select(Destination.settings);
    }
  }

  /// [asking]: the one this goes on from (设置工作区), else one starting here, from [from] (the control that asked; the
  /// page when none is given).
  Future<void> _newChat({_DraftAction? action, _Asking? asking, BuildContext? from}) async {
    final current = feed;
    if (current == null) return;
    asking ??= _Asking(this, from ?? context);
    FocusScope.of(context).unfocus();
    // The list may have been stopped for a while (no list on screen): projects added since must be choosable.
    if (current.projects.isEmpty || current.projectsStale) await current.refreshProjects().catchError((_) {});
    if (!asking.still) return;
    final pins = await projectPins(current.client);
    if (!asking.still) return;
    final eligible = current.projects.where((item) => item.canChat).toList()
      ..sort((a, b) => a.running != b.running ? (a.running ? -1 : 1) : a.name.compareTo(b.name));
    final projects = pinnedFirst(eligible, pins, (item) => item.id);
    final picked = await asking.sheet(() => showAdaptiveSheet<Project>(context: context, isScrollControlled: true, builder: (context) => ProjectPicker(projects: projects)));
    if (picked == null || !asking.still) return;
    // A project with several accounts: the conversation is with one of them, chosen here.
    await _startChat(picked, asking, action: action);
  }

  void _backends() {
    final state = widget.state;
    showAdaptiveSheet<void>(context: context, builder: (sheet) {
      final palette = sheet.palette;
      return SafeArea(child: SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
        for (final profile in state.profiles)
          ListTile(
            leading: Icon(profile.id == state.current?.id ? Icons.check_circle : Icons.circle_outlined, color: profile.id == state.current?.id ? palette.green : palette.text3),
            title: Text(profile.name),
            subtitle: Text(profile.destination, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: palette.text3, fontSize: 12)),
            onTap: () {
              Navigator.pop(sheet);
              if (profile.id != state.current?.id) {
                _returnToChat();
                state.switchTo(profile);
              }
            },
            trailing: IconButton(icon: const Icon(Icons.more_horiz), onPressed: () { Navigator.pop(sheet); _editBackend(profile); }),
          ),
        ListTile(leading: const Icon(Icons.add), title: const Text('添加后端'), onTap: () {
          Navigator.pop(sheet);
          _returnToChat();
          Navigator.of(context).push(MaterialPageRoute(builder: (_) => ConnectScreen(state: state, canClose: true)));
        }),
      ])));
    });
  }

  Future<void> _editBackend(Profile profile) async {
    final nameInput = TextEditingController(text: profile.name);
    String? takenName() {
      final name = nameInput.text.trim();
      if (name.isEmpty) {
        showMessage(context, '请填写机器名称');
        return null;
      }
      return name.length > 100 ? name.substring(0, 100) : name;
    }
    if (profile.ssh != null) {
      final saved = await showAdaptiveSheet<String>(context: context, isScrollControlled: true, useSafeArea: true, builder: (sheet) {
        final palette = sheet.palette;
        return SafeArea(
          child: SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(20, 4, 20, 20 + (hasRail(sheet) ? 0 : MediaQuery.viewInsetsOf(sheet).bottom)),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              Text('修改名称', style: Theme.of(sheet).textTheme.titleMedium),
              const SizedBox(height: 4),
              Text('只改这台手机上显示的名称，不会改那台机器自己的主机名。', style: TextStyle(color: palette.text3, fontSize: 12.5)),
              const SizedBox(height: 8),
              TextField(controller: nameInput, maxLength: 100, decoration: const InputDecoration(labelText: '机器名称')),
              const SizedBox(height: 16),
              FilledButton(onPressed: () { final name = takenName(); if (name != null) Navigator.pop(sheet, name); }, child: const Text('保存')),
              TextButton(onPressed: () async {
                final ok = await confirmAction(sheet, profile.name, '${profile.destination}\n从手机移除 SSH 连接与凭据？服务器和项目会保留。', action: '从手机上移除', danger: true);
                if (!ok || !sheet.mounted) return;
                Navigator.pop(sheet);
                if (mounted && profile.id == widget.state.current?.id) _returnToChat();
                await widget.state.remove(profile);
              }, child: Text('从手机上移除', style: TextStyle(color: palette.red))),
            ]),
          ),
        );
      });
      if (saved != null && mounted) await widget.state.update(profile.copyWith(name: saved));
      return;
    }
    final addresses = [...profile.addresses];
    final input = TextEditingController();
    // The address this phone is on now, when this is the backend in use.
    final inUse = profile.id == widget.state.current?.id ? widget.state.client?.address : null;
    // What is typed in the field joins the list; false (and the reason shown) when it is not an address a phone may use.
    bool take() {
      if (input.text.trim().isEmpty) return true;
      try {
        final url = checkAddress(input.text);
        if (profile.secureOnly && !url.startsWith('https://')) throw BackendError('管理连接需要 HTTPS 地址');
        if (!addresses.contains(url)) addresses.add(url);
        input.clear();
        return true;
      } on BackendError catch (failure) {
        showMessage(context, failure.message);
        return false;
      }
    }
    final saved = await showAdaptiveSheet<String>(context: context, isScrollControlled: true, useSafeArea: true, builder: (sheet) => StatefulBuilder(builder: (sheet, setSheet) {
      final palette = sheet.palette;
      return SafeArea(
        child: SingleChildScrollView(
          padding: EdgeInsets.fromLTRB(20, 4, 20, 20 + (hasRail(sheet) ? 0 : MediaQuery.viewInsetsOf(sheet).bottom)),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            TextField(controller: nameInput, maxLength: 100, decoration: const InputDecoration(labelText: '机器名称')),
            const SizedBox(height: 4),
            Text('只改这台手机上显示的名称。下面是连接地址：先试最上面的，不通就自动换下一个；用着的时候网络变了也会自动换。按住拖动可以调整顺序。', style: TextStyle(color: palette.text3, fontSize: 12.5)),
            const SizedBox(height: 8),
            ReorderableListView(shrinkWrap: true, physics: const NeverScrollableScrollPhysics(), buildDefaultDragHandles: true, onReorderItem: (from, to) => setSheet(() {
              addresses.insert(to, addresses.removeAt(from));
            }), children: [
              for (final address in addresses)
                ListTile(key: ValueKey(address), dense: true, contentPadding: EdgeInsets.zero, title: Text(address, style: mono),
                    subtitle: address == addresses.first || address == inUse
                        ? Text([if (address == addresses.first) '优先', if (address == inUse) '正在用'].join(' · '), style: TextStyle(color: palette.text3, fontSize: 11.5))
                        : null,
                    trailing: IconButton(tooltip: '移除地址', icon: const Icon(Icons.close, size: 18), onPressed: addresses.length > 1 ? () => setSheet(() => addresses.remove(address)) : null)),
            ]),
            Row(children: [
              Expanded(child: TextField(controller: input, keyboardType: TextInputType.url, autocorrect: false, decoration: const InputDecoration(hintText: '添加地址'))),
              const SizedBox(width: 8),
              OutlinedButton(onPressed: () => setSheet(take), child: const Text('添加')),
            ]),
            const SizedBox(height: 16),
            // Typed but not yet added: saving takes it too, so a filled field is never dropped (as on the desktop).
            FilledButton(onPressed: () {
              final name = takenName();
              if (name != null && take()) { Navigator.pop(sheet, name); } else { setSheet(() {}); }
            }, child: const Text('保存')),
            TextButton(onPressed: () async {
              final ok = await confirmAction(sheet, '移除后端', '从手机移除 ${profile.name}？服务器和项目会保留。', action: '移除', danger: true);
              if (!ok || !sheet.mounted) return;
              Navigator.pop(sheet);
              if (mounted && profile.id == widget.state.current?.id) _returnToChat();
              await widget.state.remove(profile);
            }, child: Text('从手机上移除', style: TextStyle(color: palette.red))),
          ]),
        ),
      );
    }));
    if (saved != null && mounted) {
      final addressesChanged = addresses.length != profile.addresses.length || addresses.indexed.any((item) => item.$2 != profile.addresses[item.$1]);
      if (addressesChanged && profile.id == widget.state.current?.id) _returnToChat();
      await widget.state.update(profile.copyWith(name: saved, addresses: addresses));
    }
  }

  /// Global search overlay (⌘K / rail search icon) on tablets (>=600pt).
  Future<void> _openSearchDialog(ConversationFeed current) async {
    final activeSearch = search;
    if (activeSearch == null) return;
    await showAdaptiveSheet<void>(
      context: context,
      isScrollControlled: true,
      maxWidth: 520,
      maxHeight: 580,
      builder: (sheet) {
        final p = sheet.palette;
        return Padding(
          padding: EdgeInsets.only(bottom: hasRail(sheet) ? 0 : MediaQuery.viewInsetsOf(sheet).bottom),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 2, 8, 8),
                child: Row(
                  children: [
                    Icon(CupertinoIcons.search, size: 18, color: p.text2),
                    const SizedBox(width: 10),
                    Expanded(
                      child: TextField(
                        controller: _searchText,
                        autofocus: true,
                        decoration: const InputDecoration(
                          hintText: '搜索对话',
                          border: InputBorder.none,
                          enabledBorder: InputBorder.none,
                          focusedBorder: InputBorder.none,
                          filled: false,
                        ),
                        onChanged: _search,
                      ),
                    ),
                    IconButton(
                      tooltip: '关闭',
                      icon: const Icon(Icons.close, size: 18),
                      onPressed: () => Navigator.pop(sheet),
                    ),
                  ],
                ),
              ),
              Divider(height: .5, color: p.line),
              Expanded(
                child: ListenableBuilder(
                  listenable: Listenable.merge([current, activeSearch]),
                  builder: (ctx, _) {
                    if (activeSearch.query.isEmpty) {
                      final items = current.conversations.take(12).toList();
                      if (items.isEmpty) {
                        // Empty, it is still the list: the first conversation started elsewhere shows up here.
                        return _ListPresence(onShown: _listPresence, always: true,
                            child: Center(child: Text('输入关键词搜索对话与消息', style: TextStyle(color: p.text3, fontSize: 13))));
                      }
                      // The recent ones are the list too: it keeps asking while they show.
                      return _ListPresence(onShown: _listPresence, always: true, child: ListView.separated(
                        itemCount: items.length,
                        separatorBuilder: (_, _) => Padding(padding: const EdgeInsets.only(left: 16), child: Divider(color: p.line)),
                        itemBuilder: (_, i) {
                          final item = items[i];
                          return _Row(
                            conversation: item,
                            project: conversationPlace(current.project(item.projectId), item),
                            onTap: () {
                              Navigator.pop(sheet);
                              _returnToChat();
                              _open(conversation: item);
                            },
                          );
                        },
                      ));
                    }
                    return _searchList(current, activeSearch, onSelect: (hit) {
                      Navigator.pop(sheet);
                      _returnToChat();
                      _openHit(hit);
                    });
                  },
                ),
              ),
            ],
          ),
        );
      },
    );
    _endSearch();
  }

  /// A search: its scope (project, 含已归档), then the backend's results in its order, as on the desktop.
  Widget _searchList(ConversationFeed current, Search search, {ValueChanged<SearchHit>? onSelect}) {
    final palette = context.palette;
    final small = TextStyle(color: palette.text3, fontSize: 13);
    final note = search.error != null ? '搜不了：${search.error}'
        : search.indexing != null ? '还在整理历史消息（${search.indexing!.$1}/${search.indexing!.$2}），结果可能不全。'
        : search.hits.isEmpty ? (search.loading ? '正在搜…' : '没有匹配的对话或消息。') : null;
    final chosen = current.project(search.project)?.name ?? search.project;
    return ListView(padding: const EdgeInsets.only(bottom: 24), keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag, children: [
      Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 0), child: Wrap(spacing: 8, children: [
        Builder(builder: (from) => ActionChip(key: const ValueKey('searchProject'), avatar: Icon(search.project.isEmpty ? Icons.layers_outlined : Icons.folder_outlined, size: 16),
            label: Text(search.project.isEmpty ? '全部项目' : chosen), onPressed: () => unawaited(_pickProject(current, search, from)))),
        FilterChip(key: const ValueKey('searchArchived'), label: const Text('含已归档'), selected: search.archived, onSelected: (on) => search.scope(archived: on)),
      ])),
      if (note != null) Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 4), child: search.error == null ? Text(note, style: small)
          : Row(children: [Expanded(child: Text(note, style: small)), TextButton(key: const ValueKey('searchRetry'), onPressed: search.retry, child: const Text('重试'))])),
      for (final (index, hit) in search.hits.indexed) ...[
        if (index > 0) Padding(padding: const EdgeInsets.only(left: 16), child: Divider(color: palette.line)),
        _HitRow(hit: hit, project: current.project(hit.projectId)?.name ?? hit.projectId, onTap: () => (onSelect ?? _openHit)(hit)),
      ],
      if (search.next.isNotEmpty)
        Center(child: TextButton(onPressed: search.loading ? null : search.more, child: Text(search.loading ? '正在加载…' : '再看更多'))),
    ]);
  }

  /// Docked (264pt on >=900pt) or slide-over (286pt on 600..899pt) conversation timeline list.
  Widget _conversationsContextList(ConversationFeed current) {
    return _ListPresence(onShown: _listPresence, child: Builder(builder: (ctx) {
      final p = ctx.palette;
      final glassOverlay = !dockSidebar(ctx) && iosGlass(ctx);
      return Material(
        color: glassOverlay ? Colors.transparent : listPaneColor(ctx),
        shape: glassOverlay ? const RoundedRectangleBorder() : Border(right: BorderSide(color: p.line, width: .5)),
        child: Padding(
          padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(ctx).bottom),
          child: SafeArea(
            right: false,
            child: ListenableBuilder(
              listenable: current,
              builder: (ctx, _) {
                final filtered = _projectScope.isEmpty
                    ? current.conversations
                    : current.conversations.where((c) => c.projectId == _projectScope);
                final scopeName = _projectScope.isEmpty ? '全部项目' : (current.project(_projectScope)?.name ?? _projectScope);
                final now = currentTime();
                final sections = groupConversations(filtered, now);
                final scoped = sections.values.expand((items) => items).toList();
                final listWidget = ListView.builder(
                  // Docked (landscape) and slid over (portrait) are two lists in turn: one saved place per
                  // workspace (another backend starts at its own).
                  key: PageStorageKey<String>('conversation-context-list:${current.client.profile.id}'),
                  primary: false,
                  padding: EdgeInsets.fromLTRB(8, glassOverlay ? 10 : 6, 8, glassOverlay ? 24 : 16),
                  itemCount: scoped.length + (current.hasMore ? 1 : 0),
                  itemBuilder: (ctx, index) {
                    if (index == scoped.length) return LoadMoreSpinner(onShown: current.loadMore);
                    final item = scoped[index];
                    final sec = conversationDateSection(item, now);
                    final first = index == 0 || conversationDateSection(scoped[index - 1], now) != sec;
                    final selected = _active != null && _activeId == item.id;
                    final secColor = conversationSectionColor(sec, p);
                    return Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        if (first)
                          Padding(
                            padding: EdgeInsets.fromLTRB(8, index == 0 ? 4 : 12, 8, 4),
                            child: Row(
                                          children: [
                                            if (sec == '置顶') ...[
                                              Icon(iosGlass(ctx) ? CupertinoIcons.pin_fill : Icons.push_pin_outlined, size: 11.5, color: secColor),
                                              const SizedBox(width: 4),
                                            ],
                                            Text(
                                              sec,
                                              style: TextStyle(
                                                fontSize: 11.5,
                                                fontWeight: FontWeight.w700,
                                                color: secColor,
                                              ),
                                            ),
                                            const SizedBox(width: 5),
                                            Text(
                                              '${sections[sec]?.length ?? 0}',
                                              style: TextStyle(
                                                fontSize: 11,
                                                color: secColor.withValues(alpha: .72),
                                              ),
                                            ),
                                          ],
                                        ),
                                      ),
                                    ConversationTimelineTile(
                                      item: item,
                                      place: conversationPlace(current.project(item.projectId), item),
                                      selected: selected,
                                      surfaceSelection: true,
                                      onTap: () {
                                        if (!WorkspaceLayout.chosenIn(ctx)) return;
                                        _open(conversation: item);
                                      },
                                      onLongPress: () {
                                        if (!WorkspaceLayout.actsNow(ctx)) return;
                                        unawaited(_conversationActions(current, item));
                                      },
                                      onDismiss: item.waits && item.reminder.isNotEmpty
                                          ? () {
                                              if (!WorkspaceLayout.actsNow(ctx)) return;
                                              unawaited(_dismiss(item));
                                            }
                                          : null,
                                    ),
                                  ],
                                );
                              },
                            );
                final listBody = !current.loaded
                    ? Center(
                        child: current.error != null
                            ? Text(current.error!, style: TextStyle(color: p.text3, fontSize: 12.5))
                            : const CircularProgressIndicator.adaptive(),
                      )
                    : scoped.isEmpty
                    ? Center(child: Text('暂无对话', style: TextStyle(color: p.text3, fontSize: 13)))
                    : glassOverlay
                    ? ShaderMask(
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
                        child: listWidget,
                      )
                    : listWidget;
                void onNewChat() {
                  // Slid over, the list closes for the picker (the page asks); docked, it stays, and is what asked.
                  final docked = WorkspaceLayout.listShownOf(ctx) && dockSidebar(ctx);
                  if (!WorkspaceLayout.chosenIn(ctx)) return;
                  unawaited(_newChat(from: docked ? ctx : null));
                }
                return Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Container(
                      height: kToolbarHeight,
                      padding: EdgeInsets.only(left: dockHeaderLeft(ctx, 10), right: glassOverlay ? 10 : 4),
                      decoration: glassOverlay
                          ? null
                          : BoxDecoration(border: Border(bottom: BorderSide(color: p.line, width: .5))),
                      child: Row(
                        children: [
                          Expanded(
                            child: Align(
                              alignment: Alignment.centerLeft,
                              child: Material(
                                color: _projectScope.isEmpty ? Colors.transparent : p.accent.withValues(alpha: .11),
                                borderRadius: BorderRadius.circular(9),
                                child: InkWell(
                                  borderRadius: BorderRadius.circular(9),
                                  onTap: () => unawaited(_pickListProject(current)),
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                                    child: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Flexible(
                                          child: Text(
                                            scopeName,
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: TextStyle(
                                              fontSize: 13.5,
                                              fontWeight: FontWeight.w600,
                                              color: _projectScope.isEmpty ? p.text : p.accent,
                                            ),
                                          ),
                                        ),
                                        const SizedBox(width: 5),
                                        Text(
                                          '${scoped.length}',
                                          style: TextStyle(
                                            fontSize: 12,
                                            fontWeight: FontWeight.w500,
                                            color: _projectScope.isEmpty ? p.text3 : p.accent.withValues(alpha: .85),
                                          ),
                                        ),
                                        const SizedBox(width: 2),
                                        Icon(
                                          CupertinoIcons.chevron_down,
                                          size: 11,
                                          color: _projectScope.isEmpty ? p.text3 : p.accent,
                                        ),
                                      ],
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                          if (glassOverlay)
                            Tooltip(
                              message: '新对话',
                              child: GlassPress(
                                scale: 0.90,
                                child: Glass(
                                  radius: 18,
                                  capsule: true,
                                  tint: const Color(0xD9087CF1),
                                  child: InkWell(
                                    customBorder: const CircleBorder(),
                                    onTap: onNewChat,
                                    child: const SizedBox(
                                      width: 36,
                                      height: 36,
                                      child: Icon(CupertinoIcons.square_pencil, size: 17, color: Colors.white),
                                    ),
                                  ),
                                ),
                              ),
                            )
                          else
                            IconButton(
                              tooltip: '新对话',
                              icon: Icon(CupertinoIcons.square_pencil, size: 19, color: p.text),
                              onPressed: onNewChat,
                            ),
                        ],
                      ),
                    ),
                    Expanded(child: listBody),
                    if (current.client.canManage)
                      InkWell(
                        onTap: () {
                          if (!WorkspaceLayout.chosenIn(ctx)) return;
                          unawaited(_archive());
                        },
                        child: Container(
                          constraints: const BoxConstraints(minHeight: 40),
                          padding: const EdgeInsets.symmetric(horizontal: 14),
                          decoration: BoxDecoration(
                            border: Border(
                              top: BorderSide(
                                color: glassOverlay ? p.line.withValues(alpha: .45) : p.line,
                                width: .5,
                              ),
                            ),
                          ),
                          child: Row(
                            children: [
                              Icon(Icons.archive_outlined, size: 15, color: p.text2),
                              const SizedBox(width: 8),
                              Text('已归档对话', style: TextStyle(fontSize: 12.5, color: p.text2, fontWeight: FontWeight.w500)),
                            ],
                          ),
                        ),
                      ),
                  ],
                );
              },
            ),
          ),
        ),
      );
    }));
  }

  WorkspaceDrawer _menu(
    ConversationFeed current, {
    Destination active = Destination.history,
    LeadBoard? board,
    String channel = '',
    ValueChanged<Destination>? select,
    ValueChanged<String>? openChannel,
  }) {
    return WorkspaceDrawer(
      active: active,
      board: board ?? _railState.value.board,
      channel: channel,
      feed: current,
      select: select ?? _select,
      openChannel: openChannel ?? (id) => _lead('', Destination.lead, id),
      activeConversationId: _section == null && _active != null ? _activeId : null,
      onOpenConversation: (conv) {
        _returnToChat();
        _open(conversation: conv);
      },
      onLongPressConversation: (conv) => unawaited(_conversationActions(current, conv)),
      onCompose: () {
        _returnToChat();
        unawaited(_newChat());
      },
      projectScope: _projectScope,
      onProjectScopeChanged: (id) {
        if (mounted) setState(() => _projectScope = id);
      },
      onDismiss: (conv) => unawaited(_dismiss(conv)),
      onArchive: current.client.canManage
          ? () {
              _returnToChat();
              unawaited(_archive());
            }
          : null,
    );
  }

  /// The phone's drawer (built only while open) shows the live conversation timeline: open, it keeps the list asking.
  Widget _drawer(ConversationFeed current) => _Covering(child: _ListPresence(onShown: _listPresence, always: true, child: _menu(current)));

  void _select(Destination destination) {
    final current = feed;
    if (current == null) return;
    FocusScope.of(context).unfocus();
    _cancelRestore();
    switch (destination) {
      case Destination.workbench:
        _workbench(current);
      case Destination.search:
        if (hasRail(context)) {
          unawaited(_openSearchDialog(current));
          return;
        }
        _returnToChat();
        _endSearch();
        searching = true;
        _showHistory();
      case Destination.history:
      case Destination.compose:
        _returnToChat();
        _endSearch();
        searching = false;
        if (destination == Destination.compose) {
          widget.state.rememberChat(current.client.profile.id, null);
          setState(() {
            _active = null;
            browsing = false;
          });
          current.start();
        } else if (dockSidebar(context) && _active != null) {
          setState(() => browsing = false);
        } else {
          _showHistory();
        }
      case Destination.servers:
        _backends();
      case Destination.lead:
      case Destination.tasks:
      case Destination.channels:
        _lead('',destination);
      case Destination.schedules:
        _schedules();
      case Destination.archive:
        if (current.client.canManage) _archive();
      case Destination.devices:
      case Destination.operations:
      case Destination.projects:
      case Destination.accounts:
      case Destination.settings:
        if (!current.client.canManage || (destination == Destination.devices && !current.client.owner)) return;
        _manage(current, destination);
    }
  }

  @override
  Widget build(BuildContext context) {
    final current = feed;
    // What the feed waits on (a restore, a conversation to open) may have changed with this build.
    if (current != null) _queueSync();
    if (current == null) return _list(context);
    final section = _section;
    final rail = ValueListenableBuilder<({Destination active, LeadBoard? board})>(
      valueListenable: _railState,
      builder: (_, st, _) => WorkspaceRail(
        feed: current,
        select: _select,
        active: st.active,
        board: st.board,
        canReselectToggle: section != null || _active != null,
      ),
    );
    final mainStack = Stack(fit: StackFit.expand, children: [
      Offstage(offstage: section != null, child: TickerMode(
        enabled: section == null,
        child: ExcludeFocus(excluding: section != null, child: _content(context, current)),
      )),
      if (section is LeadScreen || _parkedLead != null)
        Offstage(offstage: section is! LeadScreen, child: TickerMode(
          enabled: section is LeadScreen,
          child: ExcludeFocus(excluding: section is! LeadScreen,
            child: section is LeadScreen ? section : _parkedLead!.screen),
        )),
      if (section != null && section is! LeadScreen) section,
    ]);
    // Choosing another page on the rail fades the new one in where it is; 对话 and 新对话 are one page.
    final content = ValueListenableBuilder<({Destination active, LeadBoard? board})>(
      valueListenable: _railState,
      child: mainStack,
      builder: (context, st, child) =>
          PhoneNavigation(
            active: st.active,
            select: _phoneTab,
            pending: st.board?.tasks.any((task) => task.needsDecision || task.status == 'wait') ?? false,
            leadVisible: section is LeadScreen,
            // Page fade is for the rail; iPhone and iPad portrait keep an immediate switch.
            child: SectionFade(section: _pageOf(st.active), child: child!),
          ),
    );
    return ListenableBuilder(
      listenable: Listenable.merge([_contextPane, _railState, _leadListComing]),
      builder: (_, _) => WorkspaceLayout(
        rail: rail,
        // The list slid over (iPad portrait) is put in front when opened, as the phone's drawer is.
        contextList: section == null ? _Covering(slidOver: true, child: _conversationsContextList(current)) : _contextPane.value,
        onSearch: () => _select(Destination.search),
        onCompose: () => unawaited(_newChat()),
        section: _pageOf(_railState.value.active),
        keepsListPlace: section is LeadScreen &&
            _leadListComing.value &&
            const {Destination.lead, Destination.tasks}.contains(_railState.value.active),
        child: content,
      ),
    );
  }

  /// The page a rail destination shows: 对话 and 新对话 are one page.
  static Destination _pageOf(Destination active) => active == Destination.compose ? Destination.history : active;

  Widget _content(BuildContext context, ConversationFeed current) {
    final active = _active;
    if (active != null) {
      return PopScope(
        canPop: _section != null || !_fromHistory,
        onPopInvokedWithResult: (popped, _) {
          if (_section == null && !popped && _fromHistory) _showHistory();
        },
        child: active(),
      );
    }
    if (browsing && !dockSidebar(context)) {
      return PopScope(
        canPop: _section != null,
        onPopInvokedWithResult: (popped, _) {
          if (_section == null && !popped) _leaveHistory();
        },
        child: _list(context),
      );
    }
    if (_restoring) {
      return ListenableBuilder(listenable: current, builder: (context, _) => Scaffold(
        body: current.error != null ? _status(current) : const Center(child: CircularProgressIndicator.adaptive()),
      ));
    }
    final ios = iosGlass(context);
    final rail = hasRail(context);
    return WorkspaceScaffold(
      backgroundColor: rail ? chatCanvasColor(context) : phoneCanvas(context),
      drawer: _drawer(current),
      appBar: (hasWorkspaceRail) => AppBar(
        automaticallyImplyLeading: !hasWorkspaceRail,
        leading: hasWorkspaceRail ? const RailLeading() : phoneBarGroup(context, const SidebarButton()),
        leadingWidth: ios && !rail ? 62 : null,
        centerTitle: ios && !rail,
        titleSpacing: 0,
        backgroundColor: rail ? chatCanvasColor(context) : phoneCanvas(context),
        shape: hasWorkspaceRail ? Border(bottom: BorderSide(color: context.palette.line, width: .5)) : null,
        title: GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: _backends,
          child: Column(crossAxisAlignment: ios && !rail ? CrossAxisAlignment.center : CrossAxisAlignment.start, children: [
            Text(hasWorkspaceRail ? '对话' : '新对话'),
            ListenableBuilder(listenable: current, builder: (context, _) {
              final offline = current.loaded && current.error != null;
              return Row(mainAxisSize: MainAxisSize.min, children: [
                Flexible(child: Text(offline ? '正在重连' : current.client.profile.name, maxLines: 1, overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: offline ? context.palette.amber : context.palette.text2, fontWeight: FontWeight.w400))),
                const SizedBox(width: 4),
                Icon(CupertinoIcons.chevron_down, size: 11, color: context.palette.text2),
              ]);
            }),
          ]),
        ),
      ),
      body: ListenableBuilder(listenable: current, builder: (context, _) {
        if (current.unauthorized || !current.loaded) return _status(current);
        final ready = current.projects.any((project) => project.canChat);
        final setup = !ready && current.client.canManage;
        return Column(children: [
          if (updateNotice(appVersion, current.updates, ios: ios) case final notice? when !current.closedNotices.contains(notice.key))
            _UpdateBar(notice: notice, onClose: () => current.closeNotice(notice.key)),
          Expanded(child: ChatWelcome(
            title: ready ? '想做点什么？' : '新对话',
            detail: ready ? '可以先写需求，稍后再选项目。' : setup ? '先配置账号和项目，就可以开始对话。' : '当前工作区没有可对话的项目。',
          )),
          DraftComposer(
            input: draft,
            choose: () => _newChat(action: _DraftAction.compose),
            attach: ready ? () => _newChat(action: _DraftAction.attach) : null,
            setup: setup ? () => unawaited(_setupOrChoose()) : null,
          ),
        ]);
      }),
    );
  }

  Widget _status(ConversationFeed current) {
    if (current.unauthorized) {
      return _Notice(icon: Icons.lock_outline, title: '这台手机已被移除', text: current.error ?? '', action: ('重新连接', () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ConnectScreen(state: widget.state, canClose: true)))));
    }
    return current.error != null
        ? _Notice(icon: Icons.wifi_off, title: '连不上后端', text: '${current.error}\n会自动重试。也可以检查手机的网络，或在后端设置里调整地址。', action: ('后端设置', _backends))
        : const Center(child: CircularProgressIndicator.adaptive());
  }

  Widget _list(BuildContext context) {
    final palette = context.palette;
    final current = feed;
    final rail = hasRail(context);
    final docked = dockSidebar(context);
    return WorkspaceScaffold(
      drawer: current == null ? null : _drawer(current),
      appBar: (hasWorkspaceRail) => AppBar(
        automaticallyImplyLeading: !hasWorkspaceRail,
        // With the rail this page is the conversation list itself (the docked width shows it as the side
        // list instead), so a list toggle here would only slide the same list over it.
        leading: hasWorkspaceRail ? null : searching || current == null ? BackButton(onPressed: _leaveHistory) : const SidebarButton(),
        flexibleSpace: !hasWorkspaceRail && iosGlass(context) ? glassBar : null,
        backgroundColor: !hasWorkspaceRail && iosGlass(context) ? Colors.transparent : null,
        shape: hasWorkspaceRail ? Border(bottom: BorderSide(color: palette.line, width: .5)) : null,
        titleSpacing: hasWorkspaceRail ? 16 : 0,
        title: searching
            ? TextField(controller: _searchText, autofocus: true, decoration: const InputDecoration(hintText: '搜索对话', border: InputBorder.none, filled: false), onChanged: _search)
            : hasWorkspaceRail ? const Text('对话') : GestureDetector(onTap: _backends, child: Row(mainAxisSize: MainAxisSize.min, children: [
                Flexible(child: Text(widget.state.current?.name ?? 'CoderFleet',overflow:TextOverflow.ellipsis)),
                const SizedBox(width: 4),
                Icon(Icons.expand_more, size: 20, color: palette.text3),
              ])),
        actions: [
          if (!rail) IconButton(tooltip: searching ? '关闭搜索' : '搜索对话', icon: Icon(searching ? Icons.close : Icons.search), onPressed: () => searching ? _endSearch() : setState(() => searching = true)),
          if (!searching && !rail && current?.client.canManage != true) IconButton(icon: const Icon(Icons.explore_outlined), tooltip: '领航', onPressed: _lead),
          if (!searching && current?.client.canManage == true) IconButton(icon: const Icon(Icons.archive_outlined), tooltip:'已归档',onPressed:_archive),
          if (!searching && !rail) IconButton(key: const ValueKey('schedules'), icon: const Icon(Icons.alarm), tooltip: '定时', onPressed: _schedules),
          if (!searching && !docked) IconButton(icon: const Icon(CupertinoIcons.square_pencil), tooltip: '新对话', onPressed: _newChat),
        ],
      ),
      body: current == null
          ? const SizedBox()
          : ListenableBuilder(listenable: Listenable.merge([current, search]), builder: (context, _) {
              if (current.unauthorized || !current.loaded) return _status(current);
              final filtered = searching || _projectScope.isEmpty
                  ? current.conversations
                  : current.conversations.where((c) => c.projectId == _projectScope);
              final now = currentTime();
              final list = groupConversations(filtered, now).values.expand((items) => items).toList();
              final notice = updateNotice(appVersion, current.updates, ios: defaultTargetPlatform == TargetPlatform.iOS);
              return Column(children: [
                if (notice != null && !current.closedNotices.contains(notice.key))
                  _UpdateBar(notice: notice, onClose: () => current.closeNotice(notice.key)),
                if (current.error != null)
                  Container(width: double.infinity, color: palette.amber.withValues(alpha: 0.12), padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
                      child: Text('连接中断，正在重连…', style: TextStyle(color: palette.amber, fontSize: 13))),
                // Only the history itself (or its empty page) is the list on screen: search results are not.
                Expanded(child: searching && search != null && search!.query.isNotEmpty
                    ? _searchList(current, search!)
                    : _ListPresence(onShown: _listPresence, always: true, child: list.isEmpty && !current.hasMore
                    ? const _Notice(icon: Icons.chat_bubble_outline, title: '还没有对话', text: '点右上角的笔，选一个项目开始。')
                    : RefreshIndicator.adaptive(
                        onRefresh: _refresh,
                        child: ListView.builder(
                            physics: const AlwaysScrollableScrollPhysics(),
                            padding: const EdgeInsets.only(bottom: 24),
                            itemCount: list.length + (current.hasMore ? 1 : 0),
                            itemBuilder: (context, index) {
                              // The row after the last conversation: reaching it asks for the next page.
                              if (index == list.length) return LoadMoreSpinner(onShown: current.loadMore);
                              final item = list[index];
                              final section = conversationDateSection(item, now), first = index == 0 || conversationDateSection(list[index - 1], now) != section;
                              final secColor = conversationSectionColor(section, palette);
                              return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                                if (first)
                                  Padding(padding: EdgeInsets.fromLTRB(16, index == 0 ? 8 : 20, 16, 4),
                                      child: Row(children: [
                                        if (section == '置顶') ...[
                                          Icon(iosGlass(context) ? CupertinoIcons.pin_fill : Icons.push_pin_outlined, size: 12, color: secColor),
                                          const SizedBox(width: 4),
                                        ],
                                        Text(section, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: secColor)),
                                      ]))
                                else
                                  Padding(padding: const EdgeInsets.only(left: 16), child: Divider(color: palette.line)),
                                _Row(conversation: item, project: conversationPlace(current.project(item.projectId), item), onTap: () => _open(conversation: item),
                                    onLongPress: () => unawaited(_conversationActions(current, item)),
                                    onDismiss: item.waits && item.reminder.isNotEmpty ? () => _dismiss(item) : null),
                              ]);
                            })))),
              ]);
            }),
    );
  }
}

/// One conversation: its name and time, the line its latest answer ended on, then its state (in words) and project.
class _Row extends StatelessWidget {
  const _Row({required this.conversation, required this.project, required this.onTap, this.onLongPress, this.onDismiss});
  final Conversation conversation;
  final String project;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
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
    return InkWell(onTap: onTap, onLongPress: onLongPress, child: Padding(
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
        if (conversation.taskTitle.isNotEmpty)
          Text('${conversation.dispatched ? '领航派发' : '关联任务'} · ${conversation.taskTitle}',
            maxLines:1,overflow:TextOverflow.ellipsis,style:small.copyWith(color:palette.accent)),
      ]),
    ));
  }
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
            ? Padding(padding: const EdgeInsets.all(24), child: Text('当前工作区还没有能对话的项目。', style: TextStyle(color: palette.text3)))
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

/// Tells the screen whether this list is on screen: in a layout that shows it (docked and expanded, or slid over) and
/// not hidden by what is above it. A page pushed over its route, or a section in front of the chat, turns its tickers
/// off (an opaque route takes the ones under it off stage); a dialog or sheet leaves them on, the list still shows.
/// The phone's drawer and the iPad's list slid over, built only while open: each opening is an overlay put in front
/// ([RouteCount]), as a pushed page is.
class _Covering extends StatefulWidget {
  const _Covering({required this.child, this.slidOver = false});
  final Widget child;
  /// The list that slides over on an iPad held upright: put in front only then, not where it is docked (it is part of
  /// the page there, built as the iPad turns to landscape).
  final bool slidOver;
  @override
  State<_Covering> createState() => _CoveringState();
}

class _CoveringState extends State<_Covering> {
  bool _counted = false;

  /// The slid-over list is in front now. The iPad keeps it built while it is closed (its place in the list kept
  /// for the next opening, the docked list turning into it as the iPad turns upright): it counts each time it
  /// opens, not when it is built.
  bool _inFront = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (widget.slidOver) {
      final inFront = layoutClassOf(context) == LayoutClass.medium && WorkspaceLayout.listShownOf(context);
      if (inFront && !_inFront) RouteCount.instance.shown++;
      _inFront = inFront;
      return;
    }
    if (_counted) return;
    _counted = true;
    RouteCount.instance.shown++;
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

class _ListPresence extends StatefulWidget {
  const _ListPresence({required this.onShown, required this.child, this.always = false});
  final void Function(Object list, bool shown) onShown;
  final Widget child;
  /// Shown whenever it is built (a drawer, built only while open), whatever the layout says.
  final bool always;
  @override
  State<_ListPresence> createState() => _ListPresenceState();
}

class _ListPresenceState extends State<_ListPresence> {
  bool _shown = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final shown = (widget.always || WorkspaceLayout.listShownOf(context)) && TickerMode.valuesOf(context).enabled;
    if (shown == _shown) return;
    _shown = shown;
    widget.onShown(this, shown);
  }

  @override
  void dispose() {
    if (_shown) widget.onShown(this, false);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
