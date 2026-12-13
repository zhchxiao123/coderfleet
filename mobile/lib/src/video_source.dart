import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:http/http.dart' as http;

/// A player gets a temporary loopback URL for one file. Credentials stay in BackendClient,
/// including on redirects or if a decoder tries to follow embedded URLs.
typedef VideoSession = ({Uri url, Future<void> Function() close});

class VideoSource {
  VideoSource(this._read);
  final Future<http.StreamedResponse> Function(String? range) _read;

  Future<VideoSession> open() async {
    final random = Random.secure();
    final path = '/${base64Url.encode(List.generate(18, (_) => random.nextInt(256)))}';
    final server = await HttpServer.bind(InternetAddress.loopbackIPv4, 0);
    server.listen((request) async {
      final response = request.response;
      try {
        if (request.uri.path != path || (request.method != 'GET' && request.method != 'HEAD')) {
          response.statusCode = HttpStatus.notFound;
          return;
        }
        final head = request.method == 'HEAD';
        final upstream = await _read(head ? null : request.headers.value('range')).timeout(const Duration(seconds: 30));
        final ok = (upstream.statusCode == 200 || upstream.statusCode == 206) &&
            (upstream.headers['content-type'] ?? '').startsWith('video/');
        if (!ok) {
          await upstream.stream.listen(null).cancel();
          response.statusCode = upstream.statusCode == 416 ? 416 : 502;
          final range = upstream.headers['content-range'];
          if (upstream.statusCode == 416 && range != null) response.headers.set('content-range', range);
          return;
        }
        response.statusCode = upstream.statusCode;
        response.headers.set('cache-control', 'no-store');
        response.contentLength = upstream.contentLength ?? -1;
        for (final key in ['accept-ranges', 'content-range', 'content-type']) {
          final value = upstream.headers[key];
          if (value != null) response.headers.set(key, value);
        }
        if (head) {
          await upstream.stream.listen(null).cancel();
        } else {
          await response.addStream(upstream.stream);
        }
      } catch (_) {
        // Seeking or leaving the page can close this request while bytes are in flight.
        try { response.statusCode = HttpStatus.badGateway; } catch (_) {}
      } finally {
        try { await response.close(); } catch (_) {}
      }
    });
    return (
      url: Uri(scheme: 'http', host: server.address.address, port: server.port, path: path),
      close: () async { await server.close(force: true); },
    );
  }
}
