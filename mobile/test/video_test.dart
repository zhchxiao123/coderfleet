import 'package:coderfleet_mobile/src/backend.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

void main() {
  test('the player can seek in one attachment without receiving the backend token', () async {
    final requests = <String>[];
    final client = BackendClient(Profile(id: 'one', name: 'test', token: 'cfd_private', addresses: ['https://example.com']),
      client: MockClient((req) async {
        expect(req.headers['Authorization'], 'Bearer cfd_private');
        expect(req.followRedirects, isFalse);
        if (req.url.path.endsWith('health')) return http.Response('{"service":"coderfleet-node"}', 200);
        if (req.url.queryParameters['preview'] == '1') return http.Response('{"kind":"video","mime":"video/mp4","size":10,"name":"clip.mp4"}', 200);
        expect(req.url.queryParameters['preview'], 'video');
        if (req.headers['Range'] == null) {
          return http.Response.bytes(List.filled(10, 0), 200, headers: {'content-type': 'video/mp4', 'accept-ranges': 'bytes'});
        }
        if (req.headers['Range'] == 'bytes=10-') {
          return http.Response('', 416, headers: {'content-range': 'bytes */10'});
        }
        requests.add(req.url.path);
        expect(req.headers['Range'], 'bytes=3-6');
        return http.Response.bytes([3, 4, 5, 6], 206, headers: {'content-type': 'video/mp4', 'content-range': 'bytes 3-6/10'});
      }));
    addTearDown(client.close);
    for (final file in [
      await client.uploadPreview('app', '123-clip.mp4'),
      await client.uploadPreview(null, '123-clip.mp4'),
      await client.sentFilePreview('turn1', 'out/clip.mp4'),
    ]) {
      final video = await file.video!.open();
      try {
        expect(video.url.host, '127.0.0.1');
        expect(video.url.toString(), isNot(contains('cfd_private')));
        expect((await http.get(video.url.replace(path: '/other.mp4'))).statusCode, 404);
        final metadata = await http.head(video.url);
        expect(metadata.statusCode, 200);
        expect(metadata.headers['accept-ranges'], 'bytes');
        expect(metadata.headers['content-length'], '10');
        expect(metadata.bodyBytes, isEmpty);
        final invalid = await http.get(video.url, headers: {'Range': 'bytes=10-'});
        expect(invalid.statusCode, 416);
        expect(invalid.headers['content-range'], 'bytes */10');
        final part = await http.get(video.url, headers: {'Range': 'bytes=3-6'});
        expect(part.statusCode, 206);
        expect(part.headers['content-range'], 'bytes 3-6/10');
        expect(part.bodyBytes, [3, 4, 5, 6]);
      } finally {
        await video.close();
      }
    }
    expect(requests, ['/v1/projects/app/uploads/123-clip.mp4', '/v1/lead/uploads/123-clip.mp4', '/v1/turns/turn1/files']);
  });
}
