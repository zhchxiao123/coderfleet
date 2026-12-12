// The only destination of a forwarded connection is the backend on the verified host.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dartssh2/dartssh2.dart';

import 'version.dart';

typedef TrustHost = Future<bool> Function(String algorithm, String fingerprint);

class SshHost {
  const SshHost({
    required this.user,
    required this.host,
    required this.port,
    required this.credential,
    this.key = false,
    this.fingerprint = '',
    this.backendPort = 0,
  });
  final String user, host, credential, fingerprint;
  final int port, backendPort;
  final bool key;

  factory SshHost.fromJson(Map<String, dynamic> json) => SshHost(
    user: json['user'],
    host: json['host'],
    port: json['port'],
    credential: json['credential'],
    key: json['key'],
    fingerprint: json['fingerprint'],
    backendPort: json['backendPort'],
  );
  // Only written by SecureProfileStore.
  Map<String, dynamic> toJson() => {
    'user': user,
    'host': host,
    'port': port,
    'credential': credential,
    'key': key,
    'fingerprint': fingerprint,
    'backendPort': backendPort,
  };

  SshHost verified(String pin, int servicePort) => SshHost(
    user: user,
    host: host,
    port: port,
    credential: credential,
    key: key,
    fingerprint: pin,
    backendPort: servicePort,
  );

  Future<SSHClient> open([TrustHost? trust]) async {
    final identities = key ? SSHKeyPair.fromPem(credential) : null;
    final socket = await SSHSocket.connect(host, port, timeout: const Duration(seconds: 15));
    var mismatch = false;
    final client = SSHClient(
      socket,
      username: user,
      identities: identities,
      onPasswordRequest: key ? null : () => credential,
      onVerifyHostKey: (type, bytes) async {
        final pin = utf8.decode(bytes);
        if (fingerprint.isNotEmpty) {
          mismatch = pin != fingerprint;
          return !mismatch;
        }
        return trust != null && await trust(type, pin);
      },
    );
    try {
      await client.authenticated.timeout(const Duration(minutes: 2));
      return client;
    } catch (_) {
      client.close();
      throw StateError(mismatch ? '服务器主机指纹已改变，请核对身份后重新连接' : 'SSH 认证失败，请检查身份与凭据');
    }
  }
}

class SshTunnel {
  SshTunnel(this.host);
  final SshHost host;
  SSHClient? _ssh;
  Future<SSHClient>? _connecting;
  Future<ServerSocket>? _listener;
  bool _closed = false;

  Future<String> address() async {
    if (_closed || host.backendPort < 1 || host.backendPort > 65535 || host.fingerprint.isEmpty) {
      throw StateError('无效的 SSH 连接');
    }
    await _client();
    final server = await (_listener ??= _listen());
    return 'http://127.0.0.1:${server.port}';
  }

  Future<SSHClient> _client() async {
    if (_closed) throw StateError('已断开');
    if (_ssh != null && !_ssh!.isClosed) return _ssh!;
    try {
      final client = await (_connecting ??= host.open());
      if (_closed) {
        client.close();
        throw StateError('已断开');
      }
      return _ssh = client;
    } finally {
      _connecting = null;
    }
  }

  Future<ServerSocket> _listen() async {
    final server = await ServerSocket.bind(InternetAddress.loopbackIPv4, 0);
    server.listen(_forward);
    return server;
  }

  Future<void> _forward(Socket socket) async {
    try {
      final client = await _client();
      final channel = await client.forwardLocal('127.0.0.1', host.backendPort);
      try {
        await Future.wait([
          socket.cast<List<int>>().pipe(channel.sink),
          channel.stream.cast<List<int>>().pipe(socket),
        ], eagerError: true);
      } finally {
        channel.destroy();
      }
    } catch (_) {
      // The HTTP caller handles a broken connection. Never replay a write.
    } finally {
      socket.destroy();
    }
  }

  void close() {
    _closed = true;
    _listener?.then((s) => s.close());
    _ssh?.close();
  }
}

Future<String> remoteCommand(SSHClient client, String command, String failure, {int minutes = 1}) async {
  final result = await client.runWithResult(command).timeout(Duration(minutes: minutes));
  if (result.exitCode != 0) throw StateError(failure);
  return utf8.decode(result.stdout, allowMalformed: true).trim();
}

const probeCommand = r'''
set -e
uname -sm
if docker version --format '{{.Server.Version}}' >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then echo ready
elif command -v docker >/dev/null 2>&1; then echo unavailable
elif [ -f /etc/os-release ] && . /etc/os-release && [ "$ID" = ubuntu ] && { [ "$(id -u)" = 0 ] || sudo -n true 2>/dev/null; }; then echo install
else echo unsupported; fi
base="${CODERFLEET_BACKEND_HOME:-$HOME/.coderfleet-backend}"
cat "$base/current/VERSION" 2>/dev/null || echo -
''';

// No user-controlled values are interpolated into shell commands.
const installDocker = r'''
set -e
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo -n "$@"; fi; }
as_root apt-get update -qq
as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y docker.io docker-compose-v2 ca-certificates curl
as_root systemctl enable --now docker
if [ "$(id -u)" != 0 ]; then as_root usermod -aG docker "$(id -un)"; fi
''';

String installBackend(String arch) {
  if (!['arm64', 'x64'].contains(arch)) throw ArgumentError('不支持的架构');
  final url =
      'https://github.com/zhchxiao123/coderfleet/releases/download/app-v$appVersion/coderfleet-backend-$appVersion-linux-$arch.tar.gz';
  return '''
set -e
umask 077
work=\$(mktemp -d)
trap 'rm -rf "\$work"' EXIT
cd "\$work"
if command -v curl >/dev/null; then
 curl -fsSL --proto '=https' --proto-redir '=https' '$url' -o backend.tar.gz
else
 wget --https-only -q '$url' -O backend.tar.gz
fi
tar xzf backend.tar.gz
sh coderfleet-backend/install.sh
''';
}

const existingBackend = r'''
set -e
bin="${CODERFLEET_BACKEND_HOME:-$HOME/.coderfleet-backend}/current/bin/coderfleet-backend"
"$bin" status >/dev/null
printf 'CODERFLEET_INSTALL_RESULT '
"$bin" init
''';

({int port, String token}) installationResult(String output) {
  const marker = 'CODERFLEET_INSTALL_RESULT ';
  final line = output.split('\n').where((s) => s.startsWith(marker)).lastOrNull;
  if (line != null) {
    try {
      final result = jsonDecode(line.substring(marker.length));
      final port = result['port'], token = result['token'];
      if (port is int && port > 0 && port <= 65535 && token is String && token.length >= 24) {
        return (port: port, token: token);
      }
    } catch (_) {
      /* Never display installer output containing credentials. */
    }
  }
  throw StateError('后端没有返回有效的连接信息');
}
