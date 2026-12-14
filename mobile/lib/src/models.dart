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
      this.accounts = const [], this.defaultAccount = ''});
  factory Project.fromJson(Map<String, dynamic> json) => Project(
        id: _text(json['id']), name: _text(json['name']), type: _text(json['type']), typeLabel: _text(json['typeLabel']),
        state: _text(json['state']), chat: json['chat'] == true, active: json['active'] != false,
        accounts: _maps(json['accounts']).map(ProjectAccount.fromJson).toList(), defaultAccount: _text(json['defaultAccount']));
  final String id, name, type, typeLabel, state;
  final bool chat, active;
  /// The accounts the project holds (empty from a backend that knows one account per project) and
  /// the one a new conversation starts with unless another is picked.
  final List<ProjectAccount> accounts;
  final String defaultAccount;
  bool get running => state == 'running';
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
  Conversation({required this.id, required this.projectId, required this.name, required this.status, required this.attention, required this.updatedAt, required this.turns, this.preview = '', this.account, this.reminder = '', this.turn, this.says = '', this.schedule = '', this.job = '', this.taskTitle = '', this.taskId = '', this.dispatched = false});
  factory Conversation.fromJson(Map<String, dynamic> json) => Conversation(
        id: _text(json['id']), projectId: _text(json['projectId']), name: _text(json['name']), status: _text(json['status']),
        attention: json['attention'] == true, updatedAt: DateTime.tryParse(_text(json['updatedAt'])) ?? DateTime.fromMillisecondsSinceEpoch(0),
        turns: json['turns'] is int ? json['turns'] as int : 0, preview: _text(json['preview']), account: json['account'] as String?, reminder: _text(json['reminder']),
        turn: json['turn'] is String ? json['turn'] as String : null, says: _text(json['says']), schedule: _text(json['schedule']), job: _text(json['job']), taskTitle: _text(json['taskTitle']), taskId:_text(json['taskId']), dispatched:json['dispatched']==true);
  final String taskTitle, taskId;
  final bool dispatched;
  /// 在独立分支上做: the state of this conversation's job ('' when it has none; `accepted` / `discarded` once closed).
  final String job;
  /// A job is open: its messages go to it, so starting another is not offered (as on the desktop).
  bool get jobOpen => job == 'working' || job == 'waiting' || job == 'review';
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

/// What a sub-agent's review at an Agent call concluded: `passed` or changes wanted, and its reply as one short line.
class ToolReview {
  ToolReview({required this.passed, required this.summary});
  /// Null unless the backend found a verdict line in the reply: nothing is shown that the reviewer did not write.
  static ToolReview? fromJson(Object? value) {
    if (value is! Map) return null;
    final verdict = value['verdict'];
    if (verdict != 'pass' && verdict != 'changes') return null;
    return ToolReview(passed: verdict == 'pass', summary: value['summary'] is String ? value['summary'] as String : '');
  }
  final bool passed;
  final String summary;
}

class Tool {
  Tool({required this.id, required this.title, required this.status, required this.detail, required this.hasDetail, this.parent = '', this.outputUnreported = false, this.review});
  factory Tool.fromJson(Map<String, dynamic> json) => Tool(
        id: _text(json['id']), title: _text(json['title']), status: _toolStatus(_text(json['status'])), detail: _text(json['detail']), hasDetail: json['hasDetail'] == true,
        parent: _text(json['parent']), outputUnreported: json['outputUnreported'] == true, review: ToolReview.fromJson(json['review']));
  /// A sub-agent's review: its verdict here, its whole reply in [ToolDetail.report].
  final ToolReview? review;
  /// `parent`: the Agent call this step ran inside (empty for the turn's own steps).
  final String id, title, detail, parent;
  final ToolStatus status;
  /// `outputUnreported`: the CLI finished this step without passing its result on.
  final bool hasDetail, outputUnreported;
  bool get settled => status != ToolStatus.running && status != ToolStatus.waiting;
}

class ToolDetail {
  ToolDetail({required this.input, required this.output, this.images = const [], this.report = ''});
  factory ToolDetail.fromJson(Map<String, dynamic> json) => ToolDetail(
        input: _map(json['input']), output: json['output'] is String ? json['output'] as String : (json['output'] == null ? '' : json['output'].toString()),
        images: _maps(json['images']).map((item) => _text(item['data'])).where((data) => data.isNotEmpty).toList(),
        report: _text(_map(json['review'])['report']));
  final Map<String, dynamic> input;
  final String output;
  /// A sub-agent's review: the reply it wrote, without the CLI's frame; '' for any other call.
  final String report;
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
    this.checkRound = 0, this.role = '', this.account = '',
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
  /// A Claude answer that finished can be forked from (the session continues in a new conversation).
  bool get forkable => type == 'claude' && status == 'done' && !inherited && sessionId.isNotEmpty;
}

/// Project uploads: images get a preview, other files show as a chip.
/// What the backend shows of a file before it is saved (files.ts previewFile): `text` (the first 512 KB, [truncated] when there is
/// more), `image` (its bytes and type), `video` (streamed on demand), or `binary` (only its name and size).
class FilePreview {
  const FilePreview({required this.kind, this.name = '', this.size = 0, this.content = '', this.truncated = false, this.mime = '', this.bytes, this.video});
  final VideoSource? video;
  factory FilePreview.fromJson(Map<String, dynamic> json, {VideoSource? video}) => FilePreview(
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
  LeadResolved({required this.answer, required this.by, this.at, this.follow = false});
  final String answer, by;
  /// The user took 领航's view (按建议办): the backend says so and gives that view alone as [answer].
  final bool follow;
  /// When it closed (null on what was written before that was kept): the answer shows there in the thread.
  final DateTime? at;
  bool get byUser => by == 'user';
  bool get byLead => by == 'lead';
  /// Who settled the card, as its row and the card say it (the desktop's `decided`, ui/js/lead.js): one dealt with in its own conversation has no words.
  String get who => byUser ? (follow ? '你按建议定了' : '你说') : byLead ? '领航转过去' : '已在对话里处理';
}

/// What a line went by (node-app/src/lead-memory.ts `Basis`): a rule (`rule`), a cell it may act in by itself (`grant`: [ref] is the
/// grant, [text] the cell's name), something it remembers (`judgment` / `fact`) or a playbook (`playbook`: [ref] is its id, [text]
/// names it with version and step, 〔修 bug v1〕 第 2 步), as it read then. `gone`: deleted since (the rule taken
/// away, the memory deleted); it still reads as it was.
class LeadBasis {
  LeadBasis({required this.kind, required this.ref, required this.text, this.gone = false});
  factory LeadBasis.fromJson(Map<String, dynamic> json) => LeadBasis(kind: _text(json['kind']), ref: _text(json['ref']), text: _text(json['text']), gone: json['gone'] == true);
  final String kind, ref, text;
  final bool gone;
  bool get remembered => kind == 'judgment' || kind == 'fact';
  bool get grant => kind == 'grant';
  bool get playbook => kind == 'playbook';
}

/// One step of a playbook (node-app/src/lead-playbooks.ts `PlaybookStep`): what to do, what it must show to count as done (验收, ''
/// none) and whether it is a 停点 (the user looks before it goes on).
class LeadPlaybookStep {
  LeadPlaybookStep({required this.text, this.check = '', this.stop = false});
  factory LeadPlaybookStep.fromJson(Map<String, dynamic> json) => LeadPlaybookStep(text: _text(json['text']), check: _text(json['check']), stop: json['stop'] == true);
  final String text, check;
  final bool stop;
}

List<LeadPlaybookStep> _steps(Object? value) => _maps(value).map(LeadPlaybookStep.fromJson).where((step) => step.text.isNotEmpty).toList();

/// A version of a playbook: its number, when it was made, what changed ('' the first), and its words.
class LeadPlaybookVersion {
  LeadPlaybookVersion({required this.v, this.at, this.note = '', this.when = '', this.steps = const []});
  factory LeadPlaybookVersion.fromJson(Map<String, dynamic> json) => LeadPlaybookVersion(
        v: json['v'] is int ? json['v'] as int : 0, at: DateTime.tryParse(_text(json['at'])), note: _text(json['note']), when: _text(json['when']), steps: _steps(json['steps']));
  final int v;
  final DateTime? at;
  final String note, when;
  final List<LeadPlaybookStep> steps;
}

/// 打法: a way of doing a kind of work the user keeps (the view's `playbooks`; lead-playbooks.ts). [project] '' is every project;
/// [source] `user` (they dictated it) or `lead` (领航 offered it from what it saw). [version], [when] and [steps] are the version in
/// use; [versions] all of them, oldest first. [open]: conversations along it now, at most [maxOpen] ([BackendClient.leadPlaybook]).
class LeadPlaybook {
  LeadPlaybook({required this.id, required this.name, this.project = '', this.source = 'user', this.version = 1, this.when = '', this.steps = const [],
      this.versions = const [], this.uses = 0, this.lastUsed, this.maxOpen = 3, this.open = 0});
  factory LeadPlaybook.fromJson(Map<String, dynamic> json) => LeadPlaybook(
        id: _text(json['id']), name: _text(json['name']), project: _text(json['project']), source: _text(json['source']) == 'lead' ? 'lead' : 'user',
        version: json['version'] is int ? json['version'] as int : 1, when: _text(json['when']), steps: _steps(json['steps']),
        versions: _maps(json['versions']).map(LeadPlaybookVersion.fromJson).where((item) => item.v > 0).toList(),
        uses: json['uses'] is int ? json['uses'] as int : 0, lastUsed: DateTime.tryParse(_text(json['lastUsed'])),
        maxOpen: json['maxOpen'] is int ? json['maxOpen'] as int : 3, open: json['open'] is int ? json['open'] as int : 0);
  final String id, name, project, source, when;
  final int version, uses, maxOpen, open;
  final DateTime? lastUsed;
  final List<LeadPlaybookStep> steps;
  final List<LeadPlaybookVersion> versions;
}

/// The playbook a 「存成打法？」 row would keep (lead-playbooks.ts `PlaybookDraft`): [replaces] the id of the one it would be the next
/// version of ('' a new one), [note] what changed.
class LeadPlaybookDraft {
  LeadPlaybookDraft({required this.name, this.project = '', this.when = '', this.steps = const [], this.replaces = '', this.note = ''});
  factory LeadPlaybookDraft.fromJson(Map<String, dynamic> json) => LeadPlaybookDraft(
        name: _text(json['name']), project: _text(json['project']), when: _text(json['when']), steps: _steps(json['steps']), replaces: _text(json['replaces']), note: _text(json['note']));
  final String name, project, when, replaces, note;
  final List<LeadPlaybookStep> steps;
}

/// A playbook and step a line or card is about (lead-playbooks.ts `Play`).
typedef LeadPlay = ({String id, String name, int version, int step});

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

/// One cell of the 授权 grid (node-app/src/lead.ts `grantCells`): a kind of thing ([type], named by [LeadView.grantTypes]) in a project
/// or in every project. `L2`: 领航 does it by itself, leaves a line, and the user can 改口; `L1`: it asks first.
class LeadGrantCell {
  LeadGrantCell({required this.type, required this.level, this.grant = '', this.from = '', this.since, this.expires, this.lastUsed, this.source = '',
      this.reason = '', this.expired, this.agree = 0, this.total = 0, this.offered = '', this.declined = ''});
  factory LeadGrantCell.fromJson(Map<String, dynamic> json) => LeadGrantCell(
        type: _text(json['type']), level: _text(json['level']) == 'L2' ? 'L2' : 'L1', grant: _text(json['grant']), from: _text(json['from']),
        since: DateTime.tryParse(_text(json['since'])), expires: DateTime.tryParse(_text(json['expires'])), lastUsed: DateTime.tryParse(_text(json['lastUsed'])),
        source: _text(json['source']), reason: _text(json['reason']), expired: DateTime.tryParse(_text(json['expired'])),
        agree: json['agree'] is int ? json['agree'] as int : 0, total: json['total'] is int ? json['total'] as int : 0,
        offered: _text(json['offered']), declined: _text(json['declined']));
  final String type, level;
  /// The setting it goes by ('' for a plain L1), and where it is set: `own` on this row, `all` on 所有项目 (inherited).
  final String grant, from;
  /// When that setting was made, when it ends (null: never), when an L2 last went into something done (null: not yet).
  final DateTime? since, expires, lastUsed;
  /// How it was set: `default` / `grid` / `card`, or `downgrade` (it went back to asking by itself, [reason] says why).
  final String source, reason;
  /// This row's own setting ran out (when); the cell now goes by 所有项目.
  final DateTime? expired;
  /// The user's own decisions here lately that matched 领航's view, out of how many.
  final int agree, total;
  /// An open grant card offers this cell (its id): it waits for the user's 授权.
  final String offered;
  /// An upgrade the user waved off: until when (ISO), or `never` (这类别提); '' when not.
  final String declined;
  bool get direct => level == 'L2';
  bool get inherited => from == 'all';
  /// This row has a setting of its own (live, or run out): only then can a project row go back to 所有项目 ([BackendClient.leadSetGrant] `reset`).
  bool get own => from == 'own' || expired != null;
  bool get downgraded => source == 'downgrade';
}

/// A row of the 授权 grid: [project] ('' 所有项目, always the first row) and a cell per kind of thing.
class LeadGrantRow {
  LeadGrantRow({required this.project, this.cells = const []});
  factory LeadGrantRow.fromJson(Map<String, dynamic> json) =>
      LeadGrantRow(project: _text(json['project']), cells: _maps(json['cells']).map(LeadGrantCell.fromJson).where((cell) => cell.type.isNotEmpty).toList());
  final String project;
  final List<LeadGrantCell> cells;
}

/// What a `grant` card offers: a cell ([project] '' every project, [type]) to make L2, until [expires] (null: no end). `offer`: `upgrade`
/// (领航 offers it from the numbers, [agree] of [total] decisions like its view) or `asked` (the user asked for it in words).
class LeadGrantOffer {
  LeadGrantOffer({required this.project, required this.type, this.expires, this.offer = '', this.agree = 0, this.total = 0});
  factory LeadGrantOffer.fromJson(Map<String, dynamic> json) => LeadGrantOffer(
        project: _text(json['project']), type: _text(json['type']), expires: DateTime.tryParse(_text(json['expires'])), offer: _text(json['offer']),
        agree: json['agree'] is int ? json['agree'] as int : 0, total: json['total'] is int ? json['total'] as int : 0);
  final String project, type, offer;
  final DateTime? expires;
  final int agree, total;
  bool get upgrade => offer == 'upgrade';
}

/// Something 领航 remembers (the view's `memories`): never a permission. `judgment`: how the user settles a kind of thing (kept only
/// when they said so); `fact`: something it checked in a project itself. `project` '' is every project.
class LeadMemory {
  LeadMemory({required this.id, required this.kind, this.project = '', required this.text, this.why = '', this.source = '', this.at, this.uses = 0,
      this.lastUsed, this.checked, this.sourceText = '', this.stale = false});
  factory LeadMemory.fromJson(Map<String, dynamic> json) => LeadMemory(
        id: _text(json['id']), kind: _text(json['kind']), project: _text(json['project']), text: _text(json['text']), why: _text(json['why']),
        source: _text(json['source']), at: DateTime.tryParse(_text(json['at'])), uses: json['uses'] is int ? json['uses'] as int : 0,
        lastUsed: DateTime.tryParse(_text(json['lastUsed'])), checked: DateTime.tryParse(_text(json['checked'])), sourceText: _text(json['sourceText']),
        stale: json['stale'] == true);
  final String id, kind, project, text, why, source;
  /// When it was kept, how often it was cited and when last; a fact: when it was last checked (null until checked again: [at] then).
  final DateTime? at, lastUsed, checked;
  final int uses;
  /// A judgment: the words of the user's it came from ('' when not kept).
  final String sourceText;
  bool get fact => kind == 'fact';
  /// A fact old enough to be checked again before it is gone by: the backend says so (lead-memory.ts `stale`), one reading for both Apps.
  final bool stale;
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

/// One entry of 领航's thread: `user` / `lead` / `note` (text), `did` (what it settled),
/// `seen` (a finished turn with nothing for the user), `ask` (handed to the user) or `remember` (记住？: a judgment it offers to keep;
/// kind `playbook`: 存成打法？, a playbook it offers to keep) or `tool` (an outside tool it called, [tool]).
class LeadItem {
  LeadItem({
    required this.id, required this.type, this.queued = false, this.requestId = '', this.partial = '', this.into = '', this.progress = const [], this.steps = const [], this.progressId = '', this.channel = '', this.taskId = '', this.text = '', this.conversationId = '', this.conversation = '', this.projectId = '',
    this.action = '', this.asked = '', this.said = '', this.reason = '', this.evidence = const [], this.undo = '', this.undone = false,
    this.kind = '', this.title = '', this.rule = '', this.quote, this.review = '', this.why = '', this.lean = '', this.options = const [], this.questions = const [], this.free = false, this.resolved,
    this.attachments = const [], this.files = const [], this.turnId = '', this.dismissed = false, this.archived = false, this.at, this.run = '', this.reminder = '',
    this.amend = false, this.amended = '', this.advised = false, this.limits, this.tick,
    this.basis = const [], this.project = '', this.from = '', this.fromText = '', this.done = '', this.memory = '', this.act = '', this.grant, this.playbook, this.source = '', this.play, this.tool,
  });
  factory LeadItem.fromJson(Map<String, dynamic> json) => LeadItem(
        progress: _leadSteps(json['progress']), steps: _leadSteps(json['steps']),
        requestId: _text(json['requestId']), partial: _text(json['partial']), into: _text(json['into']),
        progressId: _text(json['progressId']),
        id: _text(json['id']), queued: json['queued'] == true, channel: _text(json['channel']), taskId: _text(json['taskId']), type: _text(json['type']), text: _text(json['text']), conversationId: _text(json['conversationId']),
        conversation: _text(json['conversation']), projectId: _text(json['projectId']), action: _text(json['action']), asked: _text(json['asked']),
        said: _text(json['said']), reason: _text(json['reason']),
        evidence: _maps(json['evidence']).map((item) => LeadEvidence(_text(item['command']), _text(item['output']))).toList(),
        undo: _text(json['undo']), undone: json['undone'] == true, kind: _text(json['kind']), title: _text(json['title']), rule: _text(json['rule']), review: _text(json['review']), quote: json['quote'] is String ? json['quote'] as String : null,
        why: _text(json['why']), lean: _text(json['lean']), options: _strings(json['options']),
        questions: _maps(json['questions']).map(Question.fromJson).toList(), free: json['free'] == true,
        resolved: json['resolved'] is Map ? LeadResolved(answer: _text(_map(json['resolved'])['answer']), by: _text(_map(json['resolved'])['by']), at: DateTime.tryParse(_text(_map(json['resolved'])['at'])), follow: _map(json['resolved'])['follow'] == true) : null,
        attachments: _strings(json['attachments']), files: _strings(json['files']), turnId: _text(json['turnId']),
        dismissed: json['dismissed'] == true, archived: json['archived'] == true, at: DateTime.tryParse(_text(json['at'])), run: _text(json['run']), reminder: _text(json['reminder']),
        amend: json['amend'] == true, amended: _text(json['amended']), advised: json['advised'] == true, limits: _mergeLimits(json['limits']),
        tick: json['tick'] is Map ? (lead: _text(_map(json['tick'])['lead']), text: _text(_map(json['tick'])['text']), note: _text(_map(json['tick'])['note']), answer: _text(_map(json['tick'])['answer'])) : null,
        basis: _maps(json['basis']).map(LeadBasis.fromJson).where((item) => item.ref.isNotEmpty).toList(),
        project: _text(json['project']), from: _text(json['from']), fromText: _text(json['fromText']), done: _text(json['done']), memory: _text(json['memory']),
        act: _text(json['act']), grant: json['grant'] is Map ? LeadGrantOffer.fromJson(_map(json['grant'])) : null,
        playbook: json['playbook'] is Map ? LeadPlaybookDraft.fromJson(_map(json['playbook'])) : null, source: _text(json['source']),
        play: json['play'] is Map && _text(_map(json['play'])['id']).isNotEmpty ? (id: _text(_map(json['play'])['id']), name: _text(_map(json['play'])['name']),
            version: _map(json['play'])['version'] is int ? _map(json['play'])['version'] as int : 1, step: _map(json['play'])['step'] is int ? _map(json['play'])['step'] as int : 1) : null,
        tool: json['type'] == 'tool' ? LeadToolCall.made(json) : json['tool'] is Map ? LeadToolCall.asked(_map(json['tool'])) : null);
  final String id, channel, taskId, type, text, conversationId, conversation, projectId;
  /// The run of 领航 that wrote it ('' for a line written outside one): a reply and the conversations it opened in the same run go together.
  final String run;
  /// `did`: approve / answer / reply / accept / stop / start, and whether it can still be taken back (`undo` = 'stop').
  final String action, asked, said, reason, undo;
  final List<LeadEvidence> evidence;
  final bool queued, undone;
  /// (The user's words.) What the run on them did, step by step: each as it comes while the run goes on.
  final List<LeadStep> progress;
  /// What the run that wrote this line did (an event's run: a turn that ended, an approval, a job, a joint check), on the first
  /// line that run wrote. Shown folded under the line.
  final List<LeadStep> steps;
  final String progressId, requestId, partial;
  /// (The user's words.) The line whose run took these in, said while it was going on; its reply answers both.
  final String into;
  /// `did`: 改口 can still take it back ([BackendClient.leadAmend]): words 领航 sent a conversation by itself (`reply`), or an offer it
  /// left alone (`skip`, where `asked` is the offer and nothing was sent). [amended]: what the user said there instead ('' when not taken back).
  final bool amend;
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
  /// When the line was written.
  final DateTime? at;
  /// `did`, `ask`, `lead`: what it went by (the rule an approval cites, the memories 领航 cited), as each read then.
  final List<LeadBasis> basis;
  /// `remember` (记住？): the project the judgment would hold for ('' every project), the card or line of the user's it comes from,
  /// `done` once settled (`saved` / `skipped`, '' while open) and, saved, the memory it became.
  final String project, from, done, memory;
  /// A 记住？ row: what it came from in a line (the card's subject or the user's words; '' when not known).
  final String fromText;
  /// `ask`, `did`: which kind of thing it is in the 授权 grid (one of [LeadView.grantTypes]' keys); '' none.
  final String act;
  /// `ask` of kind `grant`: the cell it offers; null on every other line.
  final LeadGrantOffer? grant;
  /// `remember` of kind `playbook` (存成打法？): the playbook it would keep, and who offered it ([source] `user`: the user dictated it;
  /// `lead`: 领航 read it from their conversations). Null on every other line.
  final LeadPlaybookDraft? playbook;
  final String source;
  /// `ask`, `did` along a playbook: which and the step (a finished card's [lean] is that step's message); null otherwise.
  final LeadPlay? play;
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

class LeadRule {
  LeadRule(this.text, {this.fixed = false});
  final String text;
  /// Also enforced in code: cannot be removed.
  final bool fixed;
}

class LeadChannel {
  LeadChannel.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), name = _text(data['name']), purpose = _text(data['purpose']),
        note = _text(data['note']), projects = _strings(data['projects']), preferred = _text(data['defaultProject']),
        pinned = data['pinned'] == true, automatic = data['automatic'] == true;
  final String id, name, purpose, preferred, note;
  final bool automatic, pinned;
  final List<String> projects;
}

class TaskNotice {
  TaskNotice.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), title = _text(data['title']), version = _text(data['version']),
        verdict = _text(data['verdict']), conversations = _strings(data['conversations']);
  final String id, title, version, verdict;
  final List<String> conversations;
  bool get valid => id.isNotEmpty && version.isNotEmpty && const {'ready', 'gap', 'blocked'}.contains(verdict);
}

class TaskAssessment {
  TaskAssessment.fromJson(Map<String,dynamic> data)
      : verdict = _text(data['verdict']), summary = _text(data['summary']), evidence = _text(data['evidence']), next = _text(data['next']);
  final String verdict, summary, evidence, next;
}

class TaskWorker {
  TaskWorker.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), name = _text(data['name']), project = _text(data['project']),
        state = _text(data['state']), question = _text(data['question']), result = _text(data['result']),
        previous = data['previous'] == true, running = data['running'] == true || data['state'] == 'run',
        branch = _text(_map(_map(data['part'])['environment'])['branch']), reviewSkipped = _text(data['reviewSkipped']),
        dispatched = data['part'] is Map, linkedOnly = data['delegated'] == false, branchPending = data['branchPending'] == true,
        canHandoff = data['canHandoff'] == true, failure = _text(data['failure']), account = _text(data['account']),
        steps = _strings(_map(data['part'])['steps']), check = _text(_map(data['part'])['check']),
        assessment = data['assessment'] is Map ? TaskAssessment.fromJson(_map(data['assessment'])) : null,
        files = _strings(data['files']), fileTurns = _map(data['fileTurns']);
  final String id, name, project, state, question, result, check, failure, account;
  final List<String> steps;
  final TaskAssessment? assessment;
  String get label => previous ? '已交接' : failure.isNotEmpty ? '失败' : running ? '执行中'
      : state == 'review' ? '已交回' : state == 'missing' ? '对话不可用' : '待处理';
  final bool dispatched, previous, canHandoff, running, linkedOnly, branchPending;
  final String branch, reviewSkipped;
  final List<String> files;
  final Map<String, dynamic> fileTurns;
}

class LeadTask {
  LeadTask.fromJson(Map<String, dynamic> data)
      : id = _text(data['id']), title = _text(data['title']), channel = _text(data['channel']), goal = _text(data['goal']),
        updated = DateTime.tryParse(_text(data['updated']))?.toLocal(),
        status = _text(data['status']), project = _text(data['project']), summary = _text(data['summary']),
        workers = _maps(data['workers']).map(TaskWorker.fromJson).toList(),
        history = _maps(data['history']).map((e) => (at: _text(e['at']), text: _text(e['text']), evidence: _text(e['evidence']))).toList(),
        note = _text(data['note']), paused = data['paused'] == true, ready = data['ready'] == true,
        canVerify = data['canVerify'] == true,
        assessment = data['assessment'] is Map ? TaskAssessment.fromJson(_map(data['assessment'])) : null,
        autoUsed = data['autoUsed'] as int? ?? 0, autoLimit = data['autoLimit'] as int? ?? 0,
        pinned = data['pinned'] == true, arranging = data['arranging'] == true;
  final String id, title, channel, goal, status, project, summary;
  final DateTime? updated;
  final List<TaskWorker> workers;
  final List<({String at, String text, String evidence})> history;
  final bool pinned, arranging, paused, ready, canVerify;
  final TaskAssessment? assessment;
  final String note;
  final int autoUsed, autoLimit;
  bool get awaitingAcceptance => status == 'wait' && ready;
  String get label => awaitingAcceptance ? '待验收' : const {
    'wait':'等你决定','run':'正在做','suggested':'领航建议','later':'稍后','done':'已完成',
  }[status] ?? '';
  bool get active => status == 'run' || status == 'wait';
  String get group => status == 'done' ? '历史' : status == 'later' ? '稍后' : '当前';
}

class LeadBoard {
  LeadBoard.fromJson(Map<String, dynamic> data)
      : tasks = _maps(data['tasks']).map(LeadTask.fromJson).toList(),
        brief = _strings(data['brief']), accounts = _map(data['accounts']).map((key, value) => MapEntry(key, _strings(value))),
        projectShortcuts = data['projectShortcuts'] is List ? _strings(data['projectShortcuts']) : null,
        channels = _maps(data['channels']).map(LeadChannel.fromJson).toList();
  final List<String>? projectShortcuts;
  List<LeadChannel> get visibleProjects {
    final byId = {for (final c in channels) if (c.automatic) c.id: c};
    // Older servers send only the complete list.
    return projectShortcuts?.map((id) => byId[id]).nonNulls.toList() ?? byId.values.toList();
  }
  final List<String> brief;
  final Map<String,List<String>> accounts;
  final List<LeadTask> tasks;
  final List<LeadChannel> channels;
  LeadChannel? channel(String id) => channels.where((c) => c.id == id).firstOrNull;
  List<String> get projects => channels.where((c) => c.automatic).map((c) => c.name).toList();
  List<LeadItem> filter(List<LeadItem> items, String scope) {
    if (scope.isEmpty) return items;
    final linked = channel(scope)?.projects ?? const <String>[];
    final ids = tasks.where((t) => t.channel == scope).expand((t) => t.workers.where((w) => !w.previous).map((w) => w.id)).toSet();
    return items.where((i) => i.channel.isNotEmpty ? i.channel == scope : linked.contains(i.projectId) || ids.contains(i.conversationId)).toList();
  }
}

/// 领航's state as GET lead and GET lead/changes return it.
class LeadView {
  LeadView({
    this.board, this.manual = const [], this.activeChannel = '', required this.configured, required this.enabled, this.model = '', this.problem = '', this.names = const [], this.chosen = '', this.thinking = '', this.thinkingLevels = const [], this.rules = const [], this.waiting = 0, this.items = const [], this.earlier = 0,
    this.watching = const [], this.rest = 0, this.working, this.draft = '', this.step = '', this.progressVersion = 0, this.chatTurn, this.hasChatTurns = false, this.run, this.liveRun, this.going = const [], this.waitingList = const [],
    this.limits = const [], this.memories = const [], this.remembering = const [], this.mergeLimits = (files: 10, lines: 400),
    this.grantTypes = const {}, this.grantCells = const [], this.playbooks = const [], this.tools = const [], this.toolTiers = const {},
  });
  factory LeadView.fromJson(Map<String, dynamic> json) => LeadView(
        manual: _strings(json['manual']), board: json['board'] is Map ? LeadBoard.fromJson(_map(json['board'])) : null, activeChannel: _text(json['activeChannel']),
        configured: json['configured'] == true, enabled: json['enabled'] == true, model: _text(json['model']), problem: _text(json['problem']),
        names: (json['names'] is List ? json['names'] as List : const []).whereType<String>().toList(), chosen: _text(json['chosen']),
        // (A backend from before 思考量 says neither: it runs without thinking, and has nothing to set.)
        thinking: json['thinking'] is String ? json['thinking'] as String : '',
        thinkingLevels: _maps(json['thinkingLevels']).map((item) => (id: _text(item['id']), label: _text(item['label']))).where((item) => item.id.isNotEmpty).toList(),
        rules: _maps(json['rules']).map((item) => LeadRule(_text(item['text']), fixed: item['fixed'] == true)).toList(),
        waiting: json['waiting'] is int ? json['waiting'] as int : 0, items: _maps(json['items']).map(LeadItem.fromJson).toList(),
        earlier: json['earlier'] is int ? json['earlier'] as int : 0,
        watching: _maps(json['watching']).map(LeadWatch.fromJson).toList(), rest: json['rest'] is int ? json['rest'] as int : 0,
        working: json['working'] is String ? json['working'] as String : null, draft: json['draftInProgress'] == true ? '' : _text(json['draft']), step: _text(json['step']),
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
        memories: _maps(json['memories']).map(LeadMemory.fromJson).where((item) => item.id.isNotEmpty).toList(),
        remembering: _maps(json['remembering']).map(LeadItem.fromJson).where((item) => item.remembering).toList(),
        limits: [for (final item in _maps(json['limits'])) if (_mergeLimits(item) case final limits?) (projectId: _text(item['projectId']), files: limits.files, lines: limits.lines)],
        mergeLimits: _mergeLimits(json['mergeLimits']) ?? (files: 10, lines: 400),
        grantTypes: {for (final entry in _map(json['grantTypes']).entries) if (entry.value is String) entry.key: entry.value as String},
        grantCells: _maps(json['grantCells']).map(LeadGrantRow.fromJson).toList(),
        playbooks: _maps(json['playbooks']).map(LeadPlaybook.fromJson).where((item) => item.id.isNotEmpty).toList(),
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
  final List<({String id, String label})> thinkingLevels;
  final List<LeadRule> rules;
  /// What it remembers, newest first ([BackendClient.leadChangeMemory] edits or deletes one).
  final List<LeadMemory> memories;
  /// 记住？ rows not settled yet, all of them (the thread shows only its latest lines); [BackendClient.leadRemember] settles one.
  final List<LeadItem> remembering;
  /// How big a job 领航 accepts by itself ([mergeLimits]), and the projects where the user raised it on a job's card
  /// ([limits]; [BackendClient.leadResetLimits] puts one back).
  final List<({String projectId, int files, int lines})> limits;
  final ({int files, int lines}) mergeLimits;
  /// The kinds of things 领航 may do by itself, by key, in the backend's words (labels are never written here).
  final Map<String, String> grantTypes;
  /// The 授权 grid: 所有项目 first, then each project ([BackendClient.leadSetGrant] changes a cell).
  final List<LeadGrantRow> grantCells;
  /// The user's playbooks ([BackendClient.leadPlaybook] brings a version back, sets the limit or deletes one).
  final List<LeadPlaybook> playbooks;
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
  /// The run on the user's words, for 停止 to name (null when they are not being answered).
  final String? run;
  /// The runs going on for events, each with what it is doing and its own 停止.
  final List<LeadGoing> going;
  /// The id the lines written by the run going on carry ([LeadItem.run]): the conversations it opened go under [draft]. Null when idle.
  final String? liveRun;
  final int progressVersion;
  final bool hasChatTurns;
  final ({String id, String phase, int revision})? chatTurn;

  /// The conversations that wait for the user, each once: what 等你 N counts (the rows the list marks 等你, and the
  /// conversation of each card that waits, which the backend marks so too). [waiting] stays the count of cards.
  Set<String> get waitingConversations => {
        for (final item in items)
          if (item.waiting) item.conversationId.isEmpty ? 'ask:${item.id}' : item.conversationId,
        for (final row in watching)
          if (row.waiting) row.id,
        for (final row in waitingList) row.id,
      };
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
      required this.job, required this.merge, required this.enabled, required this.nextAt, required this.busy, this.title = '', this.name = '', this.check = '', this.conversationId = '', this.conversationName = '', this.conversationGone = false, this.atLocal = '', this.last, this.summary = const [], this.recent = const [], this.runs = const []});
  factory Schedule.fromJson(Map<String, dynamic> json) => Schedule(
        id: _text(json['id']), title: _text(json['title']), name: _text(json['name']), projectId: _text(json['projectId']), account: _text(json['account']),
        prompt: _text(json['prompt']), check: _text(json['check']), conversationId: _text(json['conversationId']), conversationName: _text(json['conversationName']),
        conversationGone: json['conversationGone'] == true, atLocal: _text(json['atLocal']),
        rule: ScheduleRule.fromJson(_map(json['rule'])), label: _text(json['label']), job: json['job'] == true, merge: json['merge'] == true,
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
  final bool job, merge, enabled, busy;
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
  ScheduleFailure({required this.id, required this.at, required this.projectId, required this.label, required this.prompt, required this.note, this.name = ''});
  factory ScheduleFailure.fromJson(Map<String, dynamic> json) => ScheduleFailure(id: _text(json['id']), at: _text(json['at']), projectId: _text(json['projectId']),
      label: _text(json['label']), name: _text(json['name']), prompt: _text(json['prompt']), note: _text(json['note']));
  /// `name`: how the 定时 is shown (its title, or a short stand-in); '' from a backend older than titles.
  final String id, at, projectId, label, prompt, note, name;
  String get key => '$id@$at';
}

/// 在独立分支上做: a conversation's job, as `GET conversations/<id>/job` gives it (the App's job card reads the same).
class Job {
  Job({required this.id, required this.state, required this.branch, this.phase = '', this.accepting = false, this.reason = '', this.error = '',
      this.mergeError = '', this.mergedInto = '', this.reviewSkipped = '', this.verdict = '', this.reasons = ''});
  factory Job.fromJson(Map<String, dynamic> json) {
    final review = _map(json['review']);
    return Job(id: _text(json['id']), state: _text(json['state']), branch: _text(json['branch']), phase: _text(json['phase']), accepting: json['accepting'] == true,
        reason: _text(json['reason']), error: _text(json['error']), mergeError: _text(json['mergeError']), mergedInto: _text(json['mergedInto']),
        reviewSkipped: _text(json['reviewSkipped']), verdict: _text(review['verdict']), reasons: _text(review['reasons']).isNotEmpty ? _text(review['reasons']) : _text(review['error']));
  }
  /// working / waiting / review; accepted / discarded once closed.
  final String id, state, branch;
  /// `reviewing` while the independent review runs.
  final String phase;
  /// 收下 was said: the agent is merging the branch.
  final bool accepting;
  /// Why it waits (`failed`, `stopped`, `merge`) and what went wrong.
  final String reason, error, mergeError, mergedInto, reviewSkipped;
  /// The last review: pass / changes / unclear / failed ('' before one), and what the reviewer wrote.
  final String verdict, reasons;
  bool get open => state == 'working' || state == 'waiting' || state == 'review';
  /// In a few words, as the App's card says it.
  String get label => phase == 'reviewing' ? '复审中' : state == 'working' && accepting ? '合并中'
      : const {'working': '在做', 'waiting': '等你', 'review': '待验收', 'accepted': '已收下', 'discarded': '已丢弃'}[state] ?? state;
}

/// What a job changed in its branch (`GET conversations/<id>/job/changes`).
class JobChanges {
  JobChanges({required this.files, required this.added, required this.removed});
  factory JobChanges.fromJson(Map<String, dynamic> json) => JobChanges(
      files: [for (final item in json['files'] is List ? json['files'] as List : const []) ChangedFile.fromJson(_map(item))],
      added: json['added'] is int ? json['added'] as int : 0, removed: json['removed'] is int ? json['removed'] as int : 0);
  final List<ChangedFile> files;
  final int added, removed;
}

class ChangedFile {
  ChangedFile({required this.path, required this.status, required this.added, required this.removed});
  factory ChangedFile.fromJson(Map<String, dynamic> json) => ChangedFile(path: _text(json['path']), status: _text(json['status']),
      added: json['added'] is int ? json['added'] as int : 0, removed: json['removed'] is int ? json['removed'] as int : 0);
  /// added / modified / deleted.
  final String path, status;
  final int added, removed;
}
