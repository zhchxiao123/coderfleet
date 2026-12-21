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

import 'package:coderfleet_mobile/main.dart';
import 'package:coderfleet_mobile/src/backend.dart';
import 'package:coderfleet_mobile/src/notifications.dart';
import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/state.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart';

import 'fake_backend.dart';
import 'test_app.dart';

/// What another client (the desktop, 领航) did: the backend's summary of [row] now says [turn].
void say(FakeBackend fake, Map<String, dynamic> row, String turn, {String status = 'running', String says = ''}) {
  row..['turn'] = turn..['status'] = status..['says'] = says..['updatedAt'] = currentTime().toUtc().toIso8601String();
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

/// Where the docked or slid-over list is scrolled to.
ScrollPosition contextPlace(WidgetTester tester) => tester.state<ScrollableState>(find.descendant(
    of: find.byWidgetPredicate((widget) => widget is ListView && '${widget.key}'.contains('conversation-context-list')),
    matching: find.byType(Scrollable)).first).position;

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
    await tester.tap(find.byTooltip('打开侧栏'));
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
      fake.conversation('coderfleet', '旧对话 $index', updatedAt: currentTime().subtract(Duration(days: 3, minutes: index)))['turn'] = '';
    }
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    await tester.enterText(find.byType(TextField), '草稿还在');
    await tester.tap(find.text('全部项目'));
    await settle(tester, 2);
    await tester.tap(find.descendant(of: find.byType(Dialog), matching: find.text('coderfleet')));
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
    expect(find.descendant(of: find.byKey(const ValueKey('context-dock')), matching: find.text('coderfleet')), findsWidgets);
    expect(find.descendant(of: find.byKey(const ValueKey('context-dock')), matching: find.text('35')), findsOneWidget);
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
      fake.conversation('coderfleet', '旧对话 $index', updatedAt: currentTime().subtract(Duration(days: 3, minutes: index)))['turn'] = '';
    }
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester);
    ScrollPosition place() => contextPlace(tester);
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

  // ── The third review (of 58538eef). ──

  testWidgets('refused (401): the list stops for good, whatever shows it, until this device is paired again', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    fake.revoked = true;
    fake.changed();
    await settle(tester, 6);
    final refused = fake.received;
    // The docked list stays on screen; it is collapsed and shown again: nothing more is asked.
    for (var frame = 0; frame < 10; frame++) {
      await tester.pump(const Duration(milliseconds: 350));
      await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
    }
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester, 2);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 4);
    expect(fake.received, refused, reason: 'a removed device does not keep knocking');
    await teardown(tester);
  });

  testWidgets('iPhone draft page: after a while with no list asking, 选择项目并继续 offers a project added meanwhile', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake, openHistory: false); // 新对话: no list on screen
    await tester.enterText(find.byType(TextField), '先写好的需求');
    await settle(tester, 3);
    final quiet = polls(fake);
    fake.projects.add({...fake.projects.first, 'id': 'new-app', 'name': 'new-app'});
    timeSource = () => saved().add(const Duration(minutes: 2));
    await settle(tester, 4);
    expect(polls(fake), quiet, reason: 'still no list on screen: nothing asked');
    await tester.tap(find.byTooltip('选择项目并继续'));
    await settle(tester, 4);
    expect(find.text('new-app'), findsOneWidget);
    expect(polls(fake), quiet);
    await shot(tester, 'iphone-draft-project-picker');
    await tester.tap(find.text('new-app'));
    await settle(tester, 4);
    expect(find.text('先写好的需求'), findsOneWidget, reason: 'the draft goes along');
    await teardown(tester);
  });

  testWidgets('iPad portrait: the search with no conversation yet shows the first one started elsewhere', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    await pumpApp(tester, fake, openHistory: false);
    await openSearch(tester);
    expect(inDialog('输入关键词搜索对话与消息'), findsOneWidget);
    fake.conversation('coderfleet', '第一个对话')..['turn'] = 'ai'..['says'] = '正在处理';
    await settle(tester);
    expect(inDialog('第一个对话'), findsOneWidget);
    await shot(tester, 'ipad-portrait-search-first');
    await teardown(tester);
  });

  testWidgets('each workspace keeps its own list place; one workspace shares it between landscape and portrait', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    const other = 'http://192.168.1.30:8877';
    final fake = FakeBackend(reachable: {profile.address, other});
    for (var index = 0; index < 30; index++) {
      fake.conversation('coderfleet', '旧对话 $index', updatedAt: currentTime().subtract(Duration(days: 3, minutes: index)))['turn'] = '';
    }
    final state = await pumpApp(tester, fake, openHistory: false);
    contextPlace(tester).jumpTo(500);
    await settle(tester, 2);
    final first = state.current!;
    final second = Profile(id: 'p2', name: '另一台', token: fake.token, addresses: [other]);
    await tester.runAsync(() => state.add(second));
    await settle(tester, 4);
    if (state.current?.id != 'p2') {
      await tester.runAsync(() => state.switchTo(second));
      await settle(tester, 4);
    }
    expect(contextPlace(tester).pixels, 0, reason: 'a first visit to another workspace starts at the top');
    contextPlace(tester).jumpTo(120);
    await settle(tester, 2);
    await tester.runAsync(() => state.switchTo(first));
    await settle(tester, 4);
    expect(contextPlace(tester).pixels, 500);
    // A conversation stays open across the turn: portrait's full-page list has no overlay of its own.
    await tester.tap(find.textContaining('旧对话').hitTestable().first);
    await settle(tester, 3);
    expect(contextPlace(tester).pixels, 500);
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester, 3);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 3);
    expect(contextPlace(tester).pixels, 500, reason: 'the same workspace, slid over in portrait');
    await teardown(tester);
  });

  /// A backend whose /projects, /time-zone and /updates answer only when the test says so; [asked] is every path asked.
  ({MockClient client, List<String> asked, Map<String, Completer<void>> gates}) gated() {
    final asked = <String>[];
    final gates = {'projects': Completer<void>(), 'time-zone': Completer<void>(), 'updates': Completer<void>()};
    http.Response json(Object value, [int status = 200]) => http.Response.bytes(utf8.encode(jsonEncode(value)), status, headers: {'content-type': 'application/json'});
    final client = MockClient((request) async {
      final path = request.url.path;
      asked.add(path.replaceFirst('/v1/', ''));
      if (path.endsWith('/health')) return json({'service': 'coderfleet-node', 'version': 1});
      for (final entry in gates.entries) {
        if (path.endsWith('/${entry.key}')) await entry.value.future;
      }
      if (path.endsWith('/projects')) return json([]);
      if (path.endsWith('/time-zone')) return json({'zone': 'UTC', 'system': 'UTC', 'chosen': ''});
      if (path.endsWith('/updates')) return json({'latest': '9.9.9'});
      // Like the long poll: nothing new takes a moment (an instant answer would spin the feed without end).
      if (request.url.queryParameters['since'] == '1') {
        await Future<void>.delayed(const Duration(milliseconds: 30));
        return json({'etag': '1', 'unchanged': true});
      }
      return json({'etag': '1', 'total': 0, 'conversations': []});
    });
    return (client: client, asked: asked, gates: gates);
  }

  test('a step stopped while it waited for /projects asks nothing after it (no /time-zone)', () async {
    final backend = gated();
    final feed = ConversationFeed(BackendClient(Profile(id: 'p1', name: '本机', token: 't', addresses: [profile.address]), client: backend.client))..start();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(backend.asked.last, 'projects');
    feed.stop();
    backend.gates['projects']!.complete();
    backend.gates['time-zone']!.complete();
    backend.gates['updates']!.complete();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(backend.asked.where((path) => path != 'health'), ['projects']);
    feed.dispose();
  });

  test('an /updates answer for a stopped step is dropped and does not stop the next start from asking', () async {
    final backend = gated();
    backend.gates['projects']!.complete();
    backend.gates['time-zone']!.complete();
    final feed = ConversationFeed(BackendClient(Profile(id: 'p1', name: '本机', token: 't', addresses: [profile.address]), client: backend.client),
        wait: const Duration(milliseconds: 50))..start();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(backend.asked.last, 'updates');
    feed.stop();
    backend.gates['updates']!.complete();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(feed.updates, isNull, reason: 'the stopped step wrote nothing');
    final before = backend.asked.where((path) => path == 'updates').length;
    feed.start();
    await Future<void>.delayed(const Duration(milliseconds: 100));
    expect(backend.asked.where((path) => path == 'updates').length, before + 1, reason: 'asked again at once, not in ten minutes');
    expect(feed.updates, isNotNull);
    feed.dispose();
  });

  // ── The fourth review (of 8c0e9455). ──

  testWidgets('iPhone 新对话 into the background: a turn that ends before the first background answer still notifies, once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制');
    say(fake, mine, 'ai');
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier); // 新对话: no list, no chat
    await settle(tester, 4);
    expect(find.text('想做点什么？'), findsOneWidget);
    for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    say(fake, mine, '', status: 'done'); // before any background answer is in
    await settle(tester, 6);
    expect(notifier.shown.map((event) => (event.conversation.name, event.kind)), [('核实启动机制', ConversationEventKind.done)]);
    // Back and away again: the same end is not told twice.
    for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed,
        AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(state);
      await settle(tester, 1);
    }
    await settle(tester, 4);
    expect(notifier.shown, hasLength(1));
    for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await settle(tester, 2);
    await teardown(tester);
  });

  testWidgets('a managing connection with no usable project: once one is enabled elsewhere, the draft goes to choosing it', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    await loadFonts();
    const url = 'https://cf.example.com';
    final fake = FakeBackend(reachable: {url});
    for (final project in fake.projects) {
      project['chat'] = false;
    }
    final api = MockClient((request) async {
      if (request.url.path == '/v1/device') {
        return http.Response.bytes(utf8.encode(jsonEncode({'access': 'full'})), 200, headers: {'content-type': 'application/json'});
      }
      final copy = http.Request(request.method, request.url)..headers.addAll(request.headers)..bodyBytes = request.bodyBytes;
      return http.Response.fromStream(await fake.client.send(copy));
    });
    final state = AppState(store: MemoryProfileStore([Profile(id: 'm1', name: '开发服务器', token: fake.token, addresses: [url], secureOnly: true)]),
        clientFactory: (item) => BackendClient(item, client: api));
    await state.load();
    await tester.pumpWidget(RepaintBoundary(key: appKey, child: CoderFleetApp(state: state, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK'])));
    await settle(tester, 6);
    expect(state.client!.canManage, isTrue);
    expect(find.text('先配置账号和项目，就可以开始对话。'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '先写好的需求');
    await settle(tester, 3);
    final quiet = polls(fake);
    fake.projects.first['chat'] = true; // enabled on the desktop
    await settle(tester, 4);
    expect(polls(fake), quiet, reason: 'no list on screen: the page does not poll');
    await tester.tap(find.byTooltip('设置工作区'));
    await settle(tester, 4);
    expect(find.text('在哪个项目里对话？'), findsOneWidget, reason: 'a project can chat now: choose it, not the settings');
    await shot(tester, 'iphone-manage-first-project');
    await tester.tap(find.text('coderfleet'));
    await settle(tester, 4);
    expect(find.text('先写好的需求'), findsOneWidget);
    expect(polls(fake), quiet);
    await teardown(tester);
  });

  testWidgets('iPhone: search results hide the history, so the list stops; back on the history it catches up', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制')..['turn'] = '';
    await pumpApp(tester, fake); // the history
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    expect(polls(fake), greaterThan(0));
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    expect(find.byKey(const ValueKey('searchProject')), findsOneWidget); // the results are what shows
    final quiet = polls(fake);
    say(fake, mine, 'ai');
    await settle(tester, 10);
    expect(polls(fake), quiet, reason: 'the history is not on screen');
    expect(fake.queries.where((url) => url.path.endsWith('/search')), isNotEmpty, reason: 'the search asks for itself');
    await shot(tester, 'iphone-search-results');
    await tester.tap(find.byTooltip('关闭搜索'));
    await settle(tester, 2);
    expect(polls(fake), greaterThan(quiet));
    expect(find.text('在跑'), findsOneWidget);
    await shot(tester, 'iphone-search-closed');
    await teardown(tester);
  });

  // ── The fifth review (of b51cd40a). ──

  /// The App leaves, a moment after what came before (the test clock stands still otherwise).
  Future<void> away(WidgetTester tester) async {
    final before = timeSource;
    addTearDown(() => timeSource = before);
    timeSource = () => before().add(const Duration(seconds: 1));
    for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
  }
  Future<void> back(WidgetTester tester) async {
    for (final state in [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await settle(tester, 2);
  }
  List<(String, ConversationEventKind)> told(_Notifier notifier) => [for (final event in notifier.shown) (event.conversation.name, event.kind)];

  testWidgets('iPhone 新对话: a conversation started elsewhere after the list rested ends as the phone leaves: told once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '早就做完的', updatedAt: currentTime().subtract(const Duration(hours: 1)))['turn'] = '';
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    final quiet = polls(fake);
    final fresh = fake.conversation('coderfleet', '另一端新开的');
    say(fake, fresh, 'ai'); // started on the desktop; the phone's list rests and never saw it
    await settle(tester, 4);
    expect(polls(fake), quiet);
    await away(tester);
    say(fake, fresh, '', status: 'done'); // ends as the phone leaves, before any background answer
    await settle(tester, 6);
    expect(told(notifier), [('另一端新开的', ConversationEventKind.done)]);
    await back(tester);
    await away(tester);
    await settle(tester, 4);
    expect(told(notifier), hasLength(1), reason: 'not told again');
    await back(tester);
    await teardown(tester);
  });

  testWidgets('a finished conversation that only comes back onto the page in the background is not news', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final oldest = fake.conversation('coderfleet', '最早做完的', updatedAt: currentTime().subtract(const Duration(days: 9)));
    oldest['turn'] = '';
    for (var index = 0; index < 30; index++) {
      fake.conversation('coderfleet', '对话 $index', updatedAt: currentTime().subtract(Duration(days: 2, minutes: index)))['turn'] = '';
    }
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    await away(tester);
    // One on the page is archived on the desktop: the oldest, long done, moves up onto the 30-long page.
    fake.conversations.firstWhere((row) => row['name'] == '对话 0')['archived'] = true;
    fake.changed();
    await settle(tester, 6);
    expect(notifier.shown, isEmpty);
    await back(tester);
    await teardown(tester);
  });

  testWidgets('iPhone search results into the background: a turn that ends before the first background answer is told once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制');
    say(fake, mine, 'ai');
    final notifier = _Notifier();
    await pumpApp(tester, fake, notifier: notifier); // the history, then a search
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    expect(find.byKey(const ValueKey('searchProject')), findsOneWidget);
    await away(tester);
    say(fake, mine, '', status: 'done');
    await settle(tester, 6);
    expect(told(notifier), [('核实启动机制', ConversationEventKind.done)]);
    await back(tester);
    await away(tester);
    await settle(tester, 4);
    expect(told(notifier), hasLength(1));
    await back(tester);
    await teardown(tester);
  });

  testWidgets('iPhone search results: 全部项目 offers a project added meanwhile; the search works with it; the history stays quiet', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    final quiet = polls(fake);
    fake.projects.add({...fake.projects.first, 'id': 'new-app', 'name': 'new-app'});
    timeSource = () => saved().add(const Duration(minutes: 2));
    await settle(tester, 2);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 4);
    expect(find.text('new-app'), findsOneWidget);
    await shot(tester, 'iphone-search-project-picker');
    final searched = fake.queries.where((url) => url.path.endsWith('/search')).length;
    await tester.tap(find.text('new-app'));
    await settle(tester, 4);
    final last = fake.queries.where((url) => url.path.endsWith('/search')).toList();
    expect(last.length, greaterThan(searched), reason: 'the search asks again in its new scope');
    expect(last.last.queryParameters['project'], 'new-app');
    expect(polls(fake), quiet, reason: 'the history list stays rested');
    await teardown(tester);
  });

  // ── The sixth review (of 15a4912b). ──

  /// The names on the first page as the backend gives it to any client now.
  Future<List<String>> firstPage(WidgetTester tester, FakeBackend fake) async {
    final answer = await tester.runAsync(() => fake.client.get(Uri.parse('${profile.address}/v1/conversations/changes?limit=30'), headers: {'Authorization': 'Bearer ${fake.token}'}));
    return [for (final row in jsonDecode(utf8.decode(answer!.bodyBytes))['conversations'] as List) '${row['name']}'];
  }

  testWidgets('a full first page (30 waiting on the user): one leaves, one done yesterday moves up into its place: not told', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    // Waiting for approval for days: older than the one done yesterday, which waits on no one and so sits off the page.
    for (var index = 0; index < 30; index++) {
      fake.conversation('coderfleet', '待审批 $index', updatedAt: currentTime().subtract(Duration(days: 3, minutes: index)))
        ..['turn'] = 'you'..['says'] = '批准';
    }
    fake.conversation('coderfleet', '昨天做完的', updatedAt: currentTime().subtract(const Duration(days: 1)))..['turn'] = ''..['status'] = 'done';
    final notifier = _Notifier();
    await pumpApp(tester, fake, notifier: notifier); // the history: the 30 waiting fill the first page
    await settle(tester, 4);
    expect(await firstPage(tester, fake), isNot(contains('昨天做完的')));
    await away(tester);
    fake.conversations.firstWhere((row) => row['name'] == '待审批 0')['archived'] = true; // done with on the desktop
    fake.changed();
    await settle(tester, 6);
    expect(await firstPage(tester, fake), contains('昨天做完的'), reason: 'it took the free place');
    expect(polls(fake), greaterThan(0));
    expect(notifier.shown, isEmpty, reason: 'nothing ended while the phone was away');
    await back(tester);
    await teardown(tester);
  });

  testWidgets('the whole list on screen: a conversation started and finished elsewhere while the phone is away is told once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '早就做完的', updatedAt: currentTime().subtract(const Duration(hours: 1)))['turn'] = '';
    final notifier = _Notifier();
    await pumpApp(tester, fake, notifier: notifier); // the history, the whole of it
    await settle(tester, 4);
    await away(tester);
    final fresh = fake.conversation('coderfleet', '后台时新开的');
    say(fake, fresh, '', status: 'done'); // started and done on the desktop before the phone's next answer
    await settle(tester, 6);
    expect(told(notifier), [('后台时新开的', ConversationEventKind.done)], reason: 'it ended after the App left, by the backend\'s own time');
    await back(tester);
    await away(tester);
    await settle(tester, 4);
    expect(told(notifier), hasLength(1), reason: 'not told again');
    await back(tester);
    await teardown(tester);
  });

  test('projects: a picker\'s slow answer arriving after the poll\'s newer one does not put the old projects back', () async {
    final fake = FakeBackend();
    final slow = Completer<void>();
    var asked = 0;
    final api = MockClient((request) async {
      final copy = http.Request(request.method, request.url)..headers.addAll(request.headers)..bodyBytes = request.bodyBytes;
      final first = request.url.path.endsWith('/projects') && asked++ == 0;
      // The picker's request (portrait) is read now and answered late: it says what the backend had then.
      final answer = await http.Response.fromStream(await fake.client.send(copy));
      if (first) await slow.future;
      return answer;
    });
    final feed = ConversationFeed(BackendClient(Profile(id: 'p1', name: '本机', token: fake.token, addresses: [profile.address]), client: api),
        wait: const Duration(milliseconds: 50));
    final picked = feed.refreshProjects();
    await Future<void>.delayed(const Duration(milliseconds: 20));
    fake.projects.add({...fake.projects.first, 'id': 'new-app', 'name': 'new-app'});
    feed.start(); // turned to landscape: the docked list polls, and asks for the projects first
    for (var tries = 0; tries < 50 && feed.project('new-app') == null; tries++) {
      await Future<void>.delayed(const Duration(milliseconds: 20));
    }
    expect(feed.project('new-app'), isNotNull);
    slow.complete();
    await picked;
    expect(feed.project('new-app'), isNotNull, reason: 'the late answer to the earlier request is dropped');
    feed.dispose();
  });

  testWidgets('iPhone search into the background and back: the words, both result pages and the filter stay; the history stays quiet', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..searchPage = 2;
    for (var index = 0; index < 4; index++) {
      fake.conversation('coderfleet', '核实 $index', updatedAt: currentTime().subtract(Duration(minutes: index)))['turn'] = '';
    }
    final notifier = _Notifier();
    await pumpApp(tester, fake, notifier: notifier);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    await tester.tap(find.text('再看更多'));
    await settle(tester, 4);
    for (var index = 0; index < 4; index++) {
      expect(find.text('核实 $index'), findsOneWidget, reason: 'two pages of results');
    }
    await away(tester);
    await settle(tester, 4);
    await back(tester);
    final quiet = polls(fake);
    await settle(tester, 6);
    expect(find.widgetWithText(TextField, '核实'), findsOneWidget, reason: 'the words stay');
    for (var index = 0; index < 4; index++) {
      expect(find.text('核实 $index'), findsOneWidget, reason: 'both pages stay');
    }
    expect(find.byKey(const ValueKey('searchProject')), findsOneWidget);
    expect(polls(fake), quiet, reason: 'the history is still hidden behind the results');
    await shot(tester, 'iphone-search-after-background');
    await teardown(tester);
  });

  testWidgets('iPhone chat open past the project interval, then away: what ended in the chat is not told', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制');
    say(fake, mine, 'ai');
    final notifier = _Notifier();
    await pumpApp(tester, fake, notifier: notifier);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester, 4);
    say(fake, mine, '', status: 'done'); // seen ending in the chat; the list (behind it) is stopped
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2)); // longer than the projects wait
    await settle(tester, 2);
    await away(tester);
    await settle(tester, 6);
    expect(notifier.shown, isEmpty);
    await back(tester);
    await teardown(tester);
  });

  // ── The seventh review (of dad4eab7): a slow answer comes back to a page left meanwhile. ──

  /// A managing connection on the iPhone's 新对话 page with a draft typed, its /projects answered only when [slow] is
  /// completed (once [armed] says so); [taps] stands for the user tapping a notification.
  Future<({FakeBackend fake, Completer<void> slow, void Function() arm, StreamController<String> taps, AppState state})> slowProjects(
      WidgetTester tester, {required bool usable}) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    await loadFonts();
    const url = 'https://cf.example.com';
    final fake = FakeBackend(reachable: {url});
    fake.conversation('coderfleet', '核实启动机制')..['turn'] = ''..['status'] = 'done';
    for (final project in fake.projects) {
      project['chat'] = false;
    }
    final slow = Completer<void>();
    var armed = false;
    final api = MockClient((request) async {
      if (request.url.path == '/v1/device') {
        return http.Response.bytes(utf8.encode(jsonEncode({'access': 'full'})), 200, headers: {'content-type': 'application/json'});
      }
      final copy = http.Request(request.method, request.url)..headers.addAll(request.headers)..bodyBytes = request.bodyBytes;
      final answer = await http.Response.fromStream(await fake.client.send(copy));
      if (armed && request.url.path.endsWith('/projects')) await slow.future;
      return answer;
    });
    final taps = StreamController<String>.broadcast();
    addTearDown(taps.close);
    final state = AppState(store: MemoryProfileStore([Profile(id: 'm1', name: '开发服务器', token: fake.token, addresses: [url], secureOnly: true)]),
        clientFactory: (item) => BackendClient(item, client: api));
    await state.load();
    await tester.pumpWidget(RepaintBoundary(key: appKey, child: CoderFleetApp(state: state, notifier: _TapNotifier(taps.stream), fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK'])));
    await settle(tester, 6);
    expect(find.text('先配置账号和项目，就可以开始对话。'), findsOneWidget);
    await tester.enterText(find.byType(TextField), '先写好的需求');
    await settle(tester, 3);
    if (usable) fake.projects.first['chat'] = true;
    return (fake: fake, slow: slow, arm: () => armed = true, taps: taps, state: state);
  }

  Finder workbench() => find.byWidgetPredicate((widget) => widget.runtimeType.toString() == 'Workbench');

  for (final usable in [false, true]) {
    testWidgets('设置工作区 asked slowly, a notification tapped meanwhile: the late answer opens no ${usable ? 'project picker' : 'settings'}; the draft stays', (tester) async {
      final app = await slowProjects(tester, usable: usable);
      app.arm();
      await tester.tap(find.byTooltip('设置工作区'));
      await settle(tester, 2);
      app.taps.add(app.fake.conversations.first['id'] as String);
      await settle(tester, 4);
      expect(find.text('核实启动机制'), findsWidgets, reason: 'the chat the notification named is open');
      app.slow.complete();
      await settle(tester, 4);
      expect(workbench(), findsNothing, reason: 'no settings over the chat');
      expect(find.text('在哪个项目里对话？'), findsNothing, reason: 'no picker over the chat');
      expect(find.text('核实启动机制'), findsWidgets);
      await shot(tester, 'iphone-slow-setup-${usable ? 'picker' : 'settings'}-after-tap');
      // Back on 新对话 the draft is as typed.
      await tester.tap(find.byTooltip('新对话').first);
      await settle(tester, 3);
      expect(find.text('先写好的需求'), findsOneWidget);
      await teardown(tester);
    });
  }

  testWidgets('设置工作区 asked slowly with nothing else done: the answer still leads on (picker when a project can chat), the draft goes along', (tester) async {
    final app = await slowProjects(tester, usable: true);
    app.arm();
    await tester.tap(find.byTooltip('设置工作区'));
    await settle(tester, 2);
    expect(find.text('在哪个项目里对话？'), findsNothing, reason: 'still asking');
    app.slow.complete();
    await settle(tester, 4);
    expect(find.text('在哪个项目里对话？'), findsOneWidget);
    await tester.tap(find.text('coderfleet'));
    await settle(tester, 4);
    expect(find.text('先写好的需求'), findsOneWidget);
    await teardown(tester);
  });

  // ── The seventh review, items 1 and 2: the backend's answer says when the newest turn ended and its own time, so the
  // phone places each end against the moment it left, with the list resting where it is not on screen. ──

  testWidgets('31 conversations, iPhone 新对话: one started elsewhere ends after the phone leaves, before its first background answer: told once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    for (var index = 0; index < 31; index++) {
      fake.conversation('coderfleet', '旧对话 $index', updatedAt: currentTime().subtract(Duration(days: 3, minutes: index)))['turn'] = '';
    }
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    final fresh = fake.conversation('coderfleet', '另一端新开的');
    say(fake, fresh, 'ai');
    await settle(tester, 4);
    await away(tester);
    say(fake, fresh, '', status: 'done');
    await settle(tester, 6);
    expect(told(notifier), [('另一端新开的', ConversationEventKind.done)]);
    await back(tester);
    await teardown(tester);
  });

  testWidgets('iPhone 新对话: a turn that ended while the phone was still in front is not told on leaving', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制');
    say(fake, mine, 'ai');
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    say(fake, mine, '', status: 'done'); // ends while the phone is in front, on 新对话
    await settle(tester, 6);
    await away(tester);
    await settle(tester, 6);
    expect(notifier.shown, isEmpty);
    await back(tester);
    await teardown(tester);
  });

  testWidgets('iPhone 新对话: a conversation done two days ago, restored from the archive elsewhere while away, is not told', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '三天前的', updatedAt: currentTime().subtract(const Duration(days: 3)))['turn'] = '';
    final restored = fake.conversation('coderfleet', '两天前做完的', updatedAt: currentTime().subtract(const Duration(days: 2)))
      ..['turn'] = ''..['status'] = 'done'..['archived'] = true;
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    await away(tester);
    restored['archived'] = false;
    fake.changed();
    await settle(tester, 6);
    expect(notifier.shown, isEmpty);
    await back(tester);
    await teardown(tester);
  });

  // ── The eighth review (of 211e1f88): the search's own requests. ──

  int searches(FakeBackend fake) => fake.queries.where((url) => url.path.endsWith('/search')).length;

  /// /projects answered only once the returned completer is completed (from the next request on).
  Completer<void> slowProjectsOf(FakeBackend fake) {
    final slow = Completer<void>();
    fake.hold = (url) async { if (url.path.endsWith('/projects')) await slow.future; };
    return slow;
  }

  testWidgets('iPhone: 全部项目 asked slowly, the search closed (and opened again) meanwhile: no picker; a later choice still works', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2)); // the projects are stale: the chip asks first
    final slow = slowProjectsOf(fake);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    await tester.tap(find.byTooltip('关闭搜索'));
    await settle(tester, 2);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    slow.complete();
    await settle(tester, 4);
    expect(find.text('reminis-app'), findsNothing, reason: 'the choice belonged to the search closed');
    await shot(tester, 'iphone-search-closed-slow-projects');
    fake.hold = null;
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 4);
    await tester.tap(find.text('reminis-app'));
    await settle(tester, 4);
    expect(fake.queries.where((url) => url.path.endsWith('/search')).last.queryParameters['project'], 'reminis-app');
    await teardown(tester);
  });

  testWidgets('iPad: 全部项目 asked slowly, the search dialog closed meanwhile: no picker over the workspace', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await openSearch(tester);
    await tester.enterText(find.descendant(of: find.byType(Dialog), matching: find.byType(TextField)), '核实');
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2));
    final slow = slowProjectsOf(fake);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    await tester.tap(find.byTooltip('关闭'));
    await settle(tester, 2);
    expect(find.byType(Dialog), findsNothing);
    slow.complete();
    await settle(tester, 4);
    expect(find.text('reminis-app'), findsNothing);
    fake.hold = null;
    await teardown(tester);
  });

  testWidgets('iPhone search while history is still indexed: nothing asked in the background, an answer on its way asks no more; back, one recheck', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..searchIndexing = (3, 9);
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    // Hold the next recheck on its way, then leave.
    final slow = Completer<void>();
    fake.hold = (url) async { if (url.path.endsWith('/search')) await slow.future; };
    final before = searches(fake);
    for (var tries = 0; tries < 20 && searches(fake) == before; tries++) {
      await settle(tester, 1);
    }
    expect(searches(fake), before + 1, reason: 'a recheck is on its way');
    await away(tester);
    fake.hold = null;
    slow.complete();
    await settle(tester, 30); // ten seconds: three rechecks' worth
    expect(searches(fake), before + 1, reason: 'nothing asked in the background');
    await back(tester);
    await settle(tester, 2);
    expect(searches(fake), before + 2, reason: 'the one recheck due');
    expect(find.widgetWithText(TextField, '核实'), findsOneWidget);
    expect(find.text('核实启动机制'), findsWidgets);
    await teardown(tester);
  });

  testWidgets('iPhone search with a second page, still indexing: background and back keep both pages, words and scope; nothing asked', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..searchIndexing = (3, 9)..searchPage = 2;
    for (var index = 0; index < 4; index++) {
      fake.conversation('coderfleet', '核实 $index', updatedAt: currentTime().subtract(Duration(minutes: index)))['turn'] = '';
    }
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 2);
    await tester.tap(find.byKey(const ValueKey('searchArchived')));
    await settle(tester, 2);
    await tester.tap(find.text('再看更多'));
    await settle(tester, 3);
    final before = searches(fake);
    await away(tester);
    await settle(tester, 20);
    await back(tester);
    await settle(tester, 12);
    expect(searches(fake), before);
    for (var index = 0; index < 4; index++) {
      expect(find.text('核实 $index'), findsOneWidget, reason: 'both pages stay');
    }
    expect(find.widgetWithText(TextField, '核实'), findsOneWidget);
    expect(tester.widget<FilterChip>(find.byKey(const ValueKey('searchArchived'))).selected, isTrue);
    await shot(tester, 'iphone-search-indexing-after-background');
    await teardown(tester);
  });

  // ── The ninth review (of ddad97e2). ──

  /// The App on a connection that may manage the workspace (设置 shows), at [fake].
  Future<void> pumpManaging(WidgetTester tester, FakeBackend fake, Notifier notifier) async {
    await loadFonts();
    const url = 'https://cf.example.com';
    final api = MockClient((request) async {
      if (request.url.path == '/v1/device') {
        return http.Response.bytes(utf8.encode(jsonEncode({'access': 'full'})), 200, headers: {'content-type': 'application/json'});
      }
      final copy = http.Request(request.method, request.url)..headers.addAll(request.headers)..bodyBytes = request.bodyBytes;
      return http.Response.fromStream(await fake.client.send(copy));
    });
    final state = AppState(store: MemoryProfileStore([Profile(id: 'm1', name: '开发服务器', token: fake.token, addresses: [url], secureOnly: true)]),
        clientFactory: (item) => BackendClient(item, client: api));
    await state.load();
    await tester.pumpWidget(RepaintBoundary(key: appKey, child: CoderFleetApp(state: state, notifier: notifier, fontFamily: 'Roboto', fontFamilyFallback: const ['NotoCJK'])));
    await settle(tester, 6);
  }

  for (final placed in [true, false]) {
    testWidgets('iPad: chat A open, then 设置, then away; B ends before the first background answer: told once (${placed ? 'times from the backend' : 'an older backend'})', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(1133, 744);
      addTearDown(tester.view.reset);
      final fake = FakeBackend(reachable: {'https://cf.example.com'})..placed = placed;
      final b = fake.conversation('coderfleet', '会话 B');
      final a = fake.conversation('coderfleet', '会话 A');
      a['turn'] = '';
      say(fake, b, 'ai');
      final notifier = _Notifier();
      await pumpManaging(tester, fake, notifier);
      await tester.tap(find.text('会话 A'));
      await settle(tester, 4);
      await workspacePage(tester, '设置');
      await settle(tester, 3);
      await away(tester);
      say(fake, b, '', status: 'done'); // before any background answer
      await settle(tester, 6);
      expect(told(notifier), [('会话 B', ConversationEventKind.done)], reason: '设置 is what showed, not A: B ending is news');
      await back(tester);
      await away(tester);
      await settle(tester, 4);
      expect(told(notifier), hasLength(1));
      await back(tester);
      await teardown(tester);
    });
  }

  testWidgets('notifications refused by the OS: 新对话 asks nothing in front, and nothing in the background either', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制');
    say(fake, mine, 'ai');
    final notifier = _Notifier()..granted = false;
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    final quiet = polls(fake);
    say(fake, mine, 'ai', says: '正在处理');
    await settle(tester, 10);
    expect(polls(fake), quiet, reason: 'no list on screen');
    await away(tester);
    say(fake, mine, '', status: 'done');
    await settle(tester, 10);
    expect(polls(fake), quiet, reason: 'no notifications: the background does not ask either');
    expect(notifier.shown, isEmpty);
    await back(tester);
    await teardown(tester);
  });

  testWidgets('notifications allowed again in the OS settings: the next background watches again', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final mine = fake.conversation('coderfleet', '核实启动机制');
    say(fake, mine, 'ai');
    final notifier = _Notifier()..granted = false;
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    notifier.granted = true; // turned on in 设置 while the App was away
    await away(tester);
    await back(tester); // coming back asks the OS again
    await away(tester);
    say(fake, mine, '', status: 'done');
    await settle(tester, 6);
    expect(told(notifier), [('核实启动机制', ConversationEventKind.done)]);
    await back(tester);
    await teardown(tester);
  });

  int searchCount(FakeBackend fake) => fake.queries.where((url) => url.path.endsWith('/search')).length;

  testWidgets('iPhone: words typed as the App leaves (within the typing pause) are not searched in the background; back, once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    final before = searchCount(fake);
    await tester.enterText(find.byType(TextField).first, '核实');
    await away(tester); // within 250 ms
    await settle(tester, 10);
    expect(searchCount(fake), before, reason: 'nothing searched in the background');
    await back(tester);
    await settle(tester, 3);
    expect(searchCount(fake), before + 1);
    expect(fake.queries.where((url) => url.path.endsWith('/search')).last.queryParameters['q'], '核实');
    expect(find.widgetWithText(TextField, '核实'), findsOneWidget);
    expect(find.text('核实启动机制'), findsWidgets);
    await teardown(tester);
  });

  testWidgets('iPhone: a search that fails in the background (no network) is asked once more on coming back; failing again, 重试 asks it', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    for (final again in [false, true]) {
      // A search on its way as the App leaves, lost with the network.
      final lost = Completer<void>();
      fake.hold = (url) async {
        if (!url.path.endsWith('/search')) return;
        await lost.future;
        throw http.ClientException('connection lost', url);
      };
      await tester.enterText(find.byType(TextField).first, again ? '启动' : '核实');
      await settle(tester, 2);
      await away(tester);
      lost.complete();
      await settle(tester, 3);
      fake.hold = null;
      if (again) fake.cut.add(profile.address); // still no network when it comes back
      final before = searchCount(fake);
      await back(tester);
      await settle(tester, 3);
      expect(searchCount(fake), again ? before : before + 1, reason: 'asked once more on coming back');
      if (!again) {
        expect(find.textContaining('搜不了'), findsNothing);
        expect(find.text('核实启动机制'), findsWidgets);
        continue;
      }
      expect(find.textContaining('搜不了'), findsOneWidget);
      await shot(tester, 'iphone-search-retry');
      fake.cut.clear();
      await tester.tap(find.byKey(const ValueKey('searchRetry')));
      await settle(tester, 3);
      expect(find.textContaining('搜不了'), findsNothing);
      expect(find.text('核实启动机制'), findsWidgets);
    }
    await teardown(tester);
  });

  // ── The tenth review (of 834ca8f1). ──

  Map<String, dynamic> missed(String id) =>
      {'id': id, 'at': currentTime().subtract(const Duration(minutes: 1)).toUtc().toIso8601String(), 'projectId': 'coderfleet', 'label': '每天 12:00', 'prompt': '审查 PR', 'note': '容器没有启动起来'};
  List<String> schedulesTold(_Notifier notifier) => [for (final event in notifier.shown) if (event.kind == ConversationEventKind.schedule) event.schedule!.id];

  testWidgets('iPhone 新对话: a 定时 that failed while the App was in front is not told on leaving', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    fake.failSchedule(missed('s1')); // in front, the list resting
    await settle(tester, 4);
    await away(tester);
    await settle(tester, 6);
    expect(schedulesTold(notifier), isEmpty);
    await back(tester);
    await teardown(tester);
  });

  testWidgets('iPhone chat open, then away: a 定时 that fails before the first background answer is told once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    final notifier = _Notifier();
    await pumpApp(tester, fake, notifier: notifier);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester, 4);
    await away(tester);
    fake.failSchedule(missed('s2'));
    await settle(tester, 6);
    expect(schedulesTold(notifier), ['s2']);
    await back(tester);
    await away(tester);
    await settle(tester, 4);
    expect(schedulesTold(notifier), ['s2'], reason: 'not told again');
    await back(tester);
    await teardown(tester);
  });

  // ── The eleventh review (of e8b5a214): each event by its own time and stable key, from the moment the App left. ──

  /// The phone's clock from here on, standing still: [at] past a whole second of the test's noon, the same one for the
  /// whole test (restored after it).
  DateTime? frozen;
  void clockAt(Duration at) {
    if (frozen == null) {
      final running = timeSource;
      addTearDown(() { timeSource = running; frozen = null; });
      final now = running();
      frozen = DateTime.fromMillisecondsSinceEpoch(now.millisecondsSinceEpoch - now.millisecondsSinceEpoch % 1000);
    }
    final base = frozen!;
    timeSource = () => base.add(at);
  }
  List<String> noticesTold(_Notifier notifier) => [
    for (final event in notifier.shown)
      if (event.kind == ConversationEventKind.task) 'task:${event.task!.id}:${event.task!.verdict}'
      else if (event.kind == ConversationEventKind.lead) 'lead:${event.lead!.id}',
  ];
  Map<String, dynamic> task(String id, String verdict) => {'id': id, 'version': 'v1', 'verdict': verdict, 'title': '任务 $id'};

  testWidgets('boundary: a turn that ends in the same millisecond the App leaves (the clocks a fraction of one apart) is told', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final row = fake.conversation('coderfleet', '边界上结束的', status: 'running');
    final notifier = _Notifier();
    clockAt(const Duration(microseconds: 300)); // the list's last answer: the backend's now in whole milliseconds
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    clockAt(const Duration(seconds: 1, microseconds: 700));
    for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    clockAt(const Duration(seconds: 1, microseconds: 800)); // the same millisecond, later in it
    say(fake, row, '', status: 'done');
    await settle(tester, 6);
    expect(told(notifier), [('边界上结束的', ConversationEventKind.done)]);
    await back(tester);
    await teardown(tester);
  });

  testWidgets('a turn that ends while the App is on its way out (app switcher, before the background) is told; one before, not', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final seen = fake.conversation('coderfleet', '在前台结束的', status: 'running');
    final row = fake.conversation('coderfleet', '离开途中结束的', status: 'running');
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    say(fake, seen, '', status: 'done'); // in front
    await settle(tester, 2);
    clockAt(const Duration(seconds: 1));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive); // the app switcher
    say(fake, row, '', status: 'done');
    clockAt(const Duration(seconds: 3));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await settle(tester, 6);
    expect(told(notifier), [('离开途中结束的', ConversationEventKind.done)]);
    await back(tester);
    await teardown(tester);
  });

  for (final kind in ['task', 'lead']) {
    testWidgets('iPhone chat open, then away: ${kind == 'task' ? 'a task notice' : 'what 领航 said'} before the first background answer is told once; one from in front is not', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);
      final fake = FakeBackend();
      fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
      void notice(String id, [String verdict = 'ready']) =>
          kind == 'task' ? fake.taskNoticed(task(id, verdict)) : fake.leadSaid({'id': id, 'kind': 'brief', 'text': '简报 $id'});
      final notifier = _Notifier();
      await pumpApp(tester, fake, notifier: notifier);
      notice('n0'); // in front, the list still asking
      await settle(tester, 2);
      await tester.tap(find.text('核实启动机制'));
      await settle(tester, 4);
      await away(tester);
      notice('n1'); // before the first background answer
      await settle(tester, 6);
      final first = kind == 'task' ? ['task:n1:ready'] : ['lead:n1'];
      expect(noticesTold(notifier), first);
      await back(tester);
      await away(tester);
      await settle(tester, 4);
      expect(noticesTold(notifier), first, reason: 'read again: not told again');
      if (kind == 'task') {
        fake.taskNotices.removeWhere((item) => item['id'] == 'n1');
        notice('n1', 'gap'); // the same task, a new verdict: new
        await settle(tester, 4);
        expect(noticesTold(notifier), [...first, 'task:n1:gap']);
      }
      await back(tester);
      await teardown(tester);
    });
  }

  testWidgets('设置工作区 asked slowly, 添加后端 opened meanwhile: the late answer puts no project picker over the connect page', (tester) async {
    final app = await slowProjects(tester, usable: true);
    app.arm();
    await tester.tap(find.byTooltip('设置工作区'));
    await settle(tester, 2);
    await tester.tap(find.descendant(of: find.byType(AppBar), matching: find.text('新对话'))); // the title: the backends
    await settle(tester, 3);
    await tester.tap(find.text('添加后端'));
    await settle(tester, 3);
    expect(find.widgetWithText(AppBar, '添加后端'), findsOneWidget);
    app.slow.complete();
    await settle(tester, 4);
    expect(find.text('在哪个项目里对话？'), findsNothing);
    expect(find.widgetWithText(AppBar, '添加后端'), findsOneWidget, reason: 'still on the connect page');
    await shot(tester, 'iphone-slow-setup-add-backend');
    await teardown(tester);
  });

  // ── The eleventh review, item 1: a project choice goes on only where it started (the same page, the same overlay in
  // front, nothing put in front meanwhile). The adjacent states, one each. ──

  testWidgets('iPad: 全部项目 asked slowly with the search dialog still open: the picker comes over the dialog and the choice applies', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await openSearch(tester);
    await tester.enterText(find.descendant(of: find.byType(Dialog), matching: find.byType(TextField)), '核实');
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2));
    final slow = slowProjectsOf(fake);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    expect(find.text('reminis-app'), findsNothing, reason: 'still asking');
    slow.complete();
    await settle(tester, 4);
    expect(find.text('reminis-app'), findsOneWidget, reason: 'the dialog that asked is still in front');
    await shot(tester, 'ipad-search-dialog-slow-projects-picker');
    fake.hold = null;
    await tester.tap(find.text('reminis-app'));
    await settle(tester, 4);
    expect(find.byType(Dialog), findsOneWidget);
    expect(fake.queries.where((url) => url.path.endsWith('/search')).last.queryParameters['project'], 'reminis-app');
    await teardown(tester);
  });

  testWidgets('iPhone: 全部项目 asked slowly with the search still open: the picker comes and the choice applies', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2));
    final slow = slowProjectsOf(fake);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    slow.complete();
    await settle(tester, 4);
    fake.hold = null;
    await tester.tap(find.text('reminis-app'));
    await settle(tester, 4);
    expect(fake.queries.where((url) => url.path.endsWith('/search')).last.queryParameters['project'], 'reminis-app');
    await teardown(tester);
  });

  testWidgets('iPhone: 全部项目 asked slowly, a result opened meanwhile (the chat page): no picker over the chat', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2));
    final slow = slowProjectsOf(fake);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    await tester.tap(find.text('核实启动机制').last);
    await settle(tester, 4);
    slow.complete();
    await settle(tester, 4);
    expect(find.text('reminis-app'), findsNothing);
    expect(find.text('核实启动机制'), findsWidgets);
    await shot(tester, 'iphone-search-slow-projects-chat-opened');
    fake.hold = null;
    await teardown(tester);
  });

  for (final overlay in ['the backends sheet', 'the connect page (添加后端)']) {
    testWidgets('设置工作区 asked slowly, $overlay opened and closed again meanwhile: back on 新对话, the late answer opens no picker', (tester) async {
      final app = await slowProjects(tester, usable: true);
      app.arm();
      await tester.tap(find.byTooltip('设置工作区'));
      await settle(tester, 2);
      await tester.tap(find.descendant(of: find.byType(AppBar), matching: find.text('新对话')));
      await settle(tester, 3);
      if (overlay.startsWith('the connect')) {
        await tester.tap(find.text('添加后端'));
        await settle(tester, 3);
        expect(find.widgetWithText(AppBar, '添加后端'), findsOneWidget);
        Navigator.of(tester.element(find.widgetWithText(AppBar, '添加后端'))).pop();
      } else {
        Navigator.of(tester.element(find.text('添加后端'))).pop();
      }
      await settle(tester, 3);
      expect(find.text('先写好的需求'), findsOneWidget, reason: 'back on 新对话');
      app.slow.complete();
      await settle(tester, 4);
      expect(find.text('在哪个项目里对话？'), findsNothing, reason: 'the choice belonged to before $overlay');
      expect(find.text('先写好的需求'), findsOneWidget);
      await shot(tester, 'iphone-slow-setup-${overlay.startsWith('the connect') ? 'connect' : 'backends'}-closed');
      // Asked again from here, it leads on.
      await tester.tap(find.text('选择项目').first);
      await settle(tester, 4);
      expect(find.text('在哪个项目里对话？'), findsOneWidget);
      await teardown(tester);
    });
  }

  // ── The review of 942897e9: the control that asked gone, the phone's drawer over it; an answer in the app switcher;
  // an answer that took its time to come. ──

  testWidgets('设置工作区 asked slowly, the phone\'s drawer opened meanwhile: the late answer opens no picker; the drawer stays usable', (tester) async {
    final app = await slowProjects(tester, usable: true);
    app.arm();
    await tester.tap(find.byTooltip('设置工作区'));
    await settle(tester, 2);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 3);
    expect(find.byType(WorkspaceDrawer), findsOneWidget);
    app.slow.complete();
    await settle(tester, 4);
    expect(find.text('在哪个项目里对话？'), findsNothing);
    expect(find.byType(WorkspaceDrawer), findsOneWidget, reason: 'the drawer stays, nothing over it');
    await shot(tester, 'iphone-drawer-slow-setup');
    await teardown(tester);
  });

  testWidgets('iPhone search turned to an iPad width while 全部项目 asks slowly: the chip is gone, no picker on the new layout', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('搜索对话'));
    await settle(tester, 2);
    await tester.enterText(find.byType(TextField).first, '核实');
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2));
    final slow = slowProjectsOf(fake);
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    tester.view.physicalSize = const Size(1133, 744);
    await settle(tester, 4);
    expect(find.byKey(const ValueKey('searchProject')), findsNothing);
    slow.complete();
    await settle(tester, 4);
    fake.hold = null;
    expect(find.text('reminis-app'), findsNothing);
    await shot(tester, 'ipad-resize-slow-projects');
    await teardown(tester);
  });

  testWidgets('iPad, the list on screen: a brief and a turn end the list takes in while in the app switcher are told once on going to the background', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final row = fake.conversation('coderfleet', '切换界面时结束的', status: 'running');
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    final feed = tester.widget<WorkspaceRail>(find.byType(WorkspaceRail)).feed;
    clockAt(const Duration(seconds: 1));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await settle(tester, 2);
    clockAt(const Duration(seconds: 2));
    fake.leadSaid({'id': 'n1', 'kind': 'brief', 'text': '切换界面时的简报'});
    say(fake, row, '', status: 'done');
    await settle(tester, 4);
    expect(feed.leadNotices.map((item) => item.id), contains('n1'), reason: 'taken in before the background');
    expect(notifier.shown, isEmpty, reason: 'not in the background yet');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await settle(tester, 6);
    expect([...noticesTold(notifier), ...told(notifier).where((item) => item.$2 != ConversationEventKind.lead).map((item) => item.$1)],
        ['lead:n1', '切换界面时结束的']);
    await back(tester);
    await away(tester);
    await settle(tester, 4);
    expect(notifier.shown, hasLength(2), reason: 'not told again');
    await back(tester);
    await teardown(tester);
  });

  testWidgets('a 定时 that failed in front, while the list\'s first answer had taken 300 ms to come: not told on leaving; one after, told', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    var first = true;
    final api = MockClient((request) async {
      final copy = http.Request(request.method, request.url)..headers.addAll(request.headers)..bodyBytes = request.bodyBytes;
      final answer = await http.Response.fromStream(await fake.client.send(copy));
      if (first && request.url.path.endsWith('/conversations/changes')) {
        first = false;
        clockAt(const Duration(milliseconds: 300)); // the first answer on its way: both clocks go on
      }
      return answer;
    });
    clockAt(Duration.zero);
    final notifier = _Notifier();
    final state = AppState(store: MemoryProfileStore([Profile(id: profile.id, name: '本机', token: fake.token, addresses: [profile.address])]),
        clientFactory: (item) => BackendClient(item, client: api));
    await state.load();
    await tester.pumpWidget(RepaintBoundary(key: appKey, child: CoderFleetApp(state: state, notifier: notifier)));
    await settle(tester, 4);
    clockAt(const Duration(milliseconds: 400));
    fake.failSchedule(missed('in front'));
    await settle(tester, 2);
    clockAt(const Duration(milliseconds: 500));
    for (final state in [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(state);
    }
    await settle(tester, 4);
    expect(schedulesTold(notifier), isEmpty, reason: 'failed at +400 ms, the App left at +500 ms');
    fake.failSchedule(missed('after'));
    await settle(tester, 4);
    expect(schedulesTold(notifier), ['after']);
    await back(tester);
    await teardown(tester);
  });

  // ── The review of 24b8c5dc: an approval that comes in the app switcher; notifications allowed again, said late; a
  // control hidden (the docked list collapsed); an answer from a workspace left. ──

  testWidgets('iPad, the list on screen: an approval the list takes in while in the app switcher is told once on going to the background', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final row = fake.conversation('coderfleet', '切换界面时要批准的', status: 'running');
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    final feed = tester.widget<WorkspaceRail>(find.byType(WorkspaceRail)).feed;
    clockAt(const Duration(seconds: 1));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await settle(tester, 2);
    clockAt(const Duration(seconds: 2));
    row..['attention'] = true..['turn'] = 'you'..['waitingId'] = 'ask-A';
    fake.changed();
    await settle(tester, 4);
    expect(feed.conversations.single.attention, isTrue, reason: 'taken in before the background');
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await settle(tester, 6);
    expect(told(notifier), [('切换界面时要批准的', ConversationEventKind.attention)]);
    await back(tester);
    await away(tester);
    await settle(tester, 4);
    expect(notifier.shown, hasLength(1), reason: 'not told again');
    await back(tester);
    await teardown(tester);
  });

  testWidgets('notifications allowed again, the OS saying so only after the App left again: what comes then is told', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final row = fake.conversation('coderfleet', '再次允许后的审批', status: 'running');
    final notifier = _LateNotifier()..granted = false;
    await pumpApp(tester, fake, notifier: notifier);
    await settle(tester, 3);
    await away(tester);
    await settle(tester, 3);
    notifier.answer = Completer<bool>(); // allowed in the OS settings; the check on coming back is slow
    await back(tester);
    await away(tester);
    await settle(tester, 2);
    notifier.answer!.complete(true);
    await settle(tester, 2);
    row..['attention'] = true..['turn'] = 'you'..['waitingId'] = 'first';
    fake.changed();
    await settle(tester, 6);
    expect(told(notifier), [('再次允许后的审批', ConversationEventKind.attention)]);
    await back(tester);
    await teardown(tester);
  });

  testWidgets('iPad: 新对话 in the docked list asked slowly, the list collapsed meanwhile: the late answer opens no picker', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final fake = FakeBackend();
    fake.conversation('coderfleet', '核实启动机制')['turn'] = '';
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('核实启动机制'));
    await settle(tester, 3);
    timeSource = () => saved().add(const Duration(minutes: 2));
    final slow = slowProjectsOf(fake);
    await tester.tap(find.byTooltip('新对话').hitTestable().first);
    await settle(tester, 3);
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester, 4);
    expect(find.byTooltip('新对话').hitTestable(), findsNothing);
    slow.complete();
    await settle(tester, 4);
    fake.hold = null;
    expect(find.text('在哪个项目里对话？'), findsNothing);
    await shot(tester, 'ipad-dock-collapsed-slow-projects');
    // Docked again and asked again, it leads on.
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 3);
    await tester.tap(find.byTooltip('新对话').hitTestable().first);
    await settle(tester, 4);
    expect(find.text('在哪个项目里对话？'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('全部项目 asked slowly, then another workspace chosen: the late answer of the one left does not set the time zone', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133); // iPad portrait: the search is a dialog over the chat
    addTearDown(tester.view.reset);
    final saved = timeSource;
    addTearDown(() => timeSource = saved);
    final a = FakeBackend()..timeZone = 'Asia/Tokyo';
    final b = FakeBackend()..timeZone = 'America/Chicago';
    a.conversation('coderfleet', '核实启动机制')['turn'] = '';
    final profiles = [for (final id in ['A', 'B']) Profile(id: id, name: '后端 $id', token: a.token, addresses: [profile.address])];
    final gate = Completer<void>();
    var armed = false;
    final state = AppState(store: MemoryProfileStore(profiles), clientFactory: (item) => BackendClient(item, client: MockClient((request) async {
      final copy = http.Request(request.method, request.url)..headers.addAll(request.headers)..bodyBytes = request.bodyBytes;
      final answer = await http.Response.fromStream(await (item.id == 'A' ? a : b).client.send(copy));
      if (armed && item.id == 'A' && request.url.path.endsWith('/time-zone')) await gate.future;
      return answer;
    })));
    await state.load();
    await tester.pumpWidget(RepaintBoundary(key: appKey, child: CoderFleetApp(state: state)));
    await settle(tester, 4);
    expect(workspaceZone, 'Asia/Tokyo');
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester, 4);
    await tester.tap(find.text('核实启动机制').last);
    await settle(tester, 4);
    await tester.tap(find.byTooltip('搜索对话').first);
    await settle(tester, 3);
    await tester.enterText(find.descendant(of: find.byType(Dialog), matching: find.byType(TextField)), '核实');
    await settle(tester, 4);
    timeSource = () => saved().add(const Duration(minutes: 2));
    armed = true;
    await tester.tap(find.byKey(const ValueKey('searchProject')));
    await settle(tester, 2);
    Navigator.of(tester.element(find.byType(Dialog).first)).popUntil((route) => route.isFirst);
    await settle(tester, 3);
    await state.switchTo(profiles.last);
    await settle(tester, 5);
    expect(workspaceZone, 'America/Chicago');
    gate.complete();
    await settle(tester, 5);
    expect(workspaceZone, 'America/Chicago', reason: 'the workspace shown keeps its zone');
    expect(find.text('reminis-app'), findsNothing);
    await teardown(tester);
  });

  // ── The review of b997038d: only the latest check of the OS's permission counts, and the background follows it; the
  // list slid over (iPad portrait) ends an asking from the page under it; an older backend in the app switcher. ──

  for (final latest in [false, true]) {
    testWidgets('permission checked twice, the older answer coming last (${latest ? 'allowed' : 'refused'} now): the latest decides the background', (tester) async {
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = const Size(390, 844);
      addTearDown(tester.view.reset);
      final fake = FakeBackend();
      final row = fake.conversation('coderfleet', '授权检查', status: 'running');
      final notifier = _LateNotifier()..granted = !latest;
      await pumpApp(tester, fake, notifier: notifier);
      await away(tester);
      final earlier = notifier.answer = Completer<bool>();
      await back(tester);
      await away(tester);
      notifier.answer = Completer<bool>();
      await back(tester);
      notifier.answer!.complete(latest);
      await settle(tester, 2);
      await away(tester);
      earlier.complete(!latest); // the older check, answered last
      await settle(tester, 2);
      final asked = polls(fake);
      row..['attention'] = true..['turn'] = 'you'..['waitingId'] = 'a';
      fake.changed();
      await settle(tester, 8);
      if (latest) {
        expect(told(notifier), [('授权检查', ConversationEventKind.attention)]);
      } else {
        expect([polls(fake) - asked, notifier.shown.length], [0, 0], reason: 'refused: nothing asked, nothing told');
      }
      await back(tester);
      await teardown(tester);
    });
  }

  testWidgets('permission refused, said only after the App left again: the background stops asking', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    final row = fake.conversation('coderfleet', '撤销授权', status: 'running');
    final notifier = _LateNotifier();
    await pumpApp(tester, fake, notifier: notifier);
    await away(tester);
    notifier.answer = Completer<bool>();
    await back(tester);
    await away(tester); // watching, as allowed before
    notifier.answer!.complete(false);
    await settle(tester, 4);
    final asked = polls(fake);
    row..['attention'] = true..['turn'] = 'you'..['waitingId'] = 'revoked';
    fake.changed();
    await settle(tester, 8);
    expect([polls(fake) - asked, notifier.shown.length], [0, 0]);
    await back(tester);
    await teardown(tester);
  });

  for (final usable in [true, false]) {
    testWidgets('iPad portrait: 设置工作区 asked slowly, the list slid over meanwhile: the late answer opens no ${usable ? 'picker' : 'settings'} over it', (tester) async {
      final app = await slowProjects(tester, usable: usable);
      tester.view.physicalSize = const Size(744, 1133);
      await settle(tester, 5);
      app.arm();
      await tester.tap(find.text('设置工作区'));
      await settle(tester, 2);
      expect(workbench(), findsNothing);
      await tester.tap(find.byTooltip('打开侧栏').hitTestable().first);
      await settle(tester, 3);
      expect(find.text('核实启动机制').hitTestable(), findsOneWidget);
      app.slow.complete();
      await settle(tester, 5);
      expect(find.text('在哪个项目里对话？'), findsNothing);
      expect(workbench(), findsNothing);
      expect(find.text('核实启动机制').hitTestable(), findsOneWidget, reason: 'the list stays in front');
      await shot(tester, 'ipad-portrait-slide-over-slow-setup-${usable ? 'picker' : 'settings'}');
      await teardown(tester);
    });
  }

  testWidgets('an older backend (no times), the list on screen: an approval taken in while in the app switcher is told once', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..placed = false;
    final row = fake.conversation('coderfleet', '旧后端切换界面时的审批', status: 'running');
    final notifier = _Notifier();
    await pumpApp(tester, fake, openHistory: false, notifier: notifier);
    await settle(tester, 4);
    final feed = tester.widget<WorkspaceRail>(find.byType(WorkspaceRail)).feed;
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await settle(tester, 2);
    row..['attention'] = true..['turn'] = 'you'..['waitingId'] = 'ask-A';
    fake.changed();
    await settle(tester, 4);
    expect(feed.conversations.single.attention, isTrue);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await settle(tester, 6);
    expect(told(notifier), [('旧后端切换界面时的审批', ConversationEventKind.attention)]);
    await back(tester);
    await teardown(tester);
  });

  // ── The review of 55ee83d6: an older backend leaving from a page with no list waits for the first new answer; only the
  // list slid over ends an asking, not the docked one built as the iPad turns. ──

  testWidgets('an older backend (no times), iPhone chat open: a turn that ended there in front is not told on leaving; one after, told', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..placed = false;
    final mine = fake.conversation('coderfleet', '对话里结束的', status: 'running');
    final other = fake.conversation('coderfleet', '后台结束的', status: 'running');
    final notifier = _Notifier();
    await pumpApp(tester, fake, notifier: notifier);
    await settle(tester, 3);
    await tester.tap(find.text('对话里结束的'));
    await settle(tester, 4);
    say(fake, mine, '', status: 'done', says: 'done here'); // seen in the chat; the list, not on screen, rests
    await settle(tester, 4);
    await away(tester);
    await settle(tester, 6);
    expect(notifier.shown, isEmpty, reason: 'the first answer is the start');
    say(fake, other, '', status: 'done');
    await settle(tester, 6);
    expect(told(notifier), [('后台结束的', ConversationEventKind.done)]);
    await back(tester);
    await teardown(tester);
  });

  for (final turn in [(from: const Size(744, 1133), to: const Size(1133, 744), name: 'upright to landscape (the docked list built)'),
                      (from: const Size(1133, 744), to: const Size(744, 1133), name: 'landscape to upright (the list not slid over)')]) {
    testWidgets('iPad turned ${turn.name} while 设置工作区 asks slowly: the answer still leads on (picker)', (tester) async {
      final app = await slowProjects(tester, usable: true);
      tester.view.physicalSize = turn.from;
      await settle(tester, 5);
      app.arm();
      await tester.tap(find.text('设置工作区'));
      await settle(tester, 2);
      tester.view.physicalSize = turn.to;
      await settle(tester, 4);
      app.slow.complete();
      await settle(tester, 5);
      expect(find.text('在哪个项目里对话？'), findsOneWidget);
      await tester.tap(find.text('coderfleet').last);
      await settle(tester, 4);
      expect(find.text('先写好的需求'), findsOneWidget, reason: 'the draft goes along');
      await teardown(tester);
    });
  }
}

class _Notifier implements Notifier {
  final shown = <ConversationEvent>[];
  /// What the OS says of notifications (the user may say no).
  bool granted = true;
  @override
  Future<bool> allowed() async => granted;
  @override
  Stream<String> get taps => const Stream.empty();
  @override
  Future<void> init() async {}
  @override
  Future<void> show(ConversationEvent event) async => shown.add(event);
}

class _TapNotifier extends _Notifier {
  _TapNotifier(this.taps);
  @override
  final Stream<String> taps;
}

/// The OS's answer on notifications, as slow as a test makes it ([answer]); none asked yet: [granted].
class _LateNotifier extends _Notifier {
  Completer<bool>? answer;
  @override
  Future<bool> allowed() async => answer == null ? granted : await answer!.future;
}
