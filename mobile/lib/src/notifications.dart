// System notifications while the app is in the background: a conversation
// waits for an approval or an answer, finished, or failed. They come from the
// conversation list feed, compared with the list the app had when it left the
// foreground; tapping one opens that conversation. On iOS and Android, one that waits for an approval also has 批准 / 拒绝 / 回复
// buttons, settled from the background without opening the App ([notificationActionInBackground]).
import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;

import 'package:flutter/foundation.dart' show TargetPlatform, defaultTargetPlatform;
import 'package:flutter/widgets.dart' show StringCharacters;
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:jni/jni.dart';
import 'package:jni_flutter/jni_flutter.dart';

import 'backend.dart';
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
  const ConversationEvent(this.kind, this.conversation, {this.schedule, this.task, this.lead, this.profile = '', this.approval});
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
      : approval != null ? '${conversation.projectId} · 等你批准：${approval!.operation}'
      : '${conversation.projectId} · ${switch (kind) {
        ConversationEventKind.attention => '等你批准或回答',
        ConversationEventKind.done => '已完成',
        ConversationEventKind.failed => '失败了',
        ConversationEventKind.schedule => '没开始',
        ConversationEventKind.task => '等你查看',
        ConversationEventKind.lead => '有话对你说',
      }}');
  /// What its buttons settle: an 等你批准 one whose wait was read and is one to approve ([findApproval]); null: tapping only opens it.
  final ApprovalRef? approval;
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

// ── 批准 / 拒绝 / 回复 on an 等你批准 notification (iOS and Android) ──────────────────────

/// The notification category with the three buttons, and the buttons' ids.
const approvalCategory = 'approval';
const approveAction = 'approve', denyAction = 'deny', replyAction = 'reply';

/// The buttons ask for the phone to be unlocked: they act on the user's computer, and the device token they need is in
/// the keychain, readable only while the phone is unlocked. 回复 takes text in place (long press on the notification).
const _openReview = {DarwinNotificationActionOption.foreground, DarwinNotificationActionOption.authenticationRequired};
final approvalCategories = [
  // Remote requests carry no command. Unlock and fetch it before asking for a decision.
  DarwinNotificationCategory('cf-review', actions: [
    DarwinNotificationAction.plain(approveAction, '查看并批准', options: _openReview),
    DarwinNotificationAction.plain(denyAction, '查看并拒绝', options: _openReview),
    DarwinNotificationAction.text(replyAction, '回复', buttonTitle: '下一步', placeholder: '写给这个对话', options: _openReview),
  ]),
  DarwinNotificationCategory(approvalCategory, actions: [
    DarwinNotificationAction.plain(approveAction, '批准', options: const {DarwinNotificationActionOption.authenticationRequired}),
    DarwinNotificationAction.plain(denyAction, '拒绝', options: const {DarwinNotificationActionOption.authenticationRequired, DarwinNotificationActionOption.destructive}),
    DarwinNotificationAction.text(replyAction, '回复', buttonTitle: '发送', placeholder: '写给这个对话', options: const {DarwinNotificationActionOption.authenticationRequired}),
  ]),
];

const androidApprovalActions = [
  AndroidNotificationAction(approveAction, '批准'),
  AndroidNotificationAction(denyAction, '拒绝'),
  AndroidNotificationAction(replyAction, '回复', inputs: [AndroidNotificationActionInput(label: '写给这个对话')]),
];

NotificationDetails notificationDetails(ConversationEvent event) {
  final approval = event.kind == ConversationEventKind.attention && event.approval != null;
  return NotificationDetails(
    android: AndroidNotificationDetails(
      'conversations', '对话', channelDescription: '对话完成、失败或等你处理',
      importance: Importance.high, priority: Priority.high,
      actions: approval ? androidApprovalActions : null,
      subText: approval ? maskSecrets(event.conversation.projectId) : null,
      styleInformation: approval ? BigTextStyleInformation(maskSecrets(event.approval!.operation)) : null,
      visibility: approval ? NotificationVisibility.private : null,
    ),
    iOS: DarwinNotificationDetails(categoryIdentifier: approval ? approvalCategory : null),
  );
}

// Android's background action receiver can be called while the device is locked.
// Check in its own engine before opening secure storage. No Activity is required.
bool _deviceLocked() => using((arena) {
  final context = androidApplicationContext..releasedBy(arena);
  final type = context.jClass..releasedBy(arena);
  final service = type.instanceMethodId('getSystemService', '(Ljava/lang/String;)Ljava/lang/Object;');
  final key = 'keyguard'.toJString()..releasedBy(arena);
  final manager = service(context, JObject.type, [key])..releasedBy(arena);
  final managerType = manager.jClass..releasedBy(arena);
  return managerType.instanceMethodId('isDeviceLocked', '()Z')(manager, jboolean.type, []);
});

/// One set of settings for the App and for the background isolate a button runs in: the categories registered are the
/// same whichever initializes the plugin.
InitializationSettings notificationSettings() => InitializationSettings(
      android: const AndroidInitializationSettings('ic_notification'),
      iOS: DarwinInitializationSettings(notificationCategories: approvalCategories),
    );

/// The machine helper's requests carry this prefix (node-app/src/helper-host.ts HELPER_CARD), and its card's answer that
/// lets the one command run (HELPER_ANSWERS; its refusal is [leadDeny]).
const helperRequestPrefix = 'helper-', helperAllowOnce = '允许这一次';

/// What waits, as the buttons settle it: an agent's tool approval on its turn (`turn`), the machine helper's request on a
/// turn (`helper`), 领航's approval card (`lead`) or its card for the machine helper's request (`leadHelper`).
enum ApprovalKind { turn, helper, lead, leadHelper }

/// What an 等你批准 notification carries for its buttons: the backend (saved profile), the conversation, the turn and the
/// request (a permission's id, or 领航's card), what kind of wait it is, and the conversation's name for the line that
/// says how it went. [operation] (not carried) is what would run, shown in the notification for the user to check.
class ApprovalRef {
  const ApprovalRef({required this.profile, required this.conversation, required this.turn, required this.request, required this.kind, this.name = '', this.operation = ''});
  final String profile, conversation, turn, request, name, operation;
  final ApprovalKind kind;

  static const prefix = 'approval:';
  String encode() => '$prefix${[profile, conversation, turn, request, kind.name, name].map(Uri.encodeComponent).join(':')}';

  static ApprovalRef? decode(String payload) {
    if (!payload.startsWith(prefix)) return null;
    final parts = payload.substring(prefix.length).split(':');
    if (parts.length != 6) return null;
    try {
      final [profile, conversation, turn, request, kind, name] = parts.map(Uri.decodeComponent).toList();
      final known = ApprovalKind.values.where((item) => item.name == kind).firstOrNull;
      if (profile.isEmpty || conversation.isEmpty || request.isEmpty || known == null) return null;
      return ApprovalRef(profile: profile, conversation: conversation, turn: turn, request: request, kind: known, name: name);
    } on FormatException {
      return null; // not escaped as encode() does: not one of these
    } on ArgumentError {
      return null;
    }
  }
}

/// What the line that says how a button went carries: the conversation, on the backend it is on.
const receiptPayload = 'receipt:';
String receiptOf(ApprovalRef ref) => '$receiptPayload${Uri.encodeComponent(ref.profile)}:${Uri.encodeComponent(ref.conversation)}';
/// That line is a notification of its own: arriving late, it never takes the place of a newer wait of the conversation.
int receiptId(ApprovalRef ref) => receiptOf(ref).hashCode & 0x7fffffff;

/// The conversation an approval's notification or its receipt opens, and the backend it is on; null for any other.
({String profile, String conversation})? notifiedConversation(String payload) {
  if (ApprovalRef.decode(payload) case final ref?) return (profile: ref.profile, conversation: ref.conversation);
  if (!payload.startsWith(receiptPayload)) return null;
  final parts = payload.substring(receiptPayload.length).split(':');
  if (parts.length != 2) return null;
  try {
    final [profile, conversation] = parts.map(Uri.decodeComponent).toList();
    return profile.isEmpty || conversation.isEmpty ? null : (profile: profile, conversation: conversation);
  } on FormatException {
    return null;
  } on ArgumentError {
    return null;
  }
}

enum ApprovalAction { approve, deny, reply }

ApprovalAction? approvalAction(String? id) => switch (id) {
      approveAction => ApprovalAction.approve,
      denyAction => ApprovalAction.deny,
      replyAction => ApprovalAction.reply,
      _ => null,
    };

String _clip(String text, int length) {
  final line = text.replaceAll(RegExp(r'\s+'), ' ').trim();
  return line.characters.length <= length ? line : '${line.characters.take(length)}…';
}

/// Secrets a command or a request may carry, each with the part to keep before it (group 1; '' for a token whole). A
/// notification shows on the lock screen and in the notification centre: what would run is shown with these masked.
final _secretShapes = <RegExp>[
  RegExp(r'''((?:\b[\w.-]*(?:key|token|secret|password|passwd|pwd|credential|auth)[\w.-]*["']?\s*[=:]\s*|--?(?:password|pass|token|api-?key|secret|auth|key)\s+)(["']))(?!bearer\b|basic\b|token\b).*?(?=\2|$)''', caseSensitive: false, dotAll: true),
  RegExp(r'(\b(?:bearer|basic|token)\s+)[^\s"' "'" r'\\]+', caseSensitive: false),
  RegExp(r'(\b[\w.-]*(?:api[_-]?key|apikey|token|secret|password|passwd|pwd|credential|access[_-]?key|auth(?:orization)?)[\w.-]*["' "'" r']?\s*[=:]\s*["' "'" r']?)(?!(?:bearer|basic|token)\b)[^\s"' "'" r'&,;]+', caseSensitive: false),
  RegExp(r'(--?(?:password|passwd|pass|token|api-?key|secret|auth|key)(?:=|\s+))[^\s"' "'" r']+', caseSensitive: false),
  RegExp(r'(://[^/\s:@]+:)[^@\s/]+(?=@)'),
  RegExp(r'()\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}'),
  RegExp(r'()\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abposr]-[\w-]{10,}|AKIA[0-9A-Z]{16}|(?:cfd|tk)_[\w-]{8,})'),
  RegExp(r'()\beyJ[\w-]+\.[\w-]+\.[\w-]+'),
  RegExp(r'()-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)'),
];

/// [text] with what looks like a credential replaced by `***` (the part naming it kept).
String maskSecrets(String text) => _secretShapes.fold(text, (shown, shape) => shown.replaceAllMapped(shape, (match) => '${match[1]}***'));

/// What is shown of a request: on one line, credentials masked, at most [length] characters.
String _shown(String text, [int length = 160]) => _clip(maskSecrets(text), length);

/// The words in a request's input that say what it acts on, wherever the agent put them: its own fields, or wrapped as ACP
/// (`rawInput`) or OpenCode (`patterns`) send them.
const _actsOn = ['command', 'cmd', 'file_path', 'filePath', 'path', 'url', 'patterns', 'pattern', 'query', 'description'];

String _detailOf(Object? input, [int depth = 0]) {
  if (input is! Map || depth > 2) return '';
  for (final key in _actsOn) {
    final value = input[key];
    final text = value is List ? value.whereType<String>().join(' ') : value is String ? value : '';
    if (text.trim().isNotEmpty) return text;
  }
  for (final key in ['rawInput', 'input', 'params', 'arguments', 'args', 'metadata']) {
    final inner = _detailOf(input[key], depth + 1);
    if (inner.isNotEmpty) return inner;
  }
  return '';
}

/// A tool approval in one line: its title and what it acts on (the desktop's and 领航's approvalLine, node-app/src/lead.ts),
/// credentials masked. Input whose fields say nothing known is shown as it is (compact), so the line never hides what runs.
String operationLine(Permission permission) {
  var detail = '';
  try {
    final input = jsonDecode(permission.details);
    detail = _detailOf(input);
    if (detail.isEmpty && input is Map && input.values.any((value) => value != null && value != '' && !(value is Map && value.isEmpty) && !(value is List && value.isEmpty))) {
      detail = jsonEncode(input);
    }
  } on FormatException {
    detail = permission.details;
  }
  return _shown('${permission.title}${detail.trim().isNotEmpty ? '：$detail' : ''}');
}

/// What [conversation] waits on ([Conversation.waitingId]), read now, when it is one the buttons can settle, with what would
/// run; null for anything else (a question to answer, a card of 领航's that is not an approval, one that may only be refused,
/// one gone meanwhile). On the turn first (the request is a permission's id); else among 领航's open cards (a card's id),
/// whose request must still wait on its turn and be one to approve, as the turn's own would.
Future<ApprovalRef?> findApproval(BackendClient client, Conversation conversation, String profile) async {
  final request = conversation.waitingId;
  if (request.isEmpty || conversation.id.isEmpty || profile.isEmpty) return null;
  ApprovalRef ref(String turn, ApprovalKind kind, String operation) => ApprovalRef(profile: profile, conversation: conversation.id, turn: turn,
      request: request, kind: kind, name: _shown(conversation.name), operation: operation);
  final changes = await client.turnChanges(conversation.id, '', wait: Duration.zero, last: 5);
  Permission? waitingOn(String turn, String id) =>
      changes.turns.where((item) => (turn.isEmpty || item.id == turn) && item.permission?.id == id).firstOrNull?.permission;
  String helperWords(Permission permission) {
    final asked = permission.questions?.firstOrNull?.question ?? '';
    return asked.isNotEmpty ? _shown(asked) : operationLine(permission);
  }
  bool helperAnswers(List<Question>? questions) {
    final labels = questions?.length == 1 ? questions!.single.options.map((option) => option.label).toSet() : const <String>{};
    return labels.contains(helperAllowOnce) && labels.contains(leadDeny);
  }
  for (final turn in changes.turns) {
    final permission = turn.permission;
    if (permission == null || permission.id != request) continue;
    if (request.startsWith(helperRequestPrefix)) return helperAnswers(permission.questions) ? ref(turn.id, ApprovalKind.helper, helperWords(permission)) : null;
    if (permission.questions != null || !permission.allow) return null;
    return ref(turn.id, ApprovalKind.turn, operationLine(permission));
  }
  LeadView? view;
  try {
    view = (await client.leadChanges('', wait: Duration.zero))?.view;
  } on BackendError catch (error) {
    if (error.status == 404) return null; // a backend from before 领航: none of its cards
    rethrow;
  }
  final card = view?.withOlderAsks.where((item) => item.id == request && item.open && item.conversationId == conversation.id).firstOrNull;
  if (card == null || card.permissionId.isEmpty) return null;
  // What the card stands for, on its turn now: answered elsewhere, replaced, or one that may only be refused: not one to approve.
  final permission = waitingOn(card.turnId, card.permissionId);
  if (permission == null) return null;
  if (card.kind == 'approval' && card.options.contains(leadAllow) && card.options.contains(leadDeny) &&
      !card.permissionId.startsWith(helperRequestPrefix) && permission.questions == null && permission.allow) {
    return ref(card.turnId, ApprovalKind.lead, operationLine(permission));
  }
  if (card.kind == 'question' && card.permissionId.startsWith(helperRequestPrefix) && helperAnswers(card.questions) && helperAnswers(permission.questions)) {
    return ref(card.turnId, ApprovalKind.leadHelper, helperWords(permission));
  }
  return null;
}

/// How 领航 recorded a card's end, in the user's words: who settled it and how.
String _leadEnd(LeadResolved resolved) {
  final how = switch (resolved.how) {
    'denied' => '被拒了', 'approved' => '已批准', 'timeout' => '超时没批，自动拒了', 'void' => '已失效', _ => resolved.answer.isNotEmpty ? '答的是「${resolved.answer}」' : '已关掉',
  };
  final by = switch (resolved.by) { 'user' => '你', 'lead' => '领航', _ => '别处' };
  return '$by处理的：$how';
}

/// Settles what a button asked for, with the calls the App's own cards make. 批准 / 拒绝: the wait is read again now and must
/// still be the very request shown, of the same kind ([findApproval]); then an agent's approval and the machine helper's
/// request on a turn are decided there ([BackendClient.decide]), 领航's cards are answered as on its page
/// ([BackendClient.leadAnswer]: 批准 / 拒绝, or 允许这一次 / 拒绝 for the helper's) and the card is read once more: only
/// an end 领航 recorded as the user's, with this answer, counts as done (the request may have been settled another way at the
/// same moment). 回复 sends the text into the conversation ([BackendClient.send]), as the composer does. [done]: whether it
/// happened; [message]: what to tell the user.
Future<({bool done, String message})> settleApproval(BackendClient client, ApprovalRef ref, ApprovalAction action, {String text = ''}) async {
  try {
    if (action == ApprovalAction.reply) {
      final words = text.trim();
      if (words.isEmpty) return (done: false, message: '没有写内容，什么也没发');
      final delivery = await client.send(ref.conversation, prompt: words);
      return (done: true, message: switch (delivery) {
        Delivery.turn => '已发出', Delivery.message => '已发出，插进正在进行的这一轮', Delivery.queued => '已发出，排在这一轮之后',
      });
    }
    final now = await findApproval(client, Conversation(id: ref.conversation, projectId: '', name: ref.name, status: '', attention: true,
        updatedAt: DateTime.fromMillisecondsSinceEpoch(0), turns: 0, waitingId: ref.request), ref.profile);
    if (now == null || now.kind != ref.kind || now.turn != ref.turn) return (done: false, message: '这个请求已经处理过或换了，请打开 App 查看');
    final allow = action == ApprovalAction.approve;
    final said = '${allow ? '已批准' : '已拒绝'}：${now.operation}';
    switch (ref.kind) {
      case ApprovalKind.turn || ApprovalKind.helper:
        await client.decide(now.turn, ref.request, allow: allow);
        return (done: true, message: said);
      case ApprovalKind.lead || ApprovalKind.leadHelper:
        final answer = allow ? (ref.kind == ApprovalKind.lead ? leadAllow : helperAllowOnce) : leadDeny;
        await client.leadAnswer(ref.request, answer: answer);
        final view = (await client.leadChanges('', wait: Duration.zero))?.view;
        final resolved = view?.withOlderAsks.where((item) => item.id == ref.request).firstOrNull?.resolved;
        if (resolved == null) return (done: false, message: '领航还没记下这个决定，请打开 App 查看');
        if (resolved.by != 'user' || resolved.answer != answer) return (done: false, message: '没按你的决定办：${_leadEnd(resolved)}，请打开 App 查看');
        return (done: true, message: said);
    }
  } on BackendError catch (error) {
    return (done: false, message: _shown(error.message));
  }
}

/// Where a button of an 等你批准 notification runs: in a background isolate the plugin starts, the App's screens not
/// there. It reads the saved backend (the keychain: the buttons ask for the phone to be unlocked), settles the request,
/// and says how it went in a notification of its own (tapping it opens the conversation, on that backend).
@pragma('vm:entry-point')
Future<void> notificationActionInBackground(NotificationResponse response) async {
  final ref = ApprovalRef.decode(response.payload ?? '');
  final action = approvalAction(response.actionId);
  if (ref == null || action == null) return;
  ({bool done, String message}) outcome;
  try {
    if (Platform.isAndroid && _deviceLocked()) {
      outcome = (done: false, message: '请先解锁手机，打开 App 处理');
    } else {
      outcome = await _runAction(ref, action, response.input ?? '');
    }
  } catch (_) {
    outcome = (done: false, message: '没能完成，请打开 App 处理');
  }
  try {
    final plugin = FlutterLocalNotificationsPlugin();
    await plugin.initialize(settings: notificationSettings());
    await plugin.show(
      id: receiptId(ref),
      title: ref.name.isNotEmpty ? _shown(ref.name) : 'CoderFleet',
      body: maskSecrets(outcome.done ? outcome.message : '没能处理：${outcome.message}'),
      payload: receiptOf(ref),
      notificationDetails: const NotificationDetails(
        android: AndroidNotificationDetails('approval_receipts', '审批回执', importance: Importance.low, playSound: false,
            enableVibration: false, visibility: NotificationVisibility.private),
        iOS: DarwinNotificationDetails(presentSound: false),
      ),
    );
  } catch (_) {/* nothing more to tell it with */}
}

Future<({bool done, String message})> _runAction(ApprovalRef ref, ApprovalAction action, String input) async {
  final saved = await SecureProfileStore().load();
  final profile = saved.profiles.where((item) => item.id == ref.profile).firstOrNull;
  if (profile == null) return (done: false, message: '读不到这台手机保存的这个后端，请打开 App 处理');
  final client = BackendClient(profile);
  try {
    return await settleApproval(client, ref, action, text: input);
  } finally {
    client.close();
  }
}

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
      settings: notificationSettings(),
      onDidReceiveNotificationResponse: (response) {
        if (response.payload?.isNotEmpty == true) _taps.add(response.payload!);
      },
      // 批准 / 拒绝 / 回复 (none of them opens the App): in a background isolate, whether the App runs or not.
      onDidReceiveBackgroundNotificationResponse: notificationActionInBackground,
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
    final approval = event.approval;
    await _plugin.show(
      // One notification per conversation (or 定时): a newer state replaces the older one.
      id: event.payload.hashCode & 0x7fffffff,
      title: maskSecrets(Platform.isAndroid && approval != null ? '等你批准 · ${event.title}' : event.title),
      body: maskSecrets(Platform.isAndroid && approval != null ? approval.operation : event.body),
      // An approval's carries what its buttons need; tapping it still opens the conversation ([notifiedConversation]).
      payload: approval?.encode() ?? event.payload,
      notificationDetails: notificationDetails(event),
    );
  }
}

// Ordinary completions and briefs still use local notifications.
bool appleCovers(ConversationEventKind kind) => switch (kind) {
  ConversationEventKind.done || ConversationEventKind.lead => false,
  _ => true,
};

/// Watches the conversation feed while the app is in the background.
class BackgroundWatch {
  /// [approvals]: a wait is looked into before it is told, for the buttons that settle it.
  BackgroundWatch(this.notifier, {bool? approvals}) : approvals = approvals ?? (defaultTargetPlatform == TargetPlatform.iOS || defaultTargetPlatform == TargetPlatform.android);
  final bool approvals;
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
  /// Each conversation's latest notification, counted, and each watch (from [start] to [stop]): a wait being read
  /// ([findApproval]) is told only if, by the time the answer comes, nothing newer was told of its conversation and the
  /// watch it began in still runs. Otherwise its late answer would replace what came after it (the turn's end, the next
  /// request) or come after the App is back in front.
  final _latest = <String, int>{};
  int _watch = 0;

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
    if (_latest.length > 2000) _latest.clear();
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
    _watch++;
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
    final client = _feed!.client;
    for (final event in [...conversations, ...tasks, ...others]) {
      if (event.kind == ConversationEventKind.done && covered.contains(event.conversation.id)) continue;
      final id = event.conversation.id;
      final ticket = _latest[id] = (_latest[id] ?? 0) + 1;
      if (client.applePushActive && appleCovers(event.kind)) continue;
      final watch = _watch;
      // A wait is read first: one to approve gets the buttons and says what would run; anything else (a question, a card
      // of 领航's that is not an approval, or no answer) is told as before, to open.
      if (approvals && event.kind == ConversationEventKind.attention && event.conversation.waitingId.isNotEmpty) {
        unawaited(findApproval(client, event.conversation, profile).then<ApprovalRef?>((found) => found, onError: (_) => null).then((found) async {
          if (watch != _watch || _latest[id] != ticket) return; // something newer was told meanwhile, or the App is back in front
          await notifier.show(ConversationEvent(event.kind, event.conversation, profile: profile, approval: found));
        }).catchError((_) {}));
        continue;
      }
      unawaited(notifier.show(event).catchError((_) {}));
    }
  }
}
