// An in-memory CoderFleet backend speaking the chat API (node-app/src/server.ts),
// for widget tests and screenshots. Turns finish after a few change-feed polls.
import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:coderfleet_mobile/src/clock.dart';

/// A 1×1 PNG, for a tool that returned an image.
const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

class FakeBackend {
  FakeBackend({this.token = 'cfd_test', this.reachable = const {'http://192.168.1.20:8877'}});
  final String token;
  /// This device was removed on the desktop: every request is refused (401) from now on.
  bool revoked = false;
  /// Every request that reached this backend, refused ones too.
  int received = 0;
  final Set<String> reachable;
  final List<Map<String, dynamic>> requests = [];
  /// Every request that reached an address that answers, as 'METHOD origin/path' (which address was asked what).
  final List<String> arrivals = [];
  /// Addresses whose answers are lost on the way back: the request arrives, the client gets a broken connection.
  final Set<String> cut = {};
  /// Every request's URL, to see what was asked for (page sizes, searches).
  final List<Uri> queries = [];
  int _version = 0, _ids = 0;

  /// The workspace's time zone the backend reports ('' = none: the phone's own).
  String timeZone = '';
  /// 检查新版本 as the backend answers it; null: a backend too old to have it.
  Map<String, dynamic>? updates;
  /// The agent's guess at the next message, given with every turn that finishes ('' = none).
  String suggestion = '';
  /// Slash commands the backend lists for every project's account.
  final commands = <Map<String, dynamic>>[];
  /// 在独立分支上做: why the projects cannot ('' = they can), as `GET projects/<id>/job-support` says it.
  String jobUnsupported = '';
  /// 在独立分支上做: each conversation's branch (as `GET conversations/<id>/job` gives it).
  final jobs = <String, Map<String, dynamic>>{};
  final projects = <Map<String, dynamic>>[
    {'id': 'coderfleet', 'name': 'coderfleet', 'type': 'claude', 'typeLabel': 'Claude Code', 'state': 'running', 'chat': true, 'active': true},
    {'id': 'reminis-app', 'name': 'reminis-app', 'type': 'codex', 'typeLabel': 'Codex CLI', 'state': 'running', 'chat': true, 'active': true},
    {'id': 'agy-lab', 'name': 'agy-lab', 'type': 'antigravity', 'typeLabel': 'Antigravity CLI', 'state': 'missing', 'chat': true, 'active': true},
  ];
  final conversations = <Map<String, dynamic>>[];
  /// 定时, as GET schedules lists them (the summary lines are made up here; the real ones come from the backend).
  final schedules = <Map<String, dynamic>>[];
  /// 定时 whose latest run by the clock did not start, as the conversation feed lists them.
  final taskNotices = <Map<String, dynamic>>[];
  /// What 领航 said unasked lately (a brief, what a patrol or an alarm turned up), as the conversation feed lists it.
  final leadNotices = <Map<String, dynamic>>[];
  void leadSaid(Map<String, dynamic> notice) { leadNotices.add({if (placed) 'at': _now(), ...notice}); _touch(); }
  /// A task notice (a version handed over, a verdict), dated as the backend dates it when [placed].
  void taskNoticed(Map<String, dynamic> notice) { taskNotices.add({if (placed) 'at': _now(), ...notice}); _touch(); }
  /// The time as the backend writes it: Node's toISOString, whole milliseconds.
  String _now() => DateTime.fromMillisecondsSinceEpoch(currentTime().millisecondsSinceEpoch, isUtc: true).toIso8601String();
  String Function(Map<String, dynamic>)? boardAction;
  Map<String, dynamic>? Function(Map<String, dynamic>)? boardExtra;
  Map<String, dynamic> Function(Map<String, dynamic>)? leadUiLive;
  final scheduleFailures = <Map<String, dynamic>>[];
  final turns = <String, List<Map<String, dynamic>>>{};
  final followUps = <String, List<Map<String, dynamic>>>{};
  final uploads = <String, String>{};
  /// What a sent file (CF_SEND) holds, by its path as the answer names it; any other reads as "file".
  final sentFiles = <String, List<int>>{};
  /// Files in 领航's own directory (a task's 成果), by their path there: GET lead/files.
  final leadFiles = <String, List<int>>{};
  /// Files of tasks' archives (统一交付: what a branch sent, kept after its worktree is gone), by their `archive` path: GET lead/archive.
  final archivedFiles = <String, List<int>>{};

  /// Set while the search index is still reading history: GET search says so (done, total).
  (int, int)? searchIndexing;
  /// Set to hold answers back (a slow backend): called with each request's URL once it is counted in [queries].
  Future<void> Function(Uri url)? hold;
  /// The list's answers carry the times notifications are placed by (`now`, `turnId`, `endedAt`, `waitingSince`), as
  /// the backend does since it says them; false: an older backend.
  bool placed = true;
  final _turnsSeen = <String, ({String status, bool waits, int run, String endedAt, String waitingSince})>{};
  static const _active = {'queued', 'starting', 'running'};
  /// Hits in one page of GET search.
  int searchPage = 20;
  /// GET search's answer by query, as the real backend gave it (test/fixtures/search_ranking.json), instead of the one
  /// made up here.
  Map<String, dynamic> searchAnswers = {};

  /// GET search, as the backend answers it: conversations whose name or project has every word, or with a turn whose
  /// prompt or answer has them all (its latest such message), the latest first (the ranks by name are left to
  /// [searchAnswers]); archived ones only with
  /// archived=all. The cursor here is simply where the next page starts.
  Map<String, dynamic> _search(Map<String, String> query) {
    final captured = searchAnswers[query['q']];
    if (captured != null) return (jsonDecode(jsonEncode(captured)) as Map).cast<String, dynamic>();
    final words = (query['q'] ?? '').toLowerCase().split(RegExp(r'\s+')).where((word) => word.isNotEmpty).toSet().toList();
    final project = query['project'], archived = query['archived'] == 'all';
    List<List<int>> marks(String text) {
      final lower = text.toLowerCase();
      return [for (final word in words) if (lower.contains(word)) [lower.indexOf(word), lower.indexOf(word) + word.length]]..sort((a, b) => a[0] - b[0]);
    }
    final hits = <Map<String, dynamic>>[];
    for (final conversation in conversations) {
      if (project != null && conversation['projectId'] != project) continue;
      if (conversation['archived'] == true && !archived) continue;
      final name = '${conversation['name']}', place = '${conversation['projectId']}';
      final titled = words.every((word) => name.toLowerCase().contains(word) || place.toLowerCase().contains(word));
      final matching = <(Map<String, dynamic>, String, String)>[];
      for (final turn in turns[conversation['id']] ?? const <Map<String, dynamic>>[]) {
        for (final (role, text) in [('user', '${turn['prompt'] ?? ''}'), ('assistant', '${turn['answer'] ?? ''}')]) {
          if (text.isNotEmpty && words.every((word) => text.toLowerCase().contains(word))) matching.add((turn, role, text));
        }
      }
      if (matching.isEmpty && !titled) continue;
      final latest = matching.lastOrNull;
      hits.add({
        'conversationId': conversation['id'], 'name': name, 'projectId': place, 'at': titled || latest == null ? conversation['updatedAt'] : latest.$1['createdAt'] ?? conversation['updatedAt'],
        if (conversation['archived'] == true) 'archived': true,
        if (marks(name) case final named when named.isNotEmpty) 'title': {'highlights': named},
        if (latest != null) 'message': {'turnId': latest.$1['id'], 'role': latest.$2, 'hits': matching.length, 'snippet': {'text': latest.$3, 'highlights': marks(latest.$3)}},
      });
    }
    hits.sort((a, b) => '${b['at']}'.compareTo('${a['at']}'));
    final start = int.tryParse(query['cursor'] ?? '') ?? 0, end = start + searchPage;
    return {'results': hits.sublist(start, end < hits.length ? end : hits.length), 'next': end < hits.length ? '$end' : '',
        if (searchIndexing != null) 'indexing': {'done': searchIndexing!.$1, 'total': searchIndexing!.$2}};
  }

  /// PDF previews return one PNG per page. An empty list simulates a damaged file.
  List<String> pdfPages = [tinyPng, tinyPng];

  Map<String, dynamic> _preview(String name, List<int> bytes, Uri uri) {
    if (name.toLowerCase().endsWith('.pdf')) {
      final page = int.parse(uri.queryParameters['page'] ?? '1');
      return {'kind': 'pdf', 'name': name, 'size': bytes.length, 'page': page, 'pages': pdfPages.length,
        if (pdfPages.isEmpty) 'error': 'PDF 已损坏或格式不受支持，无法预览。' else 'data': pdfPages[page - 1]};
    }
    if (RegExp(r'\.(png|jpe?g|gif|webp)$', caseSensitive: false).hasMatch(name)) return {'kind': 'image', 'name': name, 'size': bytes.length, 'mime': 'image/png', 'data': base64Encode(bytes)};
    if (bytes.take(1024).contains(0)) return {'kind': 'binary', 'name': name, 'size': bytes.length};
    return {'kind': 'text', 'name': name, 'size': bytes.length, 'content': utf8.decode(bytes, allowMalformed: true), 'truncated': false};
  }

  http.Response _downloadBytes(List<int> bytes, String name) => http.Response.bytes(bytes, 200, headers: {
        'content-type': 'application/octet-stream',
        'content-length': '${bytes.length}',
        'content-disposition': 'attachment; filename="$name"',
      });

  /// An upload read back, whole or (`preview`) as previewed; a missing one as the backend refuses it.
  http.Response _upload(String file, String? data, Uri uri) {
    if (data == null) return _json({'error': '文件不存在'}, 404);
    final bytes = base64Decode(data);
    if (uri.queryParameters['download'] == '1') return _downloadBytes(bytes, file.replaceFirst(RegExp(r'^[a-f0-9]{16}-'), ''));
    if (uri.queryParameters['preview'] == '1') return _json(_preview(file, bytes, uri));
    return _json({'name': file, 'size': bytes.length, 'mime': RegExp(r'\.(png|jpe?g|gif|webp)$', caseSensitive: false).hasMatch(file) ? 'image/png' : '', 'data': data});
  }
  /// Whether a translation model is configured (GET system-llm).
  bool translation = true;
  /// Turn ID → remaining polls before it finishes.
  final pending = <String, int>{};
  /// 领航 (GET lead/changes): null is a backend from before it (404).
  Map<String, dynamic>? lead;
  /// While set, what answers GET lead/changes instead (something on the way failing, as a tunnel whose computer is offline).
  http.Response? leadDown, leadSendFailure;
  Future<void>? leadSendGate;
  /// While set, GET lead/changes waits for it before answering (a slow first load of 领航).
  Future<void>? leadChangesGate;

  /// While set, a message to 领航 is kept and its answer is lost on the way back (the connection closes before it): sent, not confirmed.
  bool leadSendLosesAnswer = false;
  bool leadQueued = false;
  final leadItems = <Map<String, dynamic>>[];
  /// 规矩、记忆、打法 (GET lead/knowledge), as the backend keeps them: three texts, each with a version that is another whenever its
  /// words are. [leadRulesOutside]: the rules were changed outside the App. [touchKnowledge] says one changed elsewhere (the other
  /// App, or a line 领航 added), as the view's `knowledge` does.
  String leadRules = '- 读文件、改文件、跑测试：直接批\n', leadMemory = '';
  bool leadRulesOutside = false;
  final leadPlaybooks = <Map<String, String>>[];
  Map<String, dynamic>? leadRecall;
  int _knowledge = 0;
  void touchKnowledge() { _knowledge++; _touch(); }
  /// The version of a text: what a save of it must name.
  static String versionOf(String text) => 'v${text.hashCode.toUnsigned(32).toRadixString(16)}';
  static String _stored(String text) { final body = text.replaceAll('\r\n', '\n').trimRight(); return body.isEmpty ? '' : '$body\n'; }
  static String _titleOf(String text) => text.split('\n').map((line) => line.trim()).firstWhere((line) => line.isNotEmpty, orElse: () => '').replaceFirst(RegExp(r'^#\s+'), '');
  Map<String, dynamic> get _knowledgeView => {
        if (leadRecall != null) ...{'memoryBase': 'base$_knowledge', 'recall': {'stamp': 'index$_knowledge'}, 'memories': []},
        'rules': {'text': leadRules, 'version': versionOf(leadRules), 'limit': 8000, if (leadRulesOutside) 'outside': true},
        'builtIn': ['合并：只有明确授权的任务，独立复审通过、改动不大的，你来定', '删掉整个项目、强推、发布、部署、动密钥、花钱的事：一定问我'],
        'memory': {'text': leadMemory, 'version': versionOf(leadMemory), 'limit': 16000},
        'playbooks': [for (final item in leadPlaybooks) {...item, 'version': versionOf(item['text']!)}], 'playbookLimit': 8000,
      };
  /// A line of 记忆 under the heading of where it holds, as the backend adds one.
  void _remember(String text, String project) {
    final heading = project.isEmpty ? '## 所有项目' : '## 项目 $project';
    if (!leadMemory.contains(heading)) leadMemory += '${leadMemory.isEmpty ? '' : '\n'}$heading\n';
    leadMemory += '- $text\n';
  }
  /// Lines older than [leadItems], oldest first: GET lead/changes counts them (`earlier`), GET lead/earlier gives them 2 at a time.
  final leadOlder = <Map<String, dynamic>>[];
  /// Conversations whose reminder was waved off (POST lead/dismiss).
  final dismissed = <String>[];
  String _id() => (++_ids).toRadixString(16).padLeft(12, '0');
  void _touch() {
    _version++;
    _stamp();
  }

  /// As the backend stamps them, at the moment they happen (each change a test makes ends in [changed]): a turn's end,
  /// a wait's start, a new run (first seen: the row's own time).
  void _stamp() {
    final now = _now();
    for (final row in conversations) {
      final id = row['id'] as String, status = '${row['status']}', waits = row['attention'] == true;
      final ended = status == 'done' || status == 'failed' || status == 'cancelled';
      final was = _turnsSeen[id];
      _turnsSeen[id] = was == null
          ? (status: status, waits: waits, run: 0, endedAt: ended ? '${row['updatedAt']}' : '', waitingSince: waits ? '${row['updatedAt']}' : '')
          : (status: status, waits: waits, run: was.run + (!ended && was.status != status && !_active.contains(was.status) ? 1 : 0),
              endedAt: !ended ? '' : was.status == status && was.endedAt.isNotEmpty ? was.endedAt : now,
              waitingSince: !waits ? '' : was.waits ? was.waitingSince : now);
    }
  }
  /// After a test changed a turn in place: the feeds see it.
  void changed() => _touch();

  Map<String, dynamic> conversation(String projectId, String name, {String status = 'done', bool attention = false, DateTime? updatedAt}) {
    final item = <String, dynamic>{'id': _id(), 'projectId': projectId, 'name': name, 'status': status, 'attention': attention,
      'updatedAt': (updatedAt ?? currentTime()).toUtc().toIso8601String(), 'turns': 0};
    conversations.insert(0, item);
    turns[item['id'] as String] = [];
    _touch();
    return item;
  }

  Map<String, dynamic> addTurn(String conversationId, Map<String, dynamic> turn) {
    final full = {'id': _id(), 'prompt': '', 'images': <String>[], 'status': 'done', 'answer': '', 'tools': <Map<String, dynamic>>[], 'blocks': <Map<String, dynamic>>[],
      'controlReady': false, 'capabilities': <String>[], ...turn};
    turns[conversationId]!.add(full);
    final summary = conversations.firstWhere((item) => item['id'] == conversationId);
    summary['turns'] = turns[conversationId]!.length;
    summary['status'] = full['status'];
    summary['attention'] = full['permission'] != null;
    // Like the backend: the line a finished answer ended on.
    final last = (full['blocks'] as List).cast<Map<String, dynamic>>().where((block) => block['kind'] == 'text').lastOrNull;
    summary['preview'] = full['status'] == 'done' ? '${last?['text'] ?? full['answer']}'.replaceAll(RegExp(r'[#*`\s]+'), ' ').trim() : '';
    _touch();
    return full;
  }

  void _advance() {
    for (final entry in pending.entries.toList()) {
      final turn = turns.values.expand((list) => list).firstWhere((item) => item['id'] == entry.key);
      if (turn['permission'] != null) continue;
      if (entry.value > 0) {
        pending[entry.key] = entry.value - 1;
        continue;
      }
      pending.remove(entry.key);
      final answer = 'echo:${turn['prompt']}';
      turn..['status'] = 'done'..['answer'] = answer..['blocks'] = [{'kind': 'text', 'text': answer}]..['controlReady'] = false;
      if (suggestion.isNotEmpty) turn['suggestion'] = suggestion;
      final conversation = conversations.firstWhere((item) => turns[item['id']]!.contains(turn));
      conversation['status'] = 'done';
      final queued = followUps[conversation['id']] ?? [];
      if (queued.isNotEmpty) {
        final next = queued.removeAt(0);
        _start(conversation['id'] as String, next['text'] as String, (next['images'] as List).cast<String>(), '', next['createdAt'] as String?);
      }
      _touch();
    }
  }

  Map<String, dynamic> _start(String conversationId, String prompt, List<String> images, [String model = '', String? sentAt]) {
    // Like the backend: a turn keeps when it was sent.
    final turn = addTurn(conversationId, {'prompt': prompt, 'images': images, 'requestedModel': model, 'status': 'running', 'controlReady': true,
      'createdAt': currentTime().toUtc().toIso8601String(), 'sentAt': ?sentAt,
      'capabilities': projects.first['id'] == conversations.firstWhere((item) => item['id'] == conversationId)['projectId'] ? ['approval', 'interrupt', 'message'] : ['interrupt']});
    pending[turn['id'] as String] = 12;
    return turn;
  }

  /// Like the real long poll, an unchanged answer takes a moment (shortened for tests).
  Future<http.Response> _unchanged(http.Request request, String etag) async {
    final wait = int.tryParse(request.url.queryParameters['wait'] ?? '') ?? 0;
    if (wait > 0) await Future<void>.delayed(const Duration(milliseconds: 300));
    return _json({'etag': etag, 'unchanged': true});
  }

  /// A 定时's run by the clock did not start: the feed lists it from its next answer.
  /// A 定时's run failed just now (`failedAt`, as the backend stamps it, unless given; [placed] off: none).
  void failSchedule(Map<String, dynamic> failure) {
    scheduleFailures.add({if (placed) 'failedAt': _now(), ...failure});
    _touch();
  }

  static const _scope = [('projectId', '项目'), ('account', '账号'), ('prompt', '要做的事'), ('check', '先检查'), ('job', '在独立分支上做')];
  Map<String, dynamic> _scheduleLabel(Object? rule) {
    final value = rule is Map ? rule : const {};
    if (value['kind'] == 'once') {
      final at = _onceAt(value);
      return {'label': '一次', 'nextAt': at.toIso8601String()};
    }
    final label = switch (value['kind']) { 'every' => '每隔 ${value['hours']} 小时', 'weekly' => '每周 ${value['time']}', _ => '每天 ${value['time']}' };
    return {'label': label, 'nextAt': currentTime().add(const Duration(hours: 3)).toUtc().toIso8601String()};
  }
  /// A 一次's moment: `inMinutes` / `inHours` from now, or `at` (a clock reading without an offset is read as UTC here).
  static DateTime _onceAt(Map value) {
    if (value['inMinutes'] is int) return currentTime().toUtc().add(Duration(minutes: value['inMinutes'] as int));
    if (value['inHours'] is int) return currentTime().toUtc().add(Duration(hours: value['inHours'] as int));
    final at = '${value['at'] ?? ''}';
    return (DateTime.tryParse(RegExp(r'(Z|[+-]\d\d:\d\d)$').hasMatch(at) ? at : '${at}Z') ?? currentTime()).toUtc();
  }
  /// How the backend names a 定时: its title, else a short stand-in from its prompt (the backend's is cleverer: links, length).
  static String _scheduleName(Map<String, dynamic> item) {
    final title = (item['title'] as String? ?? '').trim();
    return title.isNotEmpty ? title : (item['prompt'] as String? ?? '').split(RegExp('[，。\n]')).first.trim();
  }
  Map<String, dynamic> _withRecent(Map<String, dynamic> item) {
  final runs = item['runs'] as List? ?? const [];
  final on = (item['conversationId'] as String? ?? '').isEmpty ? null : conversations.where((entry) => entry['id'] == item['conversationId']).firstOrNull;
  final rule = item['rule'] is Map ? item['rule'] as Map : const {};
  return {...item, 'title': item['title'] ?? '', 'name': _scheduleName(item), 'recent': runs.sublist(runs.length > 7 ? runs.length - 7 : 0),
    if ((item['conversationId'] as String? ?? '').isNotEmpty) ...{'conversationName': on?['name'] ?? '', if (on == null) 'conversationGone': true},
    if (rule['kind'] == 'once') 'atLocal': '${rule['at']}'.substring(0, 16)};
}

List<String> _scheduleSummary(Map<String, dynamic> item) => (item['conversation'] ?? item['conversationId'] ?? '') != '' ? [
        '什么时候：${_scheduleLabel(item['rule'])['label']}',
        '到点发的话：${(item['prompt'] as String?)?.isNotEmpty == true ? item['prompt'] : '（还没写）'}',
        '在哪做：接着对话「${conversations.where((entry) => entry['id'] == (item['conversation'] ?? item['conversationId'])).firstOrNull?['name'] ?? ''}」',
        (item['rule'] as Map?)?['kind'] == 'once' ? '只触发这一次，发出后就关掉' : '到点就往这个对话发一条，反复触发，直到关掉或删除',
      ] : [
        '什么时候：${_scheduleLabel(item['rule'])['label']}',
        if ((item['check'] as String?)?.isNotEmpty == true) '先检查：${item['check']}（在只读的临时容器里运行）',
        '要做的事：${(item['prompt'] as String?)?.isNotEmpty == true ? item['prompt'] : '（还没写）'}',
        '在哪做：项目 ${item['projectId']}，账号 ${(item['account'] as String?)?.isNotEmpty == true ? item['account'] : '${projects.firstWhere((entry) => entry['id'] == item['projectId'])['type']}-a'}',
        item['job'] == true ? '怎么做：每次在自己的独立分支上做，做完停在分支上，等你在那个对话里说合并或丢掉；领航不合并它' : '怎么做：直接在项目目录里做，不开分支，改动直接留在项目目录里',
        '到点就开一个新对话，反复触发，直到关掉或删除',
      ];

  http.Response _json(Object? value, [int status = 200]) => http.Response.bytes(utf8.encode(jsonEncode(value)), status, headers: {'content-type': 'application/json'});

  /// While set, an answer to a card (`POST lead/asks/<id>`) waits until it is cleared: the moment it is on its way.
  bool holdLeadAnswers = false;

  late final http.Client client = MockClient((request) async {
    final base = request.url.origin;
    if (!reachable.contains(base)) throw http.ClientException('connection refused', request.url);
    received++;
    if (revoked || request.headers['Authorization'] != 'Bearer $token') return _json({'error': 'Invalid backend token'}, 401);
    final path = request.url.path.replaceFirst('/v1/', '');
    arrivals.add('${request.method} $base/$path');
    if (cut.contains(base) && path != 'health') throw http.ClientException('connection closed before the answer', request.url);
    // An upload is the file itself, named in the query.
    final raw = request.headers['Content-Type'] == 'application/octet-stream';
    final body = raw || request.body.isEmpty ? <String, dynamic>{} : (jsonDecode(request.body) as Map).cast<String, dynamic>();
    queries.add(request.url);
    // A slow answer: the request is in (counted above), its answer waits for what [hold] returns.
    if (hold case final slow?) await slow(request.url);
    requests.add({'method': request.method, 'path': path, 'body': body, if (raw) 'name': request.url.queryParameters['name'], if (raw) 'bytes': request.bodyBytes});
    final parts = path.split('/');
    if (path == 'lead/changes' && leadChangesGate != null) await leadChangesGate;
    if (path == 'lead/changes' && leadDown != null) return leadDown!;
    if (request.method == 'POST' && parts.length == 3 && parts[0] == 'lead' && parts[1] == 'asks') {
      while (holdLeadAnswers) { await Future<void>.delayed(const Duration(milliseconds: 20)); }
    }
    switch ((request.method, parts)) {
      case ('GET', ['health']):
        return _json({'service': 'coderfleet-node', 'version': 1});
      case ('GET', ['device']):
        return _json({'id': 'd1', 'name': 'iPhone'});
      case ('GET', ['updates']):
        return updates == null ? _json({'error': 'Not found'}, 404) : _json(updates!);
      case ('GET', ['time-zone']):
        return _json({'zone': timeZone, 'system': timeZone, 'chosen': ''});
      case ('GET', ['projects']):
        return _json(projects);
      case ('GET', ['projects', final id, 'models']):
        // Opus takes 思考强度 levels; Sonnet (here) takes none.
        return _json(id == 'coderfleet' ? [{'id': 'opus', 'label': 'Opus', 'efforts': [{'id': 'low', 'label': '低'}, {'id': 'high', 'label': '高'}]}, {'id': 'sonnet', 'label': 'Sonnet'}] : []);
      case ('GET', ['conversations', final id, 'job']):
        return _json({'job': jobs[id], 'earlier': []});
      case ('GET', ['projects', _, 'job-support']):
        return _json({'supported': jobUnsupported.isEmpty, 'reason': jobUnsupported});
      case ('GET', ['projects', _, 'commands']):
        return _json(commands);
      case ('GET', ['conversations']):
        return _json(conversations.where((row) => row['archived'] != true).toList());
      case ('GET', ['conversations', 'changes']):
        _advance();
        final limit = int.tryParse(request.url.queryParameters['limit'] ?? '') ?? conversations.length, q = request.url.queryParameters['q'] ?? '';
        final found = conversations.where((item) => item['archived'] != true && '${item['name']} ${item['projectId']}'.toLowerCase().contains(q)).toList();
        final etag = 'v$_version-$limit-$q';
        if (request.url.queryParameters['since'] == etag) return _unchanged(request, etag);
        // Like the backend: 置顶 first, then 轮到谁 (what waits for the user, what is at work, the rest) when the conversations say it;
        // else, as an older backend did, the ones flagged as waiting first.
        final says = found.any((item) => item.containsKey('turn'));
        final pinned = found.where((item) => item['pinned'] == true);
        final unpinned = found.where((item) => item['pinned'] != true);
        final ordered = says
            ? [...pinned, for (final turn in ['you', 'ai', '']) ...unpinned.where((item) => (item['turn'] ?? '') == turn)]
            : [...pinned, ...unpinned.where((item) => item['attention'] == true), ...unpinned.where((item) => item['attention'] != true)];
        // As the backend tells the Apps for their notifications, on its clock (`now`): the newest turn, when it ended,
        // since when the conversation waits ([placed] off: an older backend, which says none of it).
        _stamp();
        Map<String, dynamic> told(Map<String, dynamic> row) {
          final seen = _turnsSeen[row['id']];
          if (!placed || seen == null) return row;
          // `waitingId`: the request it waits on (the backend's askedId), what an approval's notification buttons settle.
          final asked = (turns[row['id']] ?? const []).where((turn) => turn['permission'] is Map).lastOrNull?['permission'] as Map?;
          return {'turnId': '${row['id']}:${seen.run}', 'endedAt': seen.endedAt, 'waitingSince': seen.waitingSince,
            if (row['attention'] == true && asked != null) 'waitingId': asked['id'], ...row};
        }
        return _json({'etag': etag, 'conversations': [for (final row in ordered.take(limit)) told(row)], 'total': found.length, 'scheduleFailures': scheduleFailures,
          'taskNotices': taskNotices, 'leadNotices': leadNotices, if (placed) 'now': _now()});
      // `recent`: the latest 7 runs, oldest first, as the backend marks them in the list.
      case ('GET', ['schedules']):
        return _json([for (final item in schedules) _withRecent(item)]);
      case ('GET', ['schedules', final id]):
        final item = schedules.where((entry) => entry['id'] == id).firstOrNull;
        return item == null ? _json({'error': '这个定时不存在'}, 404) : _json({..._withRecent(item), 'runs': [...(item['runs'] as List? ?? const [])].reversed.toList()});
      case ('POST', ['schedules', 'preview']):
        final before = schedules.where((entry) => entry['id'] == body['id']).firstOrNull;
        final next = {...?before, for (final entry in body.entries) if (entry.key != 'id') entry.key: entry.value};
        final changes = before == null ? <String>[] : [for (final (key, word) in _scope) if ('${next[key]}' != '${before[key]}') word];
        return _json({..._scheduleLabel(next['rule']), if ((next['prompt'] as String? ?? '').trim().isNotEmpty) 'name': _scheduleName(next), 'summary': _scheduleSummary(next), 'changes': changes, 'confirm': before == null || changes.isNotEmpty,
          'checkHint': '退出 0 才开始；退出 1 表示这次不用做；其他都算出错，会通知你'});
      case ('POST', ['schedules']):
        if (body['confirmed'] != true) return _json({'error': '新建定时要先看过它做什么、能做什么，再确认'}, 409);
        // 接着某个对话: its project and account are the conversation's, with no branch of its own.
        final on = (body['conversation'] as String? ?? '').isEmpty ? null : conversations.firstWhere((entry) => entry['id'] == body['conversation']);
        final project = projects.firstWhere((entry) => entry['id'] == (on?['projectId'] ?? body['projectId']));
        final rule = body['rule'] is Map && (body['rule'] as Map)['kind'] == 'once' ? {'kind': 'once', 'at': _onceAt(body['rule'] as Map).toIso8601String()} : body['rule'];
        final item = <String, dynamic>{'id': 's${_id()}', 'title': (body['title'] as String? ?? '').trim(), 'projectId': project['id'], 'account': on != null ? '' : (body['account'] as String?)?.isNotEmpty == true ? body['account'] : '${project['type']}-a',
          'prompt': body['prompt'], 'check': body['check'] ?? '', 'rule': rule, 'job': on == null && body['job'] == true, 'enabled': true, 'busy': false,
          'conversationId': on?['id'] ?? '', 'nextAt': currentTime().add(const Duration(hours: 3)).toUtc().toIso8601String(), 'last': null, 'runs': <Map<String, dynamic>>[]};
        item.addAll({..._scheduleLabel(item['rule']), 'summary': _scheduleSummary(item)});
        schedules.add(item);
        return _json(_withRecent(item), 201);
      case ('PUT', ['schedules', final id]):
        final item = schedules.where((entry) => entry['id'] == id).firstOrNull;
        if (item == null) return _json({'error': '这个定时不存在'}, 404);
        final changes = [for (final (key, word) in _scope) if (body.containsKey(key) && '${body[key]}' != '${item[key]}') word];
        if (changes.isNotEmpty && body['confirmed'] != true) return _json({'error': '改了${changes.join('、')}，要先看过再确认'}, 409);
        for (final entry in body.entries) { if (entry.key != 'confirmed') item[entry.key] = entry.value; }
        item.addAll({..._scheduleLabel(item['rule']), 'summary': _scheduleSummary(item)});
        return _json(_withRecent(item));
      case ('DELETE', ['schedules', final id]):
        schedules.removeWhere((entry) => entry['id'] == id);
        return _json({'removed': true});
      case ('POST', ['schedules', final id, 'run']):
        final item = schedules.firstWhere((entry) => entry['id'] == id);
        // A check that says no (as the backend does with exit 1): no conversation, said at once, kept with what it printed.
        if (item['check'] == 'exit 1') {
          final held = {'at': currentTime().toUtc().toIso8601String(), 'result': 'held', 'manual': true,
            'check': {'command': 'exit 1', 'exitCode': 1, 'ms': 1200, 'timedOut': false, 'output': '昨天没有新提交'},
            'outcome': {'text': '条件没满足，没开对话', 'tone': '', 'dot': '', 'link': false}};
          (item['runs'] as List).add(held);
          item['last'] = held;
          return _json({'error': '没跑：条件没满足（检查退出 1），没开对话\n昨天没有新提交'}, 409);
        }
        final opened = conversation(item['projectId'] as String, item['prompt'] as String)..['schedule'] = item['label'];
        final run = {'at': currentTime().toUtc().toIso8601String(), 'result': 'started', 'manual': true, 'conversationId': opened['id'], 'name': opened['name'],
          'outcome': {'text': '在做', 'tone': '', 'dot': 'busy', 'link': true}};
        (item['runs'] as List).add(run);
        item['last'] = run;
        return _json({'conversationId': opened['id'], 'schedule': item});
      case ('POST', ['conversations']):
        return _json(conversation(body['projectId'] as String, '新对话', status: '')..addAll({'account': ?body['account']}), 201);
      case ('PUT', ['conversations', final id]):
        final target = conversations.firstWhere((item) => item['id'] == id);
        if (body['archived'] is bool) {
          target['archived'] = body['archived'];
          if (body['archived'] == true) target.remove('pinned');
        } else if (body['pinned'] is bool) {
          if (body['pinned'] == true && target['archived'] == true) return _json({'error': '已归档的对话不能置顶，请先取消归档'}, 409);
          if (body['pinned'] == true) {
            target['pinned'] = true;
          } else {
            target.remove('pinned');
          }
        } else if (body['name'] is String) {
          target['name'] = body['name'];
        }
        _touch();
        return _json({'id': id, if (target['pinned'] == true) 'pinned': true});
      case ('GET', ['conversations', final id, 'changes']):
        _advance();
        final etag = 'v$_version';
        if (request.url.queryParameters['since'] == etag) return _unchanged(request, etag);
        final all = turns[id] ?? [], last = int.tryParse(request.url.queryParameters['last'] ?? '') ?? all.length;
        final list = all.sublist(all.length > last ? all.length - last : 0);
        return _json({'etag': etag, 'full': true, 'order': [for (final turn in list) turn['id']], 'turns': list, 'followUps': followUps[id] ?? [], 'earlier': all.length - list.length});
      case ('GET', ['search']):
        return _json(_search(request.url.queryParameters));
      // A window around a search hit (around=) or the page after one (after=), as the backend cuts it: at most 50.
      case ('GET', ['conversations', final id, 'turns']) when request.url.queryParameters.keys.any((key) => key == 'around' || key == 'after'):
        final all = turns[id] ?? [], parameters = request.url.queryParameters, around = parameters['around'];
        final end = all.indexWhere((turn) => turn['id'] == parameters['before']), at = all.indexWhere((turn) => turn['id'] == (around ?? parameters['after']));
        if (end < 0 || at < 0) return _json({'error': 'Turn not found'}, 404);
        if (at >= end) return _json({'error': 'must come before'}, 400);
        final size = min(int.tryParse(parameters['limit'] ?? '') ?? 10, 50);
        final first = around != null ? max(0, min(at - size ~/ 4, end - size)) : at + 1, last = min(end, first + size);
        return _json({'turns': all.sublist(first, last), 'earlier': first, 'gap': end - last});
      case ('GET', ['conversations', final id, 'turns']):
        final all = turns[id] ?? [], end = all.indexWhere((turn) => turn['id'] == request.url.queryParameters['before']);
        if (end < 0) return _json({'error': 'Turn not found'}, 404);
        final start = end - (int.tryParse(request.url.queryParameters['limit'] ?? '') ?? end);
        return _json({'turns': all.sublist(start < 0 ? 0 : start, end), 'earlier': start < 0 ? 0 : start});
      case ('POST', ['conversations', final id, 'turns']):
        final prompt = body['prompt'] as String, images = (body['images'] as List).cast<String>();
        final running = turns[id]!.where((turn) => turn['status'] == 'running').firstOrNull;
        if (running == null) {
          final turn = _start(id, prompt, images, body['model'] as String? ?? '');
          if (body['effort'] != null) turn['requestedEffort'] = body['effort'];
          final summary = conversations.firstWhere((item) => item['id'] == id);
          if (summary['name'] == '新对话') summary['name'] = prompt;
          if (body['job'] == true) {
            summary['job'] = 'open';
            jobs[id] = {'id': _id(), 'state': 'open', 'branch': 'cf/${_id()}'};
          }
          return _json({'delivered': 'turn', 'turn': turn});
        }
        if ((running['capabilities'] as List).contains('message')) {
          (running['blocks'] as List).add({'kind': 'user', 'text': prompt, 'images': images, 'at': currentTime().toUtc().toIso8601String()});
          _touch();
          return _json({'delivered': 'message'});
        }
        final item = {'id': _id(), 'text': prompt, 'images': images, 'createdAt': currentTime().toUtc().toIso8601String()};
        (followUps[id] ??= []).add(item);
        _touch();
        return _json({'delivered': 'queued', 'followUp': item});
      case ('DELETE', ['conversations', final id, 'follow-ups', final item]):
        followUps[id]?.removeWhere((entry) => entry['id'] == item);
        _touch();
        return _json({'removed': true});
      case ('POST', ['lead', 'uploads']) when lead != null:
        final path = '/lead/uploads/${_id()}a1b2-${request.url.queryParameters['name']}';
        uploads[path] = base64Encode(request.bodyBytes);
        return _json({'path': path});
      case ('GET', ['lead', 'uploads', final file]) when lead != null:
        final data = uploads.entries.where((entry) => entry.key.startsWith('/lead/uploads/') && entry.key.endsWith(Uri.decodeComponent(file))).firstOrNull?.value;
        return _upload(Uri.decodeComponent(file), data, request.url);
      case ('POST', ['projects', _, 'uploads']):
        final path = '/workspace/.coderfleet-uploads/${_id()}a1b2-${request.url.queryParameters['name']}';
        uploads[path] = base64Encode(request.bodyBytes);
        return _json({'path': path});
      case ('GET', ['projects', _, 'uploads', final file]):
        final data = uploads.entries.where((entry) => entry.key.endsWith(Uri.decodeComponent(file))).firstOrNull?.value;
        return _upload(Uri.decodeComponent(file), data, request.url);
      case ('GET', ['turns', final turnId, 'tools', final toolId]):
        final turn = turns.values.expand((list) => list).firstWhere((item) => item['id'] == turnId);
        final tool = (turn['tools'] as List).cast<Map<String, dynamic>>().firstWhere((item) => item['id'] == Uri.decodeComponent(toolId));
        return _json({'id': tool['id'], 'title': tool['title'], 'status': tool['status'], 'input': tool['input'] ?? {}, 'output': tool['output'] ?? '', 'images': tool['images'] ?? []});
      case ('GET', ['turns', _, 'files']):
        final path = request.url.queryParameters['path'] ?? '';
        final bytes = sentFiles[path] ?? utf8.encode('file');
        if (request.url.queryParameters['download'] == '1') return _downloadBytes(bytes, path.split('/').last);
        if (request.url.queryParameters['preview'] == '1') return _json(_preview(path.split('/').last, bytes, request.url));
        return _json({'name': path.split('/').last, 'size': bytes.length, 'data': base64Encode(bytes)});
      case ('GET', ['lead', 'archive']) when lead != null:
        final path = request.url.queryParameters['path'] ?? '';
        final bytes = archivedFiles[path];
        if (bytes == null) return _json({'error': '归档里没有这个文件'}, 404);
        if (request.url.queryParameters['download'] == '1') return _downloadBytes(bytes, path.split('/').last);
        if (request.url.queryParameters.containsKey('preview')) return _json(_preview(path.split('/').last, bytes, request.url));
        return _json({'name': path.split('/').last, 'size': bytes.length, 'data': base64Encode(bytes)});
      case ('GET', ['lead', 'files']) when lead != null:
        final path = request.url.queryParameters['path'] ?? '';
        final bytes = leadFiles[path];
        if (bytes == null) return _json({'error': '没有这个文件'}, 404);
        if (request.url.queryParameters['download'] == '1') return _downloadBytes(bytes, path.split('/').last);
        if (request.url.queryParameters.containsKey('preview')) return _json(_preview(path.split('/').last, bytes, request.url));
        return _json({'name': path.split('/').last, 'size': bytes.length, 'data': base64Encode(bytes)});
      case ('GET', ['system-llm']):
        return _json({'configured': translation, 'provider': 'openai', 'model': 'demo'});
      case ('POST', ['translate']):
        return _json({'translated': '译：${body['text']}', 'cached': false});
      case ('POST', ['conversations', final id, 'fork']):
        final source = conversations.firstWhere((item) => item['id'] == id);
        final child = conversation(source['projectId'] as String, '${source['name']}（分叉）');
        final list = turns[id]!;
        final upTo = list.indexWhere((turn) => turn['id'] == body['turnId']);
        turns[child['id'] as String] = [for (final turn in list.take(upTo + 1)) {...turn, 'inherited': true}];
        return _json(child);
      case ('POST', ['turns', final turnId, 'permission']):
        final turn = turns.values.expand((list) => list).firstWhere((item) => item['id'] == turnId);
        final allowed = body['decision'] == 'allow' || body['answers'] != null;
        final toolId = (turn['permission'] as Map)['toolId'];
        for (final tool in (turn['tools'] as List).cast<Map<String, dynamic>>()) {
          if (tool['id'] == toolId) tool['status'] = allowed ? 'completed' : 'denied';
        }
        turn.remove('permission');
        conversations.firstWhere((item) => turns[item['id']]!.contains(turn))['attention'] = false;
        pending[turnId] = 0;
        _touch();
        return _json({'accepted': true});
      case ('POST', ['lead', 'board']) when boardAction != null && lead != null:
        final id = boardAction!(body);
        final extra = boardExtra?.call(body);
        _touch();
        return _json({'id': id, ...?extra, ...lead!, 'items': leadItems});
      case ('GET', ['lead', 'changes']) when lead != null:
        final etag = 'l$_version';
        if (request.url.queryParameters['since'] == etag) return _unchanged(request, etag);
        final open = leadItems.where((item) => item['type'] == 'ask' && item['resolved'] == null && item['dismissed'] != true).length;
        // Like the backend: 记住？ rows not settled yet, all of them; a settled one says how (`done`) in the thread.
        final remembering = leadItems.where((item) => item['type'] == 'remember' && item['done'] == null).toList();
        return _json({'etag': etag, ...lead!, 'waiting': open, 'items': leadItems, 'earlier': leadOlder.length, 'remembering': remembering, 'knowledge': 'k$_knowledge'});
      case ('GET', ['lead', 'earlier']) when lead != null:
        final before = request.url.queryParameters['before'];
        final at = before == leadItems.firstOrNull?['id'] ? leadOlder.length : leadOlder.indexWhere((item) => item['id'] == before);
        if (at < 0) return _json({'error': '这一条已经不在领航的记录里了'}, 409);
        final from = at < 2 ? 0 : at - 2;
        return _json({'items': leadOlder.sublist(from, at), 'earlier': from});
      case ('POST', ['lead', 'messages']) when lead != null:
        if (leadSendGate != null) await leadSendGate;
        if (leadSendFailure != null) return leadSendFailure!;
        final files = (body['attachments'] as List? ?? const []).cast<String>();
        // Like the backend: only files uploaded to 领航 go with its messages.
        if (files.any((path) => !uploads.containsKey(path) || !path.startsWith('/lead/uploads/'))) return _json({'error': '附件不在领航里'}, 400);
        if ('${body['text']}'.trim().isEmpty && files.isEmpty) return _json({'error': '写点什么再发'}, 409);
        final item = {'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'user', 'text': '${body['text']}'.trim(),
          if (body['channel'] != null) 'channel': body['channel'], if (leadQueued) 'queued': true, if (files.isNotEmpty) 'attachments': files};
        leadItems.add(item);
        _touch();
        if (leadSendLosesAnswer) throw http.ClientException('connection closed before the answer', request.url);
        return _json({'item': item});
      case ('POST', ['lead', 'asks', final id]) when lead != null:
        final ask = leadItems.where((item) => item['id'] == id && item['type'] == 'ask').firstOrNull;
        if (ask == null || ask['resolved'] != null) return _json({'error': '这张卡片已经处理过了'}, 409);
        // Like the backend: 按建议办 (`follow`) sends 领航's view on the card as the answer; its view of the thread then marks the card
        // `follow` and gives that view alone as the answer (lead.ts `shownResolution`).
        final follow = body['follow'] == true;
        final answer = follow ? ask['lean'] as String? ?? '' : body['answer'] as String? ?? '', answers = (body['answers'] as Map?)?.cast<String, String>();
        // Like the backend: 按建议办 only on a card that takes words, has a view, and gives no answer of its own but 我去看.
        if (follow && (ask['free'] != true || (ask['lean'] as String? ?? '').isEmpty || (ask['options'] as List? ?? const []).any((option) => option != '我去看'))) {
          return _json({'error': '这张卡片没有可以直接照办的建议'}, 409);
        }
        // Like the backend: a tool card takes only its own answers; 批准调用 makes the call, which leaves its line.
        if (ask['kind'] == 'tool' && !(ask['options'] as List? ?? const []).contains(answer)) return _json({'error': '这张卡片只能选「批准调用」或「取消」'}, 409);
        if (ask['kind'] == 'tool' && answer == '批准调用') {
          final call = (ask['tool'] as Map).cast<String, dynamic>();
          leadItems.add({'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'tool', 'server': call['server'], 'serverName': call['serverName'],
            'tool': call['name'], 'args': jsonEncode(call['args']), 'ok': true, 'size': 12, 'by': 'approved'});
        }
        // Like the backend: an approval takes only its two words, a question needs its picks.
        if (ask['kind'] == 'approval' && answer != '批准' && answer != '拒绝') return _json({'error': '这张卡片只能选「批准」或「拒绝」'}, 409);
        if (ask['kind'] == 'question' && (answers == null || answers.isEmpty)) return _json({'error': '先选一个答案'}, 409);
        if (ask['kind'] != 'approval' && answers == null && answer.trim().isEmpty) return _json({'error': '写点什么再发'}, 409);
        // Like the backend: what the card's tick offers goes only with the answer it belongs to, and a note says so. An approval's rule
        // with 批准; a job's 以后直接合 (the project's merge rule) with 收下并合并; a finished turn's rule with any answer of the user's but 我去看.
        final ticked = body['rule'] == true;
        final limits = ticked && ask['kind'] == 'job' ? ask['limits'] as Map? : null;
        final rule = ticked && ask['kind'] != 'job' ? ask['rule'] as String? ?? '' : '';
        if (ticked && ask['kind'] == 'job' && (answer != '收下并合并' || limits == null)) return _json({'error': '只有收下并合并的时候，才能勾「以后直接合」'}, 409);
        if (ticked && ask['kind'] == 'finished' && (rule.isEmpty || answer == '我去看')) return _json({'error': '回答这件事的时候，才能把它记成以后直接这么办的规矩'}, 409);
        if (ticked && ask['kind'] != 'job' && ask['kind'] != 'finished' && (ask['kind'] != 'approval' || answer != '批准' || rule.isEmpty)) return _json({'error': '只有批准这个操作的时候，才能把它记成以后直接批的规矩'}, 409);
        ask['resolved'] = {'answer': answers == null ? answer : answers.values.join('；'), 'by': 'user', 'at': currentTime().toUtc().toIso8601String(), if (follow) 'follow': true};
        if (limits != null) {
          final raised = (lead!['limits'] ??= <Map<String, dynamic>>[]) as List;
          raised.add(<String, dynamic>{'projectId': ask['projectId'], 'files': limits['files'], 'lines': limits['lines']});
          leadItems.add({'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'note', 'text': '项目 ${ask['projectId']} 以后复审通过、不删文件、不超过 ${limits['files']} 个文件和 ${limits['lines']} 行的，我直接合。「规矩」里可以改回去。'});
        }
        if (rule.isNotEmpty) {
          leadRules += '- $rule\n';
          _knowledge++;
          leadItems.add({'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'note', 'text': '记下了一条规矩：$rule'});
        }
        // Like the backend's list: a conversation waits while a card of its own does, or once the user said 我去看
        // (until it is dealt with there, see [settleThere]); answered otherwise, it goes on.
        final rows = (lead!['watching'] as List).cast<Map<String, dynamic>>();
        final row = rows.where((item) => item['id'] == ask['conversationId']).firstOrNull;
        if (answer == '我去看') {
          if (row == null) {
            rows.insert(0, {'id': ask['conversationId'], 'name': ask['conversation'], 'projectId': ask['projectId'], 'account': '', 'status': 'waiting', 'note': '等你 · 有事要你定', 'at': ask['at']});
          } else {
            row..['status'] = 'waiting'..['note'] = '等你 · 有事要你定';
          }
        } else if (row != null && row['status'] == 'waiting' &&
            !leadItems.any((item) => item['type'] == 'ask' && item['resolved'] == null && item['conversationId'] == ask['conversationId'])) {
          row..['status'] = 'running'..['note'] = ''..['at'] = '';
        }
        _touch();
        return _json({'accepted': true});
      case ('POST', ['lead', 'dismiss']):
        // Like the backend: only the reminder shown (a failed turn, a job done) is waved off; it goes back with the others at rest.
        final id = body['conversation'], reminder = '${body['reminder'] ?? ''}';
        final listed = conversations.where((item) => item['id'] == id).firstOrNull;
        final row = (lead?['watching'] as List?)?.cast<Map<String, dynamic>>().where((item) => item['id'] == id).firstOrNull;
        if (reminder.isEmpty || (listed?['reminder'] ?? row?['reminder']) != reminder) return _json({'error': '这一条要你处理，不能只点「我知道了」'}, 409);
        dismissed.add(id as String);
        listed?..['attention'] = false..remove('reminder');
        if (row != null) {
          (lead!['watching'] as List).remove(row);
          lead!['rest'] = (lead!['rest'] as int? ?? 0) + 1;
        }
        for (final item in leadItems) {
          if (item['type'] == 'ask' && item['conversationId'] == id && (item['kind'] == 'failed' || item['kind'] == 'job')) item['dismissed'] = true;
        }
        _touch();
        return _json({'dismissed': true});
      // 这几件都按建议办, like the backend: each card marked `advised` is answered; the rest are said to be left.
      case ('POST', ['lead', 'follow']) when lead != null:
        final done = <String>[], left = <Map<String, dynamic>>[];
        for (final id in (body['ids'] as List? ?? const []).cast<String>()) {
          final ask = leadItems.where((item) => item['id'] == id && item['type'] == 'ask' && item['resolved'] == null).firstOrNull;
          if (ask == null || ask['advised'] != true) { left.add({'id': id, 'error': ask == null ? '这张卡片已经处理过了' : '这张卡片没有可以直接照办的建议'}); continue; }
          final given = (ask['options'] as List? ?? const []).cast<String>().where((option) => option != '我去看').toList();
          ask['resolved'] = {'answer': given.isEmpty ? ask['lean'] : given.first, 'by': 'user', 'at': currentTime().toUtc().toIso8601String(), if (given.isEmpty) 'follow': true};
          done.add(id);
        }
        _touch();
        return _json({'done': done, 'left': left});
      // 规矩、记忆、打法, like the backend: read whole; a save names the version it was written against and is refused when the text
      // is another by now, or too long.
      case ('POST', ['lead', 'recall']) when leadRecall != null:
        return _json(leadRecall!);
      case ('POST', ['lead', 'recall', 'review']) when leadRecall != null && body['action'] == 'decline':
        leadRecall = {...leadRecall!, 'candidates': 0, 'pending': []};
        touchKnowledge();
        return _json(_knowledgeView);
      case ('GET', ['lead', 'knowledge']) when lead != null:
        return _json(_knowledgeView);
      case ('PUT', ['lead', 'knowledge', final kind]) when lead != null && (kind == 'rules' || kind == 'memory'):
        final name = kind == 'rules' ? '规矩' : '记忆', now = kind == 'rules' ? leadRules : leadMemory, limit = kind == 'rules' ? 8000 : 16000;
        if (body['text'] is! String || body['base'] is! String) return _json({'error': 'Invalid text'}, 400);
        final text = _stored(body['text'] as String);
        if (body['base'] != versionOf(now)) return _json({'error': '「$name」刚被改过（另一台设备，或领航自己加了一条）：这次没存。先看最新的，再把你的改动加上去'}, 409);
        if (text.length > limit) return _json({'error': '「$name」最多 $limit 字，现在 ${text.length} 字：精简后再存'}, 409);
        if (kind == 'rules') { leadRules = text; leadRulesOutside = false; } else { leadMemory = text; }
        touchKnowledge();
        return _json(_knowledgeView);
      case ('PUT', ['lead', 'knowledge', 'playbook']) when lead != null:
        final slug = body['slug'] as String? ?? '', base = body['base'] as String? ?? '';
        final found = leadPlaybooks.where((item) => item['slug'] == slug).firstOrNull;
        if (body['remove'] == true) {
          if (found == null) return _json({'error': '这套打法已经不在了'}, 409);
          if (base != versionOf(found['text']!)) return _json({'error': '这套打法刚被改过：没删。先看最新的'}, 409);
          leadPlaybooks.remove(found);
        } else {
          final text = _stored(body['text'] as String? ?? ''), title = _titleOf(text);
          if (title.isEmpty) return _json({'error': '打法要有名字：第一行写「# 名字」'}, 409);
          if (base != (found == null ? '' : versionOf(found['text']!))) return _json({'error': found == null ? '这套打法已经删了：这次没存' : '这套打法刚被改过：这次没存。先看最新的，再把你的改动加上去'}, 409);
          if (leadPlaybooks.any((item) => item != found && item['title'] == title)) return _json({'error': '已经有一套打法叫「$title」了：换个名字'}, 409);
          if (found != null) { found..['title'] = title..['text'] = text; } else { leadPlaybooks.add({'slug': title.replaceAll(RegExp(r'[^\p{L}\p{N}_]+', unicode: true), '-'), 'title': title, 'text': text}); }
        }
        touchKnowledge();
        return _json(_knowledgeView);
      // 记住？, like the backend: keep it (its line goes to 记忆 or 规矩, a drafted playbook is kept as one) or wave it off; once.
      case ('POST', ['lead', 'remember', final id]) when lead != null:
        final row = leadItems.where((item) => item['id'] == id && item['type'] == 'remember').firstOrNull;
        if (row == null) return _json({'error': '找不到这条'}, 409);
        if (row['done'] != null) return _json({'error': '这条已经定过了'}, 409);
        if (body['action'] == 'skip') {
          row['done'] = 'skipped';
        } else if (body['action'] == 'save') {
          final text = row['text'] as String;
          switch (row['target']) {
            case 'rules': leadRules += '- $text\n';
            case 'playbook': leadPlaybooks.add({'slug': _titleOf(text), 'title': _titleOf(text), 'text': text});
            default: _remember(text + ((row['why'] as String? ?? '').isEmpty ? '' : '（因为：${row['why']}）'), row['project'] as String? ?? '');
          }
          _knowledge++;
          row['done'] = 'saved';
        } else {
          return _json({'error': 'action 只能是 save 或 skip'}, 409);
        }
        _touch();
        return _json({...lead!, 'items': leadItems});
      // Outside tools from the phone, like the backend: a tool's tier, switching a server off, or removing it; never adding or switching one on.
      case ('POST', ['lead', 'tools', 'revoke']) when lead != null:
        if (!const {'tier', 'disable', 'remove'}.contains(body['action'])) return _json({'error': '手机上只能改档位、停用或删除外部工具'}, 409);
        final servers = ((lead!['tools'] ??= <Map<String, dynamic>>[]) as List).cast<Map<String, dynamic>>();
        final server = servers.where((item) => item['id'] == body['id']).firstOrNull;
        if (server == null) return _json({'error': '没有这个外部工具'}, 409);
        switch (body['action']) {
          case 'remove':
            servers.remove(server);
          case 'disable':
            server['enabled'] = false;
          case 'tier':
            if (!const {'off', 'read', 'ask'}.contains(body['tier'])) return _json({'error': '档位只能是 off、read、ask'}, 409);
            final tool = (server['tools'] as List).cast<Map<String, dynamic>>().where((item) => item['name'] == body['tool']).firstOrNull;
            if (tool == null) return _json({'error': '没有这个工具：${body['tool']}'}, 409);
            tool['tier'] = body['tier'];
        }
        // A card waiting on a tool taken away is closed.
        for (final ask in leadItems) {
          if (ask['type'] != 'ask' || ask['kind'] != 'tool' || ask['resolved'] != null) continue;
          final call = (ask['tool'] as Map).cast<String, dynamic>();
          if (call['server'] != server['id']) continue;
          final tool = (server['tools'] as List).cast<Map<String, dynamic>>().where((item) => item['name'] == call['name']).firstOrNull;
          if (!servers.contains(server) || server['enabled'] == false || tool == null || tool['tier'] == 'off') {
            ask['resolved'] = {'answer': '', 'by': 'elsewhere', 'at': currentTime().toUtc().toIso8601String()};
          }
        }
        _touch();
        return _json({...lead!, 'items': leadItems});
      // Words not read yet: moved between 插话 and 排队, or taken back (the line stays, empty, marked so).
      case ('POST', ['lead', 'messages', final id, 'route']) when lead != null:
        final line = leadItems.where((item) => item['id'] == id && item['type'] == 'user').firstOrNull;
        if (line == null) return http.Response('{"error":"这句话已经在办了"}', 409);
        final steer = (body as Map)['to'] == 'steer';
        line..remove('queued')..remove('steering');
        if (steer) { line['steering'] = true; } else { line['queued'] = true; }
        _touch();
        return _json({'item': line});
      case ('DELETE', ['lead', 'messages', final id]) when lead != null:
        final line = leadItems.where((item) => item['id'] == id && item['type'] == 'user').firstOrNull;
        if (line == null) return http.Response('{"error":"这句话已经在办了，收不回来"}', 409);
        final text = line['text'];
        line..remove('queued')..remove('steering')..['text'] = ''..['withdrawn'] = true;
        _touch();
        return _json({'text': text, 'attachments': []});
      case ('DELETE', ['lead', 'limits', final project]) when lead != null:
        (lead!['limits'] as List?)?.removeWhere((item) => (item as Map)['projectId'] == Uri.decodeComponent(project));
        _touch();
        return _json(lead!);
      case ('POST', ['lead', 'undo', final id]) when lead != null:
        final did = leadItems.where((item) => item['id'] == id && item['type'] == 'did').firstOrNull;
        if (did == null || did['undo'] != 'stop' || did['undone'] == true) return _json({'error': '这一轮已经结束了，撤不回了'}, 409);
        did..['undone'] = true..['undo'] = '';
        _touch();
        return _json({'accepted': true});
      case ('POST', ['turns', final turnId, 'cancel']):
        final turn = turns.values.expand((list) => list).firstWhere((item) => item['id'] == turnId);
        turn['status'] = 'cancelled';
        pending.remove(turnId);
        // Like the backend: 领航's list says so until the turn is over.
        for (final row in (lead?['watching'] as List? ?? const []).cast<Map<String, dynamic>>()) {
          if (row['turn'] == turnId) row..['stopping'] = true..['note'] = '正在停下';
        }
        _touch();
        return _json({'accepted': true});
      // Which model 领航 takes; like the backend, only one of the names it lists.
      case ('PUT', ['lead', 'model']) when lead != null:
        // 思考量 goes the same way, alone or with the model.
        if (body.containsKey('thinking')) {
          if (!(lead!['thinkingLevels'] as List? ?? const []).any((level) => level is Map && level['id'] == body['thinking'])) return _json({'error': '思考量只能是 关、低、中、高'}, 400);
          lead!['thinking'] = body['thinking'];
        }
        // The daily cap too: a number of USD from 0 (none) up.
        if (body.containsKey('spendCap')) {
          final cap = body['spendCap'];
          if (cap is! num || cap < 0 || cap > 10000) return _json({'error': '每天的花费上限填 0 到 10000 之间的美元数，0 是不设上限'}, 400);
          (lead!['spend'] as Map)['cap'] = cap;
        }
        // 巡查 and 简报时间 too: a switch, and a time of day or nothing.
        if (body.containsKey('patrol')) {
          if (body['patrol'] is! bool) return _json({'error': 'Invalid setting'}, 400);
          lead!['patrol'] = body['patrol'];
        }
        if (body.containsKey('briefAt')) {
          final time = body['briefAt'];
          if (time is! String || (time.isNotEmpty && !RegExp(r'^([01]\d|2[0-3]):[0-5]\d$').hasMatch(time))) return _json({'error': '简报时间写成 09:00 这样的时间；留空就是不发'}, 400);
          lead!['briefAt'] = time;
        }
        if (!body.containsKey('model')) { _touch(); return _json(lead!); }
        final name = body['model'] as String? ?? '';
        if (name.isNotEmpty && !(lead!['names'] as List? ?? const []).contains(name)) return _json({'error': '没有这个模型：$name'}, 400);
        lead!['chosen'] = name;
        _touch();
        return _json(lead!);
      case ('POST', ['lead', 'ui', 'live']) when lead != null:
        final reply = leadUiLive?.call(body) ?? {
          'id': 'live-${body['source'] ?? 'spend_trends'}',
          'type': 'live',
          'source': body['source'] ?? 'spend_trends',
          'title': '近期 Token 与花费趋势',
          'resolvedAt': _now(),
          'blocks': <Map<String, dynamic>>[],
        };
        return _json(reply);
      // 停止 for a run the view named: the one on the user's words (`run`), or one going on for an event (`going`). It ends;
      // an event's hands its conversation to the user.
      case ('POST', ['lead', 'stop']) when lead != null:
        final run = body['run'];
        final going = (lead!['going'] as List? ?? const []).cast<Map<String, dynamic>>();
        final event = going.where((item) => item['run'] == run).firstOrNull;
        if (event != null) {
          going.remove(event);
          if (going.isEmpty && lead!['run'] == null) lead!['working'] = null;
          leadItems.add({'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'ask', 'kind': 'finished', 'conversationId': event['conversationId'], 'conversation': event['conversation'],
            'projectId': event['projectId'], 'turnId': '', 'asked': '这一轮结束了，它的回答里有事等你', 'quote': '', 'why': '你让我停下了，这件你来', 'lean': '', 'options': ['我去看'], 'free': true,
            'evidence': <Map<String, dynamic>>[], 'resolved': null, 'steps': event['steps']});
          _touch();
          return _json({'stopped': true});
        }
        if (run != lead!['run']) return _json({'stopped': false});
        lead!.addAll({'run': null, 'working': going.isEmpty ? null : going.first['conversation'], 'draft': '', 'step': ''});
        leadItems.add({'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'note', 'text': '已停止'});
        _touch();
        return _json({'stopped': true});
    }
    return _json({'error': 'Unknown API endpoint'}, 404);
  });

  /// What the user went to look at (我去看) was dealt with in the conversation itself: it no longer waits, and is at rest.
  void settleThere(String conversationId) {
    final rows = (lead!['watching'] as List).cast<Map<String, dynamic>>();
    if (rows.any((item) => item['id'] == conversationId)) {
      rows.removeWhere((item) => item['id'] == conversationId);
      lead!['rest'] = (lead!['rest'] as int? ?? 0) + 1;
    }
    _touch();
  }

  /// 领航 on, following two projects: its thread holds the user's words, its answers, what it settled and one card of each kind.
  /// Returns the conversations it names, by a short key.
  Map<String, Map<String, dynamic>> seedLead() {
    final now = currentTime();
    final login = conversation('reminis-app', '修登录页', status: 'running', updatedAt: now.subtract(const Duration(minutes: 2)));
    final port = conversation('coderfleet', '端口读环境变量', attention: true, updatedAt: now.subtract(const Duration(minutes: 1)));
    final docs = conversation('coderfleet', '补文档', status: 'failed', updatedAt: now.subtract(const Duration(minutes: 30)));
    final at = now.toUtc().toIso8601String();
    // Files the user gave 领航 earlier: a picture and a document.
    const shot = '/lead/uploads/00000000000aa1b2-登录页.png', spec = '/lead/uploads/00000000000ba1b2-设计说明.pdf';
    uploads[shot] = tinyPng;
    uploads[spec] = base64Encode(utf8.encode('%PDF-1.4 demo'));
    Map<String, dynamic> about(Map<String, dynamic> conversation) =>
        {'conversationId': conversation['id'], 'conversation': conversation['name'], 'projectId': conversation['projectId'], 'turnId': 't-${conversation['id']}', 'at': at};
    leadRules = '- 读文件、改文件、跑测试：直接批\n- 测试没过不收下\n';
    lead = {
      'configured': true, 'model': 'demo', 'enabled': true,
      // It is on one event right now (a turn of 修登录页 that ended): listed in `going`, with the step it is on.
      'manual': <String>[], 'rest': 4, 'working': login['name'], 'draft': '', 'step': '', 'run': null,
      'going': [
        {'run': 't:t-${login['id']}', 'label': '这一轮结束了', 'conversationId': login['id'], 'conversation': login['name'], 'projectId': 'reminis-app', 'taskId': '', 'task': '', 'channel': '',
          'step': '正在读取对话', 'steps': [{'id': 'g1', 'title': '读取对话', 'target': '「${login['name']}」', 'status': 'running', 'summary': '先看它这一轮说了什么。'}]},
      ],
      'watching': [
        {'id': port['id'], 'name': port['name'], 'projectId': 'coderfleet', 'account': 'claude-1', 'status': 'waiting', 'note': '等你批准', 'at': at},
        {'id': login['id'], 'name': login['name'], 'projectId': 'reminis-app', 'account': 'codex-1', 'status': 'running', 'note': '', 'at': ''},
        {'id': docs['id'], 'name': docs['name'], 'projectId': 'coderfleet', 'account': 'claude-1', 'status': 'failed', 'note': '失败了', 'at': at},
      ],
    };
    leadItems.addAll([
      {'id': 'u1', 'at': at, 'type': 'user', 'text': '现在都在忙什么'},
      {'id': 'u2', 'at': at, 'type': 'user', 'text': '按这张图改登录页', 'attachments': [shot, spec]},
      {'id': 'l1', 'at': at, 'type': 'lead', 'text': '[修登录页](conv:${login['id']})'},
      {'id': 'd2', 'type': 'did', 'action': 'reply', ...about(login), 'asked': '', 'said': '按图改', 'reason': '用户给了设计图', 'undo': '', 'undone': false,
        'evidence': <Map<String, dynamic>>[], 'attachments': [shot, spec]},
      {'id': 'd1', 'type': 'did', 'action': 'approve', ...about(login), 'asked': 'npm test', 'said': '', 'reason': '只是跑测试', 'undo': 'stop', 'undone': false,
        'evidence': [{'command': 'git status --short', 'output': ' M src/login.ts'}]},
      {'id': 's1', 'type': 'seen', ...about(docs)},
      {'id': 'a1', 'type': 'ask', 'kind': 'approval', ...about(port), 'asked': '要执行 git push origin main', 'quote': '', 'why': '推送一律问你', 'lean': '',
        'options': ['批准', '拒绝'], 'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
      {'id': 'a2', 'type': 'ask', 'kind': 'question', ...about(port), 'asked': '端口默认用多少？', 'why': '', 'lean': '', 'options': <String>[], 'free': false,
        'questions': [{'question': '默认端口', 'header': '端口', 'multiSelect': false, 'options': [{'label': '8080', 'description': ''}, {'label': '8877', 'description': ''}]}],
        'evidence': <Map<String, dynamic>>[], 'resolved': null},
      {'id': 'a3', 'type': 'ask', 'kind': 'job', ...about(login), 'asked': '「修登录页」做完了，等收下', 'why': '改了 3 个文件，测试都过了', 'lean': '', 'options': ['收下并合并', '我去看'],
        'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
      {'id': 'a4', 'type': 'ask', 'kind': 'finished', ...about(docs), 'asked': '文档写到 README 还是 docs/？', 'quote': '我应该把文档写到哪里？', 'why': '', 'lean': '我倾向 docs/',
        'options': ['我去看'], 'free': true, 'evidence': <Map<String, dynamic>>[], 'resolved': null},
      {'id': 'a5', 'type': 'ask', 'kind': 'approval', ...about(port), 'asked': '要删除 dist/', 'quote': '', 'why': '删除一律问你', 'lean': '', 'options': ['批准', '拒绝'],
        'free': false, 'evidence': <Map<String, dynamic>>[], 'resolved': {'answer': '拒绝', 'by': 'user'}},
    ]);
    _touch();
    return {'login': login, 'port': port, 'docs': docs};
  }

  /// A realistic demo: a finished answer with Markdown and tools, and one waiting for approval.
  void seedDemo() {
    final now = currentTime();
    final fix = conversation('coderfleet', '请帮我梳理一下服务启动流程', attention: true, updatedAt: now.subtract(const Duration(minutes: 3)));
    addTurn(fix['id'] as String, {
      'prompt': '请帮我梳理一下服务启动流程', 'type': 'claude', 'sessionId': 'session-1', 'conversationId': fix['id'],
      'images': ['/workspace/.coderfleet-uploads/0123456789abcdef-启动日志.txt'],
      'createdAt': now.subtract(const Duration(minutes: 5)).toUtc().toIso8601String(), 'finishedAt': now.subtract(const Duration(minutes: 4)).toUtc().toIso8601String(),
      'tools': [
        {'id': 'r1', 'title': 'Read', 'status': 'completed', 'detail': 'docs/arch.png', 'hasDetail': true, 'input': {'file_path': '/workspace/docs/arch.png'}, 'output': '',
          'images': [{'mime': 'image/png', 'data': tinyPng}]},
        {'id': 'r2', 'title': 'Grep', 'status': 'completed', 'detail': 'listen', 'hasDetail': true, 'input': {'pattern': 'listen'}, 'output': 'src/server.ts:602: server.listen(config.port, config.host)'},
        {'id': 'a1', 'title': 'Agent', 'status': 'completed', 'detail': '查找配置读取的位置', 'hasDetail': true},
        {'id': 'a1-1', 'title': 'Glob', 'status': 'completed', 'detail': 'src/**/*.ts', 'parent': 'a1'},
        {'id': 'a1-2', 'title': 'Read', 'status': 'completed', 'detail': 'src/conf.ts', 'parent': 'a1'},
      ],
      'blocks': [
        {'kind': 'tool', 'id': 'r1'}, {'kind': 'tool', 'id': 'r2'}, {'kind': 'tool', 'id': 'a1'},
        {'kind': 'text', 'text': '## 服务启动流程\n\n入口在 `src/server.ts`，启动时依次做三件事：\n\n1. 读取 `config.json`，校验端口和令牌；\n2. 载入会话和任务记录；\n3. 监听 **127.0.0.1**，所有请求都要带令牌。\n\n```ts\nconst server = await serve(configPath);\n```'},
      ],
      'answer': '## 服务启动流程',
    });
    addTurn(fix['id'] as String, {
      'prompt': '请把端口改成读取环境变量', 'status': 'running', 'controlReady': true, 'capabilities': ['approval', 'interrupt', 'message'],
      'tools': [
        {'id': 'e1', 'title': 'Read', 'status': 'completed', 'detail': 'src/server.ts', 'hasDetail': true},
        {'id': 'e2', 'title': 'Edit', 'status': 'waiting', 'detail': 'src/server.ts', 'hasDetail': true},
      ],
      'blocks': [{'kind': 'tool', 'id': 'e1'}, {'kind': 'text', 'text': '好的，我来修改监听端口。'}, {'kind': 'tool', 'id': 'e2'}],
      'permission': {'id': 'p1', 'title': 'Edit', 'allow': true, 'toolId': 'e2',
        'details': jsonEncode({'file_path': '/workspace/src/server.ts', 'old_string': 'server.listen(8080)', 'new_string': 'server.listen(Number(process.env.PORT ?? 8080))'})},
    });
    conversations.firstWhere((item) => item['id'] == fix['id'])['status'] = 'running';
    final check = conversation('coderfleet', '请运行检查并修复', status: 'failed', updatedAt: now.subtract(const Duration(hours: 2)));
    addTurn(check['id'] as String, {
      'prompt': '请运行检查并修复', 'status': 'failed', 'error': 'Claude Code stopped with error_max_turns',
      'tools': [
        {'id': 'c1', 'title': 'Bash', 'status': 'failed', 'detail': 'npm test', 'hasDetail': true, 'input': {'command': 'npm test'}, 'output': '1 failing\n  server.test.ts: expected 200, got 401'},
        {'id': 'c2', 'title': 'Bash', 'status': 'completed', 'detail': 'export GIT_DIR=/workspace/.git/worktrees/node-electron-worktree GIT_WORK_TREE=\$PWD && git status', 'hasDetail': true},
      ],
      'blocks': [{'kind': 'tool', 'id': 'c1'}, {'kind': 'tool', 'id': 'c2'}, {'kind': 'text', 'text': '有一个测试失败，我先看看原因。'}],
    });
    conversations.firstWhere((item) => item['id'] == check['id'])['status'] = 'failed';
    final style = conversation('reminis-app', '修一下登录页的样式', updatedAt: now.subtract(const Duration(days: 1, hours: 2)));
    addTurn(style['id'] as String, {'prompt': '修一下登录页的样式', 'answer': '已调整登录页的间距和按钮颜色。', 'blocks': [{'kind': 'text', 'text': '已调整登录页的间距和按钮颜色。'}]});
    conversations.sort((a, b) => (b['updatedAt'] as String).compareTo(a['updatedAt'] as String));
  }
}
