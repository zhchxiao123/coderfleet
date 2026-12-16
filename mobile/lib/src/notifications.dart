// System notifications while the app is in the background: a conversation
// waits for an approval or an answer, finished, or failed. They come from the
// conversation list feed, compared with the list the app had when it left the
// foreground; tapping one opens that conversation.
import 'dart:async';

import 'package:flutter/widgets.dart' show StringCharacters;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'clock.dart';
import 'models.dart';
import 'state.dart';

/// `schedule`: a 定时's run did not start (no conversation; [ConversationEvent.schedule] says which and why).
/// `lead`: 领航 said something unasked (its brief, what a patrol or an alarm turned up; [ConversationEvent.lead]).
enum ConversationEventKind { attention, done, failed, schedule, task, lead }

/// What a tapped notification of a 定时 carries: the 定时 page opens, not a conversation.
const schedulePayload = 'schedule:';
const taskPayload = 'task:';
/// What a tapped notification of 领航's own words carries: 领航's page opens.
const leadPayload = 'lead:';
String leadPrefix(String profile) => '$leadPayload${Uri.encodeComponent(profile)}:';
String taskPrefix(String profile) => '$taskPayload${Uri.encodeComponent(profile)}:';

class ConversationEvent {
  const ConversationEvent(this.kind, this.conversation, {this.schedule, this.task, this.lead, this.profile = ''});
  final ConversationEventKind kind;
  final Conversation conversation;
  final ScheduleFailure? schedule;

  final TaskNotice? task;
  final LeadNotice? lead;
  final String profile;

  String get title => lead != null ? switch (lead!.kind) { 'brief' => '领航 · 今日简报', 'patrol' => '领航 · 巡查发现', 'alarm' => '领航 · 闹钟到了', _ => '领航' } : task != null ? '领航 · ${switch (task!.verdict) {
    'ready' => '等你验收', 'gap' => '待补充', _ => '待确认',
  }}' : schedule == null ? conversation.name : '定时没开始：${schedule!.label}';
  String get body => lead != null ? lead!.text.characters.take(140).toString() : task?.title ?? (schedule != null
      ? '${schedule!.name.isNotEmpty ? schedule!.name : schedule!.prompt.replaceAll(RegExp(r'\s+'), ' ').characters.take(60)} · ${schedule!.note.characters.take(120)}'
      : '${conversation.projectId} · ${switch (kind) {
        ConversationEventKind.attention => '等你批准或回答',
        ConversationEventKind.done => '已完成',
        ConversationEventKind.failed => '失败了',
        ConversationEventKind.schedule => '没开始',
        ConversationEventKind.task => '等你查看',
        ConversationEventKind.lead => '有话对你说',
      }}');
  /// What tapping it opens: the conversation, or the 定时 page.
  String get payload => lead != null ? '${leadPrefix(profile)}${lead!.id}' : task != null ? '${taskPrefix(profile)}${task!.id}' : schedule == null ? conversation.id : '$schedulePayload${schedule!.id}';
}

/// 定时 runs that did not start since the previous answer of the feed: each once (the desktop's notifications.ts scheduleEvents).
List<ConversationEvent> scheduleEvents(List<ScheduleFailure> previous, List<ScheduleFailure> current) {
  final seen = {for (final item in previous) item.key};
  return [
    for (final item in current)
      if (!seen.contains(item.key))
        ConversationEvent(ConversationEventKind.schedule, Conversation(id: '', projectId: item.projectId, name: '定时没开始', status: 'failed', attention: false,
            updatedAt: DateTime.fromMillisecondsSinceEpoch(0), turns: 0), schedule: item),
  ];
}

List<ConversationEvent> taskEvents(List<TaskNotice> previous, List<TaskNotice> current, String profile) {
  final seen = {for (final t in previous) t.id: (t.version, t.verdict)};
  return [
    for (final task in current)
      if (task.valid && seen[task.id] != (task.version, task.verdict))
        ConversationEvent(ConversationEventKind.task, Conversation(id: '', projectId: '', name: task.title, status: '', attention: false,
            updatedAt: DateTime.fromMillisecondsSinceEpoch(0), turns: 0), task: task, profile: profile),
  ];
}

/// What 领航 said unasked since the previous answer of the feed: each once (the desktop's notifications.ts leadEvents).
List<ConversationEvent> leadEvents(List<LeadNotice> previous, List<LeadNotice> current, String profile) {
  final seen = {for (final item in previous) item.id};
  return [
    for (final item in current)
      if (!seen.contains(item.id))
        ConversationEvent(ConversationEventKind.lead, Conversation(id: '', projectId: '', name: '领航', status: '', attention: false,
            updatedAt: DateTime.fromMillisecondsSinceEpoch(0), turns: 0), lead: item, profile: profile),
  ];
}

const _active = {'queued', 'starting', 'running'};

/// What changed between two lists that deserves a notification. Conversations
/// absent from `previous` are skipped: there is nothing to compare them with.
List<ConversationEvent> conversationEvents(List<Conversation> previous, List<Conversation> current) {
  final before = {for (final item in previous) item.id: item};
  final events = <ConversationEvent>[];
  for (final item in current) {
    final old = before[item.id];
    if (old == null) continue;
    if (item.attention && !old.attention) {
      events.add(ConversationEvent(ConversationEventKind.attention, item));
      continue;
    }
    // A turn ended, or a new one started and ended between two answers of the feed.
    final ended = _active.contains(old.status) || item.turns > old.turns;
    if (!ended) continue;
    if (item.status == 'done') events.add(ConversationEvent(ConversationEventKind.done, item));
    if (item.status == 'failed') events.add(ConversationEvent(ConversationEventKind.failed, item));
  }
  return events;
}

/// What in [current] happened since [since] (the moment the App left, on the backend's clock) and deserves a
/// notification, each once ([told] keeps what was: a turn's end by its id, a wait by when it began). It does not matter
/// whether the phone saw the conversation before: a turn that ended while the App was in front (seen or not), one long
/// done that comes onto the page, or one restored from the archive, ended before [since] and is not told; one started and
/// finished elsewhere after it is. A wait whose start the backend does not know is told on the change from [previous]
/// (the conversation did not wait there), as without these times.
/// The one rule for what the background tells besides turns and waits (定时 that did not start, task notices, what 领航
/// said): an item the backend dates ([at], its own clock) is told when it came to be at or after [since], the moment the
/// App left (on that boundary too: rather once too often than missed); one it does not date, when the list before
/// ([previous], when there is one) did not have it. Each [key] (its stable identity) once.
List<T> placedItems<T>(List<T>? previous, List<T> current, String Function(T) key, DateTime? Function(T) at, DateTime since, Set<String> told) {
  final before = previous == null ? null : {for (final item in previous) key(item)};
  return [
    for (final item in current)
      if ((at(item) != null ? !at(item)!.isBefore(since) : before != null && !before.contains(key(item))) && told.add(key(item))) item,
  ];
}

// The stable identity each kind of event is told by, once.
String _scheduleKey(ScheduleFailure item) => 'schedule:${item.key}';
String _taskKey(TaskNotice task) => 'task:${task.id}:${task.version}:${task.verdict}';
String _leadKey(LeadNotice item) => 'lead:${item.id}';
/// The same wait (by its request's id when the backend names it) is one, whatever time it is given again.
String _waitKey(Conversation item) => 'wait:${item.id}:${item.waitingId.isNotEmpty ? item.waitingId : item.waitingSince?.toIso8601String()}';
String _endKey(Conversation item) => 'end:${item.id}:${item.turnId}';

/// What the feed holds now that would be told (a turn ended, a wait, a 定时 that did not start, a task notice, what 领航
/// said): taken as the App leaves, it is what the user had in front, never told from the background, however the
/// phone's estimate of the backend's clock (late by the time an answer travels) places it.
Set<String> heldEvents(ConversationFeed feed) => {
      for (final item in feed.conversations) ...[
        if (item.attention) _waitKey(item),
        if (item.status == 'done' || item.status == 'failed') _endKey(item),
      ],
      for (final item in feed.scheduleFailures) _scheduleKey(item),
      for (final task in feed.taskNotices) _taskKey(task),
      for (final item in feed.leadNotices) _leadKey(item),
    };

/// 定时 runs that failed since [since] (by when each failed), each once (by the 定时 and its due time).
List<ConversationEvent> placedScheduleEvents(List<ScheduleFailure>? previous, List<ScheduleFailure> current, DateTime since, Set<String> told) =>
    scheduleEvents(const [], placedItems(previous, current, _scheduleKey, (item) => item.failedAt, since, told));

/// Task notices that came to be since [since], each version and verdict of a task once.
List<ConversationEvent> placedTaskEvents(List<TaskNotice>? previous, List<TaskNotice> current, DateTime since, Set<String> told, String profile) =>
    taskEvents(const [], placedItems(previous, current.where((task) => task.valid).toList(), _taskKey, (task) => task.at, since, told), profile);

/// What 领航 said unasked since [since], each (by its id) once.
List<ConversationEvent> placedLeadEvents(List<LeadNotice>? previous, List<LeadNotice> current, DateTime since, Set<String> told, String profile) =>
    leadEvents(const [], placedItems(previous, current, _leadKey, (item) => item.at, since, told), profile);

List<ConversationEvent> placedEvents(List<Conversation>? previous, List<Conversation> current, DateTime since, Set<String> told) {
  final before = {for (final item in previous ?? const <Conversation>[]) item.id: item};
  final events = <ConversationEvent>[];
  for (final item in current) {
    if (item.attention) {
      final began = item.waitingSince;
      final key = _waitKey(item);
      // The same wait in the list before (by its request's id) is not news, whatever time a replay gives it now.
      final was = before[item.id];
      final same = item.waitingId.isNotEmpty && was != null && was.attention && was.waitingId == item.waitingId;
      final news = began != null ? !same && !began.isBefore(since) && told.add(key)
          : previous != null && before[item.id]?.attention == false;
      if (news) events.add(ConversationEvent(ConversationEventKind.attention, item));
      if (news || began != null) continue;
    }
    final ended = item.endedAt;
    if (ended == null || ended.isBefore(since) || (item.status != 'done' && item.status != 'failed')) continue;
    if (!told.add(_endKey(item))) continue;
    events.add(ConversationEvent(item.status == 'done' ? ConversationEventKind.done : ConversationEventKind.failed, item));
  }
  return events;
}

abstract class Notifier {
  /// Asks for permission (once per install, by the OS).
  Future<void> init();
  /// Whether the OS lets the App show notifications now (the user may have said no, or turned them off since).
  Future<bool> allowed();
  Future<void> show(ConversationEvent event);
  /// Conversation ids of tapped notifications, including the one that launched the app.
  Stream<String> get taps;
}

class LocalNotifier implements Notifier {
  final _plugin = FlutterLocalNotificationsPlugin();
  final _taps = StreamController<String>.broadcast();
  Future<void>? _ready;

  @override
  Stream<String> get taps => _taps.stream;

  @override
  Future<void> init() => _ready ??= _init();

  Future<void> _init() async {
    await _plugin.initialize(
      settings: const InitializationSettings(
        android: AndroidInitializationSettings('@mipmap/ic_launcher'),
        iOS: DarwinInitializationSettings(),
      ),
      onDidReceiveNotificationResponse: (response) {
        if (response.payload?.isNotEmpty == true) _taps.add(response.payload!);
      },
    );
    await _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()?.requestNotificationsPermission();
    final launch = await _plugin.getNotificationAppLaunchDetails();
    final payload = launch?.notificationResponse?.payload;
    if (launch?.didNotificationLaunchApp == true && payload != null && payload.isNotEmpty) {
      scheduleMicrotask(() => _taps.add(payload));
    }
  }

  @override
  Future<bool> allowed() async {
    try {
      await init();
      final android = _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
      if (android != null) return await android.areNotificationsEnabled() ?? true;
      final ios = _plugin.resolvePlatformSpecificImplementation<IOSFlutterLocalNotificationsPlugin>();
      if (ios != null) return (await ios.checkPermissions())?.isEnabled ?? true;
    } catch (_) {/* the platform does not say: as before, assume yes */}
    return true;
  }

  @override
  Future<void> show(ConversationEvent event) async {
    await init();
    await _plugin.show(
      // One notification per conversation (or 定时): a newer state replaces the older one.
      id: event.payload.hashCode & 0x7fffffff,
      title: event.title,
      body: event.body,
      payload: event.payload,
      notificationDetails: const NotificationDetails(
        android: AndroidNotificationDetails('conversations', '对话', channelDescription: '对话完成、失败或等你处理', importance: Importance.high, priority: Priority.high),
        iOS: DarwinNotificationDetails(),
      ),
    );
  }
}

/// Watches the conversation feed while the app is in the background.
class BackgroundWatch {
  BackgroundWatch(this.notifier);
  final Notifier notifier;
  List<Conversation>? _baseline;
  /// The list the feed held when last looked at: the feed also tells of other things (projects, versions), and only a
  /// new list of conversations is an answer to compare.
  List<Conversation>? _seen;
  List<ScheduleFailure> _failures = const [];
  List<TaskNotice> _tasks = const [];
  List<LeadNotice> _said = const [];
  ConversationFeed? _feed;
  /// The moment the App left, on this phone's clock, and whether the backend tells its times ([_since]).
  DateTime? _left;
  bool _placed = false;
  /// The moment the App left, on the backend's clock as the feed knows it best now: each answer can only bring it
  /// closer (later), so what happened in front just before leaving, while an answer was on its way, is not taken as news.
  DateTime? get _since => _placed ? _feed?.backendAt(_left!) : null;
  /// What was told in this run of the App, so a later background does not tell it again.
  final _told = <String>{};

  /// The app left the foreground. With a backend that tells when turns end and waits begin, what happens from now on
  /// is told, whatever the phone saw before ([placedEvents]). Without those times, what the feed reports is compared
  /// with the list the user last saw (`current`), even when the feed has rested since (no list on screen); with a chat
  /// open, what ended there was seen there: the feed's next answer becomes the baseline instead.
  ///
  /// [left]: when the App stopped being in front (this phone's clock; it may have been a while in the app switcher before
  /// going to the background): what happened from then on is news. [held]: what the feed held at that moment
  /// ([heldEvents]): it was in front, so it is not news. What the feed took in between (an answer while in the app
  /// switcher) is looked at right away.
  ///
  /// [before]: the list as the feed had it at that moment: what came after it (in the app switcher) is compared with it.
  void start(ConversationFeed feed, {required bool current, DateTime? left, Set<String> held = const {}, List<Conversation>? before}) {
    stop();
    _feed = feed..addListener(_changed);
    _left = left ?? currentTime();
    _placed = feed.backendAt(_left!) != null;
    if (_told.length > 2000) _told.clear();
    // What came after the moment it left (in the app switcher) is compared with the list as it was then.
    _baseline = current && feed.loaded ? before ?? feed.conversations : null;
    _failures = feed.scheduleFailures;
    _tasks = feed.taskNotices;
    _said = feed.leadNotices;
    if (_since != null) _told.addAll(held);
    // What the feed took in after that moment is looked at right away: placed by the backend's times, or compared with
    // the list at that moment. With neither (an older backend, the list not on screen), the list the feed holds is from
    // before (what ended in the chat was seen there): the first new answer is the start instead.
    final now = _since != null || _baseline != null;
    _seen = now ? null : feed.conversations;
    if (feed.loaded && now) _changed();
  }

  bool get watching => _feed != null;

  void stop() {
    _feed?.removeListener(_changed);
    _feed = null;
  }

  void _changed() {
    final current = _feed?.conversations;
    if (current == null || identical(current, _seen)) return;
    _seen = current;
    final previous = _baseline;
    final failures = _failures;
    _baseline = current;
    _failures = _feed?.scheduleFailures ?? const [];
    final before = _tasks;
    _tasks = _feed!.taskNotices;
    final said = _said;
    _said = _feed!.leadNotices;
    _tell(previous, current, failures, before, said);
  }

  /// Tells what is news in what the feed holds ([current] and the feed's lists now), against what it held before.
  void _tell(List<Conversation>? previous, List<Conversation> current, List<ScheduleFailure> failures, List<TaskNotice> before, List<LeadNotice> said) {
    final since = _since;
    if (previous == null && since == null) return;
    final conversations = since != null ? placedEvents(previous, current, since, _told) : conversationEvents(previous!, current);
    final profile = _feed!.client.profile.id;
    // With the backend's times: everything by the same rule (placedItems). Without: what changed from the list before.
    final tasks = since != null ? placedTaskEvents(previous == null ? null : before, _tasks, since, _told, profile)
        : previous == null ? const <ConversationEvent>[] : taskEvents(before, _tasks, profile);
    final covered = tasks.expand((e) => e.task!.conversations).toSet();
    final others = since != null
        ? [...placedScheduleEvents(previous == null ? null : failures, _failures, since, _told), ...placedLeadEvents(previous == null ? null : said, _said, since, _told, profile)]
        : previous == null ? const <ConversationEvent>[] : [...scheduleEvents(failures, _failures), ...leadEvents(said, _said, profile)];
    for (final event in [...conversations, ...tasks, ...others]) {
      if (event.kind == ConversationEventKind.done && covered.contains(event.conversation.id)) continue;
      unawaited(notifier.show(event).catchError((_) {}));
    }
  }
}
