// A saved backend (name, device token, addresses in the order to try) and the
// HTTP client that reaches it. Mirrors the backend's own rules (mobile.ts):
// https anywhere, plain http only to private and mesh addresses.
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;

import 'models.dart';
import 'taskboard.dart';

class BackendError implements Exception {
  BackendError(this.message, {this.status = 0});
  final String message;
  final int status;
  bool get unauthorized => status == 401;
  /// The backend itself says it has no such endpoint (server.ts, 404 Unknown API endpoint): it is older than this App.
  /// Any other failure (network, timeout, a 404 page of something on the way) passes. The desktop's CF.endpointMissing says the same.
  bool get endpointMissing => status == 404 && message == 'Unknown API endpoint';
  @override
  String toString() => message;
}

/// Private, link-local, CGNAT (Tailscale), ULA, `.local` and `.ts.net` hosts.
bool privateHost(String host) {
  final name = host.toLowerCase().replaceAll(RegExp(r'^\[|\]$'), '');
  if (name.endsWith('.local') || name.endsWith('.ts.net') || name == 'localhost' || name == '127.0.0.1' || name == '::1') return true;
  final v4 = RegExp(r'^(\d+)\.(\d+)\.(\d+)\.(\d+)$').firstMatch(name);
  if (v4 != null) {
    final a = int.parse(v4.group(1)!), b = int.parse(v4.group(2)!);
    return a == 10 || (a == 172 && b >= 16 && b <= 31) || (a == 192 && b == 168) || (a == 100 && b >= 64 && b <= 127) || (a == 169 && b == 254);
  }
  return RegExp(r'^f[cd][0-9a-f]{2}:').hasMatch(name) || name.startsWith('fe80:');
}

/// A base URL a phone may use, normalized to its origin; throws a readable error otherwise.
String checkAddress(String value) {
  final url = Uri.tryParse(value.trim());
  if (url == null || !url.hasScheme || url.host.isEmpty) throw BackendError('地址格式不对，例如 https://cf.example.com');
  if (url.scheme != 'https' && url.scheme != 'http') throw BackendError('只支持 http:// 或 https://');
  if (url.userInfo.isNotEmpty || url.hasQuery || url.hasFragment || (url.path.isNotEmpty && url.path != '/')) throw BackendError('只填协议、域名和端口，不带路径');
  if (url.scheme == 'http' && !privateHost(url.host)) throw BackendError('公网地址必须用 https://（令牌不能明文经过公网）');
  return url.origin;
}

class Profile {
  Profile({required this.id, required this.name, required this.token, required this.addresses});
  factory Profile.fromJson(Map<String, dynamic> json) => Profile(
        id: json['id'] as String? ?? '', name: json['name'] as String? ?? 'CoderFleet', token: json['token'] as String? ?? '',
        addresses: (json['addresses'] as List? ?? const []).whereType<String>().toList());
  final String id, name, token;
  final List<String> addresses;
  Map<String, dynamic> toJson() => {'id': id, 'name': name, 'token': token, 'addresses': addresses};
  Profile copyWith({String? name, List<String>? addresses}) => Profile(id: id, name: name ?? this.name, token: token, addresses: addresses ?? this.addresses);
}

/// Parses the desktop App's pairing link: coderfleet://pair?v=1&name=…&token=…&url=…&url=…
Profile parsePairing(String link, {required String id}) {
  final uri = Uri.tryParse(link.trim());
  if (uri == null || uri.scheme != 'coderfleet' || uri.host != 'pair') throw BackendError('这不是 CoderFleet 的配对码');
  final token = uri.queryParameters['token'] ?? '';
  if (!token.startsWith('cfd_')) throw BackendError('配对码里没有设备令牌，请在电脑上重新生成');
  final addresses = <String>[];
  for (final value in uri.queryParametersAll['url'] ?? const <String>[]) {
    try {
      final url = checkAddress(value);
      if (!addresses.contains(url)) addresses.add(url);
    } on BackendError {
      // An address the phone must not use (public http) is skipped.
    }
  }
  if (addresses.isEmpty) throw BackendError('配对码里没有手机能用的地址');
  return Profile(id: id, name: uri.queryParameters['name']?.trim().isNotEmpty == true ? uri.queryParameters['name']!.trim() : 'CoderFleet', token: token, addresses: addresses);
}

/// One backend: finds a reachable address (in order) and calls the chat API on it.
class BackendClient {
  BackendClient(this.profile, {http.Client? client, this.probeTimeout = const Duration(seconds: 4)}) : _http = client ?? http.Client();
  final Profile profile;
  final http.Client _http;
  final Duration probeTimeout;
  String? _base;

  /// The address in use, once one answered.
  String? get address => _base;

  /// The address a call just got no answer from: the next search tries it last.
  String? _failed;

  /// The order to try addresses in: as saved (the first is the preferred one); the one that just failed goes last.
  /// The desktop's rule for another computer's addresses is the same (node-app/src/linked-backend.ts, linkedOrder).
  List<String> get _order {
    final failed = _failed;
    final order = <String>[for (final address in profile.addresses) if (address != failed) address];
    return failed != null && profile.addresses.contains(failed) ? [...order, failed] : order;
  }

  /// Tries the addresses in order; the first whose /v1/health answers as a CoderFleet backend wins.
  Future<String> connect() async {
    BackendError? last;
    for (final address in _order) {
      try {
        final response = await _http.get(Uri.parse('$address/v1/health'), headers: _headers).timeout(probeTimeout);
        if (response.statusCode == 401) throw BackendError('这台手机的令牌已失效，请在电脑上重新添加手机', status: 401);
        final body = asMap(jsonDecode(utf8.decode(response.bodyBytes)));
        if (response.statusCode == 200 && body['service'] == 'coderfleet-node') {
          _failed = null;
          return _base = address;
        }
        last = BackendError('$address 不是 CoderFleet 后端');
      } on BackendError catch (error) {
        if (error.unauthorized) rethrow;
        last = error;
      } catch (_) {
        last = BackendError('连不上 $address');
      }
    }
    _base = null;
    throw last ?? BackendError('没有可用的地址');
  }

  Map<String, String> get _headers => {'Authorization': 'Bearer ${profile.token}', 'Content-Type': 'application/json'};

  /// One API call to the address in use. When it gets no answer (the network changed, Wi-Fi ↔ cellular), the
  /// address that answers now is looked for, the failed one last. Only a read (GET) is then sent again, once, and
  /// only to a different address: anything else may already have arrived, so it fails as it did and the next call
  /// finds the new address. The desktop does the same for another computer (node-app/src/linked-backend.ts).
  Future<Object?> _call(String method, String path, {Object? body, Duration? timeout}) async {
    final base = _base ?? await connect();
    Future<http.Response> send(String base) {
      final request = http.Request(method, Uri.parse('$base/v1/$path'))..headers.addAll(_headers);
      if (body != null) request.body = jsonEncode(body);
      return _http.send(request).then(http.Response.fromStream).timeout(timeout ?? const Duration(seconds: 30));
    }
    try {
      return _decoded(await send(base));
    } catch (error) {
      if (error is BackendError) rethrow;
      final failure = BackendError(error is TimeoutException ? '后端没有响应' : '网络断开了，正在重连');
      _base = null;
      _failed = base;
      if (method != 'GET') throw failure;
      String next;
      try { next = await connect(); } on BackendError catch (unreachable) { if (unreachable.unauthorized) rethrow; throw failure; }
      if (next == base) throw failure;
      try {
        return _decoded(await send(next));
      } catch (again) {
        if (again is BackendError) rethrow;
        _base = null;
        throw failure;
      }
    }
  }

  /// The JSON of an answer, or the backend's error.
  Object? _decoded(http.Response response) {
    Object? data;
    try { data = jsonDecode(utf8.decode(response.bodyBytes)); } catch (_) { data = null; }
    if (response.statusCode >= 400) {
      final message = asMap(data)['error'] as String? ?? 'HTTP ${response.statusCode}';
      throw BackendError(response.statusCode == 401 ? '这台手机的令牌已失效，请在电脑上重新添加手机' : message, status: response.statusCode);
    }
    return data;
  }

  /// 检查新版本: what the computer's backend knows of the latest release; null from a backend too old to say.
  Future<Updates?> updates() async {
    try { return Updates.fromJson(asMap(await _call('GET', 'updates'))); }
    on BackendError catch (error) { if (error.status == 404 || error.status == 403) return null; rethrow; }
  }

  /// The workspace's time zone ('' when the backend names none it knows, or is too old to say).
  Future<String> timeZone() async {
    try { return asMap(await _call('GET', 'time-zone'))['zone'] as String? ?? ''; }
    on BackendError catch (error) { if (error.status == 404) return ''; rethrow; }
  }

  Future<String> deviceName() async => asMap(await _call('GET', 'device'))['name'] as String? ?? '';

  Future<List<Project>> projects() async => parseList(await _call('GET', 'projects'), Project.fromJson);

  Future<List<ModelOption>> models(String projectId, {String? account}) async =>
      parseList(await _call('GET', 'projects/${Uri.encodeComponent(projectId)}/models${account == null ? '' : '?account=${Uri.encodeQueryComponent(account)}'}'), (item) => ModelOption(item['id'] as String? ?? '', item['label'] as String? ?? '',
          efforts: parseList(item['efforts'] ?? const [], (level) => EffortLevel(level['id'] as String? ?? '', level['label'] as String? ?? ''))));

  /// The slash commands the composer offers for one of the project's accounts; the backend decides what is listed
  /// (nothing for agents without slash commands, and nothing before the account's first turn in the project).
  Future<List<SlashCommand>> commands(String projectId, {String? account}) async =>
      parseList(await _call('GET', 'projects/${Uri.encodeComponent(projectId)}/commands${account == null ? '' : '?account=${Uri.encodeQueryComponent(account)}'}'),
          (item) => SlashCommand(item['name'] as String? ?? '', item['description'] as String? ?? '', item['argumentHint'] as String? ?? ''));

  /// Long poll of the conversation list: returns null when nothing changed within [wait].
  /// Only the [limit] most recent conversations come back; `total` counts all of them. (A search is GET search.)
  Future<({String etag, List<Conversation> conversations, int total})?> conversationChanges(String since,
      {Duration wait = const Duration(seconds: 25), required int limit}) async {
    final data = asMap(await _call('GET',
        'conversations/changes?since=${Uri.encodeQueryComponent(since)}&wait=${wait.inMilliseconds}&limit=$limit',
        timeout: wait + const Duration(seconds: 15)));
    if (data['unchanged'] == true) return null;
    final conversations = parseList(data['conversations'], Conversation.fromJson);
    // A backend from before paging sends everything and no total.
    return (etag: data['etag'] as String? ?? '', conversations: conversations, total: data['total'] is int ? data['total'] as int : conversations.length);
  }

  /// Long poll of one conversation's [last] latest turns.
  Future<TurnChanges> turnChanges(String conversationId, String since, {Duration wait = const Duration(seconds: 25), required int last}) async => TurnChanges.fromJson(asMap(await _call(
      'GET', 'conversations/$conversationId/changes?since=${Uri.encodeQueryComponent(since)}&wait=${wait.inMilliseconds}&last=$last', timeout: wait + const Duration(seconds: 15))));

  /// Conversations whose name or project has every word of [query], or with a message that has them all, the latest
  /// first: the desktop's search, with the same parameters in the same order. [project] narrows it to one project,
  /// [archived] adds the archived conversations; [cursor] is the `next` of the page before.
  Future<SearchPage> search(String query, {String project = '', bool archived = false, String cursor = ''}) async => SearchPage.fromJson(asMap(await _call('GET',
      'search?q=${Uri.encodeQueryComponent(query)}${project.isEmpty ? '' : '&project=${Uri.encodeQueryComponent(project)}'}'
      '${archived ? '&archived=all' : ''}${cursor.isEmpty ? '' : '&cursor=${Uri.encodeQueryComponent(cursor)}'}')));

  /// Up to [limit] turns (the backend keeps it to 50) with turn [around] among them, before turn [before], oldest
  /// first: to open a search hit further back than the turns held. [earlier]: turns before them; [gap]: turns
  /// between them and [before].
  Future<({List<Turn> turns, int earlier, int gap})> turnsAround(String conversationId, String around, String before, {required int limit}) =>
      _window(conversationId, 'around', around, before, limit);

  /// Up to [limit] turns just after turn [after], before turn [before] (filling the gap below a search hit), and the gap left.
  Future<({List<Turn> turns, int earlier, int gap})> turnsAfter(String conversationId, String after, String before, {required int limit}) =>
      _window(conversationId, 'after', after, before, limit);

  Future<({List<Turn> turns, int earlier, int gap})> _window(String conversationId, String kind, String turn, String before, int limit) async {
    final data = asMap(await _call('GET', 'conversations/$conversationId/turns?before=${Uri.encodeQueryComponent(before)}&$kind=${Uri.encodeQueryComponent(turn)}&limit=$limit'));
    return (turns: parseList(data['turns'], Turn.fromJson), earlier: data['earlier'] is int ? data['earlier'] as int : 0, gap: data['gap'] is int ? data['gap'] as int : 0);
  }

  /// The [limit] turns just before turn [before], oldest first, and how many are earlier still.
  Future<({List<Turn> turns, int earlier})> earlierTurns(String conversationId, String before, {required int limit}) async {
    final data = asMap(await _call('GET', 'conversations/$conversationId/turns?before=${Uri.encodeQueryComponent(before)}&limit=$limit'));
    return (turns: parseList(data['turns'], Turn.fromJson), earlier: data['earlier'] is int ? data['earlier'] as int : 0);
  }

  Future<Conversation> createConversation(String projectId, {String? account}) async =>
      Conversation.fromJson(asMap(await _call('POST', 'conversations', body: {'projectId': projectId, 'account': ?account})));

  Future<void> rename(String conversationId, String name) => _call('PUT', 'conversations/$conversationId', body: {'name': name});

  /// [effort]: the 思考强度 picked ('' = the model's default; only for a model that lists levels).
  Future<Delivery> send(String conversationId, {required String prompt, List<String> images = const [], String model = '', String effort = '', bool auto = false}) async {
    final data = asMap(await _call('POST', 'conversations/$conversationId/turns', body: {'prompt': prompt, 'images': images, 'model': model, if (effort.isNotEmpty) 'effort': effort, 'auto': auto}));
    return Delivery.values.firstWhere((item) => item.name == data['delivered'], orElse: () => Delivery.turn);
  }

  Future<void> withdraw(String conversationId, String followUpId) => _call('DELETE', 'conversations/$conversationId/follow-ups/$followUpId');

  /// Where uploads for a message go: a project's (.coderfleet-uploads), or 领航's when [projectId] is null.
  String _uploads(String? projectId) => projectId == null ? 'lead/uploads' : 'projects/${Uri.encodeComponent(projectId)}/uploads';
  /// Where an uploaded file is read: a file of a task's 目标 / 验收标准 is the task board's, whatever [projectId] says.
  String _uploadOf(String? projectId, String path) => '${path.startsWith(taskUploads) ? 'taskboard/uploads' : _uploads(projectId)}/${path.split('/').last}';

  /// Uploads a file (up to 500 MB) for a message in the project, or to 领航 when [projectId] is null; returns its path.
  /// The file is the request body, sent as it is read.
  Future<String> upload(String? projectId, String name, Stream<List<int>> data, int size) => _upload(_uploads(projectId), name, data, size);

  /// Uploads a file for a task's 目标 or 验收标准 (kept by the backend until a dispatch hands it to a project); returns its path.
  Future<String> uploadTaskFile(String name, Stream<List<int>> data, int size) => _upload('taskboard/uploads', name, data, size);

  Future<String> _upload(String route, String name, Stream<List<int>> data, int size) async {
    final base = _base ?? await connect();
    final request = http.StreamedRequest('POST', Uri.parse('$base/v1/$route').replace(queryParameters: {'name': name}))
      ..headers.addAll(_headers)
      ..headers['Content-Type'] = 'application/octet-stream'
      ..contentLength = size;
    data.listen(request.sink.add, onError: request.sink.addError, onDone: request.sink.close, cancelOnError: true);
    http.Response response;
    try {
      // At least 100 KB/s, on top of the usual allowance.
      response = await http.Response.fromStream(await _http.send(request)).timeout(Duration(seconds: 120 + size ~/ 100000));
    } on TimeoutException {
      throw BackendError('上传超时');
    } catch (_) {
      // Never sent again by itself; the next call looks for an address that answers, this one last.
      _base = null;
      _failed = base;
      throw BackendError('网络断开了，正在重连');
    }
    return asMap(_decoded(response))['path'] as String? ?? '';
  }

  /// An uploaded image of the project's, or of 领航's when [projectId] is null.
  Future<List<int>> image(String? projectId, String path) async {
    final data = asMap(await _call('GET', _uploadOf(projectId, path), timeout: const Duration(seconds: 60)));
    return base64Decode(data['data'] as String? ?? '');
  }

  /// A file given with a message (any type, up to 50 MB), whole: to save on the phone. [projectId] null: one given to 领航.
  Future<({String name, Uint8List bytes})> uploadFile(String? projectId, String path) async {
    final data = asMap(await _call('GET', _uploadOf(projectId, path), timeout: const Duration(seconds: 300)));
    return (name: uploadName(path), bytes: base64Decode(data['data'] as String? ?? ''));
  }

  /// What the App's file panel shows of a file given with a message: text (the first 512 KB), an image, or that it is binary.
  Future<FilePreview> uploadPreview(String? projectId, String path) async =>
      FilePreview.fromJson(asMap(await _call('GET', '${_uploadOf(projectId, path)}?preview=1', timeout: const Duration(seconds: 120))));

  /// What the App's file panel shows of a file the answer of [turnId] offered.
  Future<FilePreview> sentFilePreview(String turnId, String path) async => FilePreview.fromJson(
      asMap(await _call('GET', 'turns/$turnId/files?preview=1&path=${Uri.encodeQueryComponent(path)}', timeout: const Duration(seconds: 120))));

  /// A file the answer of [turnId] offered with a CF_SEND marker (up to 50 MB), to save on the phone.
  Future<({String name, Uint8List bytes})> sentFile(String turnId, String path) async {
    final data = asMap(await _call('GET', 'turns/$turnId/files?path=${Uri.encodeQueryComponent(path)}', timeout: const Duration(seconds: 300)));
    return (name: data['name'] as String? ?? path.split('/').last, bytes: base64Decode(data['data'] as String? ?? ''));
  }

  /// Branches a new conversation off a finished Claude answer.
  Future<Conversation> fork(String conversationId, String turnId) async =>
      Conversation.fromJson(asMap(await _call('POST', 'conversations/$conversationId/fork', body: {'turnId': turnId})));

  /// Whether the backend has a model for translation (SYSTEM_LLM_* on the computer).
  Future<bool> canTranslate() async => asMap(await _call('GET', 'system-llm'))['configured'] == true;

  Future<String> translate(String text, {String target = '简体中文'}) async =>
      asMap(await _call('POST', 'translate', body: {'text': text, 'target': target}, timeout: const Duration(seconds: 180)))['translated'] as String? ?? '';

  Future<ToolDetail> toolDetail(String turnId, String toolId) async => ToolDetail.fromJson(asMap(await _call('GET', 'turns/$turnId/tools/${Uri.encodeComponent(toolId)}')));

  Future<void> decide(String turnId, String permissionId, {required bool allow}) =>
      _call('POST', 'turns/$turnId/permission', body: {'id': permissionId, 'decision': allow ? 'allow' : 'deny'});

  Future<void> answer(String turnId, String permissionId, Map<String, String> answers) =>
      _call('POST', 'turns/$turnId/permission', body: {'id': permissionId, 'answers': answers});

  Future<void> cancel(String turnId) => _call('POST', 'turns/$turnId/cancel');

  /// Long poll of 领航's thread: null when nothing changed within [wait]. A backend from before 领航 answers 404.
  Future<({String etag, LeadView view})?> leadChanges(String since, {Duration wait = const Duration(seconds: 25)}) async {
    final data = asMap(await _call('GET', 'lead/changes?since=${Uri.encodeQueryComponent(since)}&wait=${wait.inMilliseconds}', timeout: wait + const Duration(seconds: 15)));
    if (data['unchanged'] == true) return null;
    return (etag: data['etag'] as String? ?? '', view: LeadView.fromJson(data));
  }

  /// Says something to 领航 as the user, maybe with files uploaded to it (`upload(null, …)`).
  Future<void> leadSay(String text, {List<String> attachments = const []}) =>
      _call('POST', 'lead/messages', body: {'text': text, if (attachments.isNotEmpty) 'attachments': attachments});

  /// Answers a card: [answer] is one of its options or free text; [answers] holds a question card's picks (question → labels);
  /// [follow]: 按建议办, the backend sends 领航's own view on the card as the answer. [rule]: what the card's tick offers goes with
  /// the answer: with 批准 on an approval card its rule is recorded (这类以后直接批); with 收下并合并 on a job held back by its size
  /// the project's merge limits are raised; with any answer of the user's on a finished turn's card its rule is recorded.
  Future<void> leadAnswer(String askId, {String? answer, Map<String, String>? answers, bool follow = false, bool rule = false, List<String> attachments = const []}) =>
      _call('POST', 'lead/asks/$askId', body: {'answer': ?answer, 'answers': ?answers, if (follow) 'follow': true, if (rule) 'rule': true, if (attachments.isNotEmpty) 'attachments': attachments});

  /// 我知道了: [reminder] (a failed turn, a job done) leaves what waits, until something newer happens in the conversation.
  Future<void> leadDismiss(String conversationId, String reminder) => _call('POST', 'lead/dismiss', body: {'conversation': conversationId, 'reminder': reminder});

  /// 停止 for 领航's own [run] (as the view named it): ended, not carried on. Already over: nothing happens.
  Future<void> leadStop(String run) => _call('POST', 'lead/stop', body: {'run': run});

  /// Which model 领航 judges with: one of [LeadView.names], '' for the first.
  Future<void> leadModel(String name) => _call('PUT', 'lead/model', body: {'model': name});

  /// Takes back what 领航 settled (stops the turn it started or let go on).
  Future<void> leadUndo(String didId) => _call('POST', 'lead/undo/$didId');

  /// 改口 on what 领航 said for the user in a conversation ([LeadItem.amend]): it does not count, [text] goes there as the user's own
  /// words. On an offer it left alone [text] may be empty: the conversation is told to go ahead with it.
  Future<void> leadAmend(String didId, String text) => _call('POST', 'lead/amend/$didId', body: {'text': text});

  /// 这几件都按建议办: each card ([LeadItem.advised]) is answered as 领航 advised. Returns why, for those left unanswered.
  /// [ticked]: the cards whose tick is on; each takes it along, as its own button would.
  Future<List<String>> leadFollow(List<String> askIds, {List<String> ticked = const []}) async =>
      [for (final item in parseList(asMap(await _call('POST', 'lead/follow', body: {'ids': askIds, if (ticked.isNotEmpty) 'rule': ticked}))['left'], (json) => json)) '${item['error'] ?? ''}'.trim()];

  /// A project's merge limits go back to the default ([LeadView.limits] lists the raised ones).
  Future<void> leadResetLimits(String projectId) => _call('DELETE', 'lead/limits/${Uri.encodeComponent(projectId)}');

  /// 任务: every task (newest-updated first) and whom one can be handed to.
  Future<TaskBoard> taskBoard() async => TaskBoard.fromJson(asMap(await _call('GET', 'taskboard')));

  Future<Task> createTask(String title, {String project = ''}) async =>
      Task.fromJson(asMap(await _call('POST', 'taskboard', body: {'title': title, if (project.isNotEmpty) 'project': project})));

  Future<Task> task(String id) async => Task.fromJson(asMap(await _call('GET', 'taskboard/$id')));

  /// The files of 目标 (`goalFiles`) or 验收标准 (`standardFiles`), as a whole list of uploaded paths ([uploadTaskFile]).
  /// The backend refuses a path that did not upload, so the save fails instead of reading as done.
  Future<Task> setTaskFiles(String id, String field, List<String> paths) async => Task.fromJson(asMap(await _call('PUT', 'taskboard/$id', body: {field: paths})));

  /// Changes one of `title`, `goal`, `standard`, `project`, `status` (a [TaskStatus] name).
  Future<Task> updateTask(String id, String field, String value) async => Task.fromJson(asMap(await _call('PUT', 'taskboard/$id', body: {field: value})));

  /// Ticks (or unticks) checklist line [index] (0-based, among the checklist lines) of 验收标准.
  Future<Task> checkTask(String id, int index, {required bool done}) async =>
      Task.fromJson(asMap(await _call('POST', 'taskboard/$id/check', body: {'index': index, 'done': done})));

  /// [playbook]: the 打法 picked (its id); it decides whether the work gets its own git branch and an independent check.
  /// [force]: it still waits for other tasks, and the user said to send it out anyway.
  Future<Task> dispatchTask(String id, DispatchTarget target, String brief, {String playbook = '', bool force = false}) async =>
      Task.fromJson(asMap(await _call('POST', 'taskboard/$id/dispatch', body: {'target': target.toJson(), 'brief': brief, if (playbook.isNotEmpty) 'playbook': playbook, if (force) 'force': true})));

  /// Sets what a task is a part of ([parent]: an id, '' for none) or the tasks it waits for ([blockedBy]); the backend refuses a circle.
  Future<Task> setTaskLinks(String id, {String? parent, List<String>? blockedBy}) async =>
      Task.fromJson(asMap(await _call('PUT', 'taskboard/$id', body: {'parent': ?parent, 'blockedBy': ?blockedBy})));

  /// What a branch dispatch changed so far.
  Future<BranchChanges> dispatchChanges(String id, String dispatchId) async => BranchChanges.fromJson(asMap(await _call('GET', 'taskboard/$id/dispatches/$dispatchId/changes')));

  /// 收下: merges a branch dispatch's work back. 409 when it cannot be taken now.
  Future<Task> acceptDispatch(String id, String dispatchId) async => Task.fromJson(asMap(await _call('POST', 'taskboard/$id/dispatches/$dispatchId/accept', timeout: const Duration(minutes: 2))));

  /// 丢弃: throws a branch dispatch's work away and deletes its branch.
  Future<Task> discardDispatch(String id, String dispatchId) async => Task.fromJson(asMap(await _call('POST', 'taskboard/$id/dispatches/$dispatchId/discard')));

  /// 自动往下做 of a task with tasks under it: on or off.
  Future<Task> setTaskAuto(String id, {required bool on}) async => Task.fromJson(asMap(await _call('PUT', 'taskboard/$id', body: {'auto': on})));

  /// A spec's integration branch: 收下 merges it back where it started (409 when it cannot now), 丢弃 throws all of it away.
  Future<Task> acceptIntegration(String id) async => Task.fromJson(asMap(await _call('POST', 'taskboard/$id/integration/accept', timeout: const Duration(minutes: 2))));
  Future<Task> discardIntegration(String id) async => Task.fromJson(asMap(await _call('POST', 'taskboard/$id/integration/discard')));

  Future<Task> recallDispatch(String id, String dispatchId) async => Task.fromJson(asMap(await _call('POST', 'taskboard/$id/dispatches/$dispatchId/recall')));

  /// Only a task that ended (结束) can be deleted.
  Future<void> deleteTask(String id) => _call('DELETE', 'taskboard/$id');

  void close() => _http.close();
}
