import 'dart:async';

import 'package:coderfleet_mobile/src/clock.dart';

/// Every test here runs at noon of the current day (local time), the clock moving on at its normal pace: "now" for the
/// App and the fake backend (`currentTime()`) is never close to midnight, so a fixture made "30 minutes ago" is still 今天
/// whenever CI happens to run. Set here, not with a zone: a test's body does not run in the zone it was declared in.
/// Use `currentTime()`, not `DateTime.now()`, in the App and in tests.
FutureOr<void> testExecutable(FutureOr<void> Function() testMain) {
  final start = DateTime.now();
  final noon = DateTime(start.year, start.month, start.day, 12);
  timeSource = () => noon.add(DateTime.now().difference(start));
  return testMain();
}
