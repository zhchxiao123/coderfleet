import 'dart:convert';
import 'package:coderfleet_mobile/src/backend.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:coderfleet_mobile/src/apns.dart';
import 'package:coderfleet_mobile/src/notifications.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('native registration uses the current pairing, disables independently of ntfy and fails closed on denied permission', () async {
    const channel = MethodChannel('coderfleet/apns');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    var denied = false;
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'register');
      if (denied) throw PlatformException(code: 'denied');
      return {'token':'synthetic-address', 'environment':'development'};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    final calls = <String>[];
    final client = BackendClient(Profile(id:'mine', name:'Mac', token:'cfd_test', addresses:['https://example.invalid']),
      client: MockClient((request) async {
        expect(request.headers['Authorization'], 'Bearer cfd_test');
        if (request.url.path == '/v1/health') return http.Response('{"service":"coderfleet-node"}',200);
        if (request.url.path == '/v1/device') return http.Response('{"access":"full"}',200);
        expect(request.url.path, '/v1/device/apns');
        calls.add(request.method);
        if (request.method == 'PUT') {
          expect(jsonDecode(request.body), {'token':'synthetic-address','environment':'development','profile':'mine'});
          return http.Response('{"enabled":true,"available":true}',200);
        }
        return http.Response('{"enabled":false,"available":true}',200);
      }));
    addTearDown(client.close);
    expect(await client.checkAccess(), isTrue);
    await ApplePush.setEnabled(client, true);
    expect(client.applePushActive, isTrue);
    await ApplePush.setEnabled(client, false);
    expect(client.applePushActive, isFalse);
    denied = true;
    await expectLater(ApplePush.setEnabled(client, true), throwsA(isA<BackendError>()));
    expect(calls,['PUT','DELETE']);
  });

  test('APNs replaces local reminders only for the events it delivers', () {
    expect(ConversationEventKind.values.where(appleCovers), [
      ConversationEventKind.attention, ConversationEventKind.failed, ConversationEventKind.schedule, ConversationEventKind.task,
    ]);
  });
  test('native taps are scoped to their saved backend, including schedules and tasks', () {
    const tap = {'profile':'mine', 'kind':'conversation', 'id':'chat1'};
    expect(AppleTap.parse(tap, 'other'), isNull);
    expect(AppleTap.parse(tap, 'mine')?.payload, 'chat1');
    expect(AppleTap.parse({...tap,'kind':'task'}, 'mine')?.payload, 'task:mine:chat1');
    expect(AppleTap.parse({...tap,'kind':'schedule'}, 'mine')?.payload, 'schedule:chat1');
    expect(AppleTap.parse({...tap,'id':'task:mine:fake'}, 'mine'), isNull);
    expect(AppleTap.parse({...tap,'action':'approve'}, 'mine')?.action, isNull);
    final review = AppleTap.parse({...tap,'turn':'t','request':'p','action':'approve'}, 'mine')!;
    expect(review.action, ApprovalAction.approve);
    const current = ApprovalRef(profile:'mine', conversation:'chat1', turn:'t', request:'p', kind:ApprovalKind.turn);
    expect(review.matches(current), isTrue);
    expect(AppleTap.parse({...tap,'turn':'earlier','request':'p','action':'approve'}, 'mine')!.matches(current), isFalse);
  });
}
