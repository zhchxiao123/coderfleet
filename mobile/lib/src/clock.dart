/// What the App takes as "now". Everything that reads the time of day calls [currentTime], never `DateTime.now()`, so the
/// tests can run at a fixed time of day (test/flutter_test_config.dart sets [timeSource]).
DateTime Function() timeSource = DateTime.now;

DateTime currentTime() => timeSource();
