import 'dart:io' show Platform;
import 'dart:ui' show ImageFilter;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'phone_drawer.dart';
import 'theme.dart';

bool iosGlass(BuildContext context) => Theme.of(context).platform == TargetPlatform.iOS;

/// The phone's accessibility setting can change while a page is open.
/// Default to false so iOS cold-start renders glass immediately without a solid flash;
/// the native EventChannel pushes the real value right after listener attach.
final reduceTransparency = ValueNotifier<bool>(false);

void listenForTransparencyChanges() {
  const EventChannel('coderfleet/transparency')
      .receiveBroadcastStream()
      .listen((value) => reduceTransparency.value = value == true, onError: (Object _) => reduceTransparency.value = true);
}

/// Saturation boost matching iOS vibrancy before Gaussian blur so refracted colors stay crisp.
ColorFilter glassSaturationFilter(double saturation) {
  final inv = 1 - saturation;
  const r = 0.2126, g = 0.7152, b = 0.0722;
  return ColorFilter.matrix(<double>[
    inv * r + saturation, inv * g, inv * b, 0, 0,
    inv * r, inv * g + saturation, inv * b, 0, 0,
    inv * r, inv * g, inv * b + saturation, 0, 0,
    0, 0, 0, 1, 0,
  ]);
}

/// Suppresses native UIKitView glass in an underlying subtree (e.g. iPad main pane
/// covered by the portrait slide-over glass sidebar) so Flutter BackdropFilter can
/// sample the whole background cleanly without PlatformView z-order bleed-through.
class NativeGlassScope extends InheritedWidget {
  const NativeGlassScope({super.key, required this.suppressed, required super.child});
  final bool suppressed;

  static bool isSuppressed(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<NativeGlassScope>()?.suppressed ?? false;

  @override
  bool updateShouldNotify(NativeGlassScope oldWidget) => suppressed != oldWidget.suppressed;
}

/// Blur only controls and navigation. Keep content, code and form fields opaque.
/// Uses fast Impeller grouped GPU blur by default so scrolling lists stay locked at
/// 120fps without UIKitView overlay splitting; pass [native]: true only for static
/// transient overlays (e.g. glass popovers).
class Glass extends StatelessWidget {
  const Glass({
    super.key,
    required this.child,
    this.radius = 26,
    this.padding = EdgeInsets.zero,
    this.border,
    this.raised = true,
    this.capsule = false,
    this.clear = false,
    this.tint,
    this.covered,
    this.native = false,
  });
  final Widget child;
  final double radius;
  final EdgeInsets padding;
  final Color? border;
  final bool raised;
  final bool capsule;
  final bool clear;
  final Color? tint;
  final bool? covered;
  final bool native;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final ios = iosGlass(context);
    final dark = Theme.of(context).brightness == Brightness.dark;
    final corners = BorderRadius.circular(radius);
    final isCovered = covered ??
        (PhoneDrawerHost.suppressNativeGlass(context) ||
            NativeGlassScope.isSuppressed(context) ||
            ModalRoute.isCurrentOf(context) == false);
    return ValueListenableBuilder<bool>(
      valueListenable: reduceTransparency,
      child: Padding(padding: padding, child: child),
      builder: (ctx, reduce, content) {
        final highContrast = MediaQuery.highContrastOf(ctx);
        final translucent = ios && !reduce && !highContrast;
        if (native && translucent && raised && !isCovered && Platform.isIOS) {
          final nativeRadius = capsule ? 0.0 : radius;
          final tintArgb = tint?.toARGB32();
          return Stack(
            children: [
              Positioned.fill(
                child: IgnorePointer(
                  child: ExcludeSemantics(
                    child: UiKitView(
                      key: ValueKey((dark, nativeRadius, clear, tintArgb)),
                      viewType: 'coderfleet/glass',
                      creationParams: <String, Object>{
                        'dark': dark,
                        'radius': nativeRadius,
                        'clear': clear,
                        'tint': ?tintArgb,
                      },
                      creationParamsCodec: const StandardMessageCodec(),
                    ),
                  ),
                ),
              ),
              if (border != null)
                Positioned.fill(
                  child: IgnorePointer(
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        borderRadius: corners,
                        border: Border.all(width: 1.5, color: border!),
                      ),
                    ),
                  ),
                ),
              Material(type: MaterialType.transparency, child: content),
            ],
          );
        }
        final tones = PhoneTones.of(ctx);
        final solidBase = tint != null
            ? tint!.withValues(alpha: 1)
            : (raised || dark ? (ios ? tones.surface : p.surface) : (ios ? tones.canvas : p.canvas));
        final glassTint = tint ?? (dark ? const Color(0xFF242730) : Colors.white);
        final glassAlpha = tint != null
            ? tint!.a.clamp(0.62, 0.90)
            : clear
            ? (dark ? .30 : .40)
            : (dark ? .82 : .84);
        final sigma = clear ? 10.0 : 14.0;
        return DecoratedBox(
          decoration: BoxDecoration(
            borderRadius: corners,
            boxShadow: raised
                ? [
                    if (!dark)
                      BoxShadow(
                        color: Colors.black.withValues(alpha: translucent ? .05 : .04),
                        blurRadius: 2,
                        offset: const Offset(0, 0.5),
                      ),
                    BoxShadow(
                      color: Colors.black.withValues(alpha: dark ? .26 : (clear ? .09 : .065)),
                      blurRadius: clear ? 20 : 16,
                      offset: Offset(0, clear ? 6 : 5),
                    ),
                  ]
                : null,
          ),
          child: ClipRRect(
            borderRadius: corners,
            child: BackdropFilter.grouped(
              enabled: translucent,
              filter: ImageFilter.blur(sigmaX: sigma, sigmaY: sigma),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: translucent ? glassTint.withValues(alpha: glassAlpha) : solidBase,
                  borderRadius: corners,
                ),
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: translucent && raised
                        ? LinearGradient(
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight,
                            colors: tint != null
                                ? [
                                    Colors.white.withValues(alpha: .28),
                                    Colors.white.withValues(alpha: .0),
                                    Colors.white.withValues(alpha: .08),
                                  ]
                                : dark
                                ? [
                                    Colors.white.withValues(alpha: clear ? .22 : .12),
                                    Colors.white.withValues(alpha: .0),
                                    Colors.white.withValues(alpha: clear ? .10 : .05),
                                  ]
                                : [
                                    Colors.white.withValues(alpha: clear ? .58 : .42),
                                    Colors.white.withValues(alpha: .0),
                                    Colors.white.withValues(alpha: clear ? .24 : .16),
                                  ],
                            stops: const [0.0, 0.48, 1.0],
                          )
                        : null,
                    borderRadius: corners,
                    border: raised
                        ? Border.all(
                            width: border != null ? 1.5 : .75,
                            color: border ??
                                (translucent
                                    ? Colors.white.withValues(
                                        alpha: tint != null ? .38 : (dark ? (clear ? .32 : .20) : (clear ? .94 : .88)),
                                      )
                                    : p.line),
                          )
                        : Border(bottom: BorderSide(color: p.line, width: .5)),
                  ),
                  child: Material(type: MaterialType.transparency, child: content),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

const glassBar = Glass(radius: 0, raised: false, child: SizedBox.expand());

/// Damped iOS scale-on-press feedback for floating glass controls (no Material splash).
class GlassPress extends StatefulWidget {
  const GlassPress({super.key, required this.child, this.scale = 0.94});
  final Widget child;
  final double scale;

  @override
  State<GlassPress> createState() => _GlassPressState();
}

class _GlassPressState extends State<GlassPress> {
  bool _down = false;

  void _set(bool down) {
    if (_down != down && mounted) setState(() => _down = down);
  }

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.disableAnimationsOf(context);
    return Listener(
      behavior: HitTestBehavior.translucent,
      onPointerDown: (_) => _set(true),
      onPointerUp: (_) => _set(false),
      onPointerCancel: (_) => _set(false),
      child: Theme(
        data: Theme.of(context).copyWith(
          splashFactory: NoSplash.splashFactory,
          highlightColor: Colors.transparent,
          hoverColor: Colors.transparent,
        ),
        child: AnimatedScale(
          scale: _down && !still ? widget.scale : 1.0,
          duration: still ? Duration.zero : Duration(milliseconds: _down ? 95 : 220),
          curve: _down ? Curves.easeOutCubic : const Cubic(0.22, 1.08, 0.36, 1.0),
          child: widget.child,
        ),
      ),
    );
  }
}

/// Top edge veil for iOS app bars: keeps the status bar and title area solidly
/// readable so scrolling messages never collide with the header, then feathers
/// softly into the canvas at the bottom edge.
class PhoneTopVeil extends StatelessWidget {
  const PhoneTopVeil({super.key, this.canvasColor});
  final Color? canvasColor;

  @override
  Widget build(BuildContext context) {
    final canvas = canvasColor ?? PhoneTones.of(context).canvas;
    final safeTop = MediaQuery.paddingOf(context).top;
    return IgnorePointer(
      child: LayoutBuilder(
        builder: (_, constraints) {
          final total = constraints.maxHeight > 0 ? constraints.maxHeight : safeTop + kToolbarHeight;
          final s1 = ((safeTop + kToolbarHeight * 0.65) / total).clamp(0.45, 0.84);
          final s2 = ((safeTop + kToolbarHeight * 0.86) / total).clamp(s1 + 0.04, 0.94);
          return DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  canvas,
                  canvas.withValues(alpha: .98),
                  canvas.withValues(alpha: .90),
                  canvas.withValues(alpha: 0),
                ],
                stops: [0.0, s1, s2, 1.0],
              ),
            ),
            child: const SizedBox.expand(),
          );
        },
      ),
    );
  }
}

/// Smooth bottom edge feather behind floating iOS navigation so frameless tabs
/// stay cleanly legible over scrolling lists without text clashing underneath.
class PhoneBottomVeil extends StatelessWidget {
  const PhoneBottomVeil({super.key, required this.child, this.strong = true});
  final Widget child;
  final bool strong;

  @override
  Widget build(BuildContext context) {
    final canvas = PhoneTones.of(context).canvas;
    return DecoratedBox(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: strong
              ? [
                  canvas.withValues(alpha: 0),
                  canvas.withValues(alpha: .84),
                  canvas.withValues(alpha: .97),
                  canvas,
                ]
              : [
                  canvas.withValues(alpha: 0),
                  canvas.withValues(alpha: .55),
                  canvas.withValues(alpha: .92),
                ],
          stops: strong ? const [0.0, 0.26, 0.58, 1.0] : const [0.0, 0.45, 1.0],
        ),
      ),
      child: child,
    );
  }
}

/// Entry for [showGlassMenu].
class GlassMenuItem<T> {
  const GlassMenuItem({
    required this.value,
    required this.label,
    this.icon,
    this.accent = false,
    this.selected = false,
  });
  final T value;
  final String label;
  final IconData? icon;
  final bool accent;
  final bool selected;
}

/// Compact iOS-native glass popover menu growing out of its trigger button.
/// Opens below triggers in the upper half of the screen and upward from bottom-half controls.
Future<T?> showGlassMenu<T>({
  required BuildContext context,
  required List<GlassMenuItem<T>> items,
  double width = 204,
}) {
  final box = context.findRenderObject() as RenderBox?;
  final overlay = Overlay.of(context).context.findRenderObject() as RenderBox;
  final screen = overlay.size;
  final pad = MediaQuery.paddingOf(context);
  final anchor = box != null ? box.localToGlobal(Offset.zero, ancestor: overlay) & box.size : null;
  final openUp = anchor != null && anchor.center.dy > screen.height * 0.56;
  final alignRight = anchor == null || anchor.center.dx > screen.width * 0.5;
  final top = !openUp
      ? (anchor != null ? (anchor.bottom + 8).clamp(pad.top + 8, screen.height - 180) : pad.top + kToolbarHeight + 6)
      : null;
  final bottom = openUp
      ? (screen.height - anchor.top + 8).clamp(pad.bottom + 12, screen.height - pad.top - 120)
      : null;
  final right = alignRight
      ? (anchor != null ? (screen.width - anchor.right).clamp(12.0, screen.width - width - 12) : 14.0)
      : null;
  final left = !alignRight
      ? anchor.left.clamp(12.0, screen.width - width - 12)
      : null;
  final origin = openUp
      ? (alignRight ? Alignment.bottomRight : Alignment.bottomLeft)
      : (alignRight ? Alignment.topRight : Alignment.topLeft);
  final maxH = (screen.height * 0.48).clamp(180.0, 360.0);
  return showGeneralDialog<T>(
    context: context,
    barrierDismissible: true,
    barrierLabel: '关闭菜单',
    barrierColor: Colors.black.withValues(alpha: 0.06),
    transitionDuration: MediaQuery.disableAnimationsOf(context) ? Duration.zero : const Duration(milliseconds: 220),
    pageBuilder: (dialogContext, _, _) {
      final p = dialogContext.palette;
      final tones = PhoneTones.of(dialogContext);
      return Stack(
        children: [
          Positioned(
            top: top,
            bottom: bottom,
            left: left,
            right: right,
            width: width,
            child: ConstrainedBox(
              constraints: BoxConstraints(maxHeight: maxH),
              child: Glass(
                radius: 20,
                native: true,
                covered: false,
                child: SingleChildScrollView(
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (final (i, item) in items.indexed) ...[
                        if (i > 0) Divider(height: 1, thickness: 0.5, color: tones.edge),
                        InkWell(
                          onTap: () => Navigator.of(dialogContext).pop(item.value),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                            child: Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    item.label,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 15,
                                      fontWeight: item.selected ? FontWeight.w600 : FontWeight.w500,
                                      color: item.accent ? p.amber : (item.selected ? p.accent : p.text),
                                    ),
                                  ),
                                ),
                                if (item.selected) ...[
                                  const SizedBox(width: 10),
                                  Icon(Icons.check_rounded, size: 18, color: p.accent),
                                ] else if (item.icon != null) ...[
                                  const SizedBox(width: 10),
                                  Icon(item.icon, size: 19, color: item.accent ? p.amber : p.text2),
                                ],
                              ],
                            ),
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      );
    },
    transitionBuilder: (_, animation, _, child) {
      final curve = CurvedAnimation(
        parent: animation,
        curve: const Cubic(0.20, 1.06, 0.34, 1.0),
        reverseCurve: Curves.easeInCubic,
      );
      return FadeTransition(
        opacity: CurvedAnimation(parent: animation, curve: Curves.easeOut),
        child: ScaleTransition(scale: Tween<double>(begin: 0.86, end: 1.0).animate(curve), alignment: origin, child: child),
      );
    },
  );
}

/// Floating iOS 26-style frosted glass capsule for the scrubbable bottom tab bar.
/// Places [Glass] behind [child] in an unclipped [Stack] so the inner liquid lens
/// can swell past the capsule rim during press/scrub while respecting [covered],
/// Reduce Transparency, and High Contrast.
class IosTabGlass extends StatelessWidget {
  const IosTabGlass({super.key, required this.covered, required this.child});
  final bool covered;
  final Widget child;

  @override
  Widget build(BuildContext context) => Stack(
    clipBehavior: Clip.none,
    children: [
      Positioned.fill(
        child: Glass(
          radius: 26,
          capsule: true,
          covered: covered,
          child: const SizedBox.expand(),
        ),
      ),
      Padding(
        padding: const EdgeInsets.all(4),
        child: child,
      ),
    ],
  );
}
