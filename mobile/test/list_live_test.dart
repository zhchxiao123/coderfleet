// The conversation list keeps itself current while it is on screen, also when a chat is open beside it
// (iPad landscape), and stops asking when nothing shows it.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/notifications.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart';

import 'fake_backend.dart';
import 'test_app.dart';

/// What another client (the desktop, 领航) did: the backend's summary of [row] now says [turn].
void say(FakeBackend fake, Map<String, dynamic> row, String turn, {String status = 'running', String says = ''}) {
  row..['turn'] = turn..['status'] = status..['says'] = says..['updatedAt'] = DateTime.now().toUtc().toIso8601String();
  fake.changed();
}

/// The section header text right above [name]'s row in the docked list (the nearest one above it).
/// The row is the copy of [name] in a list column (a section header sits a few points left of it, above it); the
/// chat's own title has none.
String sectionOf(WidgetTester tester, String name) {
  String best = '';
  var bestY = -1.0;
  for (final row in find.text(name).evaluate()) {
    final at = tester.getTopLeft(find.byWidget(row.widget).first);
    for (final label in ['等你回', '在跑', '今天', '昨天', '更早']) {
      for (final element in find.text(label).evaluate()) {
        final y = tester.getTopLeft(find.byWidget(element.widget).first);
        if (y.dy < at.dy && y.dy > bestY && (y.dx - at.dx).abs() < 20) { bestY = y.dy; best = label; }
      }
    }
  }
  return best;
}

/// Where to keep the frames of a run (`LIVE_SHOTS=<dir>`); unset, none are written.
final shots = Platform.environment['LIVE_SHOTS'];
Future<void> shot(WidgetTester tester, String name) async {
  if (shots != null) await screenshot(tester, '$shots/$name.png');
}

/// What the backend itself says of [id] right now (GET conversations/changes, as any client asks it).
Future<String?> backendTurn(WidgetTester tester, FakeBackend fake, String id) async {
  final answer = await tester.runAsync(() => fake.client.get(Uri.parse('${profile.address}/v1/conversations/changes'), headers: {'Authorization': 'Bearer ${fake.token}'}));
  final rows = (jsonDecode(utf8.decode(answer!.bodyBytes))['conversations'] as List).cast<Map<String, dynamic>>();
  return rows.firstWhere((row) => row['id'] == id)['turn'] as String?;
}

int polls(FakeBackend fake) => fake.queries.where((url) => url.path.endsWith('/conversations/changes')).length;

void main() {
  testWidgets('iPad landscape: an open chat leaves the docked list live (在跑, 等你回, back to 今天)', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final other = fake.conversation('coderfleet', '另一个对话');
    final mine = fake.conversation('coderfleet', '核实启动机制');
    for (final row in [other, mine]) { row['turn'] = ''; }
    await pumpApp(tester, fake, openHistory: false);
    expect(sectionOf(tester, '核实启动机制'), '今天');
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    expect(find.text('核实启动机制'), findsNWidgets(2)); // the list row and the chat's title
    await shot(tester, 'ipad-landscape-0-open');

    final asked = polls(fake);
    say(fake, mine, 'ai', says: '正在处理');
    await settle(tester);
    await shot(tester, 'ipad-landscape-1-started');
    // The backend's summary is right; what the list shows depends on it asking.
    expect(await backendTurn(tester, fake, mine['id'] as String), 'ai');
    // ignore: avoid_print
    print('list polls while the chat was open: ${polls(fake) - asked - 1}');
    expect(sectionOf(tester, '核实启动机制'), '在跑');

    say(fake, other, 'ai');
    await settle(tester);
    expect(sectionOf(tester, '另一个对话'), '在跑');

    say(fake, mine, 'you', status: 'running', says: '批准');
    await settle(tester);
    expect(sectionOf(tester, '核实启动机制'), '等你回');
    await shot(tester, 'ipad-landscape-2-waits');

    say(fake, mine, '', status: 'done');
    say(fake, other, '', status: 'done');
    await settle(tester);
    expect(sectionOf(tester, '核实启动机制'), '今天');
    expect(sectionOf(tester, '另一个对话'), '今天');
    await shot(tester, 'ipad-landscape-3-done');
    await teardown(tester);
  });

  testWidgets('iPad landscape: a collapsed list stops asking; shown again it catches up at once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester, 3);
    final quiet = polls(fake);
    say(fake, mine, 'ai');
    await settle(tester);
    expect(polls(fake), quiet, reason: 'collapsed, nothing shows the list: no requests');
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 2);
    expect(sectionOf(tester, '核实启动机制'), '在跑');
    await teardown(tester);
  });

  testWidgets('iPad portrait: the slide-over list is live while open, quiet when closed; rotating keeps it right', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final other = fake.conversation('coderfleet', '另一个对话')..['turn'] = '';
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await tester.enterText(find.byType(TextField), '还没发出去');
    final quiet = polls(fake);
    say(fake, mine, 'ai');
    await settle(tester);
    expect(polls(fake), quiet, reason: 'the overlay is closed: the open chat alone saves the requests');

    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 2);
    expect(sectionOf(tester, '核实启动机制'), '在跑');
    say(fake, other, 'you', says: '批准');
    await settle(tester);
    expect(sectionOf(tester, '另一个对话'), '等你回');
    await shot(tester, 'ipad-portrait-overlay');
    await tester.tapAt(const Offset(700, 600)); // the scrim
    await settle(tester, 3);
    final closed = polls(fake);
    say(fake, mine, 'you', says: '批准');
    await settle(tester);
    expect(polls(fake), closed);

    // Rotating to landscape docks the list: it asks again and shows what changed meanwhile.
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester, 3);
    expect(sectionOf(tester, '核实启动机制'), '等你回');
    expect(find.text('还没发出去'), findsOneWidget);
    // Back to portrait and to a phone-width window: the list leaves the screen and stops; the draft stays.
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester, 3);
    tester.view.physicalSize = const Size(390, 844);
    await settle(tester, 3);
    final narrow = polls(fake);
    say(fake, other, '', status: 'done');
    await settle(tester);
    expect(polls(fake), narrow);
    expect(find.text('还没发出去'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('iPhone: an open chat stops the list; the drawer and going back to the list bring it current', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    final quiet = polls(fake);
    say(fake, mine, 'ai', says: '正在处理');
    await settle(tester);
    expect(polls(fake), quiet, reason: 'a chat fills the phone: the list is not asked for');
    // The drawer (from the left edge): it shows the list's 等你回 count, so the list asks while it is open.
    await tester.dragFrom(const Offset(2, 400), const Offset(300, 0));
    await settle(tester, 3);
    expect(find.byType(WorkspaceDrawer), findsOneWidget);
    expect(polls(fake), greaterThan(quiet));
    await tester.tapAt(const Offset(380, 400)); // the scrim
    await settle(tester, 3);
    final closed = polls(fake);
    say(fake, mine, 'you', says: '批准');
    await settle(tester);
    expect(polls(fake), closed, reason: 'the drawer closed: quiet again');
    await tester.pageBack();
    await settle(tester);
    expect(find.text('等你回'), findsOneWidget);
    await shot(tester, 'iphone-list');
    await teardown(tester);
  });

  testWidgets('a phone turned to a landscape width >= 900 with its drawer open docks a list that stays live', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(430, 932);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await tester.dragFrom(const Offset(2, 400), const Offset(300, 0));
    await settle(tester, 3);
    expect(find.byType(WorkspaceDrawer), findsOneWidget);
    tester.view.physicalSize = const Size(932, 430);
    await settle(tester, 4); // the drawer closes itself; the docked list takes over
    expect(find.byType(WorkspaceDrawer), findsNothing);
    say(fake, mine, 'ai');
    await settle(tester);
    expect(sectionOf(tester, '核实启动机制'), '在跑');
    await teardown(tester);
  });

  testWidgets('filters, the page and the draft stay while the docked list follows the backend', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    for (var index = 0; index < 34; index++) {
      fake.conversation('coderfleet', '旧对话 $index', updatedAt: DateTime.now().subtract(Duration(days: 3, minutes: index)))['turn'] = '';
    }
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await tester.enterText(find.byType(TextField), '草稿还在');
    await tester.tap(find.text('我发起的'));
    await settle(tester, 2);
    // The next page, by scrolling the docked list to its end.
    await tester.dragFrom(const Offset(180, 400), const Offset(0, -3000));
    await settle(tester);
    expect(fake.queries.any((url) => url.path.endsWith('/conversations/changes') && url.queryParameters['limit'] == '60'), isTrue);
    say(fake, mine, 'ai');
    await settle(tester);
    await tester.dragFrom(const Offset(180, 300), const Offset(0, 4000));
    await settle(tester, 2);
    expect(sectionOf(tester, '核实启动机制'), '在跑');
    expect(fake.queries.where((url) => url.path.endsWith('/conversations/changes')).last.queryParameters['limit'], '60');
    expect(find.text('草稿还在'), findsOneWidget);
    expect(find.text('35 个对话'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('the docked list recovers from a dropped connection and on coming back to the foreground', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    fake.cut.add(profile.address);
    say(fake, mine, 'ai');
    await settle(tester, 4);
    expect(sectionOf(tester, '核实启动机制'), '今天');
    fake.cut.clear();
    await settle(tester, 10);
    expect(sectionOf(tester, '核实启动机制'), '在跑');

    // Background without notifications: the feed stops; back with the list on screen it asks right away.
    Future<void> away() async {
      for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await settle(tester, 2);
    }
    Future<void> back() async {
      for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
        tester.binding.handleAppLifecycleStateChanged(state);
      }
      await settle(tester, 2);
    }
    await settle(tester, 6);
    var mark = polls(fake);
    await settle(tester, 6);
    final oneLoop = polls(fake) - mark;
    await away();
    say(fake, mine, 'you', says: '批准');
    await back();
    expect(sectionOf(tester, '核实启动机制'), '等你回');
    for (var round = 0; round < 3; round++) { await away(); await back(); }
    await settle(tester, 2);
    mark = polls(fake);
    await settle(tester, 6);
    // ignore: avoid_print
    print('quiet polls with one loop: $oneLoop, after four returns: ${polls(fake) - mark}');
    expect(polls(fake) - mark, lessThanOrEqualTo(oneLoop + 1), reason: 'one loop, not one per return');
    await teardown(tester);
  });

  testWidgets('in the background with a chat beside the docked list, a turn that ends still notifies once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    say(fake, mine, 'ai');
    await settle(tester);
    for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await settle(tester, 2);
    say(fake, mine, '', status: 'done');
    await settle(tester);
    expect(notifier.shown.map((event) => (event.conversation.name, event.kind)), [('核实启动机制', ConversationEventKind.done)]);
    for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await settle(tester, 2);
    expect(notifier.shown, hasLength(1));
    await teardown(tester);
  });

  test('an answer to a poll from before a restart is dropped, not shown over a newer one', () async {
    final late = Completer<void>();
    var asked = 0;
    http.Response json(Object value, [int status = 200]) => http.Response.bytes(utf8.encode(jsonEncode(value)), status, headers: {'content-type': 'application/json'});
    Map<String, dynamic> answer(String etag, String turn) => {'etag': etag, 'total': 1, 'conversations': [
      {'id': 'c1', 'projectId': 'p', 'name': '核实', 'status': turn == 'ai' ? 'running' : 'done', 'turn': turn, 'updatedAt': '2026-12-15T00:00:00Z', 'turns': 1},
    ]};
    final mock = MockClient((request) async {
      final path = request.url.path;
      if (path.endsWith('/health')) return json({'service': 'coderfleet-node', 'version': 1});
      if (path.endsWith('/projects')) return json([]);
      if (path.endsWith('/time-zone')) return json({'zone': 'UTC', 'system': 'UTC', 'chosen': ''});
      if (path.endsWith('/conversations/changes')) {
        asked++;
        if (asked == 1) {
          await late.future;
          return json(answer('old', ''));
        }
        // The newer poll waits for a change, as the backend's long poll does: a stale answer would stay this long.
        if (request.url.queryParameters['since'] == 'new') {
          await Future<void>.delayed(const Duration(seconds: 1));
          return json({'etag': 'new', 'unchanged': true});
        }
        return json(answer('new', 'ai'));
      }
      return json({'error': 'Not found'}, 404);
    });
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: 't', addresses: [profile.address]), client: mock);
    final feed = ConversationFeed(client, wait: const Duration(milliseconds: 50))..start();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(asked, 1);
    feed..stop()..start();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(feed.conversations.single.turn, 'ai');
    late.complete();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(feed.conversations.single.turn, 'ai', reason: 'the late answer is older than what is on screen');
    feed.dispose();
    await Future<void>.delayed(const Duration(seconds: 1));
  });

  // ── The second review (of 4fc419fb): what shows the list is what is on screen, not which route is in front. ──

  /// Opens the search (the rail's 搜索对话 on a tablet: a dialog over the workspace).
  Future<void> openSearch(WidgetTester tester) async {
    await tester.tap(find.descendant(of: find.byType(WorkspaceRail), matching: find.byTooltip('搜索对话')));
    await settle(tester, 3);
    expect(find.byType(Dialog), findsOneWidget);
  }
  Finder inDialog(String text) => find.descendant(of: find.byType(Dialog), matching: find.textContaining(text));

  testWidgets('iPad landscape: with the search open over a chat, its recent ones and the list behind it stay live', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await openSearch(tester);
    expect(inDialog('等你'), findsNothing);
    say(fake, mine, 'you', says: '批准');
    await settle(tester);
    expect(inDialog('等你：批准'), findsOneWidget, reason: 'the recent ones in the search follow the backend');
    expect(sectionOf(tester, '核实启动机制'), '等你回', reason: 'the docked list behind the dialog still shows');
    await shot(tester, 'ipad-landscape-search-open');
    await teardown(tester);
  });

  testWidgets('iPad portrait: the search alone shows the list (no slide-over open) and keeps it live', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await openSearch(tester);
    say(fake, mine, 'ai', says: '正在处理');
    await settle(tester);
    expect(inDialog('正在处理'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('iPad landscape: the project picker over the docked list leaves the list live', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await tester.tap(find.text('全部项目').first);
    await settle(tester, 3);
    expect(find.byType(Dialog), findsOneWidget);
    say(fake, mine, 'ai');
    await settle(tester);
    expect(sectionOf(tester, '核实启动机制'), '在跑');
    await shot(tester, 'ipad-landscape-project-picker-open');
    await teardown(tester);
  });

  testWidgets('iPad landscape with no chat chosen: the collapsed list stops asking; shown again it catches up', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    expect(find.text('核实启动机制'), findsOneWidget); // the docked list only, no chat open
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester, 3);
    final quiet = polls(fake);
    say(fake, mine, 'ai');
    await settle(tester, 10);
    expect(polls(fake), quiet, reason: 'nothing shows the list');
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 2);
    expect(sectionOf(tester, '核实启动机制'), '在跑');
    await teardown(tester);
  });

  testWidgets('the list keeps its scroll place between docked (landscape) and slid over (portrait)', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    for (var index = 0; index < 25; index++) {
      fake.conversation('coderfleet', '旧对话 $index', updatedAt: DateTime.now().subtract(Duration(days: 3, minutes: index)))['turn'] = '';
    }
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    ScrollPosition place() => tester.state<ScrollableState>(find.descendant(
        of: find.byKey(const PageStorageKey<String>('conversation-context-list')), matching: find.byType(Scrollable)).first).position;
    place().jumpTo(350);
    await settle(tester, 2);
    say(fake, mine, 'ai');
    await settle(tester);
    expect(place().pixels, 350);
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester, 3);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 3);
    expect(place().pixels, 350, reason: 'the slide-over opens where the docked list was');
    place().jumpTo(200);
    await settle(tester, 2);
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester, 3);
    expect(place().pixels, 200, reason: 'and back');
    await teardown(tester);
  });

  test('a step stopped while it waited for /updates asks nothing more and changes nothing', () async {
    final updates = Completer<void>();
    final asked = <String>[];
    http.Response json(Object value, [int status = 200]) => http.Response.bytes(utf8.encode(jsonEncode(value)), status, headers: {'content-type': 'application/json'});
    final mock = MockClient((request) async {
      final path = request.url.path;
      asked.add(path);
      if (path.endsWith('/health')) return json({'service': 'coderfleet-node', 'version': 1});
      if (path.endsWith('/projects')) return json([]);
      if (path.endsWith('/time-zone')) return json({'zone': 'UTC', 'system': 'UTC', 'chosen': ''});
      if (path.endsWith('/updates')) {
        await updates.future;
        return json({'error': 'Not found'}, 404);
      }
      return json({'etag': '1', 'total': 0, 'conversations': []});
    });
    final client = BackendClient(Profile(id: 'p1', name: '本机', token: 't', addresses: [profile.address]), client: mock);
    final feed = ConversationFeed(client)..start();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(asked.last, endsWith('/updates'));
    feed.stop();
    updates.complete();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(asked.where((path) => path.endsWith('/conversations/changes')), isEmpty);
    expect(feed.loaded, isFalse);
    feed.dispose();
  });
}

class _Notifier implements Notifier {
  final shown = <ConversationEvent>[];
  @override
  Stream<String> get taps => const Stream.empty();
  @override
  Future<void> init() async {}
  @override
  Future<void> show(ConversationEvent event) async => shown.add(event);
}
