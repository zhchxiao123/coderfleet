import 'dart:ui' show ImageFilter;

import 'package:flutter/gestures.dart' show DragStartBehavior;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show LogicalKeyboardKey;

import 'glass.dart';
import 'theme.dart';

class _DrawerVisibility extends InheritedWidget {
  const _DrawerVisibility({required this.visible, required this.suppressNativeGlass, required super.child});
  final bool visible;
  final bool suppressNativeGlass;

  @override
  bool updateShouldNotify(_DrawerVisibility oldWidget) =>
      visible != oldWidget.visible || suppressNativeGlass != oldWidget.suppressNativeGlass;
}

/// Keep the page stationary while the same gesture drives both the blur and menu.
/// A null drawer leaves the page mounted when the workspace switches to a rail.
class PhoneDrawerHost extends StatefulWidget {
  const PhoneDrawerHost({super.key, required this.drawer, required this.child});

  static const dismissWidth = 24.0;
  static bool coversPage(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_DrawerVisibility>()?.visible ?? false;
  static bool suppressNativeGlass(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_DrawerVisibility>()?.suppressNativeGlass ?? false;
  final Widget? drawer;
  final Widget child;

  @override
  State<PhoneDrawerHost> createState() => _PhoneDrawerHostState();
}

class _PhoneDrawerHostState extends State<PhoneDrawerHost> with SingleTickerProviderStateMixin {
  late final _progress = AnimationController(vsync: this);
  LocalHistoryEntry? _entry;
  bool _dragging = false;

  @override
  void didUpdateWidget(PhoneDrawerHost oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.drawer == null && oldWidget.drawer != null) {
      _detach();
      _progress.reset();
    }
  }

  void _detach() {
    _dragging = false;
    final entry = _entry;
    _entry = null;
    entry?.remove();
  }

  @override
  void dispose() {
    _detach();
    _progress.dispose();
    super.dispose();
  }

  void _register() {
    if (_entry != null) return;
    FocusManager.instance.primaryFocus?.unfocus();
    // Existing navigation actions pop the drawer before opening their destination.
    _entry = LocalHistoryEntry(
      impliesAppBarDismissal: false,
      onRemove: () {
        if (_entry == null) return;
        _entry = null;
        _dragging = false;
        _settle(0);
      },
    );
    ModalRoute.of(context)!.addLocalHistoryEntry(_entry!);
  }

  void _open() {
    if (widget.drawer == null) return;
    _register();
    _settle(1);
  }

  void _close() {
    if (_entry != null) {
      _entry!.remove();
    } else {
      _settle(0);
    }
  }

  void _settle(double end) {
    final distance = (end - _progress.value).abs();
    _progress.animateTo(
      end,
      curve: Curves.easeOutCubic,
      duration: MediaQuery.disableAnimationsOf(context)
          ? Duration.zero
          : Duration(milliseconds: ((end == 1 ? 340 : 285) * distance).round()),
    );
  }

  double get _direction => Directionality.of(context) == TextDirection.ltr ? 1 : -1;

  void _drag(DragUpdateDetails details) {
    if (!_dragging || widget.drawer == null) return;
    final delta = details.primaryDelta! * _direction / (context.size!.width * .7);
    if (delta > 0) _register();
    _progress.value += delta;
  }

  void _release([double velocity = 0]) {
    if (!_dragging) return;
    _dragging = false;
    if (velocity.abs() > 400 ? velocity * _direction > 0 : _progress.value >= .5) {
      _open();
    } else {
      _close();
    }
  }

  @override
  Widget build(BuildContext context) {
    final padding = MediaQuery.paddingOf(context);
    final edge = _direction > 0 ? padding.left : padding.right;
    return AnimatedBuilder(
      animation: _progress,
      child: widget.child,
      builder: (context, page) {
        final value = _progress.value;
        final visible = value > 0;
        return Stack(
          fit: StackFit.expand,
          children: [
            _DrawerVisibility(
              visible: visible,
              suppressNativeGlass: visible,
              child: ExcludeFocus(
                excluding: visible,
                child: IgnorePointer(ignoring: visible, child: page),
              ),
            ),
            if (widget.drawer != null)
              PositionedDirectional(
                start: 0,
                top: 0,
                bottom: 0,
                end: visible ? 0 : null,
                width: visible ? null : 24 + edge,
                // Keep the same recognizer mounted while the edge turns into a full-screen layer.
                child: GestureDetector(
                  behavior: HitTestBehavior.translucent,
                  excludeFromSemantics: true,
                  dragStartBehavior: DragStartBehavior.down,
                  onHorizontalDragStart: (_) {
                    _dragging = true;
                    _progress.stop();
                  },
                  onHorizontalDragUpdate: _drag,
                  onHorizontalDragEnd: (details) => _release(details.primaryVelocity!),
                  onHorizontalDragCancel: _release,
                  child: visible
                      ? BlockSemantics(
                          child: CallbackShortcuts(
                            bindings: {const SingleActivator(LogicalKeyboardKey.escape): _close},
                            child: FocusScope(
                              autofocus: true,
                              child: _DrawerVisibility(
                                visible: false,
                                suppressNativeGlass: value < 1,
                                child: _DrawerSurface(
                                  progress: value,
                                  direction: _direction,
                                  onClose: _close,
                                  child: IgnorePointer(
                                    ignoring: value < 1 || _entry == null,
                                    child: widget.drawer,
                                  ),
                                ),
                              ),
                            ),
                          ),
                        )
                      : null,
                ),
              ),
          ],
        );
      },
    );
  }
}

class _DrawerSurface extends StatelessWidget {
  const _DrawerSurface({
    required this.progress,
    required this.direction,
    required this.onClose,
    required this.child,
  });

  final double progress;
  final double direction;
  final VoidCallback onClose;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final dark = Theme.of(context).brightness == Brightness.dark;
    final p = context.palette;
    final still = MediaQuery.disableAnimationsOf(context);
    final tones = PhoneTones.of(context);
    final tabletSheet = ios && MediaQuery.sizeOf(context).width >= 600;
    final start = ios ? (dark ? const Color(0xff14151b) : const Color(0xfff3f3f6)) : tones.surface;
    return ValueListenableBuilder<bool>(
      valueListenable: reduceTransparency,
      child: child,
      builder: (context, reduce, menu) {
        final solid = (ios && reduce) || MediaQuery.highContrastOf(context);
        if (tabletSheet) {
          const panelWidth = 340.0;
          const corners = BorderRadiusDirectional.horizontal(end: Radius.circular(24));
          final surface = solid
              ? tones.canvas
              : (dark ? const Color(0xFF1E2027) : Colors.white).withValues(alpha: dark ? .80 : .78);
          return Stack(
            fit: StackFit.expand,
            children: [
              GestureDetector(
                behavior: HitTestBehavior.opaque,
                excludeFromSemantics: true,
                onTap: onClose,
                child: ColoredBox(color: Colors.black.withValues(alpha: 0.22 * progress)),
              ),
              Align(
                alignment: AlignmentDirectional.centerStart,
                child: FractionalTranslation(
                  translation: Offset(still ? 0 : (progress - 1) * direction, 0),
                  child: SizedBox(
                    width: panelWidth,
                    height: double.infinity,
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        borderRadius: corners,
                        boxShadow: [
                          BoxShadow(
                            color: Colors.black.withValues(alpha: dark ? .38 : .14),
                            blurRadius: 28,
                            offset: const Offset(6, 0),
                          ),
                        ],
                      ),
                      child: ClipRRect(
                        borderRadius: corners,
                        child: BackdropFilter(
                          key: const ValueKey('phone-drawer-blur'),
                          enabled: !solid && progress > 0,
                          filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              color: surface,
                              borderRadius: corners,
                              border: Border(
                                right: BorderSide(
                                  width: 0.75,
                                  color: solid
                                      ? p.line
                                      : Colors.white.withValues(alpha: dark ? .18 : .86),
                                ),
                              ),
                            ),
                            child: Material(type: MaterialType.transparency, child: menu),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          );
        }
        final blur = (ios ? 20 : 12) * progress;
        return Stack(
          fit: StackFit.expand,
          children: [
            if (solid)
              ColoredBox(color: p.canvas)
            else
              ClipRect(
                child: BackdropFilter(
                  key: const ValueKey('phone-drawer-blur'),
                  filter: ImageFilter.blur(sigmaX: blur, sigmaY: blur),
                  child: DecoratedBox(
                    decoration: BoxDecoration(
                      gradient: LinearGradient(
                        begin: AlignmentDirectional.topStart,
                        end: AlignmentDirectional.bottomEnd,
                        colors: [
                          start.withValues(alpha: (ios ? (dark ? .68 : .66) : .88) * progress),
                          tones.canvas.withValues(alpha: (ios ? (dark ? .82 : .80) : .62) * progress),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            FractionalTranslation(
              translation: Offset(still ? 0 : -.35 * (1 - progress) * direction, 0),
              child: Opacity(
                opacity: progress,
                child: menu,
              ),
            ),
            PositionedDirectional(
              top: 0,
              bottom: 0,
              end: 0,
              width: PhoneDrawerHost.dismissWidth,
              child: GestureDetector(
                behavior: HitTestBehavior.opaque,
                excludeFromSemantics: true,
                onTap: onClose,
              ),
            ),
          ],
        );
      },
    );
  }
}

/// Keep the symbol light, with the same hit target on either side of the transition.
class SidebarButton extends StatelessWidget {
  const SidebarButton({super.key, this.close = false});
  final bool close;

  @override
  Widget build(BuildContext context) {
    final ink = context.palette.text;
    Widget stroke(double width) => Container(
      width: width,
      height: 2,
      decoration: BoxDecoration(color: ink, borderRadius: BorderRadius.circular(1)),
    );
    return Center(
      child: IconButton(
        tooltip: close ? '收起侧栏' : '打开侧栏',
        constraints: const BoxConstraints.tightFor(width: 48, height: 48),
        icon: close
            ? Icon(iosGlass(context) ? Icons.close_rounded : Icons.arrow_back_rounded, size: 22, color: ink)
            : Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [stroke(20), const SizedBox(height: 5), stroke(13)],
              ),
        onPressed: () {
          final host = context.findAncestorStateOfType<_PhoneDrawerHostState>()!;
          if (close) {
            host._close();
          } else {
            host._open();
          }
        },
      ),
    );
  }
}
