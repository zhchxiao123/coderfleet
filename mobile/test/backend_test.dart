import 'package:coderfleet_mobile/src/backend.dart';
import 'package:flutter_test/flutter_test.dart';

import 'fake_backend.dart';

void main() {
  test('phones use https anywhere and plain http only on private and mesh networks', () {
    expect(checkAddress('https://cf.example.com/'), 'https://cf.example.com');
    expect(checkAddress('http://192.168.1.20:8877'), 'http://192.168.1.20:8877');
    expect(checkAddress('http://100.101.5.6:8877'), 'http://100.101.5.6:8877');
    expect(checkAddress('http://mac.tail1234.ts.net:8877'), 'http://mac.tail1234.ts.net:8877');
    for (final bad in ['http://8.8.8.8:8877', 'http://cf.example.com', 'https://a.com/path', 'ftp://a.com', 'not a url']) {
      expect(() => checkAddress(bad), throwsA(isA<BackendError>()), reason: bad);
    }
    expect(privateHost('172.20.0.1'), isTrue);
    expect(privateHost('172.32.0.1'), isFalse);
  });

  test('a pairing link keeps usable addresses in order and drops public http', () {
    final profile = parsePairing('coderfleet://pair?v=1&name=%E6%9C%AC%E6%9C%BA&token=cfd_abc&url=http://192.168.1.20:8877&url=http://cf.example.com&url=https://cf.example.com', id: 'x');
    expect(profile.name, '本机');
    expect(profile.token, 'cfd_abc');
    expect(profile.addresses, ['http://192.168.1.20:8877', 'https://cf.example.com']);
    expect(() => parsePairing('https://example.com', id: 'x'), throwsA(isA<BackendError>()));
    expect(() => parsePairing('coderfleet://pair?token=main-token&url=https://a.com', id: 'x'), throwsA(isA<BackendError>()));
  });

  const lan = 'http://192.168.1.20:8877', tunnel = 'https://cf.example.com';
  BackendClient clientFor(FakeBackend backend, [List<String> addresses = const [lan, tunnel]]) =>
      BackendClient(Profile(id: 'x', name: 'n', token: 'cfd_test', addresses: addresses), client: backend.client);

  test('connecting: the preferred (first) address when it answers, the next one when it does not', () async {
    final backend = FakeBackend(reachable: {lan, tunnel});
    expect(await clientFor(backend).connect(), lan);
    // The tunnel put first in the list is the one tried first.
    expect(await clientFor(backend, [tunnel, lan]).connect(), tunnel);
    backend.reachable.remove(lan);
    expect(await clientFor(backend).connect(), tunnel);
    backend.reachable.clear();
    await expectLater(clientFor(backend).connect(), throwsA(isA<BackendError>()));
  });

  test('the network changes while in use: a read comes back from the other address, in the same call', () async {
    final backend = FakeBackend(reachable: {lan, tunnel});
    final client = clientFor(backend);
    expect(await client.deviceName(), 'iPhone');
    expect(client.address, lan);
    // Away from home: the LAN address is gone.
    backend.reachable.remove(lan);
    backend.arrivals.clear();
    expect(await client.deviceName(), 'iPhone');
    expect(client.address, tunnel);
    expect(backend.arrivals, ['GET $tunnel/health', 'GET $tunnel/device']);
    // Back home, and the tunnel is down: the LAN address wins again, the failed one tried last.
    backend.reachable..clear()..add(lan);
    expect(await client.deviceName(), 'iPhone');
    expect(client.address, lan);
  });

  test('the network changes while in use: a write is not sent again, and the next one goes to the new address', () async {
    final backend = FakeBackend(reachable: {lan, tunnel});
    final client = clientFor(backend);
    await client.connect();
    backend.reachable.remove(lan);
    backend.arrivals.clear();
    await expectLater(client.createConversation('coderfleet'), throwsA(isA<BackendError>().having((error) => error.message, 'message', '网络断开了，正在重连')));
    expect(backend.arrivals, isEmpty);
    expect(backend.conversations, isEmpty);
    await client.createConversation('coderfleet');
    expect(backend.arrivals, ['GET $tunnel/health', 'POST $tunnel/conversations']);
    expect(backend.conversations, hasLength(1));
  });

  test('a write that arrived but whose answer was lost is not sent to another address', () async {
    final backend = FakeBackend(reachable: {lan, tunnel});
    final client = clientFor(backend);
    await client.connect();
    backend.cut.add(lan);
    backend.arrivals.clear();
    await expectLater(client.createConversation('coderfleet'), throwsA(isA<BackendError>()));
    // It arrived once, at the address it was sent to; nothing went to the tunnel.
    expect(backend.arrivals, ['POST $lan/conversations']);
    // A read in the same state is simply asked again at the other address.
    final other = clientFor(backend);
    await other.connect();
    backend.arrivals.clear();
    expect(await other.deviceName(), 'iPhone');
    expect(backend.arrivals, ['GET $lan/device', 'GET $tunnel/health', 'GET $tunnel/device']);
  });

  test('nothing answers: the read fails as before; a refusal by the backend is not a reason to switch', () async {
    final backend = FakeBackend(reachable: {lan, tunnel});
    final client = clientFor(backend);
    await client.connect();
    backend.arrivals.clear();
    await expectLater(client.image('coderfleet', '/workspace/.coderfleet-uploads/missing.png'), throwsA(isA<BackendError>().having((error) => error.status, 'status', 404)));
    expect(client.address, lan);
    expect(backend.arrivals, ['GET $lan/projects/coderfleet/uploads/missing.png']);
    backend.reachable.clear();
    await expectLater(client.deviceName(), throwsA(isA<BackendError>().having((error) => error.message, 'message', '网络断开了，正在重连')));
    expect(client.address, isNull);
  });

  test('a revoked device token is reported as such', () async {
    final backend = FakeBackend(token: 'cfd_other');
    final client = BackendClient(Profile(id: 'x', name: 'n', token: 'cfd_test', addresses: ['http://192.168.1.20:8877']), client: backend.client);
    await expectLater(client.connect(), throwsA(isA<BackendError>().having((error) => error.unauthorized, 'unauthorized', isTrue)));
  });
}
