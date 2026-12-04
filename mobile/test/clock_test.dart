import 'package:coderfleet_mobile/src/clock.dart';
import 'package:coderfleet_mobile/src/taskboard.dart';
import 'package:coderfleet_mobile/src/ui/turn_view.dart';
import 'package:flutter_test/flutter_test.dart';

// flutter_test_config.dart: whatever the time of the run, tests see noon of today, and time still moves on.
void main() {
  test('a plain test runs at noon', () {
    final now = currentTime(), today = DateTime.now();
    expect([now.year, now.month, now.day, now.hour], [today.year, today.month, today.day, 12]);
  });

  testWidgets('a widget test runs at noon too, and the clock moves', (tester) async {
    final first = currentTime();
    expect(first.hour, 12);
    await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
    expect(currentTime().isAfter(first), isTrue);
  });

  test('times read on the workspace\'s clock once the backend names its zone; the phone\'s own before that', () {
    addTearDown(() => setWorkspaceZone(''));
    final moment = DateTime.utc(2026, 11, 30, 23, 30);
    final own = moment.toLocal();
    expect(wallTime(moment), DateTime.utc(own.year, own.month, own.day, own.hour, own.minute));
    expect(setWorkspaceZone('Asia/Shanghai'), isTrue);
    expect(workspaceZone, 'Asia/Shanghai');
    expect(wallTime(moment), DateTime.utc(2026, 12, 1, 7, 30));
    expect(setWorkspaceZone('America/New_York'), isTrue);
    expect(wallTime(moment), DateTime.utc(2026, 11, 30, 18, 30));
    // A wall time inside the phone's own spring-forward gap (02:30 in New York on 2026-03-08) is kept, not moved an hour.
    expect(setWorkspaceZone('Asia/Shanghai'), isTrue);
    expect(wallTime(DateTime.utc(2026, 3, 7, 18, 30)), DateTime.utc(2026, 3, 8, 2, 30));
    expect(setWorkspaceZone('America/New_York'), isTrue);
    // A day boundary in the workspace's zone, not the phone's: 「建于」 and 今天 follow it.
    expect(shortTime(moment, now: DateTime.utc(2026, 12, 1, 3)), '18:30');
    expect(createdLabel(moment, now: DateTime.utc(2026, 12, 1, 3)), '建于 18:30');
    expect(setWorkspaceZone('Mars/Base'), isFalse);
    expect(workspaceZone, '');
  });
}
