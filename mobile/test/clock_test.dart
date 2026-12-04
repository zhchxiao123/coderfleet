import 'package:coderfleet_mobile/src/clock.dart';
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
}
