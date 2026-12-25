import 'dart:async' show scheduleMicrotask;
import 'dart:ui' show ImageFilter;

import 'package:flutter/gestures.dart' show DragStartBehavior, GestureBinding;
import 'package:flutter/rendering.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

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

  /// The drawer host for [context]: the ancestor host, or the host under a page State whose
  /// context sits above the scaffold that owns the drawer (领航's send uses that context).
  static _PhoneDrawerHostState? _hostOf(BuildContext context) {
    final ancestor = context.findAncestorStateOfType<_PhoneDrawerHostState>();
    if (ancestor != null) return ancestor;
    _PhoneDrawerHostState? found;
    void visit(Element element) {
      if (found != null) return;
      if (element is StatefulElement && element.state is _PhoneDrawerHostState) {
        found = element.state as _PhoneDrawerHostState;
        return;
      }
      element.visitChildren(visit);
    }
    context.visitChildElements(visit);
    return found;
  }

  /// The page under the drawer takes input now. Read at the moment of the action, not from the last frame.
  static bool pageTakesInput(BuildContext context) {
    final host = _hostOf(context);
    return host == null || host.widget.drawer == null || !host._pageCovered;
  }

  /// The open drawer takes input now. False from the close command on, before the frame that hides it.
  static bool drawerTakesInput(BuildContext context) {
    final host = _hostOf(context);
    if (host == null || host.widget.drawer == null) return true;
    return host._drawerLive;
  }

  final Widget? drawer;
  final Widget child;

  @override
  State<PhoneDrawerHost> createState() => _PhoneDrawerHostState();
}

class _PhoneDrawerHostState extends State<PhoneDrawerHost> with SingleTickerProviderStateMixin {
  late final _progress = AnimationController(vsync: this);
  LocalHistoryEntry? _entry;
  bool _dragging = false;
  bool _closing = false;
  late final _pageFocus = FocusNode(debugLabel: 'PhoneDrawerHost page', canRequestFocus: false, skipTraversal: true);
  final _pageGate = _DrawerGateHandle();
  final _drawerGate = _DrawerGateHandle();
  final _heldPage = <int>{};
  final _heldDrawer = <int>{};
  final _pageScrolls = <ScrollableState>{};
  final _drawerScrolls = <ScrollableState>{};

  /// Covering starts with the open command, not with the first frame of the slide.
  bool get _pageCovered => widget.drawer != null && (_entry != null || _dragging || _progress.value > 0);

  /// Rows and drawer controls act only while the drawer is fully open and not on its way out.
  bool get _drawerLive => widget.drawer != null && _entry != null && !_closing && _progress.value >= 1;

  @override
  void initState() {
    super.initState();
    _progress.addStatusListener((status) {
      // animateTo(0) ends as completed, not dismissed.
      if (_closing && _progress.value == 0 && (status == AnimationStatus.completed || status == AnimationStatus.dismissed)) {
        _closing = false;
        _applyFocusRules();
        if (mounted) setState(() {});
      }
    });
    FocusManager.instance.addEarlyKeyEventHandler(_earlyKey);
  }

  @override
  void didUpdateWidget(PhoneDrawerHost oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.drawer == null && oldWidget.drawer != null) {
      _detach();
      _progress.reset();
      _closing = false;
    }
  }

  void _detach() {
    _dragging = false;
    _closing = false;
    final entry = _entry;
    _entry = null;
    entry?.remove();
  }

  @override
  void dispose() {
    FocusManager.instance.removeEarlyKeyEventHandler(_earlyKey);
    _detach();
    _pageFocus.dispose();
    _progress.dispose();
    super.dispose();
  }

  KeyEventResult _earlyKey(KeyEvent event) {
    if (event is! KeyDownEvent || event.logicalKey != LogicalKeyboardKey.escape) return KeyEventResult.ignored;
    if (!mounted || widget.drawer == null || !_pageCovered) return KeyEventResult.ignored;
    if (!(ModalRoute.of(context)?.isCurrent ?? true)) return KeyEventResult.ignored;
    _close();
    return KeyEventResult.handled;
  }

  void _register() {
    if (_entry != null) return;
    final focused = FocusManager.instance.primaryFocus;
    // Keep the chat draft focused, as the docked list does; the covered page still cannot type.
    if (focused?.context?.findAncestorWidgetOfExactType<EditableText>() == null) focused?.unfocus();
    // Existing navigation actions pop the drawer before opening their destination.
    _entry = LocalHistoryEntry(
      impliesAppBarDismissal: false,
      onRemove: () {
        if (_entry == null) return;
        _entry = null;
        _dragging = false;
        _letGoDrawer();
        _closing = true;
        _settle(0);
        _applyFocusRules();
        _syncSemantics();
        if (mounted) setState(() {});
      },
    );
    ModalRoute.of(context)!.addLocalHistoryEntry(_entry!);
  }

  void _open() {
    if (widget.drawer == null) return;
    final wasCovered = _pageCovered;
    _closing = false;
    _register();
    if (!wasCovered) _letGoPage();
    _applyFocusRules();
    _syncSemantics();
    setState(() {});
    _settle(1);
  }

  void _close() {
    if (_entry != null) {
      _entry!.remove();
    } else if (_pageCovered) {
      _letGoDrawer();
      _closing = true;
      _settle(0);
      _applyFocusRules();
      _syncSemantics();
      setState(() {});
    }
  }

  void _applyFocusRules() {
    final pageTakes = !_pageCovered;
    _pageFocus.descendantsAreTraversable = pageTakes;
    _pageFocus.descendantsAreFocusable = pageTakes;
  }

  void _letGoPage() {
    _cancelHeld(_heldPage);
    _stopScrolling(_pageScrolls);
    final focused = FocusManager.instance.primaryFocus;
    if (focused == null || focused.context?.findAncestorWidgetOfExactType<EditableText>() != null) return;
    if (_pageFocus.hasFocus) focused.unfocus();
  }

  void _letGoDrawer() {
    _cancelHeld(_heldDrawer);
    _stopScrolling(_drawerScrolls);
    final focused = FocusManager.instance.primaryFocus;
    if (focused != null &&
        !_pageFocus.hasFocus &&
        focused.context?.findAncestorStateOfType<_PhoneDrawerHostState>() == this) {
      focused.unfocus();
    }
  }

  void _cancelHeld(Set<int> held) {
    for (final pointer in held) {
      GestureBinding.instance.cancelPointer(pointer);
    }
    held.clear();
  }

  void _stopScrolling(Set<ScrollableState> scrollables) {
    scrollables.removeWhere((state) => !state.mounted);
    if (scrollables.isEmpty) return;
    final now = scrollables.toList();
    scheduleMicrotask(() {
      for (final state in now) {
        if (!state.mounted) continue;
        final position = state.position;
        if (!position.isScrollingNotifier.value || position.userScrollDirection == ScrollDirection.idle) continue;
        if (position is ScrollPositionWithSingleContext) {
          position.goBallistic(0);
        } else {
          position.jumpTo(position.pixels);
        }
      }
    });
  }

  void _syncSemantics() {
    for (final gate in [_pageGate, _drawerGate]) {
      gate.markNeedsSemanticsUpdate();
    }
  }

  void _settle(double end) {
    final distance = (end - _progress.value).abs();
    final duration = MediaQuery.disableAnimationsOf(context)
        ? Duration.zero
        : Duration(milliseconds: ((end == 1 ? 340 : 285) * distance).round());
    if (duration == Duration.zero) {
      _progress.value = end;
      if (end == 0 && _closing) {
        _closing = false;
        _applyFocusRules();
      }
      return;
    }
    _progress.animateTo(end, curve: Curves.easeOutCubic, duration: duration);
  }

  double get _direction => Directionality.of(context) == TextDirection.ltr ? 1 : -1;

  void _drag(DragUpdateDetails details) {
    if (!_dragging || widget.drawer == null) return;
    final delta = details.primaryDelta! * _direction / (context.size!.width * .7);
    if (delta > 0) {
      final wasCovered = _pageCovered;
      _register();
      if (!wasCovered) {
        _letGoPage();
        _applyFocusRules();
        _syncSemantics();
      }
    }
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
        final visible = _pageCovered;
        return Stack(
          fit: StackFit.expand,
          children: [
            _DrawerVisibility(
              visible: visible,
              suppressNativeGlass: visible,
              child: _DrawerInputGate(
                handle: _pageGate,
                open: () => !_pageCovered,
                reachable: () => !_pageCovered,
                child: Focus(
                  focusNode: _pageFocus,
                  canRequestFocus: false,
                  skipTraversal: true,
                  descendantsAreFocusable: !_pageCovered,
                  descendantsAreTraversable: !_pageCovered,
                  child: Listener(
                    onPointerDown: (event) => _heldPage.add(event.pointer),
                    onPointerUp: (event) => _heldPage.remove(event.pointer),
                    onPointerPanZoomStart: (event) => _heldPage.add(event.pointer),
                    onPointerPanZoomEnd: (event) => _heldPage.remove(event.pointer),
                    onPointerCancel: (event) => _heldPage.remove(event.pointer),
                    child: NotificationListener<ScrollStartNotification>(
                      onNotification: (notification) {
                        final scrollable = Scrollable.maybeOf(notification.context ?? context);
                        if (scrollable != null) _pageScrolls.add(scrollable);
                        return false;
                      },
                      child: ExcludeSemantics(
                        excluding: visible,
                        child: ExcludeFocus(
                          excluding: visible,
                          child: IgnorePointer(ignoring: visible, child: page),
                        ),
                      ),
                    ),
                  ),
                ),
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
                  dragStartBehavior: DragStartBehavior.start,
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
                                // The scrim and the list together: a press held on either ends when the drawer closes.
                                child: Listener(
                                  onPointerDown: (event) => _heldDrawer.add(event.pointer),
                                  onPointerUp: (event) => _heldDrawer.remove(event.pointer),
                                  onPointerPanZoomStart: (event) => _heldDrawer.add(event.pointer),
                                  onPointerPanZoomEnd: (event) => _heldDrawer.remove(event.pointer),
                                  onPointerCancel: (event) => _heldDrawer.remove(event.pointer),
                                  child: _DrawerSurface(
                                    progress: value,
                                    direction: _direction,
                                    onClose: _close,
                                    child: _DrawerInputGate(
                                      handle: _drawerGate,
                                      open: () => _drawerLive,
                                      reachable: () => _drawerLive,
                                      child: NotificationListener<ScrollStartNotification>(
                                        onNotification: (notification) {
                                          final scrollable = Scrollable.maybeOf(notification.context ?? context);
                                          if (scrollable != null) _drawerScrolls.add(scrollable);
                                          return false;
                                        },
                                        child: IgnorePointer(
                                          ignoring: !_drawerLive,
                                          child: widget.drawer,
                                        ),
                                      ),
                                    ),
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

class _DrawerGateHandle {
  _RenderDrawerInputGate? render;
  PipelineOwner? get owner => render?.owner;
  void markNeedsSemanticsUpdate() => render?.markNeedsSemanticsUpdate();
}

class _DrawerInputGate extends SingleChildRenderObjectWidget {
  const _DrawerInputGate({required this.handle, required this.open, required this.reachable, required super.child});
  final _DrawerGateHandle handle;
  final bool Function() open;
  final bool Function() reachable;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderDrawerInputGate(handle, open, reachable);

  @override
  void updateRenderObject(BuildContext context, _RenderDrawerInputGate renderObject) => renderObject
    ..open = open
    ..reachable = reachable;
}

class _RenderDrawerInputGate extends RenderProxyBox {
  _RenderDrawerInputGate(this.handle, this.open, this.reachable) {
    handle.render = this;
  }

  final _DrawerGateHandle handle;
  bool Function() open;
  bool Function() reachable;

  @override
  void detach() {
    if (handle.render == this) handle.render = null;
    super.detach();
  }

  @override
  bool hitTest(BoxHitTestResult result, {required Offset position}) => open() && super.hitTest(result, position: position);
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
