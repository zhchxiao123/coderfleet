// Colors follow the desktop App (node-app/ui/theme.css): cool neutral canvas,
// ink primary actions, status colors for tools.
// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';
import '../clock.dart';

/// User-selected app theme mode, persisted across restarts (defaults to follow system).
final appThemeMode = ValueNotifier<ThemeMode>(ThemeMode.system);
const _themeModeKey = 'app_theme_mode';

Future<void> loadAppThemeMode() async {
  final prefs = await SharedPreferences.getInstance();
  final raw = prefs.getString(_themeModeKey);
  appThemeMode.value = switch (raw) {
    'light' => ThemeMode.light,
    'dark' => ThemeMode.dark,
    _ => ThemeMode.system,
  };
}

Future<void> setAppThemeMode(ThemeMode mode) async {
  appThemeMode.value = mode;
  final prefs = await SharedPreferences.getInstance();
  await prefs.setString(_themeModeKey, mode.name);
}

void toggleAppTheme(BuildContext context) {
  final dark = Theme.of(context).brightness == Brightness.dark;
  HapticFeedback.selectionClick();
  setAppThemeMode(dark ? ThemeMode.light : ThemeMode.dark);
}

class Palette extends ThemeExtension<Palette> {
  const Palette({
    required this.canvas, required this.surface, required this.fill, required this.line, required this.text, required this.text2,
    required this.text3, required this.ink, required this.inkText, required this.accent, required this.green, required this.red,
    required this.amber, required this.code,
  });
  final Color canvas, surface, fill, line, text, text2, text3, ink, inkText, accent, green, red, amber, code;

  static const light = Palette(
    canvas: Color(0xFFF2F3F6), surface: Colors.white, fill: Color(0x0E263148), line: Color(0x17263148), text: Color(0xFF151A24),
    text2: Color(0xFF4A5263), text3: Color(0xFF5E6472), ink: Color(0xFF151A24), inkText: Colors.white, accent: Color(0xFF3E56DB),
    green: Color(0xFF15803D), red: Color(0xFFC92A2F), amber: Color(0xFFB45309), code: Color(0xFF0F1115),
  );
  static const dark = Palette(
    canvas: Color(0xFF111318), surface: Color(0xFF1B1E25), fill: Color(0x12DCE4F5), line: Color(0x1FDCE4F5), text: Color(0xFFE8EBF2),
    text2: Color(0xFFB4BAC6), text3: Color(0xFF939BAE), ink: Color(0xFFE8EBF2), inkText: Color(0xFF111318), accent: Color(0xFF8197FF),
    green: Color(0xFF4CC38A), red: Color(0xFFF07070), amber: Color(0xFFE6A23C), code: Color(0xFF0B0D11),
  );

  /// 柔卡, the look of 领航's pages only (as the desktop's theme.css does them): white cards on a grey canvas, and inks a step
  /// stronger than the App's so small text keeps 4.5:1 on the grey canvas, the grey blocks and the tinted rows. [amber] is the
  /// ember as text (--ember-ink); the ember itself, for dots and bars, is [SoftLook.ember].
  static const softLight = Palette(
    canvas: Color(0xFFECECF1), surface: Colors.white, fill: Color(0x0D161724), line: Color(0x17161724), text: Color(0xFF16171D),
    text2: Color(0xFF55586A), text3: Color(0xFF5E6472), ink: Color(0xFF16171D), inkText: Colors.white, accent: Color(0xFF3347F5),
    green: Color(0xFF12703A), red: Color(0xFFBE252B), amber: Color(0xFFAE3A0B), code: Color(0xFF0F1115),
  );
  static const softDark = Palette(
    canvas: Color(0xFF111318), surface: Color(0xFF1D2027), fill: Color(0x12DCE4F5), line: Color(0x1ADCE4F5), text: Color(0xFFECEEF3),
    text2: Color(0xFFA7ADBA), text3: Color(0xFF9AA1AE), ink: Color(0xFFECEEF3), inkText: Color(0xFF111318), accent: Color(0xFF8DA0FF),
    green: Color(0xFF4CC38A), red: Color(0xFFFF8A8E), amber: Color(0xFFFF9A6A), code: Color(0xFF0B0D11),
  );

  @override
  Palette copyWith() => this;
  @override
  Palette lerp(Palette? other, double t) {
    if (other == null) return this;
    return Palette(
      canvas: Color.lerp(canvas, other.canvas, t)!,
      surface: Color.lerp(surface, other.surface, t)!,
      fill: Color.lerp(fill, other.fill, t)!,
      line: Color.lerp(line, other.line, t)!,
      text: Color.lerp(text, other.text, t)!,
      text2: Color.lerp(text2, other.text2, t)!,
      text3: Color.lerp(text3, other.text3, t)!,
      ink: Color.lerp(ink, other.ink, t)!,
      inkText: Color.lerp(inkText, other.inkText, t)!,
      accent: Color.lerp(accent, other.accent, t)!,
      green: Color.lerp(green, other.green, t)!,
      red: Color.lerp(red, other.red, t)!,
      amber: Color.lerp(amber, other.amber, t)!,
      code: Color.lerp(code, other.code, t)!,
    );
  }
}

extension PaletteOf on BuildContext {
  Palette get palette => Theme.of(this).extension<Palette>() ?? Palette.light;
  /// The 柔卡 values on 领航's pages; elsewhere (never asked there) the light ones.
  SoftLook get soft => Theme.of(this).extension<SoftLook>() ?? SoftLook.light;
}

/// What 柔卡 adds to [Palette] (the desktop's --soft-block, --ember, --ember-soft, --accent-soft): [block] is a grey block on a
/// white card or sheet, [ember] the warm colour kept for what waits for the user or did not pass (dots, bars, the tint of a row;
/// its text is [Palette.amber]), [emberSoft] and [accentSoft] the tints of a row that waits or is being done.
class SoftLook extends ThemeExtension<SoftLook> {
  const SoftLook({required this.block, required this.raised, required this.ember, required this.emberSoft, required this.accentSoft, required this.shadow});
  /// [raised]: what stands on a grey block or track (the picked tab, a second answer): white, a lighter grey in the dark.
  final Color block, raised, ember, emberSoft, accentSoft, shadow;

  /// Corners: a sheet, a card on the canvas, a block inside a card, a row.
  static const sheetRadius = 26.0, cardRadius = 20.0, blockRadius = 16.0, rowRadius = 14.0;

  static const light = SoftLook(block: Color(0xFFF3F3F7), raised: Colors.white, ember: Color(0xFFEE5D1C), emberSoft: Color(0x1AEE5D1C), accentSoft: Color(0x173347F5), shadow: Color(0x14161724));
  static const dark = SoftLook(block: Color(0xFF262A33), raised: Color(0xFF393E4A), ember: Color(0xFFFF8A50), emberSoft: Color(0x29FF8A50), accentSoft: Color(0x248DA0FF), shadow: Color(0x59000000));

  /// A card on the canvas: no border, a faint lift.
  List<BoxShadow> get lift => [BoxShadow(color: shadow, blurRadius: 18, offset: const Offset(0, 4))];

  @override
  SoftLook copyWith() => this;
  @override
  SoftLook lerp(SoftLook? other, double t) {
    if (other == null) return this;
    return SoftLook(
      block: Color.lerp(block, other.block, t)!,
      raised: Color.lerp(raised, other.raised, t)!,
      ember: Color.lerp(ember, other.ember, t)!,
      emberSoft: Color.lerp(emberSoft, other.emberSoft, t)!,
      accentSoft: Color.lerp(accentSoft, other.accentSoft, t)!,
      shadow: Color.lerp(shadow, other.shadow, t)!,
    );
  }
}

/// The App's theme ([app]) with 柔卡 on it, for 领航's pages only: the same fonts, the soft palette, pill buttons, borderless
/// fields on grey, larger corners.
ThemeData softTheme(ThemeData app) {
  final dark = app.brightness == Brightness.dark;
  final palette = dark ? Palette.softDark : Palette.softLight, look = dark ? SoftLook.dark : SoftLook.light;
  final pill = WidgetStatePropertyAll<OutlinedBorder>(const StadiumBorder());
  bool on(Set<WidgetState> states) => states.contains(WidgetState.selected);
  // (Built on the App's own label style, so the fonts the App was given stay.)
  final label = app.textTheme.labelLarge?.copyWith(fontWeight: FontWeight.w600);
  final field = OutlineInputBorder(borderRadius: BorderRadius.circular(SoftLook.blockRadius), borderSide: BorderSide.none);
  return app.copyWith(
    scaffoldBackgroundColor: palette.canvas,
    extensions: [...app.extensions.values.where((item) => item is! Palette && item is! SoftLook), palette, look],
    colorScheme: app.colorScheme.copyWith(surface: palette.surface, onSurface: palette.text, onSurfaceVariant: palette.text2, primary: palette.ink,
        onPrimary: palette.inkText, secondaryContainer: look.block, onSecondaryContainer: palette.text, outline: palette.line, outlineVariant: palette.line,
        surfaceContainerHighest: look.block, surfaceContainerHigh: palette.surface, surfaceContainerLow: palette.surface, surfaceContainer: palette.surface),
    appBarTheme: app.appBarTheme.copyWith(backgroundColor: palette.canvas, foregroundColor: palette.text,
        titleTextStyle: app.appBarTheme.titleTextStyle?.copyWith(color: palette.text, fontWeight: FontWeight.w700, letterSpacing: -0.2)),
    dividerTheme: DividerThemeData(color: palette.line, thickness: 0.5, space: 0.5),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(backgroundColor: palette.ink, foregroundColor: palette.inkText,
        minimumSize: const Size(0, 44), padding: const EdgeInsets.symmetric(horizontal: 18), textStyle: label).copyWith(shape: pill)),
    // A second answer is a grey pill, not an outline.
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(foregroundColor: palette.text, backgroundColor: palette.fill, side: BorderSide.none,
        minimumSize: const Size(0, 44), padding: const EdgeInsets.symmetric(horizontal: 18), textStyle: label).copyWith(shape: pill)),
    textButtonTheme: TextButtonThemeData(style: TextButton.styleFrom(foregroundColor: palette.text, minimumSize: const Size(0, 44)).copyWith(shape: pill)),
    iconButtonTheme: IconButtonThemeData(style: IconButton.styleFrom(foregroundColor: palette.text2, minimumSize: const Size(44, 44))),
    inputDecorationTheme: InputDecorationTheme(filled: true, fillColor: look.block, isDense: true, hintStyle: TextStyle(color: palette.text3),
        border: field, enabledBorder: field, disabledBorder: field,
        focusedBorder: field.copyWith(borderSide: BorderSide(color: palette.accent, width: 1.4))),
    bottomSheetTheme: BottomSheetThemeData(backgroundColor: palette.surface, surfaceTintColor: Colors.transparent, showDragHandle: true, dragHandleColor: palette.line,
        dragHandleSize: const Size(38, 4.5), modalBarrierColor: Colors.black.withValues(alpha: dark ? 0.5 : 0.36),
        shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(SoftLook.sheetRadius)))),
    dialogTheme: DialogThemeData(backgroundColor: palette.surface, surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24))),
    cardTheme: CardThemeData(color: palette.surface, surfaceTintColor: Colors.transparent, elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(SoftLook.cardRadius))),
    // Picked: an ink pill; the others grey, no outline, no tick.
    chipTheme: ChipThemeData(
      color: WidgetStateProperty.resolveWith((states) => on(states) ? palette.ink : palette.fill),
      side: BorderSide.none, shape: const StadiumBorder(), showCheckmark: false,
      // (Built on the App's label style, so the chip keeps the App's fonts.)
      labelStyle: (app.textTheme.labelLarge ?? const TextStyle()).copyWith(
          color: WidgetStateColor.resolveWith((states) => on(states) ? palette.inkText : palette.text2), fontWeight: FontWeight.w500),
    ),
    switchTheme: SwitchThemeData(
      thumbColor: const WidgetStatePropertyAll(Colors.white),
      trackColor: WidgetStateProperty.resolveWith((states) => on(states) ? palette.accent : (dark ? const Color(0x33DCE4F5) : const Color(0x29161724))),
      trackOutlineColor: const WidgetStatePropertyAll(Colors.transparent),
    ),
    radioTheme: RadioThemeData(fillColor: WidgetStateProperty.resolveWith((states) => on(states) ? palette.accent : palette.text3)),
    checkboxTheme: CheckboxThemeData(fillColor: WidgetStateProperty.resolveWith((states) => on(states) ? palette.accent : Colors.transparent),
        side: BorderSide(color: palette.text3, width: 1.5), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(5))),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: palette.accent),
    listTileTheme: ListTileThemeData(iconColor: palette.text2, textColor: palette.text, selectedColor: palette.accent, selectedTileColor: look.accentSoft),
    expansionTileTheme: ExpansionTileThemeData(shape: const Border(), collapsedShape: const Border(), iconColor: palette.text3, collapsedIconColor: palette.text3),
  );
}

/// [fontFamily] and [fontFamilyFallback] are for tests; on phones the system font (with its CJK fallback) is used.
ThemeData buildTheme(Brightness brightness, {String? fontFamily, List<String>? fontFamilyFallback}) {
  final palette = brightness == Brightness.dark ? Palette.dark : Palette.light;
  final base = ThemeData(brightness: brightness, useMaterial3: true, colorSchemeSeed: palette.accent, fontFamily: fontFamily, fontFamilyFallback: fontFamilyFallback);
  return base.copyWith(
    scaffoldBackgroundColor: palette.canvas,
    extensions: [palette],
    colorScheme: base.colorScheme.copyWith(surface: palette.surface, primary: palette.ink, onPrimary: palette.inkText),
    appBarTheme: AppBarTheme(backgroundColor: palette.canvas, foregroundColor: palette.text, elevation: 0, scrolledUnderElevation: 0.5, centerTitle: false,
        systemOverlayStyle: (brightness == Brightness.dark ? SystemUiOverlayStyle.light : SystemUiOverlayStyle.dark)
            .copyWith(statusBarColor: Colors.transparent),
        titleTextStyle: base.textTheme.titleMedium?.copyWith(fontSize: 17, fontWeight: FontWeight.w600, color: palette.text)),
    dividerTheme: DividerThemeData(color: palette.line, thickness: 0.5, space: 0.5),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(backgroundColor: palette.ink, foregroundColor: palette.inkText,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)), minimumSize: const Size(0, 46))),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(foregroundColor: palette.text, side: BorderSide(color: palette.line),
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)), minimumSize: const Size(0, 46))),
    inputDecorationTheme: InputDecorationTheme(filled: true, fillColor: palette.surface, isDense: true,
        border: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: palette.line)),
        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: palette.line)),
        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(12), borderSide: BorderSide(color: palette.accent, width: 1.4))),
    bottomSheetTheme: BottomSheetThemeData(backgroundColor: palette.surface, showDragHandle: true,
        shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(20)))),
    snackBarTheme: SnackBarThemeData(behavior: SnackBarBehavior.floating, backgroundColor: palette.ink, contentTextStyle: TextStyle(color: palette.inkText)),
  );
}

/// [softTheme] inside a grey block: second answers and the chips not picked stand on it in [SoftLook.raised], not in grey.
ThemeData softOnBlock(ThemeData soft) {
  final palette = soft.extension<Palette>() ?? Palette.softLight, look = soft.extension<SoftLook>() ?? SoftLook.light;
  return soft.copyWith(
    outlinedButtonTheme: OutlinedButtonThemeData(style: soft.outlinedButtonTheme.style?.copyWith(backgroundColor: WidgetStatePropertyAll(look.raised))),
    chipTheme: soft.chipTheme.copyWith(color: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? palette.ink : look.raised)),
  );
}

const mono = TextStyle(fontFamily: 'monospace', fontFamilyFallback: ['Menlo', 'Courier'], fontSize: 12.5, height: 1.5);

OverlayEntry? _toast;

/// A short notice at the top of the screen, clear of the composer and its buttons.
void showMessage(BuildContext context, String text) {
  final overlay = Overlay.maybeOf(context, rootOverlay: true);
  if (overlay == null) return;
  final palette = context.palette;
  _toast?.remove();
  late final OverlayEntry entry;
  void dismiss() {
    if (_toast != entry) return;
    _toast = null;
    if (entry.mounted) entry.remove();
  }
  entry = OverlayEntry(builder: (context) => Positioned(
    top: MediaQuery.of(context).padding.top + 8, left: 16, right: 16,
    child: Center(child: Semantics(
      liveRegion: true,
      child: GestureDetector(
        onTap: dismiss,
        child: Material(
          color: Colors.transparent,
          child: Container(
            constraints: const BoxConstraints(maxWidth: 460),
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(color: palette.ink, borderRadius: BorderRadius.circular(12),
                boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.18), blurRadius: 16, offset: const Offset(0, 4))]),
            child: Text(text, style: TextStyle(color: palette.inkText, fontSize: 14)),
          ),
        ),
      ),
    )),
  ));
  _toast = entry;
  overlay.insert(entry);
  Future<void>.delayed(const Duration(seconds: 3), dismiss);
}

/// "刚刚", "5 分钟前", "昨天", "11月3日".
String relativeTime(DateTime time, {DateTime? now}) {
  final current = now ?? currentTime();
  final diff = current.difference(time);
  if (diff.inMinutes < 1) return '刚刚';
  if (diff.inHours < 1) return '${diff.inMinutes} 分钟前';
  final local = wallTime(time), today = wallDay(wallTime(current));
  if (!local.isBefore(today)) return '${local.hour.toString().padLeft(2, '0')}:${local.minute.toString().padLeft(2, '0')}';
  if (!local.isBefore(today.subtract(const Duration(days: 1)))) return '昨天';
  return '${local.month}月${local.day}日';
}

/// 我知道了: one tap, no confirmation; what it waves off comes back when something newer happens (home, drawer and 领航 lists share it).
class DismissButton extends StatelessWidget {
  const DismissButton({super.key, required this.onPressed});
  final VoidCallback onPressed;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(left: 6),
        child: OutlinedButton(
          onPressed: onPressed,
          style: OutlinedButton.styleFrom(
            visualDensity: VisualDensity.compact,
            minimumSize: const Size(0, 30),
            padding: const EdgeInsets.symmetric(horizontal: 12),
            foregroundColor: context.palette.text2,
            textStyle: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500),
          ),
          child: const Text('我知道了'),
        ),
      );
}

/// Surfaces shared by phone navigation, messages and the primary pages.
/// Keep the platform tint separate from semantic warning and error colours.
class PhoneTones {
  const PhoneTones(this.ios, this.dark);

  factory PhoneTones.of(BuildContext context) {
    final theme = Theme.of(context);
    return PhoneTones(theme.platform == TargetPlatform.iOS, theme.brightness == Brightness.dark);
  }

  final bool ios, dark;
  Color get canvas => ios
      ? Color(dark ? 0xff111318 : 0xfffcfcfd)
      : Color(dark ? 0xff101614 : 0xfff9f9ff);
  Color get surface => ios
      ? Color(dark ? 0xff202126 : 0xffffffff)
      : Color(dark ? 0xff1e2b27 : 0xffeff1fb);
  Color get bar => ios
      ? Color(dark ? 0xff26272c : 0xfff1f1f4)
      : Color(dark ? 0xff24342f : 0xffebeef8);
  Color get selection => ios
      ? Color(dark ? 0xff34353b : 0xffededee)
      : Color(dark ? 0xff185044 : 0xffdae4ff);
  Color get active => Color(dark ? 0xff82dac1 : 0xff2456af);
  Color get onSelection => Color(dark ? 0xffbff5e9 : 0xff18376d);
  Color get nav => ios ? canvas : Color(dark ? 0xff15221e : 0xffeef1fb);
  Color get edge => Color(dark ? 0x27ffffff : 0x1a161821);
}
