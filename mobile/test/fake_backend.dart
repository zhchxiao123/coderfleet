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
  final projects = <Map<String, dynamic>>[
    {'id': 'coderfleet', 'name': 'coderfleet', 'type': 'claude', 'typeLabel': 'Claude Code', 'state': 'running', 'chat': true, 'active': true},
    {'id': 'reminis-app', 'name': 'reminis-app', 'type': 'codex', 'typeLabel': 'Codex CLI', 'state': 'running', 'chat': true, 'active': true},
    {'id': 'agy-lab', 'name': 'agy-lab', 'type': 'antigravity', 'typeLabel': 'Antigravity CLI', 'state': 'missing', 'chat': true, 'active': true},
  ];
  final conversations = <Map<String, dynamic>>[];
  final turns = <String, List<Map<String, dynamic>>>{};
  final followUps = <String, List<Map<String, dynamic>>>{};
  final uploads = <String, String>{};
  /// While set, an upload for a task waits for it (an upload still going on).
  Completer<void>? taskUploadGate;
  /// What a sent file (CF_SEND) holds, by its path as the answer names it; any other reads as "file".
  final sentFiles = <String, List<int>>{};

  /// Set while the search index is still reading history: GET search says so (done, total).
  (int, int)? searchIndexing;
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

  /// What the backend's preview says of a file (files.ts previewFile): an image, text, or binary.
  static Map<String, dynamic> _preview(String name, List<int> bytes) {
    if (RegExp(r'\.(png|jpe?g|gif|webp)$', caseSensitive: false).hasMatch(name)) return {'kind': 'image', 'name': name, 'size': bytes.length, 'mime': 'image/png', 'data': base64Encode(bytes)};
    if (bytes.take(1024).contains(0)) return {'kind': 'binary', 'name': name, 'size': bytes.length};
    return {'kind': 'text', 'name': name, 'size': bytes.length, 'content': utf8.decode(bytes, allowMalformed: true), 'truncated': false};
  }

  /// An upload read back, whole or (`preview`) as previewed; a missing one as the backend refuses it.
  http.Response _upload(String file, String? data, bool preview) {
    if (data == null) return _json({'error': '文件不存在'}, 404);
    final bytes = base64Decode(data);
    if (preview) return _json(_preview(file, bytes));
    return _json({'name': file, 'size': bytes.length, 'mime': RegExp(r'\.(png|jpe?g|gif|webp)$', caseSensitive: false).hasMatch(file) ? 'image/png' : '', 'data': data});
  }
  /// Whether a translation model is configured (GET system-llm).
  bool translation = true;
  /// Turn ID → remaining polls before it finishes.
  final pending = <String, int>{};
  /// 领航 (GET lead/changes): null is a backend from before it (404).
  Map<String, dynamic>? lead;
  /// While set, what answers GET lead/changes instead (something on the way failing, as a tunnel whose computer is offline).
  http.Response? leadDown;
  final leadItems = <Map<String, dynamic>>[];
  /// Conversations whose reminder was waved off (POST lead/dismiss).
  final dismissed = <String>[];
  /// 任务 (GET taskboard): null is a backend from before it (404).
  List<Map<String, dynamic>>? tasks;
  Map<String, dynamic> taskTargets = {'lead': true, 'projects': <Map<String, dynamic>>[], 'conversations': <Map<String, dynamic>>[]};
  /// Set: the next dispatch cannot start and answers 409 with this reason.
  String? dispatchRefusal;
  /// Set: the next 收下 or 丢弃 cannot be done and answers 409 with this reason.
  String? settleRefusal;
  /// The 打法 the board offers, as the backend sends them.
  final playbooks = <Map<String, dynamic>>[
    {'id': 'bug', 'name': '修 bug', 'when': '东西坏了、报错、变慢', 'branch': true, 'review': true, 'says': '在独立分支上做，交回前自查一遍，你收下才合并'},
    {'id': 'feature', 'name': '做功能', 'when': '新做或改一个行为', 'branch': true, 'review': true, 'says': '在独立分支上做，交回前自查一遍，你收下才合并'},
    {'id': 'investigate', 'name': '只查不改', 'when': '只要结论，不改文件', 'branch': false, 'review': false, 'says': '直接在项目目录里做，做完交回结果'},
  ];
  /// What each branch dispatch changed (GET …/changes), by dispatch id; a default for others.
  final branchChanges = <String, Map<String, dynamic>>{};

  String _id() => (++_ids).toRadixString(16).padLeft(12, '0');
  void _touch() => _version++;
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

  http.Response _json(Object? value, [int status = 200]) => http.Response.bytes(utf8.encode(jsonEncode(value)), status, headers: {'content-type': 'application/json'});

  late final http.Client client = MockClient((request) async {
    final base = request.url.origin;
    if (!reachable.contains(base)) throw http.ClientException('connection refused', request.url);
    if (request.headers['Authorization'] != 'Bearer $token') return _json({'error': 'Invalid backend token'}, 401);
    final path = request.url.path.replaceFirst('/v1/', '');
    arrivals.add('${request.method} $base/$path');
    if (cut.contains(base) && path != 'health') throw http.ClientException('connection closed before the answer', request.url);
    // An upload is the file itself, named in the query.
    final raw = request.headers['Content-Type'] == 'application/octet-stream';
    final body = raw || request.body.isEmpty ? <String, dynamic>{} : (jsonDecode(request.body) as Map).cast<String, dynamic>();
    queries.add(request.url);
    requests.add({'method': request.method, 'path': path, 'body': body, if (raw) 'name': request.url.queryParameters['name'], if (raw) 'bytes': request.bodyBytes});
    final parts = path.split('/');
    if (path == 'lead/changes' && leadDown != null) return leadDown!;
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
      case ('GET', ['projects', _, 'commands']):
        return _json(commands);
      case ('GET', ['conversations', 'changes']):
        _advance();
        final limit = int.tryParse(request.url.queryParameters['limit'] ?? '') ?? conversations.length, q = request.url.queryParameters['q'] ?? '';
        final found = conversations.where((item) => item['archived'] != true && '${item['name']} ${item['projectId']}'.toLowerCase().contains(q)).toList();
        final etag = 'v$_version-$limit-$q';
        if (request.url.queryParameters['since'] == etag) return _unchanged(request, etag);
        // Like the backend: 轮到谁 first (what waits for the user, what is at work, the rest) when the conversations say it;
        // else, as an older backend did, the ones flagged as waiting first.
        final says = found.any((item) => item.containsKey('turn'));
        final ordered = says
            ? [for (final turn in ['you', 'ai', '']) ...found.where((item) => (item['turn'] ?? '') == turn)]
            : [...found.where((item) => item['attention'] == true), ...found.where((item) => item['attention'] != true)];
        return _json({'etag': etag, 'conversations': ordered.take(limit).toList(), 'total': found.length});
      case ('POST', ['conversations']):
        return _json(conversation(body['projectId'] as String, '新对话', status: '')..addAll({'account': ?body['account']}), 201);
      case ('PUT', ['conversations', final id]):
        conversations.firstWhere((item) => item['id'] == id)['name'] = body['name'];
        _touch();
        return _json({'id': id});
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
        return _upload(Uri.decodeComponent(file), data, request.url.queryParameters['preview'] == '1');
      // Files of a task's 目标 / 验收标准: one named bad* fails as a full disk would.
      case ('POST', ['taskboard', 'uploads']) when tasks != null:
        final name = request.url.queryParameters['name'] ?? '';
        if (taskUploadGate case final gate?) await gate.future;
        if (name.startsWith('bad')) return _json({'error': '磁盘满了'}, 500);
        final path = '/taskboard/uploads/${_id()}a1b2-$name';
        uploads[path] = base64Encode(request.bodyBytes);
        return _json({'path': path, 'name': name, 'size': request.bodyBytes.length});
      case ('GET', ['taskboard', 'uploads', final file]) when tasks != null:
        final data = uploads.entries.where((entry) => entry.key.startsWith('/taskboard/uploads/') && entry.key.endsWith(Uri.decodeComponent(file))).firstOrNull?.value;
        return _upload(Uri.decodeComponent(file), data, request.url.queryParameters['preview'] == '1');
      case ('POST', ['projects', _, 'uploads']):
        final path = '/workspace/.coderfleet-uploads/${_id()}a1b2-${request.url.queryParameters['name']}';
        uploads[path] = base64Encode(request.bodyBytes);
        return _json({'path': path});
      case ('GET', ['projects', _, 'uploads', final file]):
        final data = uploads.entries.where((entry) => entry.key.endsWith(Uri.decodeComponent(file))).firstOrNull?.value;
        return _upload(Uri.decodeComponent(file), data, request.url.queryParameters['preview'] == '1');
      case ('GET', ['turns', final turnId, 'tools', final toolId]):
        final turn = turns.values.expand((list) => list).firstWhere((item) => item['id'] == turnId);
        final tool = (turn['tools'] as List).cast<Map<String, dynamic>>().firstWhere((item) => item['id'] == Uri.decodeComponent(toolId));
        return _json({'id': tool['id'], 'title': tool['title'], 'status': tool['status'], 'input': tool['input'] ?? {}, 'output': tool['output'] ?? '', 'images': tool['images'] ?? [],
          if (tool['review'] != null) 'review': {'verdict': (tool['review'] as Map)['verdict'], 'report': tool['report'] ?? ''}});
      case ('GET', ['turns', _, 'files']):
        final path = request.url.queryParameters['path'] ?? '';
        final bytes = sentFiles[path] ?? utf8.encode('file');
        if (request.url.queryParameters['preview'] == '1') return _json(_preview(path.split('/').last, bytes));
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
      case ('GET', ['lead', 'changes']) when lead != null:
        final etag = 'l$_version';
        if (request.url.queryParameters['since'] == etag) return _unchanged(request, etag);
        final open = leadItems.where((item) => item['type'] == 'ask' && item['resolved'] == null && item['dismissed'] != true).length;
        return _json({'etag': etag, ...lead!, 'waiting': open, 'items': leadItems});
      case ('POST', ['lead', 'messages']) when lead != null:
        final files = (body['attachments'] as List? ?? const []).cast<String>();
        // Like the backend: only files uploaded to 领航 go with its messages.
        if (files.any((path) => !uploads.containsKey(path) || !path.startsWith('/lead/uploads/'))) return _json({'error': '附件不在领航里'}, 400);
        if ('${body['text']}'.trim().isEmpty && files.isEmpty) return _json({'error': '写点什么再发'}, 409);
        final item = {'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'user', 'text': '${body['text']}'.trim(), if (files.isNotEmpty) 'attachments': files};
        leadItems.add(item);
        _touch();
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
        // Like the backend: an approval takes only its two words, a question needs its picks.
        if (ask['kind'] == 'approval' && answer != '批准' && answer != '拒绝') return _json({'error': '这张卡片只能选「批准」或「拒绝」'}, 409);
        if (ask['kind'] == 'question' && (answers == null || answers.isEmpty)) return _json({'error': '先选一个答案'}, 409);
        if (ask['kind'] != 'approval' && answers == null && answer.trim().isEmpty) return _json({'error': '写点什么再发'}, 409);
        // Like the backend: what the card's tick offers goes only with the answer it belongs to, and a note says so. An approval's rule
        // with 批准; a job's raised limits with 收下并合并; a finished turn's rule with any answer of the user's but 我去看.
        final ticked = body['rule'] == true;
        final limits = ticked && ask['kind'] == 'job' ? ask['limits'] as Map? : null;
        final rule = ticked && ask['kind'] != 'job' ? ask['rule'] as String? ?? '' : '';
        if (ticked && ask['kind'] == 'job' && (answer != '收下并合并' || limits == null)) return _json({'error': '只有收下并合并的时候，才能把合并门槛调高'}, 409);
        if (ticked && ask['kind'] == 'finished' && (rule.isEmpty || answer == '我去看')) return _json({'error': '回答这件事的时候，才能把它记成以后直接这么办的规矩'}, 409);
        if (ticked && ask['kind'] != 'job' && ask['kind'] != 'finished' && (ask['kind'] != 'approval' || answer != '批准' || rule.isEmpty)) return _json({'error': '只有批准这个操作的时候，才能把它记成以后直接批的规矩'}, 409);
        ask['resolved'] = {'answer': answers == null ? answer : answers.values.join('；'), 'by': 'user', 'at': currentTime().toUtc().toIso8601String(), if (follow) 'follow': true};
        if (limits != null) {
          final raised = (lead!['limits'] ??= <Map<String, dynamic>>[]) as List;
          raised.add(<String, dynamic>{'projectId': ask['projectId'], 'files': limits['files'], 'lines': limits['lines']});
          leadItems.add({'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'note', 'text': '项目 ${ask['projectId']} 的合并门槛调到了 ${limits['files']} 个文件、${limits['lines']} 行'});
        }
        if (rule.isNotEmpty) {
          (lead!['rules'] as List).add({'id': _id(), 'text': rule});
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
          row..['status'] = 'running'..['note'] = '在跑'..['at'] = '';
        }
        _touch();
        return _json({'accepted': true});
      case ('GET', ['taskboard']) when tasks != null:
        return _json({'tasks': [for (final task in _sortedTasks()) _taskView(task)], 'targets': taskTargets, 'playbooks': playbooks, ..._projectSummary()});
      case ('POST', ['taskboard']) when tasks != null:
        final title = '${body['title'] ?? ''}'.trim();
        if (title.isEmpty) return _json({'error': '写个主题'}, 400);
        return _json(_taskView(addTask(title, project: '${body['project'] ?? ''}')), 201);
      case ('GET', ['taskboard', final id]) when tasks != null:
        final task = _task(id);
        return task == null ? _json({'error': '没有这个任务'}, 404) : _json(_taskView(task));
      case ('PUT', ['taskboard', final id]) when tasks != null:
        final task = _task(id);
        if (task == null) return _json({'error': '没有这个任务'}, 404);
        final field = body.keys.single;
        // Like the backend: a file that did not upload is refused, and nothing is saved.
        if (field.endsWith('Files')) {
          final missing = (body[field] as List).where((path) => !uploads.containsKey(path)).firstOrNull;
          if (missing != null) return _json({'error': '附件「${'$missing'.split('-').last}」没有传上去（或已不在了），请重新添加'}, 409);
        }
        task[field] = body[field];
        _logTask(task, '改了$field');
        return _json(_taskView(task));
      case ('POST', ['taskboard', final id, 'check']) when tasks != null:
        final task = _task(id)!;
        final lines = (task['standard'] as String).split('\n');
        var seen = -1;
        for (var at = 0; at < lines.length; at++) {
          if (_box.hasMatch(lines[at]) && ++seen == body['index']) lines[at] = lines[at].replaceFirstMapped(_box, (match) => '${match[1]}${body['done'] == true ? '[x]' : '[ ]'}');
        }
        task['standard'] = lines.join('\n');
        _logTask(task, '勾了一条');
        return _json(_taskView(task));
      case ('POST', ['taskboard', final id, 'dispatch']) when tasks != null:
        final refusal = dispatchRefusal;
        if (refusal != null) {
          dispatchRefusal = null;
          return _json({'error': refusal}, 409);
        }
        final task = _task(id)!, target = (body['target'] as Map).cast<String, dynamic>();
        final name = switch (target['kind']) { 'lead' => '领航', 'account' => '${target['account']}', _ => '会话' };
        final playbook = playbooks.where((item) => item['id'] == body['playbook']).firstOrNull;
        final branch = playbook?['branch'] == true && target['kind'] != 'lead';
        (task['dispatches'] as List).add({'id': _id(), 'target': target, 'name': name, 'brief': body['brief'], 'state': 'running', 'at': currentTime().toUtc().toIso8601String(),
          if (playbook != null) 'playbook': {'id': playbook['id'], 'name': playbook['name']},
          if (branch) 'branch': true,
          if (branch) 'job': {'state': 'working', 'phase': '', 'review': '', 'reason': '', 'accepting': false, 'branch': 'cf/task-$id'}});
        _logTask(task, '派给 $name${playbook != null ? '，打法「${playbook['name']}」' : ''}${branch ? '（在独立分支上做）' : ''}');
        // Like the backend: work that starts turns the task 进行中 (here every dispatch starts at once).
        task['status'] = 'doing';
        return _json(_taskView(task));
      case ('POST', ['taskboard', final id, 'dispatches', final dispatch, 'recall']) when tasks != null:
        final task = _task(id)!;
        (task['dispatches'] as List).cast<Map<String, dynamic>>().firstWhere((item) => item['id'] == dispatch)
          ..['state'] = 'recalled'..['back'] = currentTime().toUtc().toIso8601String();
        _settleTask(task);
        _logTask(task, '收回了');
        return _json(_taskView(task));
      case ('GET', ['taskboard', _, 'dispatches', final dispatch, 'changes']) when tasks != null:
        return _json(branchChanges[dispatch] ?? {'files': [{'path': 'lib/a.dart', 'added': 3, 'removed': 1, 'status': 'modified'}], 'added': 3, 'removed': 1});
      case ('POST', ['taskboard', final id, 'dispatches', final dispatch, final action]) when tasks != null && (action == 'accept' || action == 'discard'):
        final refusal = settleRefusal;
        if (refusal != null) {
          settleRefusal = null;
          return _json({'error': refusal}, 409);
        }
        final task = _task(id)!;
        final item = (task['dispatches'] as List).cast<Map<String, dynamic>>().firstWhere((item) => item['id'] == dispatch);
        final accept = action == 'accept';
        final words = accept ? '已收下：改动合并回去了' : '改动已丢弃，分支删掉了';
        // Like the backend: handed back before, the result stays and a discard is an end without a merge.
        final kept = item['handedBack'] != null && '${item['result'] ?? ''}'.isNotEmpty ? item['result'] as String : '';
        item
          ..['state'] = accept || kept.isNotEmpty ? 'returned' : 'recalled'
          ..['result'] = kept.isEmpty ? words : '$kept\n\n${accept ? words : '没有合并：$words'}'
          ..['back'] = currentTime().toUtc().toIso8601String();
        (item['job'] as Map)['state'] = accept ? 'accepted' : 'discarded';
        item.remove('stand');
        _settleTask(task);
        _logTask(task, accept ? '收下了' : '丢弃了');
        return _json(_taskView(task));
      case ('POST', ['taskboard', final id, 'integration', final action]) when tasks != null && (action == 'accept' || action == 'discard'):
        final task = _task(id)!;
        task.remove('integration');
        if (action == 'accept') task['status'] = 'done';
        _logTask(task, action == 'accept' ? '收下了集成分支' : '丢弃了集成分支');
        return _json(_taskView(task));
      case ('DELETE', ['taskboard', final id]) when tasks != null:
        final task = _task(id);
        if (task?['status'] != 'done') return _json({'error': '先把状态改成「结束」再删除'}, 409);
        tasks!.remove(task);
        return _json({'deleted': true});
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
      // 改口, like the backend: once, on a line that says it can (`amend`); a reply needs the user's words.
      case ('POST', ['lead', 'amend', final id]) when lead != null:
        final did = leadItems.where((item) => item['id'] == id && item['type'] == 'did').firstOrNull;
        if (did == null || did['amend'] != true) return _json({'error': '这一条改不了口'}, 409);
        final words = (body['text'] as String? ?? '').trim();
        if (did['action'] == 'reply' && words.isEmpty) return _json({'error': '写上你本来想说的'}, 409);
        did..remove('amend')..['amended'] = words.isEmpty ? '还是要做' : words..['undo'] = '';
        _touch();
        return _json({'accepted': true});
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
        final name = body['model'] as String? ?? '';
        if (name.isNotEmpty && !(lead!['names'] as List? ?? const []).contains(name)) return _json({'error': '没有这个模型：$name'}, 400);
        lead!['chosen'] = name;
        _touch();
        return _json(lead!);
      // 停止 for the run the view named: it ends, and 领航 is idle again.
      case ('POST', ['lead', 'stop']) when lead != null:
        final run = body['run'];
        if (run != lead!['run']) return _json({'stopped': false});
        lead!.addAll({'run': null, 'working': null, 'draft': '', 'step': ''});
        leadItems.add({'id': _id(), 'at': currentTime().toUtc().toIso8601String(), 'type': 'note', 'text': '已停止'});
        _touch();
        return _json({'stopped': true});
    }
    return _json({'error': 'Unknown API endpoint'}, 404);
  });

  static final _box = RegExp(r'^(\s*[-*+]\s+)\[( |x|X)\]');
  Map<String, dynamic>? _task(String id) => tasks!.where((item) => item['id'] == id).firstOrNull;
  List<Map<String, dynamic>> _sortedTasks() => [...tasks!]..sort((a, b) => (b['updatedAt'] as String).compareTo(a['updatedAt'] as String));
  /// Like the backend's projectSummary (taskboard.ts), for test data: the workspace's projects and any a task names,
  /// those with tasks first (most first, then by name), then the rest by name; and how many tasks have no project.
  Map<String, dynamic> _projectSummary() {
    final counts = {for (final project in projects) project['name'] as String: 0};
    var none = 0;
    for (final task in tasks!) {
      final project = task['project'] as String;
      if (project.isEmpty) {
        none++;
      } else {
        counts[project] = (counts[project] ?? 0) + 1;
      }
    }
    final list = counts.entries.toList()
      ..sort((a, b) {
        final busy = (b.value > 0 ? 1 : 0) - (a.value > 0 ? 1 : 0);
        if (busy != 0) return busy;
        if (a.value != b.value) return b.value - a.value;
        return a.key.toLowerCase().compareTo(b.key.toLowerCase());
      });
    return {'projects': [for (final entry in list) {'id': entry.key, 'tasks': entry.value}], 'noProject': none};
  }

  /// Like the backend's view: the task with its checklist counted.
  /// A task as the backend would send it now.
  Future<Map<String, dynamic>> taskJson(String id) async => _taskView(_task(id)!);
  Map<String, dynamic> _taskView(Map<String, dynamic> task) {
    final boxes = (task['standard'] as String).split('\n').map(_box.firstMatch).whereType<RegExpMatch>().toList();
    // 轮到谁 as the backend sends it: the task's is that of a dispatch waiting for the user (the seeded ones say `stand`).
    final waits = (task['dispatches'] as List).cast<Map<String, dynamic>>().map((item) => item['stand']).whereType<Map>().where((stand) => stand['who'] == 'you').firstOrNull;
    // A spec and its tickets, and what a task waits for, named as the backend names them.
    Map<String, dynamic>? other(Object? id) => tasks!.where((item) => item['id'] == id).firstOrNull;
    final blockers = [for (final id in (task['blockedBy'] as List? ?? const [])) if (other(id) case final found?) {'id': id, 'title': found['title'], 'status': found['status']}];
    final children = [for (final item in tasks!) if (item['parent'] == task['id']) {'id': item['id'], 'title': item['title'], 'status': item['status'],
      'blocked': (item['blockedBy'] as List? ?? const []).any((id) => other(id)?['status'] != 'done' && other(id) != null), 'checked': {'done': 0, 'all': 0}}];
    return {...task, 'checked': {'done': boxes.where((match) => match[2] != ' ').length, 'all': boxes.length},
      if (other(task['parent']) case final parent?) 'parentTitle': parent['title'],
      if (children.isNotEmpty) 'children': children,
      if (task['integration'] != null && children.isNotEmpty && children.every((item) => item['status'] == 'done')) 'landing': true,
      if (blockers.isNotEmpty) ...{'blockers': blockers, 'blocked': blockers.any((item) => item['status'] != 'done')},
      if (waits != null && task['status'] != 'done') 'turn': {...waits, 'label': '等你'}};
  }
  /// Like the backend's settle: 进行中 → 结束 when nothing handed out still runs and the one that ended last came back with a result.
  void _settleTask(Map<String, dynamic> task) {
    final items = (task['dispatches'] as List).cast<Map<String, dynamic>>();
    if (task['status'] != 'doing' || items.isEmpty || items.any((item) => item['state'] == 'running')) return;
    final last = ([...items]..sort((a, b) => '${a['back'] ?? a['at']}'.compareTo('${b['back'] ?? b['at']}'))).last;
    if (last['state'] == 'returned') task['status'] = 'done';
  }

  void _logTask(Map<String, dynamic> task, String what, {String by = '你'}) {
    final at = currentTime().toUtc().toIso8601String();
    task['updatedAt'] = at;
    (task['log'] as List).add({'at': at, 'by': by, 'what': what});
  }

  /// A task as the backend keeps it; [at] is when it was last changed.
  Map<String, dynamic> addTask(String title, {String project = '', String status = 'todo', String goal = '', String standard = '- [ ] 相关测试都跑过\n- [ ] 桌面端、手机端都看过',
      List<Map<String, dynamic>> dispatches = const [], List<Map<String, dynamic>> progress = const [], DateTime? at, String? source}) {
    final time = (at ?? currentTime()).toUtc().toIso8601String();
    final task = <String, dynamic>{'id': _id(), 'title': title, 'project': project, 'status': status, 'goal': goal, 'standard': standard,
      'dispatches': [...dispatches], 'progress': [...progress], 'source': ?source, 'createdAt': time, 'updatedAt': time,
      'log': [{'at': time, 'by': source == 'lead' ? '领航' : source == 'schedule' ? '定时' : '你', 'what': '建了任务'}]};
    (tasks ??= []).insert(0, task);
    return task;
  }

  /// The board from the approved prototype: tasks in each of the three statuses, 定时 runs, dispatches (one branch dispatch
  /// handed back and waiting for 收下 or 丢弃), reports.
  void seedTasks() {
    final now = currentTime();
    String ago(Duration duration) => now.subtract(duration).toUtc().toIso8601String();
    tasks = [];
    taskTargets = {
      'lead': true,
      'projects': [{'id': 'coderfleet', 'accounts': ['claude-work', 'codex-2']}, {'id': 'reminis-app', 'accounts': ['claude-2']}],
      'conversations': [{'id': 'c8', 'name': '给启动流程补上集成测试', 'projectId': 'coderfleet'}],
    };
    addTask('写周报模板', at: now.subtract(const Duration(minutes: 20)), standard: '');
    addTask('发布流程写进 RELEASING.md', project: 'coderfleet', status: 'done', goal: '新人照着能发一版。', standard: '- [x] 写清 `release.sh` 做了什么\n- [x] 我读过一遍',
        at: now.subtract(const Duration(days: 4)));
    addTask('试用 Hermes 账号', status: 'done', standard: '', at: now.subtract(const Duration(days: 3)));
    addTask('领航卡片引用位置统一', project: 'coderfleet', status: 'doing', goal: '「回复…」引用在两端都紧贴所属气泡下方。', standard: '- [x] 桌面端引用紧贴气泡\n- [ ] 手机端同样位置',
        at: now.subtract(const Duration(days: 4)),
        dispatches: [{'id': 'd51', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'claude-work'}, 'name': 'claude-work', 'brief': '两端引用位置统一。', 'state': 'running', 'at': ago(const Duration(days: 6)),
          'branch': true, 'job': {'state': 'review', 'phase': '', 'review': 'pass', 'reason': '', 'accepting': false, 'branch': 'cf/quote-place'},
          'stand': {'who': 'you', 'says': '自查通过，等你收下'}}],
        progress: [{'at': ago(const Duration(days: 4)), 'by': 'claude-work', 'text': '桌面端好了，手机端在补 widget 测试'}]);
    branchChanges['d51'] = {'files': [
      {'path': 'node-app/ui/js/lead.js', 'added': 18, 'removed': 6, 'status': 'modified'},
      {'path': 'mobile/lib/src/ui/lead_screen.dart', 'added': 22, 'removed': 9, 'status': 'modified'},
      {'path': 'mobile/test/lead_quote_test.dart', 'added': 41, 'removed': 0, 'status': 'added'},
    ], 'added': 81, 'removed': 15};
    addTask('每日检查依赖更新 · 11月30日', project: 'coderfleet', status: 'done', source: 'schedule', goal: '看看依赖有没有安全更新。', standard: '',
        at: now.subtract(const Duration(days: 1, hours: 2)));
    addTask('每日检查依赖更新 · 12月1日', project: 'coderfleet', source: 'schedule', goal: '看看依赖有没有安全更新。', standard: '',
        at: now.subtract(const Duration(hours: 2)));
    addTask('整理账号额度看板', project: 'coderfleet', status: 'doing', source: 'lead', goal: '一眼看出每个账号这周还剩多少额度。\n\n1. 每个账号一行\n2. 5 小时和本周两个数并排\n3. 低于 10% 标红',
        standard: '- [x] 列出所有账号\n- [ ] 显示 5 小时和本周额度\n- [ ] 额度低于 10% 标红', at: now.subtract(const Duration(hours: 3)),
        dispatches: [{'id': 'd61', 'target': {'kind': 'account', 'project': 'reminis-app', 'account': 'claude-2'}, 'name': 'claude-2', 'brief': '照目标做一个账号额度看板。', 'state': 'running', 'at': ago(const Duration(days: 1))}],
        progress: [{'at': ago(const Duration(hours: 3)), 'by': 'claude-2', 'text': '列表出来了，在排版'}]);
    addTask('iOS 推送证书过期', project: 'reminis-app', status: 'doing', goal: '手机端重新能收到推送。', standard: '- [ ] 换上新证书\n- [ ] 测试推送能到手机',
        at: now.subtract(const Duration(days: 1)),
        dispatches: [{'id': 'd41', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'claude-work'}, 'name': 'claude-work', 'brief': '查清推送为什么收不到。', 'state': 'running', 'at': ago(const Duration(days: 1))}],
        progress: [{'at': ago(const Duration(days: 1)), 'by': 'claude-work', 'text': '容器里拿不到 Apple 开发者账号，要我在 Mac 上导出新的 `.p8` 放到 `~/certs/`'}]);
    addTask('Android 构建在 CI 上超时', project: 'coderfleet', status: 'doing', goal: '`app.yml` 的 Android 任务 30 分钟内跑完并产出 apk。', standard: '- [x] 找到超时的那一步\n- [ ] 加上 gradle 缓存，30 分钟内跑完',
        at: now.subtract(const Duration(hours: 5)),
        dispatches: [{'id': 'd31', 'target': {'kind': 'lead'}, 'name': '领航', 'brief': '查清 Android 构建为什么超时并修好。额度别超过本周 10%。', 'state': 'running', 'at': ago(const Duration(hours: 8))}],
        progress: [{'at': ago(const Duration(hours: 5)), 'by': '领航', 'text': '执行的账号 codex-1 本周额度用完了，停在加缓存这一步'}]);
    addTask('设置页加代理开关', project: 'coderfleet', status: 'doing', goal: '在「通用」里能一键关掉某个账号的代理，改完立刻生效。\n\n> 要我定：关代理时要不要**强制重启容器**？重启会打断正在跑的对话。',
        standard: '- [x] 开关写进 `accounts.conf`\n- [ ] 关掉后容器改走默认网络\n- [ ] 重启提示写清楚', at: now.subtract(const Duration(hours: 1)),
        dispatches: [{'id': 'd21', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'claude-work'}, 'name': 'claude-work', 'brief': '在通用页给每个账号加 PROXY 开关。', 'state': 'returned',
          'result': '开关做好了；关代理要不要强制重启，等你定。', 'at': ago(const Duration(days: 2)), 'back': ago(const Duration(hours: 1))}],
        progress: [{'at': ago(const Duration(hours: 1)), 'by': 'claude-work', 'text': '开关做好了。卡在一个决定上：关代理要不要**强制重启容器**？'}]);
    addTask('对话列表显示未读数', project: 'coderfleet', status: 'doing', goal: '对话列表每行显示没看过的消息数，点开清零。',
        standard: '- [x] 列表每行右侧显示未读数\n- [x] 点开对话清零\n- [ ] 两端一致', at: now.subtract(const Duration(minutes: 15)),
        dispatches: [{'id': 'd71', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'codex-2'}, 'name': 'codex-2', 'brief': '对话列表加未读数，两端一致。',
          'state': 'running', 'at': ago(const Duration(hours: 2)), 'handedBack': ago(const Duration(minutes: 15)), 'result': '未读数做好了：每行右侧显示，点开对话清零。补了 3 条测试，全过。',
          'branch': true, 'job': {'state': 'review', 'phase': '', 'review': 'pass', 'reason': '', 'accepting': false, 'branch': 'cf/unread-count'},
          'stand': {'who': 'you', 'says': '自查通过，等你收下'}}],
        progress: [{'at': ago(const Duration(minutes: 40)), 'by': 'codex-2', 'text': '桌面端好了，手机端在补测试'}]);
    branchChanges['d71'] = {'files': [
      {'path': 'node-app/ui/js/conversations.js', 'added': 12, 'removed': 2, 'status': 'modified'},
      {'path': 'mobile/lib/src/ui/conversations_screen.dart', 'added': 15, 'removed': 3, 'status': 'modified'},
    ], 'added': 27, 'removed': 5};
    addTask('修复双端消息时间', project: 'coderfleet', status: 'doing', at: now.subtract(const Duration(minutes: 10)),
        goal: '桌面端和手机端的消息都显示**发送时的本地时间**；不是今天的消息带上日期。\n\n- 不做：不改消息的存储格式，不动旧消息\n- 投入：一天以内，本周额度 10%',
        standard: '- [x] 桌面端按本地时区显示，跨天带日期\n- [x] 手机端按本地时区显示，跨天带日期\n- [x] 两端看同一条消息，时间一致\n- [x] `npm test`、`flutter test` 都通过\n- [ ] 我在手机上翻到昨天的消息看过',
        dispatches: [
          {'id': 'd11', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'claude-work'}, 'name': 'claude-work', 'brief': '桌面端消息时间改成**发送时刻**，按本地时区，跨天带日期。',
            'state': 'returned', 'result': '改好了，补了 4 条测试，全过。', 'at': ago(const Duration(days: 1, hours: 3)), 'back': ago(const Duration(days: 1))},
          {'id': 'd12', 'target': {'kind': 'account', 'project': 'coderfleet', 'account': 'codex-2'}, 'name': 'codex-2', 'brief': '手机端照桌面端的规则改，见 `chat.js` 里的 `formatTime`。',
            'state': 'returned', 'result': '改好了，`flutter test` 全过。', 'at': ago(const Duration(hours: 20)), 'back': ago(const Duration(minutes: 30))},
        ],
        progress: [
          {'at': ago(const Duration(hours: 18)), 'by': 'claude-work', 'text': '桌面端做完，手机端在做'},
          {'at': ago(const Duration(minutes: 30)), 'by': 'codex-2', 'text': '手机端改完了，`flutter test` 全过。两端都好了，**等你在手机上看一眼**'},
        ]);
  }

  /// [seedTasks] in a workspace of 60 projects with long and short names: 5 of them have tasks
  /// (coderfleet 9, byclaw-harness 2, then deepseek-harness, littlewhen, reminis-app 1 each), 2 tasks have none;
  /// every project has an account to dispatch to.
  void seedManyProjects() {
    seedTasks();
    final now = currentTime();
    const named = ['byclaw-harness', 'deepseek-harness', 'littlewhen', 'ByClaw-docs', 'byai-service', 'hobby-site', 'x', 'ui', 'api', 'ops',
      'a-very-long-project-name-for-the-internal-quarterly-reporting-dashboard', 'family-photos-archive-2019-to-2026-with-the-old-nas-backup',
      'muse', 'rea', 'eink', 'bengyixia', 'dsh-devflow-plugins', 'by-framework-java', 'by-framework-ts', 'opensandbox'];
    final names = [...named, for (var index = 1; projects.length + named.length + index - 1 < 60; index++) index % 6 == 0 ? 'experiment-$index-with-a-rather-long-descriptive-name' : 'tool-${index.toString().padLeft(2, '0')}'];
    for (final name in names) {
      projects.add({'id': name, 'name': name, 'type': 'claude', 'typeLabel': 'Claude Code', 'state': 'running', 'chat': true, 'active': true});
    }
    taskTargets['projects'] = [
      for (final project in projects)
        {'id': project['id'], 'accounts': project['id'] == 'coderfleet' ? ['claude-work', 'codex-2'] : project['id'] == 'reminis-app' ? ['claude-2'] : ['claude-1']},
    ];
    addTask('harness 冷启动超时', project: 'byclaw-harness', status: 'doing', at: now.subtract(const Duration(hours: 2)));
    addTask('harness 日志瘦身', project: 'byclaw-harness', at: now.subtract(const Duration(days: 2)));
    addTask('DSH 插话合入', project: 'deepseek-harness', status: 'doing', at: now.subtract(const Duration(days: 1, hours: 2)));
    addTask('墨水屏字形刷机验证', project: 'littlewhen', at: now.subtract(const Duration(days: 2, hours: 3)));
  }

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
    lead = {
      'configured': true, 'model': 'demo', 'enabled': true, 'rules': [{'id': 'r1', 'text': '删除、推送这类要紧的操作一律问你', 'fixed': true}, {'id': 'r2', 'text': '测试没过不收下'}],
      'manual': <String>[], 'rest': 4, 'working': 'Demo', 'draft': '', 'step': '在读对话「修登录页」',
      'watching': [
        {'id': port['id'], 'name': port['name'], 'projectId': 'coderfleet', 'account': 'claude-1', 'status': 'waiting', 'note': '等你批准', 'at': at},
        {'id': login['id'], 'name': login['name'], 'projectId': 'reminis-app', 'account': 'codex-1', 'status': 'running', 'note': '在跑', 'at': ''},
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

  /// Branch work held to a task (its turns carry `task`), and an older job's conversation that wrote its own ```标准 block.
  ({String task, String held, String old}) seedTaskHeldWork() {
    final now = currentTime();
    String ago(int minutes) => now.subtract(Duration(minutes: minutes)).toUtc().toIso8601String();
    final task = addTask('导出按钮支持 CSV', project: 'coderfleet', status: 'doing', goal: '列表页能一键导出 CSV。',
        standard: '- [x] 导出的文件能用 Excel 打开\n- [x] 中文不乱码\n- [ ] 手机端也能导出', at: now.subtract(const Duration(minutes: 30)));
    final ref = {'id': task['id'], 'title': task['title']};
    final held = conversation('coderfleet', '导出按钮支持 CSV', updatedAt: now.subtract(const Duration(minutes: 2)));
    const author = '加好了导出按钮，CSV 用 UTF-8 BOM，Excel 打开中文正常。\n\n```标准\n- [x] 导出的文件能用 Excel 打开\n- [x] 中文不乱码\n- [ ] 手机端也能导出\n```\n\n改动在 `src/export.ts`：\n\n```ts\nexport const BOM = "\\uFEFF";\n```';
    addTurn(held['id'] as String, {'prompt': '列表页加一个导出 CSV 的按钮', 'answer': author, 'blocks': [{'kind': 'text', 'text': author}],
      'createdAt': ago(20), 'finishedAt': ago(12), 'task': ref, 'account': 'claude-work'});
    const review = '看了改动，也自己导出了一份。\n\n```核对\n- [x] 第 1 条 —— 用 LibreOffice 打开正常\n- [x] 第 2 条 —— 文件头有 BOM\n- [ ] 第 3 条 —— 手机端没有入口\n```\n\n结论：要改';
    addTurn(held['id'] as String, {'prompt': '', 'role': 'review', 'account': 'codex-2', 'answer': review, 'blocks': [{'kind': 'text', 'text': review}],
      'createdAt': ago(10), 'finishedAt': ago(3), 'task': ref});
    final old = conversation('coderfleet', '旧的做完为止', updatedAt: now.subtract(const Duration(days: 2)));
    const before = '做完了。\n\n```标准\n- [x] 测试都过了\n- [x] README 写了\n```';
    addTurn(old['id'] as String, {'prompt': '把 README 补齐', 'answer': before, 'blocks': [{'kind': 'text', 'text': before}],
      'createdAt': ago(2900), 'finishedAt': ago(2890)});
    return (task: task['id'] as String, held: held['id'] as String, old: old['id'] as String);
  }
}
