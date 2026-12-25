// A saved backend (name, device token, addresses in the order to try) and the
// HTTP client that reaches it. Mirrors the backend's own rules (mobile.ts):
// https anywhere, plain http only to private and mesh addresses.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/io_client.dart';

import 'models.dart';
import 'ssh.dart';
import 'video_source.dart';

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

/// Progress snapshot reported during a streamed file download.
class DownloadProgress {
  const DownloadProgress({required this.received, this.total, this.bytesPerSecond = 0});
  final int received;
  final int? total;
  final double bytesPerSecond;
  double? get fraction => total != null && total! > 0 ? (received / total!).clamp(0.0, 1.0) : null;
}

/// Cancellation handle for an in-flight streamed download.
class DownloadCancelToken {
  bool _canceled = false;
  bool get isCanceled => _canceled;
  final List<void Function()> _listeners = [];

  void cancel() {
    if (_canceled) return;
    _canceled = true;
    for (final listener in List<void Function()>.of(_listeners)) {
      listener();
    }
    _listeners.clear();
  }

  void onCancel(void Function() listener) {
    if (_canceled) {
      listener();
    } else {
      _listeners.add(listener);
    }
  }
}

class DownloadCanceledException implements Exception {
  const DownloadCanceledException();
  @override
  String toString() => '已取消下载';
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
  Profile({
    required this.id,
    required this.name,
    required this.token,
    required this.addresses,
    this.ssh,
    this.secureOnly = false,
  });
  factory Profile.fromJson(Map<String, dynamic> json) => Profile(
    id: json['id'] as String? ?? '',
    name: json['name'] as String? ?? 'CoderFleet',
    token: json['token'] as String? ?? '',
    ssh: json['ssh'] == null ? null : SshHost.fromJson(asMap(json['ssh'])),
    secureOnly: json['secureOnly'] == true,
    addresses: (json['addresses'] as List? ?? const []).whereType<String>().toList(),
  );
  final String id, name, token;
  final List<String> addresses;
  final SshHost? ssh;
  final bool secureOnly;
  String get destination => ssh == null ? addresses.join(' · ') : '${ssh!.user}@${ssh!.host} · SSH';
  Map<String, dynamic> toJson() => {
    'id': id,
    'name': name,
    'token': token,
    'addresses': addresses,
    if (ssh != null) 'ssh': ssh!.toJson(),
    if (secureOnly) 'secureOnly': true,
  };
  Profile copyWith({String? name, List<String>? addresses}) => Profile(
    id: id,
    name: name ?? this.name,
    token: token,
    addresses: addresses ?? this.addresses,
    ssh: ssh,
    secureOnly: secureOnly,
  );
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

/// Management invitations carry a single-use code. Exchange it only over
/// HTTPS, without following redirects or retrying an ambiguous POST.
Future<Profile> pairDevice(String link, {required String id, http.Client? client}) async {
  final uri = Uri.tryParse(link.trim());
  if (uri?.scheme != 'coderfleet' || uri?.host != 'connect') return parsePairing(link, id: id);
  final code = uri!.queryParameters['code'] ?? '';
  if (!code.startsWith('cfp_')) throw BackendError('管理邀请无效');
  final urls = <String>[];
  for (final value in uri.queryParametersAll['url'] ?? <String>[]) {
    if (value.startsWith('https://')) urls.add(checkAddress(value));
  }
  if (urls.isEmpty) throw BackendError('管理邀请需要 HTTPS 地址，也可直接通过 SSH 连接');
  final httpClient = client ?? http.Client();
  try {
    final req = http.Request('POST', Uri.parse('${urls.first}/v1/pair'))
      ..followRedirects = false
      ..headers['Authorization'] = 'Bearer $code';
    final res = await httpClient.send(req).then(http.Response.fromStream).timeout(const Duration(seconds: 15));
    if (res.statusCode != 201) throw BackendError('管理邀请无效、已使用或已过期');
    final result = asMap(jsonDecode(utf8.decode(res.bodyBytes)));
    final token = result['token'];
    if (token is! String || !token.startsWith('cfd_') || asMap(result['device'])['access'] != 'full') {
      throw BackendError('管理授权失败');
    }
    return Profile(
      id: id,
      name: uri.queryParameters['name'] ?? 'CoderFleet',
      token: token,
      addresses: urls,
      secureOnly: true,
    );
  } on BackendError {
    rethrow;
  } catch (_) {
    throw BackendError('无法确认配对结果，请检查设备列表后再生成邀请');
  } finally {
    if (client == null) httpClient.close();
  }
}

/// One backend: finds a reachable address (in order) and calls the chat API on it.
class BackendClient {
  BackendClient(this.profile, {http.Client? client, this.probeTimeout = const Duration(seconds: 4)})
    : _tunnel = profile.ssh == null ? null : SshTunnel(profile.ssh!),
      _http = client ?? (profile.ssh == null ? http.Client() : IOClient(HttpClient()..findProxy = (_) => 'DIRECT'));
  final SshTunnel? _tunnel;
  bool get owner => profile.ssh != null;
  String get _expired => owner ? '后端令牌已失效，请通过 SSH 重新连接服务器' : '这台手机的令牌已失效，请重新配对';
  bool applePushActive = false;
  int applePushVersion = 0;
  bool _full = false;
  bool get canManage => owner || _full;
  Future<bool> checkAccess() async {
    if (owner) return true;
    final device = asMap(await _call('GET', 'device'));
    return _full = device['access'] == 'full' && _base?.startsWith('https://') == true;
  }

  Future<Object?> manage(String method, String path, {Object? body}) {
    if (!canManage) throw BackendError('此连接未授权管理', status: 403);
    return _call(method, path, body: body, timeout: const Duration(seconds: 90));
  }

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
    List<String> addresses;
    try {
      addresses = _tunnel == null ? _order : [await _tunnel.address()];
    } catch (error) {
      throw BackendError(error is StateError ? error.message : 'SSH 隧道未连接，请检查网络和登录凭据');
    }
    for (final address in addresses) {
      if ((profile.secureOnly || _full) && !address.startsWith('https://')) continue;
      try {
        final request = http.Request('GET', Uri.parse('$address/v1/health'))
          ..followRedirects = false
          ..headers.addAll(_headers);
        final response = await _http.send(request).then(http.Response.fromStream).timeout(probeTimeout);
        if (response.statusCode == 401) throw BackendError(_expired, status: 401);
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
      final request = http.Request(method, Uri.parse('$base/v1/$path'))..followRedirects = false
        ..headers.addAll(_headers);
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
    if (response.statusCode >= 300) {
      final message = asMap(data)['error'] as String? ?? 'HTTP ${response.statusCode}';
      throw BackendError(response.statusCode == 401 ? _expired : message, status: response.statusCode);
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

  // Only used to resolve a saved ID outside the paged list. This endpoint
  // excludes archived conversations and works with chat-only credentials.
  Future<Conversation?> findConversation(String id) async {
    final list = parseList(await _call('GET', 'conversations'), Conversation.fromJson);
    return list.where((item) => item.id == id).firstOrNull;
  }

  /// Long poll of the conversation list: returns null when nothing changed within [wait].
  /// Only the [limit] most recent conversations come back; `total` counts all of them. (A search is GET search.)
  Future<({String etag, List<Conversation> conversations, int total, List<ScheduleFailure> scheduleFailures, List<TaskNotice> taskNotices, List<LeadNotice> leadNotices, DateTime? now})?> conversationChanges(String since,
      {Duration wait = const Duration(seconds: 25), required int limit}) async {
    final data = asMap(await _call('GET',
        'conversations/changes?since=${Uri.encodeQueryComponent(since)}&wait=${wait.inMilliseconds}&limit=$limit',
        timeout: wait + const Duration(seconds: 15)));
    if (data['unchanged'] == true) return null;
    final conversations = parseList(data['conversations'], Conversation.fromJson);
    // A backend from before paging sends everything and no total.
    return (etag: data['etag'] as String? ?? '', conversations: conversations, total: data['total'] is int ? data['total'] as int : conversations.length,
        scheduleFailures: parseList(data['scheduleFailures'], ScheduleFailure.fromJson),
        taskNotices: parseList(data['taskNotices'], TaskNotice.fromJson).where((n) => n.valid).toList(),
        // (A backend from before them lists none.)
        leadNotices: parseList(data['leadNotices'], LeadNotice.fromJson).where((n) => n.valid).toList(),
        // The backend's clock as it answered (null from a backend from before it).
        now: DateTime.tryParse(data['now'] as String? ?? ''));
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

  Future<Conversation> createConversation(String projectId, {String? account, String? projectUid, String? sendId}) async =>
      Conversation.fromJson(asMap(await _call('POST', 'conversations', body: {'sendId': ?sendId, 'projectUid': ?projectUid, 'projectId': projectId, 'account': ?account})));

  Future<void> rename(String conversationId, String name) => _call('PUT', 'conversations/$conversationId', body: {'name': name});

  Future<void> setPinned(String conversationId, bool pinned) => _call('PUT', 'conversations/$conversationId', body: {'pinned': pinned});

  /// 在独立分支上做: whether the project (as [account]) can work in a branch of its own, and why not when it cannot.
  Future<({bool supported, String reason})> jobSupport(String projectId, {String? account}) async {
    final data = asMap(await _call('GET', 'projects/${Uri.encodeComponent(projectId)}/job-support${account == null ? '' : '?account=${Uri.encodeQueryComponent(account)}'}'));
    return (supported: data['supported'] == true, reason: data['reason'] as String? ?? '');
  }

  /// The conversation's branch (null when it never had one).
  Future<Job?> job(String conversationId) async {
    final data = asMap(await _call('GET', 'conversations/$conversationId/job'));
    return data['job'] is Map ? Job.fromJson(asMap(data['job'])) : null;
  }

  /// [job]: 在独立分支上做 — this message starts the conversation's work in a branch of its own (the App's `job: true`).
  Future<Delivery> send(String conversationId, {String? sendId, required String prompt, List<String> images = const [], String model = '', String effort = '', bool auto = false, bool job = false}) async {
    final data = asMap(await _call('POST', 'conversations/$conversationId/turns', body: {'sendId': ?sendId, 'prompt': prompt, 'images': images, 'model': model, if (effort.isNotEmpty) 'effort': effort, 'auto': auto, if (job) 'job': true}));
    return Delivery.values.firstWhere((item) => item.name == data['delivered'], orElse: () => Delivery.turn);
  }

  Future<void> withdraw(String conversationId, String followUpId) => _call('DELETE', 'conversations/$conversationId/follow-ups/$followUpId');

  /// Where uploads for a message go: a project's (.coderfleet-uploads), or 领航's when [projectId] is null.
  String _uploads(String? projectId) => projectId == null ? 'lead/uploads' : 'projects/${Uri.encodeComponent(projectId)}/uploads';
  /// Where an uploaded file is read.
  String _uploadOf(String? projectId, String path) => '${_uploads(projectId)}/${path.split('/').last}';

  /// Uploads a file (up to 500 MB) for a message in the project, or to 领航 when [projectId] is null; returns its path.
  /// The file is the request body, sent as it is read.
  Future<String> upload(String? projectId, String name, Stream<List<int>> data, int size) => _upload(_uploads(projectId), name, data, size);

  Future<String> _upload(String route, String name, Stream<List<int>> data, int size) async {
    final base = _base ?? await connect();
    final request = http.StreamedRequest('POST', Uri.parse('$base/v1/$route').replace(queryParameters: {'name': name}))
      ..followRedirects = false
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

  Future<FilePreview> _preview(String route, [int page = 1]) async {
    final query = page == 1 ? '$route=1' : '$route=1&page=$page';
    final data = asMap(await _call('GET', query, timeout: const Duration(seconds: 120)));
    if (data['kind'] == 'pdf') return FilePreview.fromJson(data, loadPage: (next) => _preview(route, next));
    if (data['kind'] != 'video') return FilePreview.fromJson(data);
    return FilePreview.fromJson(data, video: VideoSource((range) async {
      final base = _base ?? await connect();
      final request = http.Request('GET', Uri.parse('$base/v1/$route=video'))
        ..followRedirects = false
        ..headers.addAll(_headers);
      if (range != null) request.headers['Range'] = range;
      return _http.send(request);
    }));
  }

  Future<FilePreview> uploadPreview(String? projectId, String path) =>
      _preview('${_uploadOf(projectId, path)}?preview');

  Future<FilePreview> sentFilePreview(String turnId, String path) =>
      _preview('turns/$turnId/files?path=${Uri.encodeQueryComponent(path)}&preview');

  /// A file the answer of [turnId] offered with a CF_SEND marker (up to 50 MB), to save on the phone.
  Future<({String name, Uint8List bytes})> sentFile(String turnId, String path) async {
    final data = asMap(await _call('GET', 'turns/$turnId/files?path=${Uri.encodeQueryComponent(path)}', timeout: const Duration(seconds: 300)));
    return (name: data['name'] as String? ?? path.split('/').last, bytes: base64Decode(data['data'] as String? ?? ''));
  }

  /// A file 领航 wrote in its own directory (a task's 成果, `deliverables/<task id>/…`), as the file view shows it.
  Future<FilePreview> leadFilePreview(String path) => _preview('lead/files?path=${Uri.encodeQueryComponent(path)}&preview');

  /// A file of a task's archive (统一交付: what a branch sent, kept after its worktree is gone), by its `archive` path.
  Future<FilePreview> archivedPreview(String path) => _preview('lead/archive?path=${Uri.encodeQueryComponent(path)}&preview');

  /// Such an archived file whole, to save on the phone.
  Future<({String name, Uint8List bytes})> archivedFile(String path) async {
    final data = asMap(await _call('GET', 'lead/archive?path=${Uri.encodeQueryComponent(path)}&raw=1', timeout: const Duration(seconds: 300)));
    return (name: data['name'] as String? ?? path.split('/').last, bytes: base64Decode(data['data'] as String? ?? ''));
  }

  /// Such a file whole (up to 50 MB), to save on the phone.
  Future<({String name, Uint8List bytes})> leadFile(String path) async {
    final data = asMap(await _call('GET', 'lead/files?path=${Uri.encodeQueryComponent(path)}&raw=1', timeout: const Duration(seconds: 300)));
    return (name: data['name'] as String? ?? path.split('/').last, bytes: base64Decode(data['data'] as String? ?? ''));
  }

  static String _safeTempName(String raw) {
    final base = raw.split('/').last.replaceAll(RegExp(r'[\r\n\x00/\\]'), '_').trim();
    return base.isEmpty ? 'download' : base;
  }

  static String _withDownloadQuery(String route) {
    if (RegExp(r'(?:[?&])download=1(?:&|$)').hasMatch(route)) return route;
    return '$route${route.contains('?') ? '&' : '?'}download=1';
  }

  /// Streams a file directly to a temporary file on disk (no 50 MB cap, no full-file memory buffer),
  /// reporting throttled byte progress and speed, supporting cancellation and legacy JSON backends.
  /// Caller is responsible for deleting `file.parent` once saved or discarded.
  Future<({String name, File file})> downloadToTemp(
    String route, {
    required String fallbackName,
    void Function(DownloadProgress progress)? onProgress,
    DownloadCancelToken? cancel,
    Duration idleTimeout = const Duration(seconds: 60),
  }) async {
    if (cancel?.isCanceled == true) throw const DownloadCanceledException();
    final downloadRoute = _withDownloadQuery(route);
    final base = _base ?? await connect();
    final headers = {'Authorization': 'Bearer ${profile.token}'};

    Future<http.StreamedResponse> openStream(String origin) {
      final request = http.Request('GET', Uri.parse('$origin/v1/$downloadRoute'))
        ..followRedirects = false
        ..headers.addAll(headers);
      return _http.send(request).timeout(const Duration(seconds: 30));
    }

    http.StreamedResponse response;
    try {
      response = await openStream(base);
    } catch (error) {
      if (cancel?.isCanceled == true) throw const DownloadCanceledException();
      final failure = BackendError(error is TimeoutException ? '后端没有响应' : '网络断开了，正在重连');
      _base = null;
      _failed = base;
      String next;
      try {
        next = await connect();
      } on BackendError catch (unreachable) {
        if (unreachable.unauthorized) rethrow;
        throw failure;
      }
      if (next == base) throw failure;
      try {
        response = await openStream(next);
      } catch (again) {
        if (again is BackendError) rethrow;
        _base = null;
        throw failure;
      }
    }

    final safeName = _safeTempName(fallbackName);
    final contentType = (response.headers['content-type'] ?? '').toLowerCase();

    // Error responses or legacy JSON backends that ignore `?download=1`.
    if (response.statusCode >= 300 || contentType.contains('application/json')) {
      final full = await http.Response.fromStream(response).timeout(idleTimeout);
      final data = asMap(_decoded(full));
      if (cancel?.isCanceled == true) throw const DownloadCanceledException();
      final bytes = base64Decode(data['data'] as String? ?? '');
      final name = _safeTempName(data['name'] as String? ?? safeName);
      final dir = await Directory.systemTemp.createTemp('cf-dl-');
      final file = File('${dir.path}/$name');
      await file.writeAsBytes(bytes, flush: true);
      onProgress?.call(DownloadProgress(received: bytes.length, total: bytes.length));
      return (name: name, file: file);
    }

    final rawLength = response.contentLength;
    final total = rawLength != null && rawLength >= 0 ? rawLength : null;
    final dir = await Directory.systemTemp.createTemp('cf-dl-');
    final file = File('${dir.path}/$safeName');
    IOSink? sink;
    StreamSubscription<List<int>>? subscription;
    Timer? idleTimer;
    var finished = false;
    var received = 0;

    try {
      sink = file.openWrite();
      final completer = Completer<void>();
      final watch = Stopwatch()..start();
      var lastReportMs = 0;
      var sampleMs = 0;
      var sampleBytes = 0;
      var speed = 0.0;

      void fail(Object error, [StackTrace? stack]) {
        if (!completer.isCompleted) completer.completeError(error, stack);
      }

      void armIdle() {
        idleTimer?.cancel();
        idleTimer = Timer(idleTimeout, () => fail(BackendError('下载超时，连接长时间没有数据传输')));
      }

      onProgress?.call(DownloadProgress(received: 0, total: total));
      armIdle();

      var streamDone = false;
      subscription = response.stream.listen(
        (chunk) {
          if (cancel?.isCanceled == true) {
            fail(const DownloadCanceledException());
            return;
          }
          armIdle();
          if (chunk.isNotEmpty) {
            sink!.add(chunk);
            received += chunk.length;
            final nowMs = watch.elapsedMilliseconds;
            final elapsed = nowMs - sampleMs;
            if (elapsed >= 350) {
              final instant = (received - sampleBytes) * 1000.0 / elapsed;
              speed = speed > 0 ? speed * 0.65 + instant * 0.35 : instant;
              sampleMs = nowMs;
              sampleBytes = received;
            }
            if (nowMs - lastReportMs >= 100) {
              lastReportMs = nowMs;
              onProgress?.call(DownloadProgress(received: received, total: total, bytesPerSecond: speed));
            }
          }
        },
        onError: (Object error, StackTrace stack) {
          streamDone = true;
          fail(error is BackendError ? error : BackendError('网络断开了，下载中断'), stack);
        },
        onDone: () {
          streamDone = true;
          if (!completer.isCompleted) completer.complete();
        },
        cancelOnError: true,
      );

      cancel?.onCancel(() {
        fail(const DownloadCanceledException());
      });

      await completer.future;
      idleTimer?.cancel();
      if (!streamDone) await subscription.cancel();
      subscription = null;

      if (cancel?.isCanceled == true) throw const DownloadCanceledException();
      if (total != null && received != total) {
        throw BackendError('下载不完整，请重试');
      }

      await sink.flush();
      await sink.close();
      sink = null;
      finished = true;
      onProgress?.call(DownloadProgress(received: received, total: total ?? received, bytesPerSecond: speed));
      return (name: safeName, file: file);
    } finally {
      idleTimer?.cancel();
      await subscription?.cancel();
      if (sink != null) {
        try { await sink.close(); } catch (_) {}
      }
      if (!finished) {
        try { await dir.delete(recursive: true); } catch (_) {}
      }
    }
  }

  /// Streams a CF_SEND file offered by [turnId] directly to a temporary file (no 50 MB cap).
  Future<({String name, File file})> downloadSentFile(String turnId, String path,
      {void Function(DownloadProgress)? onProgress, DownloadCancelToken? cancel}) =>
      downloadToTemp('turns/$turnId/files?path=${Uri.encodeQueryComponent(path)}',
          fallbackName: path.split('/').last, onProgress: onProgress, cancel: cancel);

  /// Streams an uploaded attachment directly to a temporary file (no 50 MB cap).
  Future<({String name, File file})> downloadUploadFile(String? projectId, String path,
      {void Function(DownloadProgress)? onProgress, DownloadCancelToken? cancel}) =>
      downloadToTemp(_uploadOf(projectId, path),
          fallbackName: uploadName(path), onProgress: onProgress, cancel: cancel);

  /// Streams a 领航 deliverable file directly to a temporary file (no 50 MB cap).
  Future<({String name, File file})> downloadLeadFile(String path,
      {void Function(DownloadProgress)? onProgress, DownloadCancelToken? cancel}) =>
      downloadToTemp('lead/files?path=${Uri.encodeQueryComponent(path)}&raw=1',
          fallbackName: path.split('/').last, onProgress: onProgress, cancel: cancel);

  /// Streams a task's archived deliverable file directly to a temporary file (no 50 MB cap).
  Future<({String name, File file})> downloadArchivedFile(String path,
      {void Function(DownloadProgress)? onProgress, DownloadCancelToken? cancel}) =>
      downloadToTemp('lead/archive?path=${Uri.encodeQueryComponent(path)}&raw=1',
          fallbackName: path.split('/').last, onProgress: onProgress, cancel: cancel);

  /// Streams a project file directly to a temporary file (requires management access; no 50 MB cap).
  Future<({String name, File file})> downloadProjectFile(String projectId, String path,
      {void Function(DownloadProgress)? onProgress, DownloadCancelToken? cancel}) {
    if (!canManage) throw BackendError('此连接未授权管理', status: 403);
    return downloadToTemp('projects/${Uri.encodeComponent(projectId)}/files/raw?path=${Uri.encodeQueryComponent(path)}',
        fallbackName: path.split('/').last, onProgress: onProgress, cancel: cancel);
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

  /// Lines of 领航's thread older than [before] (the id of the oldest one the App has), a page of them, and how many are older still.
  Future<({List<LeadItem> items, int earlier})> leadEarlier(String before, {String channel = ''}) async {
    final scope = channel.isEmpty ? '' : '&channel=${Uri.encodeQueryComponent(channel)}';
    final data = asMap(await _call('GET', 'lead/earlier?before=${Uri.encodeQueryComponent(before)}$scope'));
    return (items: parseList(data['items'], LeadItem.fromJson), earlier: data['earlier'] is int ? data['earlier'] as int : 0);
  }

  /// Says something to 领航 as the user, maybe with files uploaded to it (`upload(null, …)`).
  Future<LeadItem?> leadSay(String text, {List<String> attachments = const [], String channel = ''}) async {
    final response = await _call('POST', 'lead/messages', body: {
      'text': text, if (channel.isNotEmpty) 'channel': channel, if (attachments.isNotEmpty) 'attachments': attachments,
    });
    // Older servers can acknowledge without a line. The next poll still works.
    if (response is! Map || response['item'] is! Map) return null;
    final item = LeadItem.fromJson({'channel': channel, ...asMap(response['item'])});
    return item.type == 'user' && item.id.isNotEmpty ? item : null;
  }

  Future<({String id, LeadView view, TaskCommitPrompt? commitPrompt})> leadBoard(Map<String, dynamic> body) async {
    final data = asMap(await _call('POST', 'lead/board', body: body));
    final prompt = data['commitPrompt'] is Map
        ? TaskCommitPrompt.fromJson(asMap(data['commitPrompt']))
        : null;
    return (id: data['id'] as String, view: LeadView.fromJson(data), commitPrompt: prompt);
  }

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

  /// Words said while 领航 answers and not read yet: [to] 'steer' puts them into the run going on (插话), 'queue' has them wait
  /// for a run of their own (排队). Read meanwhile: refused, and said.
  Future<void> leadRoute(String id, String to) => _call('POST', 'lead/messages/$id/route', body: {'to': to});

  /// Takes back words nothing has read yet; their text comes back, to edit and send again.
  Future<String> leadWithdraw(String id) async { final text = asMap(await _call('DELETE', 'lead/messages/$id'))['text']; return text is String ? text : ''; }

  /// What sending does while 领航 answers: 'steer' (插话) or 'queue' (排队).
  Future<void> leadBusyEnter(String value) => _call('PUT', 'lead/model', body: {'busyEnter': value});

  /// Which model 领航 judges with: one of [LeadView.names], '' for the first.
  Future<void> leadModel(String name) => _call('PUT', 'lead/model', body: {'model': name});

  /// 思考量: how much 领航's model thinks before it answers (one of [LeadView.thinkingLevels]).
  Future<void> leadThinking(String level) => _call('PUT', 'lead/model', body: {'thinking': level});

  /// 每天的花费上限: the most 领航's model may cost in a day, in USD (0: no cap). What is not such a number is refused, and said.
  Future<void> leadSpendCap(Object cap) => _call('PUT', 'lead/model', body: {'spendCap': cap});

  /// 巡查: whether 领航 looks over the tasks by itself every few minutes.
  Future<void> leadPatrol(bool on) => _call('PUT', 'lead/model', body: {'patrol': on});

  /// 简报时间: when its daily brief is written (`HH:MM` on the workspace's clock); '' for none.
  Future<void> leadBriefAt(String time) => _call('PUT', 'lead/model', body: {'briefAt': time});

  /// Takes back what 领航 settled (stops the turn it started or let go on).
  Future<void> leadUndo(String didId) => _call('POST', 'lead/undo/$didId');

  /// 这几件都按建议办: each card ([LeadItem.advised]) is answered as 领航 advised. Returns why, for those left unanswered.
  /// [ticked]: the cards whose tick is on; each takes it along, as its own button would.
  Future<List<String>> leadFollow(List<String> askIds, {List<String> ticked = const []}) async =>
      [for (final item in parseList(asMap(await _call('POST', 'lead/follow', body: {'ids': askIds, if (ticked.isNotEmpty) 'rule': ticked}))['left'], (json) => json)) '${item['error'] ?? ''}'.trim()];

  /// 记住？ ([LeadView.remembering]): `save` adds its line to 记忆 or 规矩, `skip` waves it off. Returns the view.
  Future<LeadView> leadRemember(String id, String action) async => LeadView.fromJson(asMap(await _call('POST', 'lead/remember/$id', body: {'action': action})));

  /// 规矩、记忆、打法: the three texts 领航 goes by, whole, each with the version a save is checked against.
  Future<LeadRecallPage> leadRecall(String query, String scope, int offset) async =>
      LeadRecallPage.fromJson(asMap(await _call('POST', 'lead/recall', body: {'query': query, 'scope': scope, 'offset': offset})));

  Future<LeadKnowledge> reviewLeadRecall(LeadRecollection row, String base, String action, String? text, String? replace) async =>
      LeadKnowledge.fromJson(asMap(await _call('POST', 'lead/recall/review',
        body: {'id': row.id, 'proof': row.proof, 'base': base, 'action': action, 'text': ?text, 'replace': ?replace})));

  Future<LeadKnowledge> changeLeadMemory(String id, String action, String base, {String? text, String? until}) async =>
      LeadKnowledge.fromJson(asMap(await _call('POST', 'lead/memories/${Uri.encodeComponent(id)}/changes',
        body: {'action': action, 'base': base, 'text': ?text, 'until': ?until})));

  Future<LeadKnowledge> leadKnowledge() async => LeadKnowledge.fromJson(asMap(await _call('GET', 'lead/knowledge')));

  /// Saves 规矩 (`rules`) or 记忆 (`memory`) whole. [base]: the version that was edited; refused (409, in words) when the text changed
  /// meanwhile (the other App, or a line 领航 added), or is too long. Returns the texts as they are now.
  Future<LeadKnowledge> leadSaveText(String kind, {required String text, required String base}) async =>
      LeadKnowledge.fromJson(asMap(await _call('PUT', 'lead/knowledge/$kind', body: {'text': text, 'base': base})));

  /// Saves a playbook ([slug] '' and [base] '': a new one, named by its first heading) or, with [remove], deletes it; refused as
  /// [leadSaveText] is. Returns the texts as they are now.
  Future<LeadKnowledge> leadSavePlaybook({required String slug, required String text, required String base, bool remove = false}) async =>
      LeadKnowledge.fromJson(asMap(await _call('PUT', 'lead/knowledge/playbook', body: {'slug': slug, 'text': text, 'base': base, if (remove) 'remove': true})));

  /// What the phone may do with an outside tool server ([LeadView.tools]): `tier` sets [tool]'s tier (`off` / `read` / `ask`), `disable`
  /// switches the server off, `remove` takes it away. Connecting one and switching it on again are the desktop App's. Returns the view.
  Future<LeadView> leadToolRevoke({required String action, required String id, String? tool, String? tier}) async =>
      LeadView.fromJson(asMap(await _call('POST', 'lead/tools/revoke', body: {'action': action, 'id': id, 'tool': ?tool, 'tier': ?tier})));

  /// A project's merge limits go back to the default ([LeadView.limits] lists the raised ones).
  Future<void> leadResetLimits(String projectId) => _call('DELETE', 'lead/limits/${Uri.encodeComponent(projectId)}');

  /// Refreshes a `live` block inside a declarative Intelligent UI panel from host truth.
  Future<Map<String, dynamic>> leadUiLive(Map<String, dynamic> query) async =>
      asMap(await _call('POST', 'lead/ui/live', body: query));

  // 定时: the same routes and checks as the desktop's 定时 page.
  Future<List<Schedule>> schedules() async => parseList(await _call('GET', 'schedules'), Schedule.fromJson);

  /// One 定时 with its runs (newest first).
  Future<Schedule> schedule(String id) async => Schedule.fromJson(asMap(await _call('GET', 'schedules/$id')));

  /// What [fields] would make (with [id]: of that 定时), changing nothing: the lines 确认并保存 confirms.
  Future<SchedulePreview> schedulePreview(Map<String, dynamic> fields, {String? id}) async =>
      SchedulePreview.fromJson(asMap(await _call('POST', 'schedules/preview', body: {'id': ?id, ...fields})));

  /// Saves a new 定时 ([id] null) or a change, as confirmed by the user (the backend refuses one that needs it without).
  Future<Schedule> saveSchedule(Map<String, dynamic> fields, {String? id}) async => Schedule.fromJson(asMap(id == null
      ? await _call('POST', 'schedules', body: {...fields, 'confirmed': true})
      : await _call('PUT', 'schedules/$id', body: {...fields, 'confirmed': true})));

  /// On or off: needs no confirmation.
  Future<Schedule> switchSchedule(String id, bool enabled) async => Schedule.fromJson(asMap(await _call('PUT', 'schedules/$id', body: {'enabled': enabled})));

  Future<void> deleteSchedule(String id) => _call('DELETE', 'schedules/$id');

  /// 立即跑一次, as confirmed: the conversation it opened.
  Future<String> runSchedule(String id) async => asMap(await _call('POST', 'schedules/$id/run', timeout: const Duration(seconds: 240)))['conversationId'] as String? ?? '';

  void close() { _http.close(); _tunnel?.close(); }
}
