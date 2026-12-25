// App state: saved backends (in the Keychain / Keystore) and the long-poll
// feeds (conversation list, one conversation's turns, 领航's thread). Feeds pause while the
// app is in the background and resume at once when it comes back. Both follow
// only what is on screen: a page of the list, the latest turns of a conversation;
// the rest is fetched as the user scrolls.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import 'backend.dart';
import 'models.dart';
import 'clock.dart';

abstract class ProfileStore {
  Future<String?> lastChat(String profile);
  Future<void> rememberChat(String profile, String? id);
  Future<({List<Profile> profiles, String current})> load();
  Future<void> save(List<Profile> profiles, String current);
}

/// Profiles hold device tokens, so all of them live in secure storage.
class SecureProfileStore implements ProfileStore {
  static const _storage = FlutterSecureStorage();
  @override
  Future<String?> lastChat(String profile) => _storage.read(key: 'lastChat:$profile');
  @override
  Future<void> rememberChat(String profile, String? id) => _storage.write(key: 'lastChat:$profile', value: id);
  @override
  Future<({List<Profile> profiles, String current})> load() async {
    try {
      final raw = jsonDecode(await _storage.read(key: 'profiles') ?? '{}') as Map<String, dynamic>;
      final profiles = (raw['profiles'] as List? ?? const []).whereType<Map>().map((item) => Profile.fromJson(item.cast<String, dynamic>())).toList();
      return (profiles: profiles, current: raw['current'] as String? ?? '');
    } catch (_) {
      return (profiles: <Profile>[], current: '');
    }
  }

  @override
  Future<void> save(List<Profile> profiles, String current) =>
      _storage.write(key: 'profiles', value: jsonEncode({'profiles': profiles.map((item) => item.toJson()).toList(), 'current': current}));
}

class MemoryProfileStore implements ProfileStore {
  final _last = <String, String?>{};
  @override
  Future<String?> lastChat(String profile) async => _last[profile];
  @override
  Future<void> rememberChat(String profile, String? id) async { _last[profile] = id; }
  MemoryProfileStore([List<Profile>? profiles]) : profiles = profiles ?? [];
  List<Profile> profiles;
  String current = '';
  @override
  Future<({List<Profile> profiles, String current})> load() async => (profiles: [...profiles], current: current);
  @override
  Future<void> save(List<Profile> profiles, String current) async {
    this.profiles = [...profiles];
    this.current = current;
  }
}

typedef ClientFactory = BackendClient Function(Profile profile);

class AppState extends ChangeNotifier {
  AppState({required this.store, ClientFactory? clientFactory}) : _factory = clientFactory ?? ((profile) => BackendClient(profile));
  final ProfileStore store;
  final ClientFactory _factory;
  List<Profile> profiles = [];
  Profile? current;
  BackendClient? client;
  bool loaded = false;

  // Keep rapid switches ordered. A locked keychain must never block chatting.
  Future<void> _savingChat = Future.value();
  void rememberChat(String profile, String? id) {
    _savingChat = _savingChat.then((_) => store.rememberChat(profile, id)).catchError((_) {});
  }

  Future<String?> lastChat(String profile) async {
    await _savingChat;
    try { return await store.lastChat(profile); } catch (_) { return null; }
  }

  Future<void> load() async {
    final saved = await store.load();
    profiles = saved.profiles;
    _select(profiles.where((item) => item.id == saved.current).firstOrNull ?? profiles.firstOrNull);
    loaded = true;
    notifyListeners();
  }

  void _select(Profile? profile) {
    client?.close();
    current = profile;
    client = profile == null ? null : _factory(profile);
  }

  /// Adds (or replaces, by token) a backend after checking it answers, then switches to it.
  Future<void> add(Profile profile) async {
    final candidate = _factory(profile);
    try {
      await candidate.connect();
    } finally {
      candidate.close();
    }
    final existing = profiles.indexWhere((item) => item.token == profile.token);
    final next = [...profiles];
    if (existing >= 0) {
      next[existing] = profile;
    } else {
      next.add(profile);
    }
    await store.save(next, profile.id);
    profiles = next;
    _select(profile);
    notifyListeners();
  }

  Future<void> switchTo(Profile profile) async {
    _select(profile);
    await store.save(profiles, profile.id);
    notifyListeners();
  }

  Future<void> update(Profile profile) async {
    profiles = [for (final item in profiles) item.id == profile.id ? profile : item];
    if (current?.id == profile.id) {
      final live = client;
      // A new display name keeps the live connection; addresses, token or SSH still reconnect.
      final sameLink = live != null &&
          live.profile.token == profile.token &&
          live.profile.secureOnly == profile.secureOnly &&
          live.profile.ssh == profile.ssh &&
          live.profile.addresses.length == profile.addresses.length &&
          live.profile.addresses.indexed.every((item) => item.$2 == profile.addresses[item.$1]);
      if (sameLink) {
        current = profile;
        live.profile = profile;
      } else {
        _select(profile);
      }
    }
    await store.save(profiles, current?.id ?? '');
    notifyListeners();
  }

  Future<void> remove(Profile profile) async {
    rememberChat(profile.id, null);
    profiles = profiles.where((item) => item.id != profile.id).toList();
    if (current?.id == profile.id) _select(profiles.firstOrNull);
    await store.save(profiles, current?.id ?? '');
    notifyListeners();
  }
}

/// Runs a long-poll loop: `step` waits for one change. Errors back off from 1 s to 30 s.
abstract class Feed extends ChangeNotifier {
  bool _running = false;
  bool _disposed = false;
  int _generation = 0;

  // A switched-away thread can still receive the last long-poll response.
  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  String? error;
  bool unauthorized = false;

  Future<void> step();

  void start() {
    if (_disposed || _running) return;
    _running = true;
    final generation = ++_generation;
    unawaited(_loop(generation));
  }

  void stop() {
    _running = false;
    _generation++;
  }

  bool isCurrent(int generation) => _running && generation == _generation;

  Future<void> _loop(int generation) async {
    var delay = const Duration(seconds: 1);
    while (isCurrent(generation)) {
      try {
        await step();
        if (!isCurrent(generation)) return;
        if (error != null) {
          error = null;
          notifyListeners();
        }
        delay = const Duration(seconds: 1);
      } on BackendError catch (failure) {
        if (!isCurrent(generation)) return;
        error = failure.message;
        unauthorized = failure.unauthorized;
        notifyListeners();
        if (unauthorized) {
          _running = false;
          return;
        }
        await Future<void>.delayed(delay);
        delay = Duration(milliseconds: min(delay.inMilliseconds * 2, 30000));
      }
    }
  }

  @override
  void dispose() {
    _disposed = true;
    stop();
    super.dispose();
  }
}

class ConversationFeed extends Feed {
  ConversationFeed(this.client, {this.wait = const Duration(seconds: 25)});
  final BackendClient client;
  final Duration wait;
  /// Conversations asked for at first, and added each time the list is scrolled to its end.
  static const page = 30;
  String _etag = '';
  List<Conversation> conversations = [];
  /// 定时 whose latest run by the clock did not start (notified once each, in the background).
  List<ScheduleFailure> scheduleFailures = [];
  List<TaskNotice> taskNotices = [];
  /// What 领航 said unasked lately (notified once each, in the background).
  List<LeadNotice> leadNotices = [];
  List<Project> projects = [];
  bool loaded = false;
  DateTime _projectsAt = DateTime.fromMillisecondsSinceEpoch(0);
  /// 检查新版本: what the backend last said (it asks the release list itself, every few hours), and the notices closed here.
  Updates? updates;
  DateTime _updatesAt = DateTime.fromMillisecondsSinceEpoch(0);
  final Set<String> closedNotices = {};
  int _limit = page;
  /// Conversations on the backend; [conversations] holds the most recent of them.
  int total = 0;
  /// The answer on screen is for an earlier page size; the new one is on its way.
  bool pending = false;

  bool get hasMore => conversations.length < total;

  /// Asks for one more page (when the list is scrolled to its end).
  void loadMore() {
    if (!hasMore || pending) return;
    _limit += page;
    _ask();
  }

  void _ask() {
    pending = true;
    notifyListeners();
    // The poll in flight asks for the old page: start a new one.
    if (_running) {
      stop();
      start();
    }
  }

  @override
  Future<void> step() async {
    // An answer to a poll from before a stop (the list left the screen, the app came back, the page grew) is dropped:
    // it may be older than what a later poll already showed.
    final generation = _generation;
    // Project states (container running or not) change rarely; refresh them at most every 20 s.
    if (currentTime().difference(_projectsAt) > const Duration(seconds: 20)) {
      final ticket = ++_projectsAsked;
      final fetched = await client.projects();
      if (!isCurrent(generation)) return;
      final zone = await client.timeZone();
      if (!isCurrent(generation)) return;
      if (_takeProjects(ticket, fetched, zone) && loaded) notifyListeners();
    }
    if (currentTime().difference(_updatesAt) > const Duration(minutes: 10)) {
      // Not what the list waits for: a backend that cannot say leaves the last answer as it was, and is asked again in a
      // minute. Only a current step marks when it asked: a stopped one's answer is dropped, so the next start asks again.
      final asked = currentTime();
      (Updates?,)? said;
      try { said = (await client.updates(),); } on BackendError {
        if (!isCurrent(generation)) return;
        _updatesAt = asked.subtract(const Duration(minutes: 9));
      }
      if (!isCurrent(generation)) return;
      if (said != null) {
        _updatesAt = asked;
        updates = said.$1;
      }
      if (loaded) notifyListeners();
    }
    // Stopped while those were asked: no list request from this step.
    if (!isCurrent(generation)) return;
    final limit = _limit;
    final changes = await client.conversationChanges(_etag, wait: loaded && !pending ? wait : Duration.zero, limit: limit);
    // An answer to a question no longer asked (the page grew, or the poll was stopped or started again) is dropped.
    if (limit != _limit || !isCurrent(generation)) return;
    if (changes == null) {
      if (pending) {
        pending = false;
        notifyListeners();
      }
      return;
    }
    _etag = changes.etag;
    final now = changes.now;
    if (now != null) {
      // Each answer says the backend's time at its writing: ahead of this clock by at least that, read on arrival (it
      // is late by the way back). The closest of them is the best; one much lower means a clock was set back.
      final sample = now.difference(currentTime());
      final best = _clock;
      _clock = best == null || sample > best || best - sample > const Duration(minutes: 1) ? sample : best;
    } else {
      _clock = null;
    }
    conversations = changes.conversations;
    scheduleFailures = changes.scheduleFailures;
    taskNotices = changes.taskNotices;
    leadNotices = changes.leadNotices;
    total = changes.total;
    pending = false;
    loaded = true;
    notifyListeners();
  }

  /// How far the backend's clock is ahead of this one, by the answer that came back quickest (null when it does not say).
  Duration? _clock;

  /// The backend's clock now (a little early: by the time the quickest answer took to come back, and better with each
  /// answer); null from a backend that does not say. What the list's `endedAt` and `waitingSince` are placed against.
  DateTime? backendNow() => backendAt(currentTime());

  /// What the backend's clock read at [moment] (this phone's), to the millisecond below: the backend stamps in whole
  /// milliseconds, so an event in the same millisecond as [moment] is not placed before it. Null when it does not say.
  DateTime? backendAt(DateTime moment) {
    if (_clock == null) return null;
    final at = moment.add(_clock!).toUtc();
    return DateTime.fromMillisecondsSinceEpoch(at.millisecondsSinceEpoch, isUtc: true);
  }

  /// Asks for the whole list on the next step, even when it has not changed.
  void resync() => _etag = '';

  /// Nudges an active poll to fetch now; when stopped, clears the etag so the next start fetches fresh data.
  void syncNow() {
    resync();
    if (_running) _ask();
  }

  /// Updates one conversation's pinned flag in memory for instant UI feedback and syncs with the backend.
  void applyPinned(String id, bool pinned) {
    final index = conversations.indexWhere((item) => item.id == id);
    if (index >= 0 && conversations[index].pinned != pinned) {
      conversations = [
        for (var i = 0; i < conversations.length; i++)
          i == index ? conversations[i].withPinned(pinned) : conversations[i],
      ];
      notifyListeners();
    }
    syncNow();
  }

  /// Fetches the list and the projects again now (pull to refresh); done when the answer or an error is in.
  Future<void> refresh() {
    resync();
    _projectsAt = DateTime.fromMillisecondsSinceEpoch(0);
    _ask();
    final done = Completer<void>();
    void settled() {
      if (pending && error == null) return;
      removeListener(settled);
      if (!done.isCompleted) done.complete();
    }
    addListener(settled);
    return done.future.timeout(const Duration(seconds: 15), onTimeout: () => removeListener(settled));
  }

  /// Closes a notice about versions for this run of the App; a later one (another version) shows again.
  void closeNotice(String key) {
    closedNotices.add(key);
    notifyListeners();
  }

  Future<void> refreshProjects() async {
    final ticket = ++_projectsAsked;
    final fetched = await client.projects();
    final zone = await client.timeZone();
    if (_takeProjects(ticket, fetched, zone)) notifyListeners();
  }

  /// Projects are asked for by the poll and by pickers (refreshProjects), each in its own time: an answer to a question
  /// asked before the one already shown is dropped, so a slow first answer cannot put back the projects a later one
  /// replaced. Says whether the answer was taken.
  bool _takeProjects(int ticket, List<Project> fetched, String zone) {
    // A feed given up (another workspace chosen meanwhile) sets nothing: the zone is the workspace's now shown.
    if (_disposed || ticket < _projectsShown) return false;
    _projectsShown = ticket;
    projects = fetched;
    setWorkspaceZone(zone);
    _projectsAt = currentTime();
    return true;
  }

  int _projectsAsked = 0, _projectsShown = 0;

  Project? project(String id) => projects.where((item) => item.id == id).firstOrNull;

  /// The projects were last fetched longer ago than the feed would wait to fetch them again (it is stopped, or never
  /// asked): a picker opening now asks first.
  bool get projectsStale => currentTime().difference(_projectsAt) > const Duration(seconds: 20);
}

/// A search of conversations (GET search, the desktop's search and list too): those whose name or project has the
/// words, or with a message that has them, the latest first. Each page is the next conversations. [project] ('' =
/// every project) and [archived] are its scope, as the desktop's project line and 含已归档.
class Search extends ChangeNotifier {
  Search(this.client, {this.recheck = const Duration(seconds: 3)});
  final BackendClient client;
  /// While history is still being read, the search is asked again after this long: more may be found.
  final Duration recheck;
  String query = '';
  String project = '';
  bool archived = false;
  List<SearchHit> hits = [];
  String next = '';
  (int, int)? indexing;
  String? error;
  bool loading = false;
  int _round = 0;
  /// A page after the first was asked for: asking the first again would take it away.
  bool _paged = false;
  Timer? _again;
  bool _disposed = false;
  /// The App is in the background: no search is asked (an answer already on its way is still taken, but asks nothing
  /// more); [_due] the recheck that would have been asked meanwhile, asked on [resume].
  bool _paused = false, _due = false;

  /// In the background: what is shown stays (words, scope, pages), and the rechecks wait.
  void pause() {
    _paused = true;
    if (_again?.isActive ?? false) _due = true;
    _again?.cancel();
  }

  /// In front again: only what came due meanwhile is asked (words typed as the App left, a recheck: the first page,
  /// while no further one was asked); a search that failed meanwhile (no network in the background) is asked once more.
  void resume() {
    if (!_paused) return;
    _paused = false;
    if (_due) {
      _due = false;
      if (!_paged && query.isNotEmpty && !_disposed) unawaited(_ask(_round, more: false));
    } else if (error != null) {
      retry();
    }
  }

  /// The page that failed, asked again (重试): the first, or the next one when that was what failed.
  void retry() {
    if (query.isEmpty || loading || error == null || _disposed || _paused) return;
    error = null;
    loading = true;
    _notify();
    unawaited(_ask(_round, more: _failedMore));
  }

  /// The last failure was of a further page (so 重试 asks for that one again).
  bool _failedMore = false;

  void _recheck(int round) {
    if (round != _round || _paged || _disposed) return;
    if (_paused) { _due = true; return; }
    unawaited(_ask(round, more: false));
  }

  /// Searches for [value] ('' clears it).
  void search(String value) {
    if (value == query) return;
    query = value;
    _restart();
  }

  /// Searches the same words in another scope.
  void scope({String? project, bool? archived}) {
    if ((project ?? this.project) == this.project && (archived ?? this.archived) == this.archived) return;
    this.project = project ?? this.project;
    this.archived = archived ?? this.archived;
    _restart();
  }

  void _restart() {
    _again?.cancel();
    _due = false;
    hits = [];
    next = '';
    indexing = null;
    error = null;
    _paged = false;
    final round = ++_round;
    loading = query.isNotEmpty;
    _notify();
    // Typed as the App left (the pause in typing ran out in the background): asked when it is back.
    if (_paused) { _due = query.isNotEmpty; return; }
    if (query.isNotEmpty) unawaited(_ask(round, more: false));
  }

  /// The next page, added to the hits held.
  Future<void> more() async {
    if (next.isEmpty || loading) return;
    _again?.cancel();
    _due = false;
    _paged = true;
    loading = true;
    _notify();
    await _ask(_round, more: true);
  }

  Future<void> _ask(int round, {required bool more}) async {
    try {
      final page = await client.search(query, project: project, archived: archived, cursor: more ? next : '');
      // An answer to a search no longer asked is dropped, and so is the first page asked again once more pages are in.
      if (round != _round || _disposed || (!more && _paged)) return;
      hits = more ? [...hits, ...page.hits] : page.hits;
      next = page.next;
      indexing = page.indexing;
      error = null;
      if (!more && page.indexing != null) {
        if (_paused) { _due = true; } else { _again = Timer(recheck, () => _recheck(round)); }
      }
    } on BackendError catch (failure) {
      if (round != _round || _disposed) return;
      error = failure.message;
      _failedMore = more;
    } catch (failure) {
      if (round != _round || _disposed) return;
      error = '$failure';
      _failedMore = more;
    }
    loading = false;
    _notify();
  }

  void _notify() { if (!_disposed) notifyListeners(); }

  @override
  void dispose() {
    _disposed = true;
    _again?.cancel();
    super.dispose();
  }
}

class ChatFeed extends Feed {
  ChatFeed(this.client, this.conversationId, {this.wait = const Duration(seconds: 25), this.pace = const Duration(milliseconds: 250)});
  final BackendClient client;
  final String conversationId;
  final Duration wait, pace;
  /// Turns the feed follows (the latest ones), and the size of a page of earlier ones.
  static const window = 10;
  String _etag = '';
  final Map<String, Turn> _turns = {};
  /// The followed turns, oldest first.
  List<String> _order = [];
  /// Earlier turns already fetched, oldest first; they are finished and no longer change.
  List<Turn> _older = [];
  /// Turns around a search hit further back than [_older] reaches, oldest first, and how many turns lie between
  /// them and [_older] ([gap], fetched a page at a time by [fillGap]); empty when there is no such hit.
  List<Turn> _aroundHit = [];
  int gap = 0;
  bool fillingGap = false;
  /// Turns around a search hit asked for at once.
  static const around = 20;
  List<FollowUp> followUps = [];
  bool loaded = false;
  /// Turns before the oldest one held here.
  int earlier = 0;
  bool loadingEarlier = false;

  List<Turn> get turns => [..._aroundHit, ..._older, for (final id in _order) if (_turns[id] != null) _turns[id]!];
  /// How many of [turns] come before the [gap] (0 when there is none).
  int get beforeGap => gap > 0 ? _aroundHit.length : 0;
  String? get _oldest => _aroundHit.firstOrNull?.id ?? _older.firstOrNull?.id ?? _order.firstOrNull;
  /// The oldest turn after the gap (or of all, when there is none).
  String? get _afterGap => _older.firstOrNull?.id ?? _order.firstOrNull;
  Turn? get activeTurn => _order.map((id) => _turns[id]).where((turn) => turn != null && turn.active).firstOrNull;

  @override
  Future<void> step() async {
    final changes = await client.turnChanges(conversationId, _etag, wait: loaded ? wait : Duration.zero, last: window);
    if (changes.unchanged) return;
    final first = changes.order.firstOrNull;
    if (_order.contains(first)) {
      // New turns pushed the oldest followed ones out: they stay, as earlier turns.
      final left = _order.takeWhile((id) => id != first).map((id) => _turns[id]).whereType<Turn>().toList();
      _older = [..._older, ...left];
    } else {
      // Nothing in common with what is held (first answer, or a long time away): start from the latest again.
      _older = [];
      _aroundHit = [];
      gap = 0;
      earlier = changes.earlier;
    }
    if (changes.full) _turns.clear();
    for (final turn in changes.turns) {
      _turns[turn.id] = turn;
    }
    _order = changes.order;
    _turns.removeWhere((id, _) => !_order.contains(id));
    followUps = changes.followUps;
    _etag = changes.etag;
    loaded = true;
    notifyListeners();
    // While an answer streams, changes come many times a second: batch them a little.
    if (activeTurn != null) await Future<void>.delayed(pace);
  }

  /// Fetches the page of turns before the oldest one held (when the user scrolls up to it).
  Future<void> loadEarlier() async {
    final oldest = _oldest;
    if (loadingEarlier || earlier == 0 || oldest == null) return;
    loadingEarlier = true;
    try {
      final more = await client.earlierTurns(conversationId, oldest, limit: window);
      // The feed may have started over meanwhile: only add to the list this page continues.
      if (_oldest != oldest) return;
      if (_aroundHit.isNotEmpty) {
        _aroundHit = [...more.turns, ..._aroundHit];
      } else {
        _older = [...more.turns, ..._older];
      }
      earlier = more.earlier;
    } finally {
      loadingEarlier = false;
      notifyListeners();
    }
  }

  /// Makes sure turn [turnId] is held (a search hit further back than the latest turns): fetches the turns around
  /// it, at most [around] of them, never everything down to the latest. False when the conversation has no such turn.
  Future<bool> reveal(String turnId) async {
    // The first answer comes before anything can be found in it; one that never comes gives up.
    for (var waited = 0; !loaded; waited++) {
      if (_disposed || waited > 600) return false;
      await Future<void>.delayed(const Duration(milliseconds: 50));
    }
    if (turns.any((turn) => turn.id == turnId)) return true;
    final before = _afterGap;
    if (before == null || earlier == 0) return false;
    try {
      final found = await client.turnsAround(conversationId, turnId, before, limit: around);
      if (_afterGap != before) return turns.any((turn) => turn.id == turnId);
      if (found.gap == 0) {
        _older = [...found.turns, ..._older];
        _aroundHit = [];
      } else {
        _aroundHit = found.turns;
      }
      gap = found.gap;
      earlier = found.earlier;
      notifyListeners();
      return true;
    } on BackendError {
      return false;
    }
  }

  /// Fetches the next page of the turns between a search hit's and the later ones held; once there are none
  /// left, they are one list again.
  Future<void> fillGap() async {
    final after = _aroundHit.lastOrNull?.id, before = _afterGap;
    if (fillingGap || gap == 0 || after == null || before == null) return;
    fillingGap = true;
    notifyListeners();
    try {
      final more = await client.turnsAfter(conversationId, after, before, limit: window);
      if (_aroundHit.lastOrNull?.id != after || _afterGap != before) return;
      _aroundHit = [..._aroundHit, ...more.turns];
      gap = more.gap;
      if (gap == 0) {
        _older = [..._aroundHit, ..._older];
        _aroundHit = [];
      }
    } finally {
      fillingGap = false;
      notifyListeners();
    }
  }

  /// Asks for everything again on the next step (after sending, so the new turn shows at once).
  void poke() {
    stop();
    start();
  }
}

/// 领航's thread (GET lead/changes), followed while its page is open.
class LeadFeed extends Feed {
  LeadFeed(this.client, {this.wait = const Duration(seconds: 25)});
  final BackendClient client;
  final Duration wait;
  String _etag = '';
  /// Bumped by [poke]: an answer to a poll started before it is dropped.
  int _round = 0;
  LeadView? view;
  bool loaded = false;
  /// The backend has no 领航 (it is older than the App): it answered GET lead/changes with 404 Unknown API endpoint.
  bool missing = false;

  @override
  Future<void> step() async {
    final round = _round;
    ({String etag, LeadView view})? changes;
    try {
      changes = await client.leadChanges(_etag, wait: loaded && _etag.isNotEmpty ? wait : Duration.zero);
    } on BackendError catch (failure) {
      // Rejoin with a snapshot even if a long-running tool hasn't changed yet.
      if (round == _round) _etag = '';
      // Any other failure passes and is tried again.
      if (failure.endpointMissing && !missing) {
        missing = loaded = true;
        notifyListeners();
      }
      rethrow;
    }
    if (round != _round || changes == null) return;
    _etag = changes.etag;
    if (!_apply(changes.view)) return;
    loaded = true;
    missing = false;
    notifyListeners();
  }

  // Only receipts not yet echoed by a page. Keep server pagination and etags intact.
  final _receipts = <String, LeadItem>{};

  void received(LeadItem item) {
    if (view?.items.any((line) => line.id == item.id) == true) return;
    _receipts[item.id] = item;
    notifyListeners();
  }

  bool _apply(LeadView next) {
    final current = view;
    // A late refresh can carry an earlier state of the same tool on the same page.
    final restarted = next.chatEpoch.isNotEmpty && current?.chatEpoch != next.chatEpoch;
    if (!restarted && current != null && next.chatRevision < current.chatRevision) return false;
    if (!restarted && current != null && next.progressVersion < current.progressVersion) return false;
    final turn = next.chatTurn, previous = current?.chatTurn;
    if (!restarted && turn != null && previous != null && turn.id == previous.id && turn.revision < previous.revision) return false;
    // A late board operation can carry a page from before a send.
    if (current != null && next.earlier + next.items.length < current.earlier + current.items.length) return false;
    final now = {for (final item in next.items) item.id};
    _receipts.removeWhere((id, _) => now.contains(id));
    // The page is the latest lines (a window of them): as new ones come, its oldest slide out. Those already here stay, as lines brought
    // in by 看更早的记录 (what the user reads does not vanish under them); with a page that shares none of the last one's, nothing slides.
    final slid = current == null || older.isNotEmpty || _viewScope != _scopeVersion ? const <LeadItem>[]
        : current.items.takeWhile((item) => !now.contains(item.id)).toList();
    if (slid.isNotEmpty && slid.length < current!.items.length) {
      older = slid;
      _slid = slid.length;
    } else if (older.isNotEmpty && current != null) {
      final have = {for (final item in older) item.id};
      final gone = current.items.where((item) => !now.contains(item.id) && !have.contains(item.id)).toList();
      if (!historyLoaded) _slid += gone.length;
      older = [...older, ...gone];
      if (next.olderAsks case final asks?) {
        final open = {for (final i in asks) i.id:i};
        older = [for (final i in older) ?(i.open && !i.archived ? open[i.id] : i)];
      }
    }
    view = next;
    _viewScope = _scopeVersion;
    return true;
  }

  /// Lines older than the page's that the user asked for (看更早的记录), oldest first, and how many are older still.
  List<LeadItem> older = const [];
  int _olderEarlier = 0, _scopeVersion = 0;
  /// Of the lines in [older], how many slid out of the page (still counted in its `earlier` until 看更早的记录 brings a page in).
  int _slid = 0;
  /// The history scope ([resetHistory]) the page shown was read in.
  int _viewScope = 0;
  String _historyChannel = '';
  bool historyLoaded = false;

  void resetHistory(String channel) {
    _scopeVersion++;
    _historyChannel = channel;
    older = const [];
    _slid = 0;
    historyLoaded = loadingEarlier = false;
  }
  bool loadingEarlier = false;

  /// The thread as it is shown: the earlier lines brought in, then the page's.
  List<LeadItem> get thread => older.isEmpty && _receipts.isEmpty
      ? (view?.items ?? const []) : [...older, ...?view?.items, ..._receipts.values];

  /// How many lines are older than the thread shown.
  int get earlier => !historyLoaded ? max(0, (view?.earlier ?? 0) - _slid) : _olderEarlier;

  /// 看更早的记录: brings in the page before the oldest line shown.
  Future<void> loadEarlier() async {
    final first = thread.firstOrNull?.id;
    if (first == null || loadingEarlier) return;
    final version = _scopeVersion;
    loadingEarlier = true;
    notifyListeners();
    try {
      final page = await client.leadEarlier(first, channel: _historyChannel);
      if (version != _scopeVersion) return;
      historyLoaded = true;
      older = [...page.items, ...older];
      _olderEarlier = page.earlier;
    } finally {
      if (version == _scopeVersion) {
        loadingEarlier = false;
        notifyListeners();
      }
    }
  }

  /// A board write returns the complete current view. Invalidate an older long poll.
  void applyBoard(LeadView next) {
    if (!_apply(next)) return;
    _etag = '';
    poke();
    notifyListeners();
  }

  /// Reads 领航's state again now (after the user did something).
  void poke() {
    _round++;
    stop();
    start();
  }
}
