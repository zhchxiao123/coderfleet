import 'dart:async';
// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import 'package:flutter/foundation.dart';
import 'src/ui/glass.dart';
import 'src/notifications.dart';
import 'src/state.dart';
import 'src/ui/connect_screen.dart';
import 'src/ui/conversations_screen.dart';
import 'src/ui/theme.dart';
import 'src/ui/window_controls.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  if (defaultTargetPlatform == TargetPlatform.iOS) listenForTransparencyChanges();
  unawaited(loadAppThemeMode());
  final state = AppState(store: SecureProfileStore());
  state.load();
  final app = CoderFleetApp(state: state, notifier: LocalNotifier());
  runApp(defaultTargetPlatform == TargetPlatform.iOS ? WindowControls.watch(app) : app);
}

class CoderFleetApp extends StatelessWidget {
  const CoderFleetApp({super.key, required this.state, this.feedWait = const Duration(seconds: 25), this.themeMode, this.fontFamily, this.fontFamilyFallback, this.notifier});
  final AppState state;
  final Duration feedWait;
  final ThemeMode? themeMode;
  final String? fontFamily;
  final List<String>? fontFamilyFallback;
  final Notifier? notifier;

  Widget _buildApp(ThemeMode mode) => MaterialApp(
        title: 'CoderFleet',
        debugShowCheckedModeBanner: false,
        navigatorObservers: [RouteCount.instance],
        themeMode: mode,
        theme: buildTheme(Brightness.light, fontFamily: fontFamily, fontFamilyFallback: fontFamilyFallback),
        darkTheme: buildTheme(Brightness.dark, fontFamily: fontFamily, fontFamilyFallback: fontFamilyFallback),
        home: ListenableBuilder(
          listenable: state,
          builder: (context, _) {
            if (!state.loaded) return const Scaffold(body: Center(child: CircularProgressIndicator.adaptive()));
            if (state.current == null) return ConnectScreen(state: state);
            return ConversationsScreen(key: ValueKey(state.current!.id), state: state, feedWait: feedWait, notifier: notifier);
          },
        ),
      );

  @override
  Widget build(BuildContext context) {
    if (themeMode != null) return _buildApp(themeMode!);
    return ValueListenableBuilder<ThemeMode>(
      valueListenable: appThemeMode,
      builder: (_, mode, _) => _buildApp(mode),
    );
  }
}
