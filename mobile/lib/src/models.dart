// Shapes of the CoderFleet Node backend's chat API (node-app/src/server.ts).
// Parsing is lenient: unknown or missing fields fall back to empty values.
import 'dart:convert';
import 'dart:typed_data';

import 'video_source.dart';

Map<String, dynamic> _map(Object? value) => value is Map ? value.cast<String, dynamic>() : const {};
List<Map<String, dynamic>> _maps(Object? value) => value is List ? value.whereType<Map>().map((item) => item.cast<String, dynamic>()).toList() : const [];
String _text(Object? value) => value is String ? value : '';
List<String> _strings(Object? value) => value is List ? value.whereType<String>().toList() : const [];

/// One of the accounts a project holds. `used`: how full its fullest quota window is, in percent (null when unknown).
class ProjectAccount {
  ProjectAccount({required this.name, required this.type, required this.typeLabel, required this.chat, required this.signedIn, this.used});
  factory ProjectAccount.fromJson(Map<String, dynamic> json) => ProjectAccount(
        name: _text(json['name']), type: _text(json['type']), typeLabel: _text(json['typeLabel']),
        chat: json['chat'] == true, signedIn: json['signedIn'] != false, used: json['used'] is num ? (json['used'] as num).round() : null);
  final String name, type, typeLabel;
  final bool chat, signedIn;
  final int? used;
  /// The type in one word ("Claude Code" → "Claude").
  String get shortType => typeLabel.split(' ').first;
  String get note => [name, if (!signedIn) '未登录' else if (used != null) '已用 $used%'].join(' · ');
}

class Project {
  Project({required this.id, required this.name, required this.type, required this.typeLabel, required this.state, required this.chat, required this.active,
      this.accounts = const [], this.defaultAccount = '', this.hostName = '', this.reason = '', this.projectUid = ''});
  factory Project.fromJson(Map<String, dynamic> json) => Project(
        id: _text(json['id']), name: _text(json['name']), type: _text(json['type']), typeLabel: _text(json['typeLabel']),
        state: _text(json['state']), chat: json['chat'] == true, active: json['active'] != false,
        hostName: json['hostId'] == 'local' ? '' : _text(json['hostName']), reason: _text(json['reason']), projectUid: _text(json['projectUid']),
        accounts: _maps(json['accounts']).map(ProjectAccount.fromJson).toList(), defaultAccount: _text(json['defaultAccount']));
  final String id, name, type, typeLabel, state, hostName, reason, projectUid;
  final bool chat, active;
  /// The accounts the project holds (empty from a backend that knows one account per project) and
  /// the one a new conversation starts with unless another is picked.
  final List<ProjectAccount> accounts;
  final String defaultAccount;
  bool get running => reason.isEmpty && state == 'running';
  bool get canChat => chat && active;
  /// The accounts a conversation can be started with, when there is a choice.
  List<ProjectAccount> get choices => accounts.length > 1 ? accounts.where((item) => item.chat).toList() : const [];
  ProjectAccount? account(String? name) => accounts.where((item) => item.name == name).firstOrNull;
  /// What a conversation of this project is labelled with: the type of the account it uses.
  String label(String? accountName) => account(accounts.length > 1 ? accountName : null)?.typeLabel ?? typeLabel;
}

/// A slash command of the conversation's agent (Claude Code), as the backend lists it.
class SlashCommand {
  SlashCommand(this.name, this.description, this.argumentHint);
  final String name, description, argumentHint;
}

/// A 思考强度 level, named by the backend.
class EffortLevel {
  EffortLevel(this.id, this.label);
  final String id, label;
}

class ModelOption {
  ModelOption(this.id, this.label, {this.efforts = const []});
  final String id, label;
  /// The 思考强度 levels this model takes, lowest first (empty: it has none).
  final List<EffortLevel> efforts;
}

class Conversation {
  Conversation({required this.id, required this.projectId, required this.name, required this.status, required this.attention, required this.updatedAt, required this.turns, this.preview = '', this.account, this.reminder = '', this.turn, this.says = '', this.schedule = '', this.job = '', this.taskTitle = '', this.taskId = '', this.dispatched = false, this.pinned = false, this.turnId = '', this.endedAt, this.waitingSince, this.waitingId = ''});
  factory Conversation.fromJson(Map<String, dynamic> json) => Conversation(
        id: _text(json['id']), projectId: _text(json['projectId']), name: _text(json['name']), status: _text(json['status']),
        attention: json['attention'] == true, updatedAt: DateTime.tryParse(_text(json['updatedAt'])) ?? DateTime.fromMillisecondsSinceEpoch(0),
        turns: json['turns'] is int ? json['turns'] as int : 0, preview: _text(json['preview']), account: json['account'] as String?, reminder: _text(json['reminder']),
        turn: json['turn'] is String ? json['turn'] as String : null, says: _text(json['says']), schedule: _text(json['schedule']), job: _text(json['job']), taskTitle: _text(json['taskTitle']), taskId:_text(json['taskId']), dispatched:json['dispatched']==true, pinned: json['pinned'] == true,
        turnId: _text(json['turnId']), endedAt: DateTime.tryParse(_text(json['endedAt'])), waitingSince: DateTime.tryParse(_text(json['waitingSince'])), waitingId: _text(json['waitingId']));
  /// Pinned to the top of the conversation list, synced across desktop and mobile.
  final bool pinned;
  Conversation withPinned(bool pinned) => Conversation(
        id: id, projectId: projectId, name: name, status: status, attention: attention, updatedAt: updatedAt, turns: turns,
        preview: preview, account: account, reminder: reminder, turn: turn, says: says, schedule: schedule, job: job,
        taskTitle: taskTitle, taskId: taskId, dispatched: dispatched, pinned: pinned, turnId: turnId, endedAt: endedAt,
        waitingSince: waitingSince, waitingId: waitingId);
  /// For notifications, on the backend's clock (see [ConversationFeed.backendNow]): the newest turn, when it ended
  /// (null while it runs, or from a backend that does not say), since when the conversation waits for the user (null
  /// when it does not, or unknown).
  final String turnId;
  final DateTime? endedAt, waitingSince;
  /// What it waits on: the request's id (or 领航's card), the same while the same wait lasts ('' when not said).
  final String waitingId;
  final String taskTitle, taskId;
  final bool dispatched;
  /// 在独立分支上做: the state of this conversation's branch ('' when it has none; `open`, or `merged` / `dropped` once closed).
  final String job;
  /// A job is open: its messages go to it, so starting another is not offered (as on the desktop).
  bool get jobOpen => job == 'open';
  /// 定时: the rule (as shown) of the schedule that opened it; '' when the user did.
  final String schedule;
  /// `preview`: the line the latest answer ended on ('' while it runs or when there is none).
  final String id, projectId, name, status, preview;
  /// The project's account this conversation uses; '' when the project no longer holds it (null: the backend does not say).
  final String? account;
  final bool attention;
  /// 我知道了: what it waits with only tells the user something (a failed turn, a job done), named for [BackendClient.leadDismiss]; '' otherwise.
  final String reminder;
  final DateTime updatedAt;
  final int turns;
  bool get busy => status == 'starting' || status == 'running';
  /// 轮到谁, as the backend says it for every place: `you` (the next move is the user's), `ai` (at work, or 领航 is dealing
  /// with what it stopped on), '' (at rest); null from a backend that does not say. [says]: what it waits for, in a few words.
  final String? turn;
  final String says;
  /// The next move is the user's: the amber dot and the 等你回 section, here as on the desktop.
  bool get waits => turn == null ? attention : turn == 'you';
  /// At work: the blue dot and the 在跑 section.
  bool get working => turn == null ? !attention && busy : turn == 'ai';
  /// The words beside the dot ('' at rest).
  String get standing => waits
      ? '等你：${says.isNotEmpty ? says : status == 'failed' ? '失败了' : '要你处理'}'
      : working ? (says.isNotEmpty ? says : '进行中') : '';
}

List<(int, int)> _ranges(Object? value) => [
      for (final range in value is List ? value : const [])
        if (range is List && range.length == 2 && range[0] is int && range[1] is int) (range[0] as int, range[1] as int),
    ];

/// The latest message of a found conversation that matches a search, and how many of its messages match.
class SearchMessage {
  SearchMessage({required this.turnId, required this.role, required this.hits, required this.snippet, required this.highlights});
  static SearchMessage? fromJson(Object? value) {
    if (value is! Map) return null;
    final json = value.cast<String, dynamic>();
    final snippet = _map(json['snippet']);
    return SearchMessage(turnId: _text(json['turnId']), role: _text(json['role']), hits: json['hits'] is int ? json['hits'] as int : 1,
        snippet: _text(snippet['text']), highlights: _ranges(snippet['highlights']));
  }
  final String turnId, snippet;
  /// `user` or `assistant`: who said it.
  final String role;
  final int hits;
  /// Where the words are in [snippet] (UTF-16 offsets, start and end).
  final List<(int, int)> highlights;
}

/// A conversation a search found (GET search, the desktop's list too): by its name or project ([titleHighlights],
/// null when the name did not match) and/or by a [message] in it. [at] is what the results are ordered by.
class SearchHit {
  SearchHit({required this.conversationId, required this.name, required this.projectId, required this.at,
      this.titleHighlights, this.message, this.archived = false});
  factory SearchHit.fromJson(Map<String, dynamic> json) {
    final title = json['title'];
    return SearchHit(
      conversationId: _text(json['conversationId']), name: _text(json['name']), projectId: _text(json['projectId']),
      at: DateTime.tryParse(_text(json['at'])) ?? DateTime.fromMillisecondsSinceEpoch(0), archived: json['archived'] == true,
      titleHighlights: title is Map ? _ranges(title['highlights']) : null, message: SearchMessage.fromJson(json['message']),
    );
  }
  final String conversationId, name, projectId;
  final DateTime at;
  final bool archived;
  final List<(int, int)>? titleHighlights;
  final SearchMessage? message;

  /// The conversation, as far as the hit tells it (to open it when the list does not hold it).
  Conversation get conversation => Conversation(id: conversationId, projectId: projectId, name: name, status: '', attention: false, updatedAt: at, turns: 0);
}

/// A page of [SearchHit]s; [next] asks for the one after it ('' at the end). [indexing]: history is still being
/// read (done, total), so the hits are incomplete.
class SearchPage {
  SearchPage({required this.hits, required this.next, this.indexing});
  factory SearchPage.fromJson(Map<String, dynamic> json) {
    final indexing = json['indexing'];
    return SearchPage(hits: parseList(json['results'], SearchHit.fromJson), next: _text(json['next']),
        indexing: indexing is Map && indexing['done'] is int && indexing['total'] is int ? (indexing['done'] as int, indexing['total'] as int) : null);
  }
  final List<SearchHit> hits;
  final String next;
  final (int, int)? indexing;
}

enum ToolStatus { running, waiting, completed, failed, denied, interrupted, unknown }

ToolStatus _toolStatus(String value) => ToolStatus.values.firstWhere((item) => item.name == value, orElse: () => ToolStatus.running);

enum ToolKind { read, search, edit, command, web, agent, other }

ToolKind _toolKind(String value, String title, String detail) {
  for (final item in ToolKind.values) {
    if (item.name == value) return item;
  }
  return inferToolKind(title, detail);
}

final _agentKindRe = RegExp(r'^(agent|task|subagent|invoke_subagent)\b', caseSensitive: false);
final _editKindRe = RegExp(r'^(edit|write|create|patch|update|replace|multiedit|notebookedit|apply_patch|edit_file|write_file|edit files|replace_file_content)\b', caseSensitive: false);
final _webKindRe = RegExp(r'^(web|websearch|webfetch|search_web|fetch_url|read_url_content|browse)\b|"\s+on\s+Web$', caseSensitive: false);
final _searchKindRe = RegExp(r'^(grep|glob|search|find|list|ls|ripgrep|rg|find_by_name|list_dir|grep_search|codebase_search)\b', caseSensitive: false);
final _readKindRe = RegExp(r'^(read|file|view|cat|open|read_file|view_file)\b', caseSensitive: false);
final _cmdKindRe = RegExp(r'^(bash|shell|terminal|run|exec|run_command|command)\b', caseSensitive: false);
final _shellWrapperRe = RegExp(r'''^(?:/(?:usr/)?bin/)?(?:ba|z|da)?sh\s+-[a-z]*c\s+([\s\S]+)$''', caseSensitive: false);
final _readOnlyCmdRe = RegExp(r'^(?:rtk\s+)?(?:ls|find|rg|grep|egrep|fgrep|fd|tree|sort|head|tail|wc|uniq|cut|tr)\b', caseSensitive: false);
final _mutatingCmdRe = RegExp(r'[<>]|-i\b|-delete\b|-exec\b|\brm\b|\bmv\b|\bcp\b|\btee\b');

String _unwrapShellCommand(String command) {
  final trimmed = command.trim();
  final match = _shellWrapperRe.firstMatch(trimmed);
  if (match == null) return trimmed;
  var inner = (match.group(1) ?? '').trim();
  if ((inner.startsWith("'") && inner.endsWith("'")) || (inner.startsWith('"') && inner.endsWith('"'))) {
    inner = inner.substring(1, inner.length - 1).trim();
  }
  return inner.isNotEmpty ? inner : trimmed;
}

/// Fallback classification when talking to an older backend that omits `tool.kind`.
ToolKind inferToolKind(String title, String detail) {
  final t = title.trim();
  if (_agentKindRe.hasMatch(t)) return ToolKind.agent;
  if (_editKindRe.hasMatch(t)) return ToolKind.edit;
  if (_webKindRe.hasMatch(t)) return ToolKind.web;
  if (_searchKindRe.hasMatch(t)) return ToolKind.search;
  if (_readKindRe.hasMatch(t)) return ToolKind.read;
  final cmd = _unwrapShellCommand(detail.trim().isNotEmpty ? detail.trim() : t);
  if (_cmdKindRe.hasMatch(t) || _shellWrapperRe.hasMatch(t) || _readOnlyCmdRe.hasMatch(t)) {
    if (!_mutatingCmdRe.hasMatch(cmd)) {
      final parts = cmd.split(RegExp(r'\s*(?:&&|\|\||;|\|)\s*')).where((p) => p.isNotEmpty).toList();
      if (parts.isNotEmpty && parts.every(_readOnlyCmdRe.hasMatch)) return ToolKind.search;
    }
    return ToolKind.command;
  }
  return ToolKind.other;
}

String _inferToolTarget(String target, String title, String detail, ToolKind kind) {
  String clean(String value) => value.trim().replaceFirst(RegExp(r'^/workspace/'), '').replaceFirst(RegExp(r'^\./'), '');
  if (target.trim().isNotEmpty) return kind == ToolKind.command || kind == ToolKind.search ? _unwrapShellCommand(clean(target)) : clean(target);
  if (detail.trim().isNotEmpty) return kind == ToolKind.command || kind == ToolKind.search ? _unwrapShellCommand(clean(detail)) : clean(detail);
  final t = title.trim();
  if (kind == ToolKind.read || kind == ToolKind.edit) {
    final stripped = clean(t.replaceFirst(RegExp(r'^(?:file|read|edit|write|view|open|create|patch|update)\s+', caseSensitive: false), ''));
    if (stripped.isNotEmpty && stripped != t) return stripped;
  }
  if (kind == ToolKind.command || kind == ToolKind.search) {
    return _unwrapShellCommand(t);
  }
  if (kind == ToolKind.web) {
    return t.replaceFirst(RegExp(r'\s+on\s+Web$', caseSensitive: false), '').replaceAll(RegExp(r'^"|"$'), '').trim();
  }
  return clean(t);
}

class Tool {
  Tool({
    required this.id, required this.title, required this.status, required this.detail, required this.hasDetail,
    this.parent = '', this.outputUnreported = false, ToolKind? kind, String target = '', this.added, this.removed,
  })  : kind = kind ?? inferToolKind(title, detail),
        target = _inferToolTarget(target, title, detail, kind ?? inferToolKind(title, detail));
  factory Tool.fromJson(Map<String, dynamic> json) {
    final title = _text(json['title']);
    final detail = _text(json['detail']);
    final kind = _toolKind(_text(json['kind']), title, detail);
    final diff = json['diff'] is Map ? _map(json['diff']) : null;
    final added = diff != null && diff['added'] is num ? (diff['added'] as num).toInt() : null;
    final removed = diff != null && diff['removed'] is num ? (diff['removed'] as num).toInt() : null;
    return Tool(
      id: _text(json['id']), title: title, status: _toolStatus(_text(json['status'])), detail: detail, hasDetail: json['hasDetail'] == true,
      parent: _text(json['parent']), outputUnreported: json['outputUnreported'] == true,
      kind: kind, target: _text(json['target']), added: added, removed: removed,
    );
  }
  /// `parent`: the Agent call this step ran inside (empty for the turn's own steps).
  final String id, title, detail, parent, target;
  final ToolStatus status;
  final ToolKind kind;
  final int? added, removed;
  /// `outputUnreported`: the CLI finished this step without passing its result on.
  final bool hasDetail, outputUnreported;
  bool get settled => status != ToolStatus.running && status != ToolStatus.waiting;
  bool get hasDiffStat => (added ?? 0) > 0 || (removed ?? 0) > 0;
}

class ToolDetail {
  ToolDetail({required this.input, required this.output, this.images = const []});
  factory ToolDetail.fromJson(Map<String, dynamic> json) => ToolDetail(
        input: _map(json['input']), output: json['output'] is String ? json['output'] as String : (json['output'] == null ? '' : json['output'].toString()),
        images: _maps(json['images']).map((item) => _text(item['data'])).where((data) => data.isNotEmpty).toList());
  final Map<String, dynamic> input;
  final String output;
  /// Images the tool returned (e.g. Read of a picture), base64.
  final List<String> images;
}

class QuestionOption {
  QuestionOption(this.label, this.description);
  final String label, description;
}

class Question {
  Question({required this.question, required this.header, required this.multiSelect, required this.options, this.lean = ''});
  factory Question.fromJson(Map<String, dynamic> json) => Question(
        question: _text(json['question']), header: _text(json['header']), multiSelect: json['multiSelect'] == true,
        options: _maps(json['options']).map((item) => QuestionOption(_text(item['label']), _text(item['description']))).toList(), lean: _text(json['lean']));
  /// `lean`: on a question of 领航's, its view; its first option is the one it would pick.
  final String question, header, lean;
  final bool multiSelect;
  final List<QuestionOption> options;
}

class Permission {
  Permission({required this.id, required this.title, required this.details, required this.allow, required this.questions});
  factory Permission.fromJson(Map<String, dynamic> json) => Permission(
        id: _text(json['id']), title: _text(json['title']), details: _text(json['details']), allow: json['allow'] == true,
        questions: json['questions'] is List ? _maps(json['questions']).map(Question.fromJson).toList() : null);
  final String id, title, details;
  final bool allow;
  final List<Question>? questions;
}

/// Text and tool calls in the order they happened; `user` is a message sent mid-turn.
sealed class Block {}

class TextBlock extends Block {
  TextBlock(this.text);
  final String text;
}

class ToolBlock extends Block {
  ToolBlock(this.id);
  final String id;
}

class UserBlock extends Block {
  UserBlock(this.text, this.images, {this.at});
  final String text;
  final List<String> images;
  /// When the agent took it (none in older records, or when it cannot be read).
  final DateTime? at;
}

class Turn {
  Turn({
    required this.id, required this.prompt, required this.images, required this.status, required this.answer, required this.tools,
    required this.blocks, required this.permission, required this.error, required this.capabilities, required this.controlReady,
    required this.inherited, required this.auto, this.type = '', this.sessionId = '', this.conversationId = '', this.requestedModel = '', this.requestedEffort = '', this.suggestion = '', this.stopping = false, this.createdAt, this.sentAt, this.finishedAt,
    this.checkRound = 0, this.role = '', this.account = '', this.serverForkable,
  });
  factory Turn.fromJson(Map<String, dynamic> json) {
    final tools = _maps(json['tools']).map(Tool.fromJson).toList();
    final answer = _text(json['answer']);
    final raw = _maps(json['blocks']);
    final blocks = raw.isNotEmpty
        ? raw.map<Block?>((item) => switch (_text(item['kind'])) {
              'text' => TextBlock(_text(item['text'])),
              'tool' => ToolBlock(_text(item['id'])),
              'user' => UserBlock(_text(item['text']), _strings(item['images']), at: DateTime.tryParse(_text(item['at']))),
              _ => null,
            }).whereType<Block>().toList()
        : <Block>[...tools.where((tool) => tool.parent.isEmpty).map((tool) => ToolBlock(tool.id)), if (answer.isNotEmpty) TextBlock(answer)];
    return Turn(
      id: _text(json['id']), prompt: _text(json['prompt']), images: _strings(json['images']), status: _text(json['status']), answer: answer,
      tools: tools, blocks: blocks, permission: json['permission'] is Map ? Permission.fromJson(_map(json['permission'])) : null,
      error: _text(json['error']), capabilities: _strings(json['capabilities']), controlReady: json['controlReady'] == true,
      inherited: json['inherited'] == true, auto: json['auto'] == true, type: _text(json['type']), sessionId: _text(json['sessionId']),
      conversationId: _text(json['conversationId']), requestedModel: _text(json['requestedModel']), requestedEffort: _text(json['requestedEffort']), suggestion: _text(json['suggestion']), stopping: json['stopping'] == true, createdAt: DateTime.tryParse(_text(json['createdAt'])), sentAt: DateTime.tryParse(_text(json['sentAt'])), finishedAt: DateTime.tryParse(_text(json['finishedAt'])),
      checkRound: json['checkRound'] is int ? json['checkRound'] as int : 0, role: _text(json['role']), account: _text(json['account']),
      serverForkable: json['forkable'] is bool ? json['forkable'] as bool : null,
    );
  }
  /// `requestedModel`: the model chosen when the message was sent ('' = the account's default).
  /// `requestedEffort`: the 思考强度 chosen with it ('' = the model's default). `suggestion`: the agent's guess at the user's next message ('' = none).
  final String id, prompt, status, answer, error, type, sessionId, conversationId, requestedModel, requestedEffort, suggestion;
  final DateTime? createdAt, finishedAt;
  /// When the user sent its message, when it waited in the queue before the turn started (else [createdAt] is that time).
  final DateTime? sentAt;
  final List<String> images, capabilities;
  final List<Tool> tools;
  final List<Block> blocks;
  final Permission? permission;
  final bool controlReady, inherited, auto;
  final bool? serverForkable;
  /// Cancel was asked for and the agent has not stopped yet.
  final bool stopping;
  /// A turn the service started itself for a job (在独立分支上做): `role` is `review` (the independent review) or `accept`.
  /// Turns of older versions may also carry `checkRound` > 0 (sent back with criteria unmet) or role `review-feedback`.
  /// Its prompt is the service's, not the user's.
  final int checkRound;
  final String role, account;
  bool get bySystem => checkRound > 0 || role.isNotEmpty;
  bool get active => status == 'starting' || status == 'running';
  bool get takesMessages => controlReady && capabilities.contains('message');
  Tool? tool(String id) => tools.where((tool) => tool.id == id).firstOrNull;
  List<Tool> children(String id) => tools.where((tool) => tool.parent == id).toList();
  /// Whether this finished answer can be forked into a new conversation (reported by backend; Claude fallback for older servers).
  bool get forkable => serverForkable ?? (type == 'claude' && status == 'done' && !inherited && sessionId.isNotEmpty && role != 'review');
}

/// Project uploads: images get a preview, other files show as a chip.
/// What the backend shows of a file before it is saved (files.ts previewFile): `text` (the first 512 KB, [truncated] when there is
/// more), `image` (its bytes and type), `video` (streamed on demand), `pdf` (one PNG page), or `binary` (only its name and size).
class FilePreview {
  const FilePreview({required this.kind, this.name = '', this.size = 0, this.content = '', this.truncated = false, this.mime = '', this.bytes, this.video,
    this.page = 1, this.pages = 1, this.error = '', this.loadPage});
  final int page, pages;
  final String error;
  final Future<FilePreview> Function(int)? loadPage;
  final VideoSource? video;
  factory FilePreview.fromJson(Map<String, dynamic> json, {VideoSource? video, Future<FilePreview> Function(int)? loadPage}) => FilePreview(
        page: json['page'] as int? ?? 1, pages: json['pages'] as int? ?? 1, error: _text(json['error']), loadPage: loadPage,
        video: video,
        kind: _text(json['kind']), name: _text(json['name']), size: json['size'] is int ? json['size'] as int : 0, content: _text(json['content']),
        truncated: json['truncated'] == true, mime: _text(json['mime']),
        bytes: json['data'] is String ? base64Decode(json['data'] as String) : null);
  final String kind, name, content, mime;
  final int size;
  final bool truncated;
  final Uint8List? bytes;
}

bool isImageUpload(String path) => RegExp(r'\.(png|jpe?g|webp|gif)$', caseSensitive: false).hasMatch(path);
String uploadName(String path) => path.split('/').last.replaceFirst(RegExp(r'^[a-f0-9]{16}[-.]'), '');

class FollowUp {
  FollowUp({required this.id, required this.text, required this.images});
  factory FollowUp.fromJson(Map<String, dynamic> json) => FollowUp(id: _text(json['id']), text: _text(json['text']), images: _strings(json['images']));
  final String id, text;
  final List<String> images;
}

/// One answer of the conversation change feed (GET conversations/:id/changes).
class TurnChanges {
  TurnChanges({required this.etag, required this.unchanged, required this.full, required this.order, required this.turns, required this.followUps, this.earlier = 0});
  factory TurnChanges.fromJson(Map<String, dynamic> json) => TurnChanges(
        etag: _text(json['etag']), unchanged: json['unchanged'] == true, full: json['full'] == true, order: _strings(json['order']),
        turns: _maps(json['turns']).map(Turn.fromJson).toList(), followUps: _maps(json['followUps']).map(FollowUp.fromJson).toList(),
        earlier: json['earlier'] is int ? json['earlier'] as int : 0);
  final String etag;
  final bool unchanged, full;
  final List<String> order;
  final List<Turn> turns;
  final List<FollowUp> followUps;
  /// Turns before the first of `order` that the feed does not follow (fetched as the user scrolls up).
  final int earlier;
}

/// Outcome of sending a message: a new turn, taken into the running turn, or queued after it.
enum Delivery { turn, message, queued }

// ── 领航 (node-app/src/lead.ts view()) ──────────────────────────────

/// One command 领航 ran in the project to check something, and what it printed.
class LeadEvidence {
  LeadEvidence(this.command, this.output);
  final String command, output;
}

/// How a card closed: `by` is `user` (the user answered the card), `lead` (领航 passed on what the user told it), or `elsewhere`.
class LeadResolved {
  LeadResolved({required this.answer, required this.by, this.at, this.follow = false, this.how = ''});
  final String answer, by;
  /// (`elsewhere`.) How the card came to need no answer, as the backend read it (lead-types.ts `ClosedHow`): `you`, `lead`, `auto`,
  /// `approved`, `denied`, `timeout`, `task`, `paused`, `void`; '' on a line an older backend wrote.
  final String how;
  /// The same words as the desktop's `HOW` (ui/js/lead.js).
  static const hows = {'you': '你在对话里回了', 'lead': '我接着转了话', 'auto': '自动接着推进了', 'approved': '在对话里批了', 'denied': '被拒了，没执行', 'timeout': '超时没人批，没执行',
    'task': '任务变了', 'paused': '关了自动推进', 'void': '作废了'};
  /// The user took 领航's view (按建议办): the backend says so and gives that view alone as [answer].
  final bool follow;
  /// When it closed (null on what was written before that was kept): the answer shows there in the thread.
  final DateTime? at;
  bool get byUser => by == 'user';
  bool get byLead => by == 'lead';
  /// Who settled the card, as its row and the card say it (the desktop's `decided`, ui/js/lead.js): one dealt with in its own conversation has no words.
  String get who => byUser ? (follow ? '你按建议定了' : '你说') : byLead ? '领航转过去' : hows[how] ?? '已在对话里处理';
}

/// One of the texts 领航 goes by (node-app/src/lead-files.ts): 规矩 or 记忆, whole, as GET lead/knowledge gives it. [version]: what a save
/// is checked against; [limit]: how long it may be. [outside] (规矩 only): the file was changed outside the App, so 领航 goes by none of
/// it until the user saves it again.
class LeadText {
  LeadText({this.text = '', this.version = '', this.limit = 0, this.outside = false});
  factory LeadText.fromJson(Map<String, dynamic> json) =>
      LeadText(text: _text(json['text']), version: _text(json['version']), limit: json['limit'] is int ? json['limit'] as int : 0, outside: json['outside'] == true);
  final String text, version;
  final int limit;
  final bool outside;
}

/// 打法: a way of doing a kind of work the user keeps, as a text ([slug] names its file, [title] is its first heading).
class LeadPlaybook {
  LeadPlaybook({required this.slug, required this.title, this.text = '', this.version = ''});
  factory LeadPlaybook.fromJson(Map<String, dynamic> json) =>
      LeadPlaybook(slug: _text(json['slug']), title: _text(json['title']), text: _text(json['text']), version: _text(json['version']));
  final String slug, title, text, version;
}

/// One scoped event and its review handle, if eligible.
class LeadRecollection {
  LeadRecollection.fromJson(Map<String, dynamic> json)
      : id = _text(json['id']), proof = _text(json['proof']), text = _text(json['text']),
        day = _text(json['day']), scope = _text(json['scope']), source = _text(json['source']),
        earlier = _text(json['earlier']), reason = _text(json['reason']), result = _text(json['result']), previous = _text(json['previous']),
        previousText = _text(json['previousText']), pending = json['pending'] == true, canSave = json['canSave'] == true;
  final String id, proof, text, day, scope, source, earlier, reason, result, previous, previousText;
  final bool pending, canSave;
}

class LeadRecallPage {
  LeadRecallPage.fromJson(Map<String, dynamic> json)
      : journal = _maps(json['journal']).map(LeadRecollection.fromJson).toList(),
        pending = _maps(json['pending']).map(LeadRecollection.fromJson).toList(), scopes = _strings(json['scopes']),
        working = json['working'] == true, problem = _text(json['problem']),
        experiences = json['experiences'] as int? ?? 0, candidates = json['candidates'] as int? ?? 0,
        processed = json['processed'] as int? ?? 0, total = json['total'] as int? ?? 0;
  final List<LeadRecollection> journal, pending;
  final List<String> scopes;
  final bool working;
  final String problem;
  final int experiences, candidates, processed, total;
}

/// One immutable memory version in the workspace knowledge view.
class LeadMemoryEntry {
  LeadMemoryEntry.fromJson(Map<String, dynamic> json)
      : group = _text(json['group']), id = _text(json['id']), topic = _text(json['topic']), scope = _text(json['scope']),
        text = _text(json['text']), quote = _text(json['quote']), source = _text(json['source']),
        until = _text(json['until']), reason = _text(json['reason']), at = _text(json['at']),
        active = json['active'] == true, locked = json['locked'] == true;
  final String group, id, topic, scope, text, quote, source, until, reason, at;
  final bool active, locked;
}

/// 规矩、记忆、打法 as GET lead/knowledge returns them, and each save of one ([BackendClient.leadSaveText], [BackendClient.leadSavePlaybook]).
/// [builtIn]: the rules that are code, shown beside 规矩, not the user's to change.
class LeadKnowledge {
  LeadKnowledge({this.recallStamp, this.memories = const [], this.memoryBase = '', this.memoryDay = '', required this.rules, required this.memory, this.builtIn = const [], this.playbooks = const [], this.playbookLimit = 0});
  factory LeadKnowledge.fromJson(Map<String, dynamic> json) => LeadKnowledge(
        rules: LeadText.fromJson(_map(json['rules'])), memory: LeadText.fromJson(_map(json['memory'])),
        recallStamp: json['recall'] is Map ? _text(_map(json['recall'])['stamp']) : null,
        memories: _maps(json['memories']).map(LeadMemoryEntry.fromJson).toList(),
        memoryBase: _text(json['memoryBase']), memoryDay: _text(json['memoryDay']), builtIn: _strings(json['builtIn']),
        playbooks: _maps(json['playbooks']).map(LeadPlaybook.fromJson).where((item) => item.slug.isNotEmpty).toList(),
        playbookLimit: json['playbookLimit'] is int ? json['playbookLimit'] as int : 0);
  final List<LeadMemoryEntry> memories;
  final String? recallStamp;
  final String memoryBase, memoryDay;
  final LeadText rules, memory;
  final List<String> builtIn;
  final List<LeadPlaybook> playbooks;
  final int playbookLimit;
}

/// One tool of an outside tool server (node-app/src/lead-mcp.ts `McpTool`): its name, what it says it does, and the tier the user set
/// (`off` never offered, `read` 领航 calls it by itself and each call leaves a line, `ask` each call is a card the user approves).
class LeadTool {
  LeadTool({required this.name, this.description = '', this.tier = 'ask'});
  factory LeadTool.fromJson(Map<String, dynamic> json) =>
      LeadTool(name: _text(json['name']), description: _text(json['description']), tier: const {'off', 'read', 'ask'}.contains(json['tier']) ? json['tier'] as String : 'ask');
  final String name, description, tier;
}

/// An outside tool server 领航 may use (the view's `tools`; lead-mcp.ts `McpServer`): `http` at [url] or `stdio` running [command] in the
/// 领航工具 container ([url] only says where: the whole address stays on the computer). [headers] and [env]: the names of the request
/// headers or environment variables given for it (their values never leave the computer). [checked] and
/// [error]: when its tools were last listed and what went wrong then ('' fine). The phone changes a tier, switches one off or removes it
/// ([BackendClient.leadToolRevoke]); connecting and switching one on are the desktop App's.
class LeadToolServer {
  LeadToolServer({required this.id, required this.name, this.transport = 'http', this.url = '', this.command = const [], this.enabled = true, this.tools = const [],
      this.checked, this.error = '', this.headers = const [], this.env = const []});
  factory LeadToolServer.fromJson(Map<String, dynamic> json) => LeadToolServer(
        id: _text(json['id']), name: _text(json['name']), transport: json['transport'] == 'stdio' ? 'stdio' : 'http', url: _text(json['url']),
        command: _strings(json['command']), enabled: json['enabled'] != false,
        tools: _maps(json['tools']).map(LeadTool.fromJson).where((tool) => tool.name.isNotEmpty).toList(),
        checked: DateTime.tryParse(_text(json['checked'])), error: _text(json['error']), headers: _strings(json['headers']), env: _strings(json['env']));
  final String id, name, transport, url, error;
  final List<String> command, headers, env;
  final bool enabled;
  final List<LeadTool> tools;
  final DateTime? checked;
  /// Where it is: the address, or the command it runs.
  String get place => transport == 'stdio' ? command.join(' ') : url;
}

/// A call of an outside tool: on an `ask` of kind `tool`, the call the user approves ([words]: what of theirs it was for); on a `tool`
/// line, a call made and recorded ([ok], [error], the answer's [size], and [by] `read` (可查, by itself) or `approved` (the user said so)).
/// [args] is its input as JSON (clipped on a line).
class LeadToolCall {
  LeadToolCall({required this.server, required this.serverName, required this.name, this.args = '', this.words = '', this.ok = true, this.error = '', this.size = 0, this.by = ''});
  /// An ask's `tool`.
  factory LeadToolCall.asked(Map<String, dynamic> json) => LeadToolCall(server: _text(json['server']), serverName: _text(json['serverName']), name: _text(json['name']),
      args: json['args'] is Map ? jsonEncode(json['args']) : _text(json['args']), words: _text(json['words']));
  /// A `tool` line of the thread.
  factory LeadToolCall.made(Map<String, dynamic> json) => LeadToolCall(server: _text(json['server']), serverName: _text(json['serverName']), name: _text(json['tool']),
      args: _text(json['args']), ok: json['ok'] == true, error: _text(json['error']), size: json['size'] is int ? json['size'] as int : 0, by: json['by'] == 'approved' ? 'approved' : 'read');
  final String server, serverName, name, args, words, error, by;
  final bool ok;
  final int size;
}

/// One step of a run of 领航's: the call ([tool]: its title and how it went), what it was on by name ([target]: a conversation,
/// a file, a program; '' when it names none) and what the model wrote before it ([summary]).
typedef LeadStep = ({Tool tool, String summary, String target});
/// How many steps, and how many of them did not go through, as both Apps say it on a fold.
String leadStepsCount(List<LeadStep> steps) {
  final failed = steps.where((step) => step.tool.status == ToolStatus.failed).length;
  return '${steps.length} 步${failed == 0 ? '' : ' · $failed 步没成'}';
}
List<LeadStep> _leadSteps(Object? value) => [for (final step in _maps(value)) (tool: Tool.fromJson(step), summary: _text(step['summary']), target: _text(step['target']))];

/// A run of 领航's going on for an event (not on the user's own words), as the view lists it in `going`: [run] names it for 停止,
/// [label] says what it is about, [step] what it is doing now ('' while it thinks), [steps] what it has done so far.
class LeadGoing {
  LeadGoing({required this.run, this.label = '', this.conversationId = '', this.conversation = '', this.projectId = '', this.taskId = '', this.task = '', this.channel = '', this.step = '', this.steps = const []});
  factory LeadGoing.fromJson(Map<String, dynamic> json) => LeadGoing(
        run: _text(json['run']), label: _text(json['label']), conversationId: _text(json['conversationId']), conversation: _text(json['conversation']), projectId: _text(json['projectId']),
        taskId: _text(json['taskId']), task: _text(json['task']), channel: _text(json['channel']), step: _text(json['step']), steps: _leadSteps(json['steps']));
  final String run, label, conversationId, conversation, projectId, taskId, task, channel, step;
  final List<LeadStep> steps;
}

/// An approval card's two answers, by these exact words (node-app/src/lead.ts ALLOW / DENY): its page and a notification's
/// buttons answer with them.
const leadAllow = '批准', leadDeny = '拒绝';

/// One entry of 领航's thread: `user` / `lead` / `note` (text), `did` (what it settled),
/// `seen` (a finished turn with nothing for the user), `ask` (handed to the user) or `remember` (记住？: a line it offers to add to
/// 记忆 or 规矩, [target]) or `tool` (an outside tool it called, [tool]).
typedef LeadRelay = ({String conversationId, String conversation, String label, String turnId});

class LeadItem {
  final List<String> memoryRefs;
  LeadItem({
    this.memoryRefs = const [],
    required this.id, required this.type, this.queued = false, this.steering = false, this.withdrawn = false, this.requestId = '', this.partial = '', this.into = '', this.impact = '', this.ciStatus = '', this.relays = const [], this.progress = const [], this.steps = const [], this.progressId = '', this.channel = '', this.taskId = '', this.text = '', this.conversationId = '', this.conversation = '', this.projectId = '',
    this.action = '', this.asked = '', this.said = '', this.reason = '', this.evidence = const [], this.undo = '', this.undone = false,
    this.kind = '', this.title = '', this.rule = '', this.quote, this.own = false, this.review = '', this.why = '', this.lean = '', this.options = const [], this.questions = const [], this.free = false, this.resolved,
    this.attachments = const [], this.files = const [], this.turnId = '', this.permissionId = '', this.dismissed = false, this.archived = false, this.at, this.run = '', this.reminder = '',
    this.amended = '', this.advised = false, this.limits, this.tick, this.proactive = '', this.threadRole = '', this.alert = '', this.failed = false,
    this.target = 'memory', this.project = '', this.from = '', this.fromText = '', this.done = '', this.tool, this.delivery, this.ui,
  });
  factory LeadItem.fromJson(Map<String, dynamic> json) => LeadItem(
        memoryRefs: _strings(json['memoryRefs']),
        impact: _text(json['impact']),
        ciStatus: _text(json['ciStatus']),
        relays: _maps(json['relays']).map((row) => (
          conversationId: _text(row['conversationId']), conversation: _text(row['conversation']),
          label: _text(row['label']), turnId: _text(row['turnId']),
        )).toList(),
        progress: _leadSteps(json['progress']), steps: _leadSteps(json['steps']),
        requestId: _text(json['requestId']), partial: _text(json['partial']), into: _text(json['into']), proactive: _text(json['proactive']), threadRole: _text(json['threadRole']), alert: _text(json['alert']), failed: json['failed'] == true,
        progressId: _text(json['progressId']),
        id: _text(json['id']), queued: json['queued'] == true, steering: json['steering'] == true, withdrawn: json['withdrawn'] == true, channel: _text(json['channel']), taskId: _text(json['taskId']), type: _text(json['type']), text: _text(json['text']), conversationId: _text(json['conversationId']),
        conversation: _text(json['conversation']), projectId: _text(json['projectId']), action: _text(json['action']), asked: _text(json['asked']),
        said: _text(json['said']), reason: _text(json['reason']),
        evidence: _maps(json['evidence']).map((item) => LeadEvidence(_text(item['command']), _text(item['output']))).toList(),
        undo: _text(json['undo']), undone: json['undone'] == true, kind: _text(json['kind']), title: _text(json['title']), rule: _text(json['rule']), review: _text(json['review']), quote: json['quote'] is String ? json['quote'] as String : null, own: json['own'] == true,
        why: _text(json['why']), lean: _text(json['lean']), options: _strings(json['options']),
        questions: _maps(json['questions']).map(Question.fromJson).toList(), free: json['free'] == true,
        resolved: json['resolved'] is Map ? LeadResolved(answer: _text(_map(json['resolved'])['answer']), by: _text(_map(json['resolved'])['by']), at: DateTime.tryParse(_text(_map(json['resolved'])['at'])), follow: _map(json['resolved'])['follow'] == true, how: _text(_map(json['resolved'])['how'])) : null,
        attachments: _strings(json['attachments']), files: _strings(json['files']), turnId: _text(json['turnId']), permissionId: _text(json['permissionId']),
        dismissed: json['dismissed'] == true, archived: json['archived'] == true, at: DateTime.tryParse(_text(json['at'])), run: _text(json['run']), reminder: _text(json['reminder']),
        amended: _text(json['amended']), advised: json['advised'] == true, limits: _mergeLimits(json['limits']),
        tick: json['tick'] is Map ? (lead: _text(_map(json['tick'])['lead']), text: _text(_map(json['tick'])['text']), note: _text(_map(json['tick'])['note']), answer: _text(_map(json['tick'])['answer'])) : null,
        target: json['target'] is String ? json['target'] as String : 'memory',
        project: _text(json['project']), from: _text(json['from']), fromText: _text(json['fromText']), done: _text(json['done']),
        tool: json['type'] == 'tool' ? LeadToolCall.made(json) : json['tool'] is Map ? LeadToolCall.asked(_map(json['tool'])) : null,
        delivery: json['delivery'] is Map ? DeliveryCard.fromJson(_map(json['delivery'])) : null,
        ui: _richUi(json['ui']));
  /// Declarative Intelligent UI compiled on the backend (`rich-ui.ts`), rendered natively via `RichUiPanel`.
  final Map<String, dynamic>? ui;
  /// `ask` of kind `job` on a 领航 branch (统一交付): the merge decision it is, null on any other card.
  final DeliveryCard? delivery;
  final String id, channel, taskId, type, text, conversationId, conversation, projectId;
  /// The run of 领航 that wrote it ('' for a line written outside one): a reply and the conversations it opened in the same run go together.
  final String run;
  /// `did`: approve / answer / reply / accept / stop / start, and whether it can still be taken back (`undo` = 'stop').
  final String action, asked, said, reason, undo;
  final List<LeadEvidence> evidence;
  final bool queued, undone;
  /// (The user's words.) Put into the run going on (插话) and not read by its model yet: they can still wait instead, or be taken back.
  final bool steering;
  /// (The user's words.) Taken back before anything read them: the line stays, empty, and is never shown.
  final bool withdrawn;
  /// (The user's words.) What the run on them did, step by step: each as it comes while the run goes on.
  final String ciStatus, impact;
  final List<LeadRelay> relays;
  final List<LeadStep> progress;
  /// What the run that wrote this line did (an event's run: a turn that ended, an approval, a job, a joint check), on the first
  /// line that run wrote. Shown folded under the line.
  final List<LeadStep> steps;
  final String progressId, requestId, partial;
  /// (The user's words.) The line whose run took these in, said while it was going on; its reply answers both.
  final String into;
  /// (领航's words.) Said unasked, and what brought them: `brief` (the day's brief), `patrol` (what a patrol found), `alarm` (an alarm it had set); '' for an answer.
  final String proactive, threadRole;
  /// (A closed card.) It stood for an operation that then did not run (nobody answered in time, or it was refused away from the
  /// card): the backend's words for it. The one kind of closed card the main thread keeps.
  final String alert;
  /// (`note`.) This line is a failure: shown as an alert, with the reason in [text].
  final bool failed;
  /// `did`, on lines an older version wrote: what the user said instead of 领航's words there (改口; '' when not taken back), shown as history.
  final String amended;
  /// `ask`: 按建议办 means an answer this card takes, so it may be answered with the others at once ([BackendClient.leadFollow]).
  final bool advised;
  /// `ask`, a job held back by its size alone: the merge limits its project would get if the user says so with 收下并合并.
  final ({int files, int lines})? limits;
  /// `ask` that waits: what its tick records, in the backend's words (`lead` before `text`, `note` under them), and the answer it goes
  /// with ('' any answer of the user's but 我去看); null when the card offers none.
  final ({String lead, String text, String note, String answer})? tick;
  /// `ask`: approval / question / finished / job / failed. `quote` is null on cards written before
  /// the conversation's own words were kept apart from the question.
  /// `title`: what waits in 领航's plain words (no command, no path), when it wrote them; '' otherwise.
  /// `rule`: the rule 领航 would go by from now on if the user says so with their answer: on an approval, with 批准; on a finished
  /// turn's card, with any answer of theirs (how they settle this kind of thing); '' otherwise.
  final String kind, title, rule, why, lean;
  final String? quote;
  /// `ask`: 领航's own finding (a task's 整体核对 that did not pass): [asked] is what it found, said open under the title.
  final bool own;
  /// `ask` about a job: what the independent reviewer wrote (verdict and reasons); '' when there is none.
  final String review;
  final List<String> options;
  final List<Question> questions;
  /// The answer may be any text (it goes to the conversation as a message).
  final bool free;
  final LeadResolved? resolved;
  /// `ask`: waved off with 我知道了; it stays in the thread, still answerable, but no longer counts as waiting.
  final bool dismissed;
  /// `ask`: 我知道了 may wave it off, named for [BackendClient.leadDismiss]; '' where it must be looked at (要你看一眼, 建项目) or already was.
  final String reminder;
  /// `ask`: its conversation is archived. The card stays open as it was (nothing answers, closes or drops it), but does not
  /// wait: 等你 neither lists nor counts it; restored, it waits again if it still does (the backend closes one that no longer does).
  final bool archived;
  /// `user`: the files sent with the words (paths under /lead/uploads/); `did`: the ones it handed over to the conversation.
  final List<String> attachments;
  /// The files of the turn a line is about (what the user attached there, what its AI sent), relative to [projectId]'s project; [turnId] is that turn.
  final List<String> files;
  final String turnId;
  /// `ask` about what a turn waits on (an approval, a question, the machine helper's request): that request's id; '' otherwise.
  final String permissionId;
  /// When the line was written.
  final DateTime? at;
  /// `remember` (记住？): where its line would go (`memory` 记忆, `rules` 规矩, `playbook` a playbook an older version drafted, whole in
  /// [text]), the project it holds for ('' every project), the card or line of the user's it comes from, and `done` once settled
  /// (`saved` / `skipped`, '' while open).
  final String target, project, from, done;
  /// A 记住？ row: what it came from in a line (the card's subject or the user's words; '' when not known).
  final String fromText;
  /// `ask` of kind `tool`: the call it asks to make; `tool`: the call made. Null on every other line.
  final LeadToolCall? tool;
  bool get canUndo => undo.isNotEmpty && !undone;
  /// `remember`: still waits for 记住 / 不用.
  bool get remembering => type == 'remember' && done.isEmpty;
  /// `ask`: it waits for the user now (what 等你 N counts and lists).
  bool get waiting => open && !dismissed && !archived;
  bool get open => type == 'ask' && resolved == null;
}

/// A conversation 领航 follows that waits, runs or failed: `status` is waiting / running / failed, `note` says it in words.
class LeadWatch {
  LeadWatch({required this.id, required this.name, required this.projectId, required this.account, required this.status, required this.note, this.at, this.reminder = '', this.turn = '', this.stopping = false});
  factory LeadWatch.fromJson(Map<String, dynamic> json) => LeadWatch(
        id: _text(json['id']), name: _text(json['name']), projectId: _text(json['projectId']), account: _text(json['account']),
        status: _text(json['status']), note: _text(json['note']), at: DateTime.tryParse(_text(json['at'])), reminder: _text(json['reminder']),
        turn: _text(json['turn']), stopping: json['stopping'] == true);
  /// `reminder`: as on [Conversation], for 我知道了. `turn`: the turn going on there, for 停下 ('' when nothing runs).
  final String id, name, projectId, account, status, note, reminder, turn;
  /// 停下 was asked and the turn is not over yet.
  final bool stopping;
  final DateTime? at;
  /// The list marks it 等你: a card of its own still waits, or the user said 我去看 and it still waits there.
  bool get waiting => status == 'waiting';
}

({int files, int lines})? _mergeLimits(Object? value) {
  final map = _map(value);
  final files = map['files'], lines = map['lines'];
  return files is int && lines is int ? (files: files, lines: lines) : null;
}


class LeadChannel {
  LeadChannel.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), name = _text(data['name']), purpose = _text(data['purpose']),
        projects = _strings(data['projects']), preferred = _text(data['defaultProject']),
        pinned = data['pinned'] == true, automatic = data['automatic'] == true;
  final String id, name, purpose, preferred;
  final bool automatic, pinned;
  final List<String> projects;
}

class TaskNotice {
  TaskNotice.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), title = _text(data['title']), version = _text(data['version']),
        verdict = _text(data['verdict']), conversations = _strings(data['conversations']), at = DateTime.tryParse(_text(data['at']));
  final String id, title, version, verdict;
  /// When it came to be, on the backend's clock (null from a backend, or a check, from before it).
  final DateTime? at;
  final List<String> conversations;
  bool get valid => id.isNotEmpty && version.isNotEmpty && const {'ready', 'gap', 'blocked'}.contains(verdict);
}

/// Something 领航 said unasked, as the conversation feed lists it: the day's brief, what a patrol or an alarm of its own turned up.
class LeadNotice {
  LeadNotice.fromJson(Map<String, dynamic> data) : id = _text(data['id']), kind = _text(data['kind']), text = _text(data['text']), at = DateTime.tryParse(_text(data['at']));
  final String id, kind, text;
  /// When 领航 said it, on the backend's clock.
  final DateTime? at;
  bool get valid => id.isNotEmpty && text.isNotEmpty;
}

class TaskAssessment {
  TaskAssessment.fromJson(Map<String,dynamic> data)
      : verdict = _text(data['verdict']), summary = _text(data['summary']), evidence = _text(data['evidence']), next = _text(data['next']),
        unconfirmed = _text(data['unconfirmed']);
  /// [unconfirmed]: what the check found no evidence for, said plainly (未确认).
  final String verdict, summary, evidence, next, unconfirmed;
}

/// A step of a task as its kept conversation wrote it, with the state the backend read for it from what is the case
/// (todo 还没到, doing 在做, you 等你, fail 没过, check 待核对, done 做完; [label] says it). [who]: 领航, 你, or the conversation's name.
class TaskStep {
  TaskStep.fromJson(Map<String, dynamic> data)
      : text = _text(data['text']), who = _text(data['who']), state = _text(data['state']), label = _text(data['label']), note = _text(data['note']);
  final String text, who, state, label, note;
}

/// One file of a task's 成果: one 领航 wrote in its own directory ([source] 'lead', [path] read with GET lead/files), or one a
/// conversation sent ([source] 'conversation', read by its [turn]).
class TaskDeliverable {
  TaskDeliverable.fromJson(Map<String, dynamic> data)
      : name = _text(data['name']), path = _text(data['path']), source = _text(data['source']), by = _text(data['by']),
        turn = _text(data['turn']), project = _text(data['project']), at = DateTime.tryParse(_text(data['at']))?.toLocal(),
        archive = _text(data['archive']), branch = _text(data['branch']), version = _text(data['version']);
  final String name, path, source, by, turn, project;
  /// 统一交付: its copy in the task's archive (read with GET lead/archive, also after the worktree is gone), and the branch and
  /// version it was archived from; '' when not archived.
  final String archive, branch, version;
  final DateTime? at;
  bool get mine => source == 'lead';
}

/// One changed file of a branch: added / modified / deleted, and its lines.
({String path, String status, int added, int removed}) _changed(Map<String, dynamic> f) =>
    (path: _text(f['path']), status: _text(f['status']), added: f['added'] is int ? f['added'] as int : 0, removed: f['removed'] is int ? f['removed'] as int : 0);

/// What lands in git (入库差异): the files and their lines, counted apart from what does not (screenshots, logs, scripts).
class Landing {
  Landing.fromJson(Map<String, dynamic> data)
      : files = _maps(data['files']).map(_changed).toList(), added = data['added'] is int ? data['added'] as int : 0,
        removed = data['removed'] is int ? data['removed'] as int : 0, count = data['count'] is int ? data['count'] as int : _maps(data['files']).length;
  final List<({String path, String status, int added, int removed})> files;
  final int added, removed, count;
}

/// 统一交付: where a 领航-dispatched branch goes and how far it got (`workers[].delivery` on the task page).
class WorkerDelivery {
  WorkerDelivery.fromJson(Map<String, dynamic> data)
      : head = _text(data['head']), branch = _text(data['branch']), start = _text(data['start']), base = _text(data['base']), checkout = _text(data['checkout']),
        target = _text(data['target']), from = _text(data['from']), fromLabel = _text(data['fromLabel']),
        stage = _text(data['stage']), stageLabel = _text(data['stageLabel']), note = _text(data['note']),
        landing = data['landing'] is Map ? Landing.fromJson(_map(data['landing'])) : null,
        loose = _strings(data['loose']), pending = _strings(data['pending']),
        reviews = _maps(data['reviews']).map(BranchReview.fromJson).toList(),
        merged = data['merged'] is Map ? (target: _text(_map(data['merged'])['target']), head: _text(_map(data['merged'])['head']), commit: _text(_map(data['merged'])['commit'])) : null;
  final String head, branch, start, base, checkout, target, from, fromLabel, note;
  /// working 在做 / reviewing 复审中 / review-failed 复审要改 / decide 等你定合并 / merging 合并中 / merged 已合并, and closed 已收尾
  /// (results only, or closed without a merge); the rest of where it stands (stopped, not merged, uncommitted changes) is in [note].
  final String stage, stageLabel;
  /// 复审: its reviews, oldest first, each a step of the task done by a conversation of its own.
  final List<BranchReview> reviews;
  final Landing? landing;
  /// Changed in the worktree but not landing (not committed: screenshots, scripts), and tracked files changed but not committed.
  final List<String> loose, pending;
  final ({String target, String head, String commit})? merged;
}

/// 复审 of a 领航-dispatched branch: the reviewer's conversation (to open), its account, its verdict on the version it looked at.
class BranchReview {
  BranchReview.fromJson(Map<String, dynamic> data)
      : conversation = _text(data['conversation']), account = _text(data['account']), state = _text(data['state']), label = _text(data['label']),
        version = _text(data['version']), tests = _text(data['tests']), reasons = _text(data['reasons']), by = _text(data['by']);
  /// running / pass / changes / unclear / failed / void.
  final String state;
  final String conversation, account, label, version, tests, reasons, by;
}

/// 统一交付, on a job's merge card: the one decision (target, candidate, range) and what it would land.
class DeliveryCard {
  DeliveryCard.fromJson(Map<String, dynamic> data)
      : target = _text(_map(data['binding'])['target']), head = _text(_map(data['binding'])['head']),
        branch = _text(data['branch']), start = _text(data['start']), base = _text(data['base']), review = _text(data['review']),
        only = data['only'] == true, landing = Landing.fromJson(_map(data['landing'])), loose = _strings(data['loose']);
  final String target, head, branch, start, base, review;
  /// Nothing lands in git: the results are archived and the branch closed.
  final bool only;
  final Landing landing;
  final List<String> loose;
}

class TaskWorker {
  TaskWorker.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), name = _text(data['name']), project = _text(data['project']),
        state = _text(data['state']), question = _text(data['question']), result = _text(data['result']),
        previous = data['previous'] == true, running = data['running'] == true || data['state'] == 'run',
        branch = _text(_map(_map(data['part'])['environment'])['branch']),
        control = _text(data['control']), delegated = data['delegated'] == true, dispatched = data['part'] is Map, linkedOnly = data['delegated'] == false,
        canHandoff = data['canHandoff'] == true, failure = _text(data['failure']), account = _text(data['account']),
        steps = _strings(_map(data['part'])['steps']), check = _text(_map(data['part'])['check']),
        files = _strings(data['files']),
        target = _text(_map(_map(data['part'])['environment'])['target']),
        delivery = data['delivery'] is Map ? WorkerDelivery.fromJson(_map(data['delivery'])) : null;
  final String id, name, project, state, question, result, check, failure, account, control;
  /// 统一交付: the target its branch goes to ('' when it has none), and where its delivery stands.
  final String target;
  final WorkerDelivery? delivery;
  final List<String> steps;
  String get label => previous ? '已交接' : failure.isNotEmpty ? '失败' : running ? '执行中'
      : state == 'review' || delivery?.stage == 'closed' || delivery?.stage == 'merged' ? '已交回' : state == 'missing' ? '对话不可用' : '待处理';
  final bool delegated, dispatched, previous, canHandoff, running, linkedOnly;
  final String branch;
  final List<String> files;
}

class LeadTask {
  LeadTask.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), title = _text(data['title']), channel = _text(data['channel']), goal = _text(data['goal']),
        updated = DateTime.tryParse(_text(data['updated']))?.toLocal(),
        primary = data['primary'] as String?,
        learning = _map(data['learning']), sources = _maps(data['sources']),
        dependencies = data.containsKey('dependencies') ? _maps(data['dependencies']) : null,
        criteria = _maps(data['criteria']), issues = _maps(data['issues']), inbox = _maps(data['inbox']),
        risk = _strings(data['risk']), suggestions = _strings(data['suggestions']),
        finishedToday = data['finishedToday']==true, ciWait = _map(data['ciWait']), waitOnly = data['waitOnly'] == true, watch = _map(data['watch']), resultOnly = data['resultOnly'] == true,
        activity = _text(data['activity']), deliveryStatus = _text(data['deliveryStatus']), needsDecision = data['needsDecision'] == true,
        outcome = _text(data['outcome']), decisions = _maps(data['decisions']).map((d) => _text(d['text'])).toList(),
        status = _text(data['status']), phase = _text(data['phase']), stands = _text(data['label']), guide = _text(data['guide']),
        project = _text(data['project']), summary = _text(data['summary']), next = _text(data['next']), line = _text(data['line']),
        workers = _maps(data['workers']).map(TaskWorker.fromJson).toList(),
        steps = _maps(data['steps']).map(TaskStep.fromJson).toList(),
        deliverables = _maps(data['deliverables']).map(TaskDeliverable.fromJson).toList(),
        history = _maps(data['history']).map((e) => (at: _text(e['at']), text: _text(e['text']), evidence: _text(e['evidence']), kind: _text(e['kind']))).toList(),
        paused = data['paused'] == true, failed = data['failed'] == true, stopped = data['stopped'] == true, ready = data['ready'] == true,
        recoverVersion = _text(data['recoverVersion']),
        canVerify = data['canVerify'] == true, canFinish = data['canFinish'] == true,
        running = data['running'] is int ? data['running'] as int : 0,
        conversations = _strings(data['conversations']),
        assessment = data['assessment'] is Map ? TaskAssessment.fromJson(_map(data['assessment'])) : null,
        budget = data['budget'] is int ? data['budget'] as int : 0, rounds = data['rounds'] is int ? data['rounds'] as int : 0,
        spent = data['spent'] == true, cost = _text(data['cost']),
        usage = _leadUsage(data['usage']),
        pinned = data['pinned'] == true, arranging = data['arranging'] == true;
  /// [status]: the list's group (wait 等你, held 停着, run 正在做, suggested, later, done); [phase]: where an active task stands
  /// (ask, accept 待验收, work, check 领航在核对, held), [stands] in words, and [guide] whose move it is, in a sentence.
  /// [summary], [next] and [steps] are what the task's conversation wrote; [line] is the task in one line for the list.
  final String? primary;
  final List<Map<String,dynamic>>? dependencies;
  final List<Map<String,dynamic>> criteria, issues, inbox, sources;
  final List<String> risk, suggestions;
  final bool waitOnly;
  final Map<String,dynamic> watch, learning, ciWait;
  final bool resultOnly, finishedToday;
  final String activity, deliveryStatus, outcome, recoverVersion;
  final bool needsDecision;
  final List<String> decisions;
  final String id, title, channel, goal, status, phase, stands, guide, project, summary, next, line;
  final DateTime? updated;
  final List<TaskWorker> workers;
  final List<TaskStep> steps;
  /// The task's 成果: 领航's own files and those its conversations sent, in one list.
  final List<TaskDeliverable> deliverables;
  /// 决定与更新, newest first; [kind]: you (the user said or did it), lead (领航), check (a check's result).
  final List<({String at, String text, String evidence, String kind})> history;
  /// [canVerify]: 再核对一次 can be asked for; [canFinish]: 直接算完成 would go through.
  /// [failed]: exactly when [stands] says 执行失败 (not once paused or done, though the failed round stays on its worker).
  final bool pinned, arranging, paused, failed, stopped, ready, canVerify, canFinish;
  final int running;
  final List<String> conversations;
  final TaskAssessment? assessment;
  /// Its budget: how many rounds 领航 may advance it by itself ([budget], 0 from a backend too old to have one) and has
  /// ([rounds]); [spent]: none left, it waits for the user to say whether it goes on. [cost]: what its runs of 领航's model
  /// came to so far, as the backend words it ('' when not known).
  final int budget, rounds;
  final bool spent;
  final String cost;
  /// Cumulative token usage for this task's runs of 领航's model, preserving unknown/partial status (null from older backends or when no runs happened).
  final LeadUsageSummary? usage;
  bool get awaitingAcceptance => phase == 'accept';
  String get label => stands.isNotEmpty ? stands : const {
    'wait':'等你','held':'停着','run':'正在做','suggested':'领航建议','later':'稍后','done':'已完成',
  }[status] ?? '';
  bool get active => status == 'run' || status == 'wait' || status == 'held';
  String get group => status == 'done' ? '历史' : status == 'later' ? '稍后' : '当前';
}

class LeadBoard {
  LeadBoard.fromJson(Map<String, dynamic> data)
      : lessons = data['lessons'] is List ? _maps(data['lessons']) : null,
        tasks = _maps(data['tasks']).map(LeadTask.fromJson).toList(),
        accounts = _map(data['accounts']).map((key, value) => MapEntry(key, _strings(value))),
        projectShortcuts = data['projectShortcuts'] is List ? _strings(data['projectShortcuts']) : null,
        channels = _maps(data['channels']).map(LeadChannel.fromJson).toList();
  final List<String>? projectShortcuts;
  List<LeadChannel> get visibleProjects {
    final byId = {for (final c in channels) if (c.automatic) c.id: c};
    // Older servers send only the complete list.
    return projectShortcuts?.map((id) => byId[id]).nonNulls.toList() ?? byId.values.toList();
  }
  final Map<String,List<String>> accounts;
  final List<Map<String,dynamic>>? lessons;
  final List<LeadTask> tasks;
  final List<LeadChannel> channels;
  LeadChannel? channel(String id) => channels.where((c) => c.id == id).firstOrNull;
  List<String> get projects => channels.where((c) => c.automatic).map((c) => c.name).toList();
  List<LeadItem> filter(List<LeadItem> items, String scope) {
    if (scope.isEmpty) return items;
    final linked = channel(scope)?.projects ?? const <String>[];
    final owners = {for (final t in tasks) t.id:t.channel};
    final workers = {for (final t in tasks) for (final id in t.conversations) id:t.channel};
    return items.where((i) {
      final owner = i.channel.isNotEmpty ? i.channel : owners[i.taskId] ?? workers[i.conversationId];
      return owner != null ? owner == scope : linked.contains(i.projectId);
    }).toList();
  }
}

/// Returned when confirming completion of a non-branch task while its project directory has uncommitted git changes.
class TaskCommitPrompt {
  TaskCommitPrompt({
    required this.project,
    required this.branch,
    required this.hasHead,
    required this.tracked,
    required this.untracked,
    required this.total,
    required this.conversation,
    required this.conversationName,
    required this.candidates,
    this.moreProjects = const [],
  });

  factory TaskCommitPrompt.fromJson(Map<String, dynamic> data) => TaskCommitPrompt(
    project: _text(data['project']),
    branch: _text(data['branch']),
    hasHead: data['hasHead'] == true,
    tracked: _strings(data['tracked']),
    untracked: _strings(data['untracked']),
    total: data['total'] is int ? data['total'] as int : 0,
    conversation: _text(data['conversation']),
    conversationName: _text(data['conversationName']),
    candidates: _maps(data['candidates'])
        .map((item) => (id: _text(item['id']), name: _text(item['name']), project: _text(item['project'])))
        .where((item) => item.id.isNotEmpty)
        .toList(),
    moreProjects: _strings(data['moreProjects']),
  );

  final String project;
  final String branch;
  final bool hasHead;
  final List<String> tracked;
  final List<String> untracked;
  final int total;
  final String conversation;
  final String conversationName;
  final List<({String id, String name, String project})> candidates;
  final List<String> moreProjects;
}

Map<String, dynamic>? _richUi(Object? raw) => raw is Map && _map(raw)['blocks'] is List ? _map(raw) : null;

int? _nullableInt(Object? raw) => raw is num ? raw.toInt() : null;

typedef LeadUsageSummary = ({
  String status,
  int? total,
  int? input,
  int? output,
  int? cacheRead,
  int? cacheWrite,
  int runs,
  int requests,
  int missingRuns,
  int partialRuns,
  String text,
  String detail,
});

typedef LeadSpend = ({
  double cap,
  String said,
  String note,
  String tokenSaid,
  String tokenDetail,
  String usageStatus,
  int? tokens,
  int? input,
  int? output,
  int? cacheRead,
  int? cacheWrite,
  int runs,
  int usageMissing,
  int usagePartial,
});

LeadUsageSummary? _leadUsage(Object? raw) {
  if (raw is! Map) return null;
  final map = _map(raw);
  final status = _text(map['status']);
  if (status.isEmpty) return null;
  return (
    status: status,
    total: _nullableInt(map['total']),
    input: _nullableInt(map['input']),
    output: _nullableInt(map['output']),
    cacheRead: _nullableInt(map['cacheRead']),
    cacheWrite: _nullableInt(map['cacheWrite']),
    runs: _nullableInt(map['runs']) ?? 0,
    requests: _nullableInt(map['requests']) ?? 0,
    missingRuns: _nullableInt(map['missingRuns']) ?? 0,
    partialRuns: _nullableInt(map['partialRuns']) ?? 0,
    text: _text(map['text']),
    detail: _text(map['detail']),
  );
}

typedef LeadRequest = ({LeadItem? owner, String id, String phase, String run, String liveRun, String channel, String draft, Map<String, dynamic>? draftUi, String step});

/// 领航's state as GET lead and GET lead/changes return it.
class LeadView {
  LeadView({
    this.board, this.manual = const [], this.activeChannel = '', required this.configured, required this.enabled, this.model = '', this.problem = '', this.names = const [], this.chosen = '', this.thinking = '', this.busyEnter = '', this.thinkingLevels = const [], this.spend, this.patrol, this.briefAt, this.knowledge = '', this.waiting = 0, this.items = const [], this.earlier = 0,
    this.requests, this.chatRevision = 0, this.chatEpoch = '', this.olderAsks,
    this.watching = const [], this.rest = 0, this.working, this.draft = '', this.draftUi, this.step = '', this.progressVersion = 0, this.chatTurn, this.hasChatTurns = false, this.run, this.liveRun, this.going = const [], this.waitingList = const [],
    this.limits = const [], this.remembering = const [],
    this.tools = const [], this.toolTiers = const {},
  });
  factory LeadView.fromJson(Map<String, dynamic> json) => LeadView(
        manual: _strings(json['manual']), board: json['board'] is Map ? LeadBoard.fromJson(_map(json['board'])) : null, activeChannel: _text(json['activeChannel']),
        configured: json['configured'] == true, enabled: json['enabled'] == true, model: _text(json['model']), problem: _text(json['problem']),
        names: (json['names'] is List ? json['names'] as List : const []).whereType<String>().toList(), chosen: _text(json['chosen']),
        // (A backend from before 思考量 says neither: it runs without thinking, and has nothing to set.)
        thinking: json['thinking'] is String ? json['thinking'] as String : '',
        busyEnter: json['busyEnter'] is String ? json['busyEnter'] as String : '',
        thinkingLevels: _maps(json['thinkingLevels']).map((item) => (id: _text(item['id']), label: _text(item['label']))).where((item) => item.id.isNotEmpty).toList(),
        spend: switch (json['spend']) {
          final Map<dynamic, dynamic> spend => (
            cap: spend['cap'] is num ? (spend['cap'] as num).toDouble() : 0.0,
            said: _text(spend['said']),
            note: _text(spend['note']),
            tokenSaid: _text(spend['tokenSaid']),
            tokenDetail: _text(spend['tokenDetail']),
            usageStatus: _text(spend['usageStatus']),
            tokens: _nullableInt(spend['tokens']),
            input: _nullableInt(spend['input']),
            output: _nullableInt(spend['output']),
            cacheRead: _nullableInt(spend['cacheRead']),
            cacheWrite: _nullableInt(spend['cacheWrite']),
            runs: _nullableInt(spend['runs']) ?? 0,
            usageMissing: _nullableInt(spend['usageMissing']) ?? 0,
            usagePartial: _nullableInt(spend['usagePartial']) ?? 0,
          ),
          _ => null,
        },
        patrol: json['patrol'] is bool ? json['patrol'] as bool : null, briefAt: json['briefAt'] is String ? json['briefAt'] as String : null,
        knowledge: _text(json['knowledge']),
        waiting: json['waiting'] is int ? json['waiting'] as int : 0, items: _maps(json['items']).map(LeadItem.fromJson).toList(),
        earlier: json['earlier'] is int ? json['earlier'] as int : 0,
        watching: _maps(json['watching']).map(LeadWatch.fromJson).toList(), rest: json['rest'] is int ? json['rest'] as int : 0,
        working: json['working'] is String ? json['working'] as String : null, draft: json['draftInProgress'] == true ? '' : _text(json['draft']), draftUi: _richUi(json['draftUi']), step: _text(json['step']),
        chatEpoch: _text(json['chatEpoch']), chatRevision: json['chatRevision'] as int? ?? 0,
        olderAsks: json.containsKey('olderAsks') ? _maps(json['olderAsks']).map(LeadItem.fromJson).toList() : null,
        requests: json.containsKey('chatTurns') ? [for (final t in _maps(json['chatTurns'])) (
          owner: t['owner'] is Map ? LeadItem.fromJson(_map(t['owner'])) : null,
          id:_text(t['id']), phase:_text(t['phase']), run:_text(t['run']), liveRun:_text(t['liveRun']),
          channel:_text(t['channel']), draft:t['draftInProgress']==true ? '' : _text(t['draft']), draftUi:_richUi(t['draftUi']), step:_text(t['step']),
        )] : null,
        hasChatTurns: json.containsKey('chatTurn'),
        chatTurn: switch (json['chatTurn']) {
          {'id': String id, 'phase': String phase, 'revision': int revision} => (id:id, phase:phase, revision:revision),
          _ => null,
        },
        progressVersion: json['progressVersion'] is int ? json['progressVersion'] as int : 0,
        run: json['run'] is String && (json['run'] as String).isNotEmpty ? json['run'] as String : null,
        liveRun: json['liveRun'] is String && (json['liveRun'] as String).isNotEmpty ? json['liveRun'] as String : null,
        going: _maps(json['going']).map(LeadGoing.fromJson).where((item) => item.run.isNotEmpty).toList(),
        waitingList: _maps(json['waitingList']).map((item) => (id: _text(item['id']), name: _text(item['name']), projectId: _text(item['projectId']), says: _text(item['says']), reminder: _text(item['reminder']))).toList(),
        remembering: _maps(json['remembering']).map(LeadItem.fromJson).where((item) => item.remembering).toList(),
        limits: [for (final item in _maps(json['limits'])) if (_mergeLimits(item) case final limits?) (projectId: _text(item['projectId']), files: limits.files, lines: limits.lines)],
        tools: _maps(json['tools']).map(LeadToolServer.fromJson).where((item) => item.id.isNotEmpty).toList(),
        toolTiers: {for (final entry in _map(json['toolTiers']).entries) if (entry.value is String) entry.key: entry.value as String});
  /// `configured`: 领航's model can be called; `problem` says why not.
  final LeadBoard? board;
  final List<String> manual;
  final String activeChannel;
  final bool configured, enabled;
  final String model, problem;
  /// The models 领航 may be given (managed on the computer), and the one picked ('' = the first).
  final List<String> names;
  final String chosen;
  /// 思考量: how much its model thinks before it answers, and the levels it may be set to with the names the backend gives them
  /// (the desktop draws the same list); '' and none from a backend too old to have it.
  final String thinking;
  /// What sending does while 领航 answers: 'steer' (插话 into that run), 'queue' (排队 after it); '' from a backend before either.
  final String busyEnter;
  final List<({String id, String label})> thinkingLevels;
  /// What its model cost today, in the backend's words ([said]; [note]: what to know about the cap just now, '' when nothing),
  /// plus today's token total/breakdown ([tokenSaid], [tokenDetail], [usageStatus]) and the daily cap in USD (0: none;
  /// [BackendClient.leadSpendCap] sets it). null from a backend too old to count it.
  final LeadSpend? spend;
  /// What it does unasked: 巡查 (it looks over the tasks every few minutes) on or off, and 简报时间 (`HH:MM` on the workspace's clock,
  /// '' = no daily brief). Both null from a backend too old to have them: nothing to set.
  final bool? patrol;
  final String? briefAt;
  /// Changes whenever 规矩、记忆 or a playbook does ([BackendClient.leadKnowledge] reads them): what the 规矩 sheet fetches them again by.
  final String knowledge;
  /// 记住？ rows not settled yet, all of them (the thread shows only its latest lines); [BackendClient.leadRemember] settles one.
  final List<LeadItem> remembering;
  /// The merge rule: the projects where the user lets 领航 merge by itself (ticked 以后直接合 on a merge card), each within its
  /// limits ([BackendClient.leadResetLimits] takes one back: every merge there is the user's again).
  final List<({String projectId, int files, int lines})> limits;
  /// Outside tool servers ([BackendClient.leadToolRevoke] changes a tier, switches one off or removes it), and the tiers by key in the
  /// backend's words (`off` / `read` / `ask`).
  final List<LeadToolServer> tools;
  final Map<String, String> toolTiers;
  /// Cards the user has not answered yet.
  final int waiting;
  final List<LeadItem> items;
  /// The followed conversations that wait, run or failed; `rest` counts the followed ones at rest.
  final List<LeadWatch> watching;
  final int rest;
  /// How many older lines of the thread [items] leaves out: GET lead/earlier brings them (`BackendClient.leadEarlier`).
  final int earlier;
  /// What it is on right now (你的话 while it answers the user, else a conversation it handles an event of; null when nothing
  /// goes on), and of the run on the user's words: its answer as it is being written, and its current step.
  final String? working;
  final String draft, step;
  final Map<String, dynamic>? draftUi;
  /// The run on the user's words, for 停止 to name (null when they are not being answered).
  final String? run;
  /// The runs going on for events, each with what it is doing and its own 停止.
  final List<LeadGoing> going;
  /// The id the lines written by the run going on carry ([LeadItem.run]): the conversations it opened go under [draft]. Null when idle.
  final String? liveRun;
  final int progressVersion;
  final bool hasChatTurns;
  final int chatRevision;
  final String chatEpoch;
  final List<LeadRequest>? requests;
  final List<LeadItem>? olderAsks;
  List<LeadItem> get withOlderAsks => [...?olderAsks,...items];

  List<LeadRequest> activeIn(String scope) {
    final turns = requests ?? <LeadRequest>[
      if (working != null && (run != null || going.isEmpty)) (
        id:chatTurn?.id ?? (run?.startsWith('u:') == true ? run!.substring(2) : ''),
        owner: null, phase:chatTurn?.phase ?? '', run:run ?? '', liveRun:liveRun ?? '', channel:activeChannel, draft:draft, draftUi:draftUi, step:step,
      )
    ];
    return turns.where((t)=>scope.isEmpty || t.channel==scope).toList();
  }

  List<LeadItem> cardsIn(String scope) => board?.filter(withOlderAsks,scope) ?? withOlderAsks;
  List<LeadTask> readyIn(String scope) => awaitingAcceptance.where((t)=>scope.isEmpty || t.channel==scope).toList();
  bool includesConversation(String scope, String id, String project) {
    if (scope.isEmpty || board==null) return true;
    final owner = board!.tasks.where((t)=>t.conversations.contains(id)).firstOrNull;
    if (owner!=null) return owner.channel==scope;
    final card = withOlderAsks.where((i)=>i.open && i.conversationId==id).lastOrNull;
    if (card!=null) return board!.filter([card],scope).isNotEmpty;
    return board!.channel(scope)?.projects.contains(project) ?? false;
  }

  int countIn(String scope) {
    if (scope.isEmpty || board==null) return inboxCount;
    final waiting = {
      for (final i in cardsIn(scope)) if (i.waiting) i.conversationId.isEmpty ? 'ask:${i.id}' : i.conversationId,
      for (final w in watching) if (w.waiting && includesConversation(scope,w.id,w.projectId)) w.id,
      for (final w in waitingList) if (includesConversation(scope,w.id,w.projectId)) w.id,
    };
    return waiting.length + readyIn(scope).length;
  }
  final ({String id, String phase, int revision})? chatTurn;

  /// The conversations that wait for the user, each once: what 等你 N counts (the rows the list marks 等你, and the
  /// conversation of each card that waits, which the backend marks so too). [waiting] stays the count of cards.
  Set<String> get waitingConversations => {
        for (final item in withOlderAsks)
          if (item.waiting) item.conversationId.isEmpty ? 'ask:${item.id}' : item.conversationId,
        for (final row in watching)
          if (row.waiting) row.id,
        for (final row in waitingList) row.id,
      };
  List<LeadTask> get awaitingAcceptance => [
    for (final task in board?.tasks ?? const <LeadTask>[])
      if (task.active && task.phase == 'accept' && !task.stopped) task,
  ];

  int get inboxCount => waitingConversations.length + awaitingAcceptance.length;

  /// Every conversation whose next move is the user's, as the backend counts them for the sidebar too (with what each
  /// waits for); empty from a backend that does not say, where the cards and the rows above are all there is.
  /// `reminder`: it may be waved off with 我知道了 (named for [BackendClient.leadDismiss]); '' when it has to be dealt with.
  final List<({String id, String name, String projectId, String says, String reminder})> waitingList;
}

List<T> parseList<T>(Object? value, T Function(Map<String, dynamic>) parse) => _maps(value).map(parse).toList();
Map<String, dynamic> asMap(Object? value) => _map(value);

/// `candidate` is a later version than `current`, part by part as numbers (0.5.10 is later than 0.5.9); a version
/// that cannot be read is never later. The backend's rule (node-app/src/updates.ts `newer`), on the same cases.
bool newerVersion(String candidate, String current) {
  List<int>? numbers(String version) {
    final match = RegExp(r'^(?:app-)?v?(\d{1,9}(?:\.\d{1,9})*)(?:[+-].*)?$').firstMatch(version.trim());
    return match?.group(1)!.split('.').map(int.parse).toList();
  }
  final left = numbers(candidate), right = numbers(current);
  if (left == null || right == null) return false;
  for (var index = 0; index < left.length || index < right.length; index++) {
    final difference = (index < left.length ? left[index] : 0) - (index < right.length ? right[index] : 0);
    if (difference != 0) return difference > 0;
  }
  return false;
}

/// 检查新版本, as the backend answers (`GET updates`): its own version, the latest released one, and that release's
/// page and files. `enabled` false: the check is switched off on the computer, and nothing is said here either.
class Updates {
  Updates({required this.current, required this.latest, required this.available, required this.page, required this.assets, required this.enabled});
  factory Updates.fromJson(Map<String, dynamic> json) => Updates(
        current: _text(json['current']), latest: _text(json['latest']), available: json['available'] == true, page: _text(json['page']),
        assets: {for (final asset in _maps(json['assets'])) _text(asset['name']): _text(asset['url'])}, enabled: json['enabled'] == true);
  final String current, latest, page;
  final bool available, enabled;
  /// File name → where it downloads from.
  final Map<String, String> assets;
}

/// What the conversation list says about versions: `text`, and where its button goes (none on an iPhone, which
/// updates in TestFlight, or when the computer is the one to update). `key` tells one notice from the next, so that
/// closing one does not hide a later one.
class UpdateNotice {
  UpdateNotice(this.key, this.text, {this.action = '', this.url = ''});
  final String key, text, action, url;
}

/// The notice for this phone (`app`, its own version) and what the computer's backend knows; null when there is
/// nothing to say. A phone and a computer on different versions come first (things may be missing on one of them),
/// then a newer release than both.
UpdateNotice? updateNotice(String app, Updates? updates, {required bool ios}) {
  if (updates == null || !updates.enabled) return null;
  // The phone's own installer of the latest release; the release's page when it has none.
  String download() => updates.assets.entries.where((asset) => asset.key.endsWith('.apk')).map((asset) => asset.value).firstOrNull ?? updates.page;
  UpdateNotice phone(String key, String text) => ios
      ? UpdateNotice(key, '$text 请在 TestFlight 里更新。')
      : UpdateNotice(key, text, action: download().isEmpty ? '' : '下载', url: download());
  if (newerVersion(updates.current, app)) {
    // The file on offer is the latest release's: named only when that is the computer's version, or later.
    return phone('phone:${updates.current}', '手机 App 是 $app，电脑上是 ${updates.current}：手机该更新了。');
  }
  if (newerVersion(app, updates.current)) return UpdateNotice('computer:$app', '电脑上的 CoderFleet 是 ${updates.current}，比手机 App（$app）旧：请在电脑上更新。');
  if (updates.available) return phone('new:${updates.latest}', '有新版本 ${updates.latest}，电脑和手机都可以更新。');
  return null;
}



/// When a 定时 runs, as the backend reads it (schedules.ts parseRule): 每天 [time], 每周 [days] (0 = 周日 … 6 = 周六) [time], 每隔 [hours] 小时.
class ScheduleRule {
  const ScheduleRule({required this.kind, this.time = '09:00', this.days = const [1], this.hours = 6, this.at = '', this.fields = const {}});
  factory ScheduleRule.fromJson(Map<String, dynamic> json) => ScheduleRule(kind: _text(json['kind']).isEmpty ? 'daily' : _text(json['kind']),
      time: _text(json['time']).isEmpty ? '09:00' : _text(json['time']), days: json['days'] is List ? (json['days'] as List).whereType<int>().toList() : const [1],
      hours: json['hours'] is int ? json['hours'] as int : 6, at: _text(json['at']));
  final String kind, time;
  final List<int> days;
  final int hours;
  /// 一次: the moment it falls (ISO from the backend, or `2026-12-11T09:00` read on the workspace's clock).
  final String at;
  /// 一次 written as the backend takes it instead of [at]: `inMinutes` or `inHours` from now.
  final Map<String, dynamic> fields;
  Map<String, dynamic> toJson() => switch (kind) {
        'once' => {'kind': kind, if (fields.isNotEmpty) ...fields else 'at': at},
        'weekly' => {'kind': kind, 'days': [...days]..sort(), 'time': time},
        'every' => {'kind': kind, 'hours': hours},
        _ => {'kind': 'daily', 'time': time},
      };
  @override
  bool operator ==(Object other) => other is ScheduleRule && jsonEncode(toJson()) == jsonEncode(other.toJson());
  @override
  int get hashCode => jsonEncode(toJson()).hashCode;
}

/// What became of a run, in the backend's words (both Apps show them as they come): [tone] bad | warn, [dot] busy | waiting | running | failed.
class ScheduleRun {
  ScheduleRun({required this.at, required this.result, required this.text, this.tone = '', this.dot = '', this.link = false, this.conversationId = '', this.name = '', this.manual = false, this.check});
  factory ScheduleRun.fromJson(Map<String, dynamic> json) {
    final outcome = _map(json['outcome']);
    return ScheduleRun(at: DateTime.tryParse(_text(json['at'])) ?? DateTime.fromMillisecondsSinceEpoch(0), result: _text(json['result']),
        text: _text(outcome['text']).isEmpty ? _text(json['result']) : _text(outcome['text']), tone: _text(outcome['tone']), dot: _text(outcome['dot']),
        link: outcome['link'] == true, conversationId: _text(json['conversationId']), name: _text(json['name']), manual: json['manual'] == true,
        check: json['check'] is Map ? ScheduleCheck.fromJson(_map(json['check'])) : null);
  }
  final DateTime at;
  final String result, text, tone, dot, conversationId, name;
  final bool link, manual;
  /// What its 先检查 ran and printed, when it has one.
  final ScheduleCheck? check;
}

/// A run's 先检查: the command it ran, its exit code (null when it was stopped), how long it took, and the end of what it printed.
class ScheduleCheck {
  ScheduleCheck({required this.command, this.exitCode, this.ms = 0, this.timedOut = false, this.output = ''});
  factory ScheduleCheck.fromJson(Map<String, dynamic> json) => ScheduleCheck(command: _text(json['command']), exitCode: json['exitCode'] is int ? json['exitCode'] as int : null,
      ms: json['ms'] is num ? (json['ms'] as num).toInt() : 0, timedOut: json['timedOut'] == true, output: _text(json['output']));
  final String command, output;
  final int? exitCode;
  final int ms;
  final bool timedOut;
}

/// A 定时: what it does on which project and account, when, how its work is taken in, and the lines the user confirmed ([summary]).
class Schedule {
  Schedule({required this.id, required this.projectId, required this.account, required this.prompt, required this.rule, required this.label,
      required this.job, required this.enabled, required this.nextAt, required this.busy, this.title = '', this.name = '', this.check = '', this.conversationId = '', this.conversationName = '', this.conversationGone = false, this.atLocal = '', this.last, this.summary = const [], this.recent = const [], this.runs = const []});
  factory Schedule.fromJson(Map<String, dynamic> json) => Schedule(
        id: _text(json['id']), title: _text(json['title']), name: _text(json['name']), projectId: _text(json['projectId']), account: _text(json['account']),
        prompt: _text(json['prompt']), check: _text(json['check']), conversationId: _text(json['conversationId']), conversationName: _text(json['conversationName']),
        conversationGone: json['conversationGone'] == true, atLocal: _text(json['atLocal']),
        rule: ScheduleRule.fromJson(_map(json['rule'])), label: _text(json['label']), job: json['job'] == true,
        enabled: json['enabled'] == true, nextAt: DateTime.tryParse(_text(json['nextAt'])), busy: json['busy'] == true,
        last: json['last'] is Map ? ScheduleRun.fromJson(_map(json['last'])) : null, summary: _strings(json['summary']),
        recent: _maps(json['recent']).map(ScheduleRun.fromJson).toList(), runs: _maps(json['runs']).map(ScheduleRun.fromJson).toList());
  final String id, projectId, account, prompt, label;
  /// What the user calls it ('' when none); only how it is shown, never sent to the AI.
  final String title;
  /// How the backend shows it: its title, else a short stand-in from the prompt; '' from a backend older than titles.
  final String name;
  /// What stands in the title's place: [name], or the prompt where the backend gives none (as before titles).
  String get heading => name.isNotEmpty ? name : prompt;
  /// The prompt says more than [heading]: shown under it as body text.
  bool get promptApart => name.isNotEmpty && prompt.trim() != name;
  /// 先检查: the command run before each run ('' when none).
  final String check;
  /// 接着某个对话: the conversation each run is sent into ('' for a new conversation each time); fixed once saved.
  /// [conversationName] is its name, [conversationGone] once it was deleted.
  final String conversationId, conversationName;
  final bool conversationGone;
  /// 一次: its moment as the workspace's clock reads it (`2026-12-11T09:00`), which the editor shows and sends back.
  final String atLocal;
  bool get here => conversationId.isNotEmpty;
  /// A 一次 that has fired (it switches itself off then).
  bool get fired => rule.kind == 'once' && !enabled && (recent.isNotEmpty || runs.isNotEmpty || last != null);
  final ScheduleRule rule;
  final bool job, enabled, busy;
  final DateTime? nextAt;
  final ScheduleRun? last;
  final List<String> summary;
  /// The latest runs, oldest first, as the list marks them (time, result, outcome only).
  final List<ScheduleRun> recent;
  /// Newest first; only from GET `schedules/<id>`.
  final List<ScheduleRun> runs;
}

/// What a 定时 being written or changed would be, before 确认并保存: the lines the user confirms, which parts of what it does or may do change,
/// and whether the save needs the confirmation (a new one, or such a part changed).
class SchedulePreview {
  SchedulePreview({this.label = '', this.name = '', this.nextAt, this.summary = const [], this.changes = const [], this.confirm = true, this.checkHint = ''});
  factory SchedulePreview.fromJson(Map<String, dynamic> json) => SchedulePreview(label: _text(json['label']), name: _text(json['name']), nextAt: DateTime.tryParse(_text(json['nextAt'])),
      summary: _strings(json['summary']), changes: _strings(json['changes']), confirm: json['confirm'] != false, checkHint: _text(json['checkHint']));
  final String label;
  /// How it would be shown (its title, or the stand-in when the title is left empty); '' while there is no prompt yet.
  final String name;
  /// How a check's exit code is read, in the backend's words (the desktop shows the same).
  final String checkHint;
  final DateTime? nextAt;
  final List<String> summary, changes;
  final bool confirm;
}

/// A 定时 whose latest run by the clock did not start, as the conversation feed lists it: notified once.
class ScheduleFailure {
  ScheduleFailure({required this.id, required this.at, required this.projectId, required this.label, required this.prompt, required this.note, this.name = '', this.failedAt});
  factory ScheduleFailure.fromJson(Map<String, dynamic> json) => ScheduleFailure(id: _text(json['id']), at: _text(json['at']), projectId: _text(json['projectId']),
      label: _text(json['label']), name: _text(json['name']), prompt: _text(json['prompt']), note: _text(json['note']), failedAt: DateTime.tryParse(_text(json['failedAt'])));
  /// When it failed, on the backend's clock ([at] is when it was due); null from a backend (or a run) from before it.
  final DateTime? failedAt;
  /// `name`: how the 定时 is shown (its title, or a short stand-in); '' from a backend older than titles.
  final String id, at, projectId, label, prompt, note, name;
  String get key => '$id@$at';
}

/// 在独立分支上做: a conversation's branch, as `GET conversations/<id>/job` gives it: open, or closed (merged / dropped).
class Job {
  Job({required this.id, required this.state, required this.branch});
  factory Job.fromJson(Map<String, dynamic> json) => Job(id: _text(json['id']), state: _text(json['state']), branch: _text(json['branch']));
  /// open; merged / dropped once closed.
  final String id, state, branch;
  bool get open => state == 'open';
}

