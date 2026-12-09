// System notifications while the app is in the background: a conversation
// waits for an approval or an answer, finished, or failed. They come from the
// conversation list feed, compared with the list the app had when it left the
// foreground; tapping one opens that conversation.
import 'dart:async';

import 'package:flutter/widgets.dart' show StringCharacters;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'models.dart';
import 'state.dart';

/// `schedule`: a 定时's run did not start (no conversation; [ConversationEvent.schedule] says which and why).
enum ConversationEventKind { attention, done, failed, schedule }

/// What a tapped notification of a 定时 carries: the 定时 page opens, not a conversation.
const schedulePayload = 'schedule:';

class ConversationEvent {
  const ConversationEvent(this.kind, this.conversation, {this.schedule});
  final ConversationEventKind kind;
  final Conversation conversation;
  final ScheduleFailure? schedule;

  String get title => schedule == null ? conversation.name : '定时没开始：${schedule!.label}';
  String get body => schedule != null
      ? '${schedule!.name.isNotEmpty ? schedule!.name : schedule!.prompt.replaceAll(RegExp(r'\s+'), ' ').characters.take(60)} · ${schedule!.note.characters.take(120)}'
      : '${conversation.projectId} · ${switch (kind) {
        ConversationEventKind.attention => '等你批准或回答',
        ConversationEventKind.done => '已完成',
        ConversationEventKind.failed => '失败了',
        ConversationEventKind.schedule => '没开始',
      }}';
  /// What tapping it opens: the conversation, or the 定时 page.
  String get payload => schedule == null ? conversation.id : '$schedulePayload${schedule!.id}';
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

abstract class Notifier {
  /// Asks for permission (once per install, by the OS).
  Future<void> init();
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
  List<ScheduleFailure> _failures = const [];
  ConversationFeed? _feed;

  /// The app left the foreground: what the feed reports from now on is compared with the list the
  /// user last saw. When the feed was paused (a chat was open) its list is stale, so its next answer
  /// becomes the baseline instead.
  void start(ConversationFeed feed, {required bool current}) {
    stop();
    _feed = feed..addListener(_changed);
    _baseline = current && feed.loaded ? feed.conversations : null;
    _failures = feed.scheduleFailures;
  }

  void stop() {
    _feed?.removeListener(_changed);
    _feed = null;
  }

  void _changed() {
    final current = _feed?.conversations;
    if (current == null) return;
    final previous = _baseline;
    final failures = _failures;
    _baseline = current;
    _failures = _feed?.scheduleFailures ?? const [];
    if (previous == null) return;
    for (final event in [...conversationEvents(previous, current), ...scheduleEvents(failures, _failures)]) {
      unawaited(notifier.show(event).catchError((_) {}));
    }
  }
}
