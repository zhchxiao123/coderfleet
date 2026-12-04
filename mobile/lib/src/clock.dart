import 'package:timezone/data/latest_10y.dart' as tzdata;
import 'package:timezone/timezone.dart' as tz;

/// What the App takes as "now". Everything that reads the time of day calls [currentTime], never `DateTime.now()`, so the
/// tests can run at a fixed time of day (test/flutter_test_config.dart sets [timeSource]).
DateTime Function() timeSource = DateTime.now;

DateTime currentTime() => timeSource();

/// The workspace's time zone (node-app/src/timezone.ts), as the backend reports it (`GET time-zone`): every time the App
/// shows is read on its clock, as on the desktop. Null until the backend has said, or when it names a zone this App does not
/// know (an older backend has no such route): then the phone's own.
tz.Location? _zone;
bool _loaded = false;

/// The zone's name, or '' for the phone's own.
String get workspaceZone => _zone?.name ?? '';

/// Takes the backend's zone ('' for none). Returns false for a name the time zone data does not know; the phone's own is used then.
bool setWorkspaceZone(String name) {
  if (name.isEmpty) { _zone = null; return true; }
  if (!_loaded) { tzdata.initializeTimeZones(); _loaded = true; }
  try { _zone = tz.getLocation(name); return true; } catch (_) { _zone = null; return false; }
}

/// A moment as the workspace's clock reads it, as a plain DateTime whose fields are that wall time (compare and format those).
DateTime wallTime(DateTime time) {
  final zone = _zone;
  if (zone == null) return time.toLocal();
  final at = tz.TZDateTime.from(time, zone);
  return DateTime(at.year, at.month, at.day, at.hour, at.minute, at.second, at.millisecond);
}
