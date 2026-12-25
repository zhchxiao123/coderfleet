import 'dart:async';
import 'dart:math' show max;
import 'dart:ui' show ImageFilter;
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/gestures.dart' show GestureBinding, computeHitSlop, kPrimaryButton;
import 'package:flutter/scheduler.dart' show SchedulerBinding, SchedulerPhase;
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';

import '../backend.dart';
import '../clock.dart';
import '../models.dart';
import '../state.dart';
import 'glass.dart';
import 'liquid_lens.dart';
import 'phone_drawer.dart';
import 'theme.dart';
import 'window_controls.dart';

export 'phone_drawer.dart' show SidebarButton;

part 'phone_navigation.dart';

enum Destination {
  workbench,
  operations,
  devices,
  compose,
  history,
  search,
  lead,
  tasks,
  channels,
  schedules,
  archive,
  projects,
  accounts,
  settings,
  servers,
}

enum LayoutClass { compact, medium, expanded }

const _railWidth = 54.0;

// The slide-over has its own toolbar row above the list header.
double dockHeaderLeft(BuildContext context, double normal) => dockSidebar(context)
    ? max(normal, WindowControls.of(context).width - _railWidth)
    : normal;

/// iPadOS portrait (600..899pt) adopts Plan 1: bottom floating 3-tab Liquid Glass
/// bar + floating 340pt frosted glass drawer; landscape (>=900pt) uses the 54pt rail
/// and 264pt docked sidebar.
bool tabletPortraitGlass(BuildContext context) {
  final width = MediaQuery.sizeOf(context).width;
  return iosGlass(context) && width >= 600 && width < 900;
}

/// Only the available window matters, including when the app shares the screen.
LayoutClass layoutClassOf(BuildContext context) {
  final width = MediaQuery.sizeOf(context).width;
  if (width >= 900) return LayoutClass.expanded;
  if (width >= 600 && !iosGlass(context)) return LayoutClass.medium;
  return LayoutClass.compact;
}

/// Pure-icon rail appears on landscape tablets (>=900pt) and non-iOS medium tablets (600..899pt).
bool hasRail(BuildContext context) => layoutClassOf(context) != LayoutClass.compact;

/// Context list docks side-by-side at >= 900pt (iPad mini landscape 1133pt).
bool dockSidebar(BuildContext context) => MediaQuery.sizeOf(context).width >= 900;

Color railColor(BuildContext context) =>
    Theme.of(context).brightness == Brightness.dark ? const Color(0xFF12141A) : const Color(0xFFF1F3F7);

Color listPaneColor(BuildContext context) =>
    Theme.of(context).brightness == Brightness.dark ? const Color(0xFF16181F) : const Color(0xFFF7F8FA);

Color chatCanvasColor(BuildContext context) =>
    Theme.of(context).brightness == Brightness.dark ? const Color(0xFF0F1115) : Colors.white;

/// BottomSheet on compact phones (<600pt); centered bounded Dialog on tablets (>=600pt).
Future<T?> showAdaptiveSheet<T>({
  required BuildContext context,
  required WidgetBuilder builder,
  bool isScrollControlled = false,
  bool useSafeArea = false,
  bool showDragHandle = true,
  double maxWidth = 480,
  double maxHeight = 620,
}) {
  if (MediaQuery.sizeOf(context).width < 600) {
    final ios = iosGlass(context);
    final tones = PhoneTones.of(context);
    return showModalBottomSheet<T>(
      context: context,
      isScrollControlled: isScrollControlled,
      useSafeArea: useSafeArea,
      showDragHandle: showDragHandle,
      backgroundColor: ios ? tones.bar : null,
      barrierColor: ios ? Colors.black.withValues(alpha: tones.dark ? .48 : .28) : null,
      shape: ios
          ? const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(32)))
          : null,
      clipBehavior: ios ? Clip.antiAlias : null,
      builder: builder,
    );
  }
  return showDialog<T>(
    context: context,
    builder: (dialogContext) => Dialog(
      clipBehavior: Clip.antiAlias,
      insetPadding: const EdgeInsets.symmetric(horizontal: 28, vertical: 24),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      backgroundColor: dialogContext.palette.surface,
      surfaceTintColor: Colors.transparent,
      child: ConstrainedBox(
        constraints: BoxConstraints(maxWidth: maxWidth, maxHeight: maxHeight),
        child: Padding(
          padding: const EdgeInsets.only(top: 12),
          child: builder(dialogContext),
        ),
      ),
    ),
  );
}

/// Top-level workspace layout:
/// - `< 600`: single column (drawer lives inside [WorkspaceScaffold]).
/// - `600..899`: 54pt pure-icon rail + main pane + optional 286pt slide-over context list.
/// - `>= 900`: 54pt pure-icon rail + optional 264pt docked context list + main pane.
class WorkspaceLayout extends StatefulWidget {
  const WorkspaceLayout({
    super.key,
    required this.rail,
    this.contextList,
    required this.child,
    this.onSearch,
    this.onCompose,
    this.section,
    this.keepsListPlace = false,
  });

  final Widget rail;
  final Widget? contextList;
  final Widget child;
  final VoidCallback? onSearch;
  final VoidCallback? onCompose;

  /// The rail page being shown. Choosing another one ends a dock or slide still in flight: the new
  /// page's list is where it is going from its first frame, and only the page's own fade plays.
  final Object? section;

  /// This page's context list is still on its way (领航 and 任务 until their first request for the board
  /// has an answer): the column keeps its place, empty, instead of closing and opening again.
  final bool keepsListPlace;

  /// Whether the controls at [context] can be acted on now: false while their region is covered or folded or
  /// their page is being left, read at the moment of the action, not from the last frame. A screen reader
  /// acts on the semantics tree, which follows a handover at once only while layout is up to date; after a
  /// scroll it waits for the next frame, so the control itself checks before it acts (send, a list row).
  /// True outside a [WorkspaceLayout] (the phone's own navigation).
  static bool actsNow(BuildContext context) {
    // The drawer State's own context is the WorkspaceDrawer element, which is not its ancestor.
    final inDrawer = context.widget is WorkspaceDrawer || context.findAncestorWidgetOfExactType<WorkspaceDrawer>() != null;
    if (inDrawer) {
      if (!PhoneDrawerHost.drawerTakesInput(context)) return false;
    } else if (!PhoneDrawerHost.pageTakesInput(context)) {
      return false;
    }
    return context.getInheritedWidgetOfExactType<_RegionScope>()?.actionable() ?? true;
  }

  /// A row (or a header button) of the context list at [context] was chosen: false, and nothing else happens,
  /// when the list no longer takes input ([actsNow]); otherwise the portrait overlay closes for it and true.
  static bool chosenIn(BuildContext context) {
    if (!actsNow(context)) return false;
    context.getInheritedWidgetOfExactType<_SidebarScope>()?.closeOverlay();
    return true;
  }

  /// A rail page has just been chosen ([WorkspaceRail] calls this before its `select`): the page on show stops
  /// taking input now, not with the frame that shows the new one. See [_WorkspaceLayoutState._pageChosen].
  static void pageChosenFrom(BuildContext context) {
    context.findAncestorStateOfType<_WorkspaceLayoutState>()?._pageChosen();
  }

  /// On a portrait tablet, tapping the already-active rail item opens or closes its context list directly.
  static bool togglePortraitListFrom(BuildContext context) {
    final scope = context.getInheritedWidgetOfExactType<_SidebarScope>();
    if (scope == null || scope.layout != LayoutClass.medium || !scope.hasContextList) return false;
    scope.toggle();
    return true;
  }

  static bool hasContextListOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_SidebarScope>()?.hasContextList ?? false;

  /// Whether the context list is on screen now (docked and not collapsed, or slid over); false outside a layout.
  static bool listShownOf(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<_SidebarScope>()?.listVisible ?? false;

  @override
  State<WorkspaceLayout> createState() => _WorkspaceLayoutState();
}

/// How long the context list takes to dock, undock, slide in or out: short enough to keep up with
/// repeated taps, long enough to see where the list went. No bounce.
const sidebarMotion = Duration(milliseconds: 200);

/// A short motion, or none when the system asks for reduced motion.
Duration motionOf(BuildContext context, Duration duration) =>
    MediaQuery.disableAnimationsOf(context) ? Duration.zero : duration;

class _WorkspaceLayoutState extends State<WorkspaceLayout> with TickerProviderStateMixin {
  bool expanded = true;
  bool overlayOpen = false;
  // 1 = shown. Driven toward the wanted state from wherever they are, so a second tap mid-way turns them around.
  late final _dock = AnimationController(vsync: this, value: 1)
    // Still: no second tap left to catch where the first one was.
    ..addStatusListener((status) {
      if (status.isAnimating || _catchAt == null || !mounted) return;
      setState(() => _catchAt = null);
    });

  /// Where the toggle was (in this layout's box) when it was pressed, read by [_toggle] right after.
  Rect? _pressedAt;

  /// While the docked list moves, the main pane and its toolbar button move with it: a second tap at the
  /// point of the first lands here and turns the motion back, instead of on whatever has come under it.
  Rect? _catchAt;

  void _notePress(BuildContext toggle) {
    final box = toggle.findRenderObject(), root = context.findRenderObject();
    if (box is! RenderBox || root is! RenderBox || !box.attached || !box.hasSize) return;
    _pressedAt = box.localToGlobal(Offset.zero, ancestor: root) & box.size;
  }
  late final _slide = AnimationController(vsync: this)
    // Fully closed: the toolbar's own button takes over from the one floating above the overlay.
    ..addStatusListener((status) {
      if (status != AnimationStatus.dismissed || !mounted) return;
      final keyboard = _toggleHasFocus;
      setState(() {});
      if (keyboard) _focusToggle();
    });

  Widget? get _list =>
      widget.contextList ?? (widget.keepsListPlace ? ColoredBox(color: listPaneColor(context)) : null);

  /// The list a layout can show: the docked column keeps its place for a list on its way ([_list]); the
  /// portrait overlay only ever opens on a real one.
  Widget? _listFor(LayoutClass layout) => layout == LayoutClass.expanded ? _list : widget.contextList;

  // Every toolbar and floating toggle under this layout, so the keyboard focus can follow the button
  // from one copy to the other when the overlay comes or goes.
  final _toggles = <_SidebarToggleState>{};

  bool get _toggleHasFocus => _toggles.any((t) => t._focus.hasFocus);

  /// The main pane, around [WorkspaceLayout.child]: tells whether one of its controls has the focus.
  late final _mainPane = FocusNode(debugLabel: 'WorkspaceLayout main pane', canRequestFocus: false, skipTraversal: true);

  /// The docked list and the overlay list: a row of the one being put away lets go of the focus at once.
  late final _dockList = FocusNode(debugLabel: 'WorkspaceLayout docked list', canRequestFocus: false, skipTraversal: true);
  late final _overlayList = FocusNode(debugLabel: 'WorkspaceLayout overlay list', canRequestFocus: false, skipTraversal: true);

  /// Around the whole layout: the focus is somewhere inside it.
  late final _whole = FocusNode(debugLabel: 'WorkspaceLayout', canRequestFocus: false, skipTraversal: true);

  // ── Input handover ────────────────────────────────────────────────────────────────────────────────────
  // Opening, closing or folding the list, a page switch and a change of width all move input from one
  // region (the main pane, the docked list, the overlay list) to another. The frames that show the change
  // come later; input does not wait for them. Every such change goes through [_handOver], and the rules for
  // pointers ([_InputGate]) and keys ([_earlyKey]) read [_takesInput] at the moment a pointer lands or a key
  // comes, never the last frame's state.

  /// The layout class the input rules read: the last build's, updated in [build] as soon as the width changes.
  LayoutClass? _layoutNow;

  /// Whether [region] takes input now.
  bool _takesInput(_Region region) => switch (region) {
        _Region.main => !(_layoutNow == LayoutClass.medium && overlayOpen),
        _Region.dock => _layoutNow == LayoutClass.expanded && expanded,
        _Region.overlay => _layoutNow == LayoutClass.medium && overlayOpen,
      };

  /// A rail page was chosen and the frame that shows it has not ended yet: the page still on show (all its
  /// regions) is on its way out. Its presses were cancelled when it was chosen; until that frame, a new press
  /// in it lands nowhere, a key for its focused control (Space or Enter on its send button, ⌘Enter in its
  /// input) does nothing, and a screen reader no longer finds its controls. Focus rules ([_takesInput]) do not
  /// read it: the new page is built focusable in that frame.
  bool _leavingPage = false;

  /// The page on show is left: whatever is pressed or dragged in it now is cancelled at once (the release of a
  /// send button sends nothing, a scroll stops), and new input waits for the frame that shows the chosen page.
  void _pageChosen() {
    for (final region in _Region.values) {
      _cancelHeld(region);
    }
    // A toggle press made on the page left behind is not the new page's to finish.
    _cancelTogglePresses();
    if (_leavingPage) return;
    _leavingPage = true;
    _syncSemantics();
    WidgetsBinding.instance
      ..addPostFrameCallback((_) {
        _leavingPage = false;
        _syncSemantics();
      })
      ..scheduleFrame();
  }

  /// The region gates as they are now ([_RenderInputGate]).
  final _gates = <_RenderInputGate>{};

  /// Whether [region]'s controls can be acted on now, by a pointer or a screen reader.
  bool _actionable(_Region region) => !_leavingPage && _takesInput(region);

  /// The screen reader follows a handover at once: a region that no longer takes input leaves the semantics
  /// tree now, not with the next frame, so a tap from the reader (send, a list row) cannot reach a control that
  /// is covered or on the page left. Between frames (a pointer, a key, a reader action) the tree is updated on
  /// the spot; during a frame it is updated by that frame.
  ///
  /// The tree is read from layout, so it can only be updated on the spot while layout is clean. Between frames
  /// what moves layout is a scroll (a drag, a trackpad, the chat following a streamed answer, [_scrolledSince]);
  /// after one, the tree is updated by the frame that scroll has already asked for, so in that frame's time a
  /// reader's tap can still reach the old controls.
  void _syncSemantics() {
    final owners = <PipelineOwner>{};
    for (final gate in _gates) {
      if (!gate.attached) continue;
      gate.markNeedsSemanticsUpdate();
      if (gate.owner != null) owners.add(gate.owner!);
    }
    if (SchedulerBinding.instance.schedulerPhase != SchedulerPhase.idle || _scrolledSince) return;
    for (final owner in owners) {
      if (_debugLayoutPending(owner)) continue;
      owner.flushSemantics();
    }
  }

  /// A scroll moved since the last frame, so layout waits for the next one.
  bool _scrolledSince = false;

  bool _noteScroll(ScrollUpdateNotification _) {
    if (!_scrolledSince) {
      _scrolledSince = true;
      SchedulerBinding.instance.addPostFrameCallback((_) => _scrolledSince = false);
    }
    return false;
  }

  /// Debug builds only: whether any render object still waits for layout (anything [_scrolledSince] does not see).
  static bool _debugLayoutPending(PipelineOwner owner) {
    var pending = false;
    assert(() {
      void visit(RenderObject object) {
        if (pending) return;
        if (object.debugNeedsLayout) {
          pending = true;
          return;
        }
        object.visitChildren(visit);
      }
      final root = owner.rootNode;
      if (root != null) visit(root);
      return true;
    }());
    return pending;
  }

  /// Pointers pressed in each region and not lifted yet.
  final _held = {for (final region in _Region.values) region: <int>{}};

  FocusNode _focusOf(_Region region) => switch (region) {
        _Region.main => _mainPane,
        _Region.dock => _dockList,
        _Region.overlay => _overlayList,
      };

  /// The one place input changes hands: runs [change], then every region that took input before and does not
  /// now lets go of it at once, before any frame.
  void _handOver(VoidCallback change) {
    final before = {for (final region in _Region.values) region: _takesInput(region)};
    change();
    var changed = false;
    for (final region in _Region.values) {
      if (before[region]! != _takesInput(region)) changed = true;
      if (before[region]! && !_takesInput(region)) _letGo(region);
    }
    _applyFocusRules();
    if (changed) _syncSemantics();
  }

  /// Tab order follows the change at once (not the next frame): a region that no longer takes input leaves the
  /// order, one that takes it now joins it and can be focused. (A region giving up input is made unfocusable by
  /// the next build, once [_letGo] has moved the focus out: turning it off here, with the focus still inside,
  /// would hand the focus to a control of the scope chosen by its history.)
  void _applyFocusRules() {
    for (final region in _Region.values) {
      final node = _focusOf(region), takes = _takesInput(region);
      node.descendantsAreTraversable = takes;
      if (takes) node.descendantsAreFocusable = true;
    }
  }

  /// [region] no longer takes input: a press or drag under way in it is cancelled (its release lands nowhere,
  /// a scroll stops where it is), and a control of it holding the focus lets go, the visible toggle taking the
  /// focus after the frame, so a key already on its way (Space, Enter) acts on nothing. The chat input is the
  /// exception: it keeps its focus and its connection (its own key commands wait, see [_earlyKey]).
  /// [global] is on the toolbar's toggle as last drawn. Until the frame that floats its copy above the overlay,
  /// that button is still the one at its place, and a second press there must still turn the motion back.
  bool _onToolbarToggle(Offset global) {
    for (final t in _toggles) {
      if (t.widget.floating || !t.mounted) continue;
      final box = t.context.findRenderObject();
      if (box is RenderBox && box.attached && box.hasSize && (Offset.zero & box.size).contains(box.globalToLocal(global))) return true;
    }
    return false;
  }

  void _cancelHeld(_Region region) {
    for (final pointer in _held[region]!) {
      GestureBinding.instance.cancelPointer(pointer);
    }
    _held[region]!.clear();
    _stopScrolling(region);
  }

  /// Scrollables of each region that have scrolled (the list, the chat, a wide code block or table in it, in either
  /// direction), as found by their scroll notifications.
  final _scrollables = {for (final region in _Region.values) region: <ScrollableState>{}};

  /// [region]'s text or list stays where it is when the region gives up input. A cancelled drag ends with the
  /// speed of its last moves, and the fling would carry it on behind the overlay or in the folded list: right
  /// after the cancel is handled (a microtask, before any frame) every scroll the user set going there is
  /// settled at its offset (sprung back in range, if it was pulled past an end). A scroll the app runs itself
  /// (following a streamed answer) is not the user's and goes on.
  void _stopScrolling(_Region region) {
    final scrollables = _scrollables[region]!;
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

  void _letGo(_Region region) {
    _cancelHeld(region);
    final focused = FocusManager.instance.primaryFocus;
    final node = _focusOf(region);
    if (focused == null || focused == node || !node.hasFocus) return;
    if (region == _Region.main && focused.context?.findAncestorWidgetOfExactType<EditableText>() != null) return;
    // The toolbar's toggle is the button the overlay floats a copy of, at the same place: it keeps the focus, so
    // the next Space turns the motion back at once; the copy takes the focus after the frame ([_toggle]).
    if (region == _Region.main && focused.context?.findAncestorWidgetOfExactType<SidebarToggle>() != null) return;
    focused.unfocus();
    _focusToggle();
  }

  /// [child] as [region]: hit only while the region takes input (read when the pointer lands), and its presses
  /// are known so [_letGo] can cancel them.
  Widget _region(_Region region, Widget child) => _InputGate(
        gates: _gates,
        open: (global) => _actionable(region) || (region == _Region.main && !_leavingPage && _onToolbarToggle(global)),
        reachable: () => _actionable(region),
        child: _RegionScope(
          actionable: () => _actionable(region),
          child: Listener(
            onPointerDown: (event) => _held[region]!.add(event.pointer),
            onPointerUp: (event) => _held[region]!.remove(event.pointer),
            // A two-finger trackpad scroll is a pointer of its own, held from its start to its end.
            onPointerPanZoomStart: (event) => _held[region]!.add(event.pointer),
            onPointerPanZoomEnd: (event) => _held[region]!.remove(event.pointer),
            onPointerCancel: (event) => _held[region]!.remove(event.pointer),
            child: NotificationListener<ScrollStartNotification>(
              onNotification: (notification) {
                final scrollable = Scrollable.maybeOf(notification.context ?? context);
                if (scrollable != null) _scrollables[region]!.add(scrollable);
                return false;
              },
              child: child,
            ),
          ),
        ),
      );

  /// After the next frame, puts the focus on the toggle that is showing then (the floating one while the
  /// overlay is out, else the toolbar's). Only called when a toggle had the focus: a tap or a shortcut
  /// from the chat input leaves the focus where it was.
  ///
  /// Never behind a dialog or sheet opened meanwhile, and never over a focus the user has moved since.
  void _focusToggle() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted || !(ModalRoute.of(context)?.isCurrent ?? true)) return;
      // Only a focus nobody has moved since: still on a toggle, or let go (resting on a scope). One the user has
      // Tabbed elsewhere in the meantime stays where they put it.
      final now = FocusManager.instance.primaryFocus;
      if (now is! FocusScopeNode? && !_toggleHasFocus) return;
      final floating = _overlayShown && layoutClassOf(context) == LayoutClass.medium;
      for (final t in _toggles) {
        if (t.mounted && t._visible && t.widget.floating == floating && t._focus.canRequestFocus) {
          t._focus.requestFocus();
          return;
        }
      }
    });
  }

  /// The portrait overlay is out, coming or going: its toggle floats above it, where the toolbar's was.
  bool get _overlayShown => overlayOpen || _slide.value > 0;

  void _drive(AnimationController controller, bool shown) {
    final duration = motionOf(context, sidebarMotion);
    final target = shown ? 1.0 : 0.0;
    if (duration == Duration.zero) {
      controller.value = target;
    } else if (shown) {
      controller.animateTo(target, duration: duration, curve: Curves.easeOutCubic);
    } else {
      // Backwards, so reaching 0 reports `dismissed` (animateTo would report `completed` there).
      controller.animateBack(target, duration: duration, curve: Curves.easeOutCubic);
    }
  }

  void _toggle(LayoutClass layout) {
    // A rail page was just chosen: the list on show belongs to the page being left, and nothing folds or opens it
    // any more (its button, the catch at the first tap's point, ⌘\ / Ctrl+\, a reader's tap).
    if (_leavingPage) return;
    final at = _pressedAt;
    _pressedAt = null;
    if (_listFor(layout) == null) return;
    if (layout == LayoutClass.expanded) {
      _handOver(() => setState(() {
            expanded = !expanded;
            if (at != null && motionOf(context, sidebarMotion) != Duration.zero) _catchAt = at;
          }));
      _drive(_dock, expanded);
    } else if (layout == LayoutClass.medium) {
      final keyboard = _toggleHasFocus;
      _handOver(() => setState(() => overlayOpen = !overlayOpen));
      _drive(_slide, overlayOpen);
      if (keyboard) _focusToggle();
    }
  }

  void _closeOverlay() {
    if (!overlayOpen) return;
    _handOver(() => setState(() => overlayOpen = false));
    _drive(_slide, false);
  }

  @override
  void didUpdateWidget(WorkspaceLayout oldWidget) {
    super.didUpdateWidget(oldWidget);
    _handOver(() {
      if (widget.contextList == null && overlayOpen) {
        overlayOpen = false;
        _slide.value = 0;
      }
      if (widget.section != oldWidget.section) {
        _catchAt = null;
        // Another rail page: no list still narrowing or sliding beside it.
        _dock
          ..stop()
          ..value = expanded ? 1 : 0;
        // The portrait overlay was for the page left behind: it goes at once with it.
        overlayOpen = false;
        _slide
          ..stop()
          ..value = 0;
        // Another page in every region: a press still held on the old page (its send button, a list row, a
        // drag) ends here, so its release or further moves act on nothing.
        for (final region in _Region.values) {
          _cancelHeld(region);
        }
      }
    });
  }

  /// The keys that fold the list or close the overlay, for this layout as it is now. A held key acts once:
  /// the repeats sent while it is still down are not taken (a second press after the release turns it back).
  Map<ShortcutActivator, VoidCallback> _foldKeys(LayoutClass layout) => {
        if (layout != LayoutClass.compact && _listFor(layout) != null) ...{
          const SingleActivator(LogicalKeyboardKey.backslash, meta: true, includeRepeats: false): () => _toggle(layout),
          const SingleActivator(LogicalKeyboardKey.backslash, control: true, includeRepeats: false): () => _toggle(layout),
        },
        if (overlayOpen) const SingleActivator(LogicalKeyboardKey.escape, includeRepeats: false): _closeOverlay,
      };

  ModalRoute<Object?>? _route;

  /// The layout's keys, read when the key comes (before the focused control sees it), by the state at that moment:
  /// ⌘\ then Escape with no frame between closes what the first opened.
  /// - Focus inside the layout: the fold keys, ⌘K and ⌘N.
  /// - Nothing in it focused (right after a chat is opened by touch the focus sits on the route, above this
  ///   layout): the fold keys.
  /// - Focus left in the covered page while the overlay is out (the chat input): its key commands (⌘Enter
  ///   sends, …) are held back until the overlay closes; typing goes on.
  /// A sheet or dialog on top (another route) keeps its own keys.
  KeyEventResult _earlyKey(KeyEvent event) {
    if (event is KeyUpEvent || !mounted || !(_route?.isCurrent ?? true)) return KeyEventResult.ignored;
    final focused = FocusManager.instance.primaryFocus;
    final inside = _whole.hasFocus;
    var above = focused?.context == null;
    if (!inside && !above) context.visitAncestorElements((element) => !(above = element == focused!.context));
    if (!inside && !above) return KeyEventResult.ignored;
    final keys = {
      ..._foldKeys(_layoutNow ?? LayoutClass.compact),
      if (inside && widget.onSearch != null) ...{
        const SingleActivator(LogicalKeyboardKey.keyK, meta: true): widget.onSearch!,
        const SingleActivator(LogicalKeyboardKey.keyK, control: true): widget.onSearch!,
      },
      if (inside && widget.onCompose != null) ...{
        const SingleActivator(LogicalKeyboardKey.keyN, meta: true): widget.onCompose!,
        const SingleActivator(LogicalKeyboardKey.keyN, control: true): widget.onCompose!,
      },
    };
    for (final MapEntry(key: activator, value: action) in keys.entries) {
      if (activator.accepts(event, HardwareKeyboard.instance)) {
        action();
        return KeyEventResult.handled;
      }
    }
    final keyboard = HardwareKeyboard.instance;
    final covered = _mainPane.hasFocus && !_takesInput(_Region.main);
    final leaving = _leavingPage && _Region.values.any((region) => _focusOf(region).hasFocus);
    if (inside && leaving) return KeyEventResult.handled;
    if (inside && covered && (keyboard.isMetaPressed || keyboard.isControlPressed)) {
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  void initState() {
    super.initState();
    FocusManager.instance.addEarlyKeyEventHandler(_earlyKey);
  }

  @override
  void dispose() {
    FocusManager.instance.removeEarlyKeyEventHandler(_earlyKey);
    _whole.dispose();
    _mainPane.dispose();
    _dockList.dispose();
    _overlayList.dispose();
    _dock.dispose();
    _slide.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final layout = layoutClassOf(context);
    // A change of width (rotation, split view) hands input over like the toggle does.
    if (layout != _layoutNow) {
      _handOver(() => _layoutNow = layout);
      // Across a breakpoint the toggle pressed is another layout's (its list docks, floats or goes): the press ends.
      _cancelTogglePresses();
    }
    final hasList = _listFor(layout) != null;
    if (layout != LayoutClass.medium && (overlayOpen || _slide.value > 0)) {
      // Leaving the portrait width (rotation, split view): the overlay and its scrim go at once, no slide
      // (outside that width they are not built at all; the controller is reset for the way back).
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!mounted || layoutClassOf(context) == LayoutClass.medium) return;
        _slide.value = 0;
        if (overlayOpen) setState(() => overlayOpen = false);
      });
      // The floating toggle goes with the overlay: a keyboard focus on it moves to the toolbar's.
      if (_toggleHasFocus) _focusToggle();
    }
    final scope = _SidebarScope(
      layout: layout,
      expanded: expanded,
      overlayOpen: overlayOpen,
      overlayShown: layout == LayoutClass.medium && hasList && _overlayShown,
      hasContextList: hasList,
      toggle: () => _toggle(layout),
      closeOverlay: _closeOverlay,
      state: this,
      child: _buildBody(context, layout, hasList),
    );
    _route = ModalRoute.of(context);
    // Its keys are read before the focused control sees them ([_earlyKey]); this node only tells whether the
    // focus is inside.
    return Listener(
      onPointerMove: _togglePressMove,
      onPointerUp: _togglePressUp,
      onPointerCancel: (event) => _togglePresses.remove(event.pointer),
      child: NotificationListener<ScrollUpdateNotification>(
        onNotification: _noteScroll,
        child: Focus(focusNode: _whole, canRequestFocus: false, skipTraversal: true, child: scope),
      ),
    );
  }

  /// Ends every press still held on a toggle: its button's own tap is cancelled and the release finishes nothing.
  void _cancelTogglePresses() {
    for (final pointer in _togglePresses.keys) {
      GestureBinding.instance.cancelPointer(pointer);
    }
    _togglePresses.clear();
  }

  /// Primary presses that landed on a toggle: the toggle, its showing (see [_SidebarToggleState._shown]), where
  /// it was, where the press landed, and the page and layout it was made on.
  final _togglePresses = <int, ({_SidebarToggleState toggle, int shown, Rect at, Offset down, Object? section, LayoutClass? layout})>{};

  /// A press that moves away further than a tap may is a drag, as for the button itself: coming back does not
  /// make it a tap again.
  void _togglePressMove(PointerMoveEvent event) {
    final press = _togglePresses[event.pointer];
    if (press == null) return;
    if ((event.position - press.down).distance > computeHitSlop(event.kind, MediaQuery.maybeGestureSettingsOf(context))) {
      _togglePresses.remove(event.pointer);
    }
  }

  /// A tap on the toggle can span the frame that swaps its two copies (pressed on the toolbar's as the overlay
  /// opens, released over the floating one, or the other way round as it closes): the button pressed is gone by
  /// the release and its tap with it. The release still counts, as on the button: where the button was, it
  /// turns the list as that tap would have. A button still showing since the press completes its own tap.
  /// Only a tap that would have counted on the button does: the primary button, not moved off, not cancelled,
  /// on the same page and in the same layout (another page, or a rotation to the docked list, ends it).
  void _togglePressUp(PointerUpEvent event) {
    final press = _togglePresses.remove(event.pointer);
    if (press == null || !mounted) return;
    final toggle = press.toggle;
    if (toggle.mounted && toggle._visible && toggle._shown == press.shown) return;
    final layout = _layoutNow;
    if (layout == null || layout != press.layout || widget.section != press.section || !press.at.contains(event.position)) return;
    _toggle(layout);
  }

  Widget _buildBody(BuildContext context, LayoutClass layout, bool hasList) {
    final catchAt = layout == LayoutClass.expanded ? _catchAt : null;
    // Keep widget.child at one stable tree depth across compact <-> medium <-> expanded
    // so open conversations never lose drafts, scroll position or focus on resize.
    return Stack(fit: StackFit.expand, children: [
      _buildPanes(context, layout, hasList),
      if (catchAt != null)
        Positioned.fromRect(
          key: const ValueKey('toggle-catcher'),
          rect: catchAt,
          // Not a second button: no focus, no semantics; the toolbar's toggle stays the one way in by keyboard.
          child: ExcludeSemantics(
            child: TextFieldTapRegion(
              child: GestureDetector(behavior: HitTestBehavior.opaque, onTap: () => _toggle(LayoutClass.expanded)),
            ),
          ),
        ),
    ]);
  }

  Widget _buildPanes(BuildContext context, LayoutClass layout, bool hasList) {
    final showRail = layout != LayoutClass.compact;
    final showDocked = layout == LayoutClass.expanded && hasList;
    final dockShown = showDocked && expanded;
    final hasOverlay = layout == LayoutClass.medium && hasList;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Offstage(
          offstage: !showRail,
          child: ExcludeFocus(
            excluding: !showRail,
            child: SizedBox(width: _railWidth, child: showRail ? widget.rail : null),
          ),
        ),
        // The docked list narrows into the rail's edge while the main pane widens with it; the list keeps
        // its own width (and scroll position) throughout and only takes taps and focus while it is wanted.
        AnimatedBuilder(
          animation: _dock,
          builder: (context, list) {
            final shown = showDocked ? _dock.value : 0.0;
            return Offstage(
              offstage: shown == 0,
              child: IgnorePointer(
                ignoring: !dockShown,
                child: ClipRect(
                  key: const ValueKey('context-dock'),
                  child: SizedBox(
                    width: 264 * shown,
                    child: OverflowBox(
                      alignment: Alignment.centerRight,
                      minWidth: 264,
                      maxWidth: 264,
                      child: list,
                    ),
                  ),
                ),
              ),
            );
          },
          child: SizedBox(
            width: 264,
            child: Focus(
              focusNode: _dockList,
              canRequestFocus: false,
              skipTraversal: true,
              // Focus and Tab order follow [_takesInput] (applied at the change itself by [_applyFocusRules]).
              descendantsAreFocusable: _takesInput(_Region.dock),
              descendantsAreTraversable: _takesInput(_Region.dock),
              child: _region(_Region.dock, showDocked ? _list ?? const SizedBox.shrink() : const SizedBox.shrink()),
            ),
          ),
        ),
        Expanded(
          child: Stack(
            fit: StackFit.expand,
            children: [
              // While the overlay is out the page under the scrim stays as it is (a focused input keeps its focus
              // and its connection) but its controls leave the Tab order: Tab and Shift+Tab stay on what can be seen.
              // Nor can assistive technology reach them: the covered page leaves the semantics tree until it closes.
              ExcludeSemantics(
                excluding: hasOverlay && overlayOpen,
                child: NativeGlassScope(
                  suppressed: hasOverlay && _overlayShown,
                  child: Focus(
                    focusNode: _mainPane,
                    canRequestFocus: false,
                    skipTraversal: true,
                    descendantsAreTraversable: _takesInput(_Region.main),
                    child: _region(_Region.main, widget.child),
                  ),
                ),
              ),
              if (hasOverlay)
                AnimatedBuilder(
                  animation: _slide,
                  builder: (context, list) {
                    final shown = _slide.value;
                    // Closed, the list stays built (offstage) so it opens again where it was scrolled to; it takes
                    // no taps, focus or keys then and its tickers stop.
                    // Opening: the scrim takes taps from the command on, its first frame included (the colour still
                    // comes up from nothing), so nothing behind it is reached.
                    final closed = shown == 0 && !overlayOpen;
                    // Closing: taps and focus already belong to the page underneath.
                    final closing = !overlayOpen;
                    return Offstage(
                      offstage: closed,
                      child: TickerMode(
                        enabled: !closed,
                        child: IgnorePointer(
                      ignoring: closing || closed,
                      // The scrim and the list together: a press held on either ends when the overlay gives up input.
                      child: _region(
                        _Region.overlay,
                        Stack(
                          fit: StackFit.expand,
                          children: [
                            // Part of the chat input's tap region: a mouse click on the scrim closes the list
                            // and leaves the draft focused, as a touch does.
                            TextFieldTapRegion(
                              child: GestureDetector(
                                behavior: HitTestBehavior.opaque,
                                onTap: _closeOverlay,
                                child: ColoredBox(color: Colors.black.withValues(alpha: 0.22 * shown)),
                              ),
                            ),
                            // Clipped to the main pane: the list comes out from under the rail's edge, never over it.
                            ClipRect(
                              child: Align(
                                alignment: Alignment.centerLeft,
                                child: FractionalTranslation(
                                  key: const ValueKey('context-overlay'),
                                  translation: Offset(shown - 1, 0),
                                  child: NativeGlassScope(
                                    suppressed: closed,
                                    child: list!,
                                  ),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ),
                        ),
                      ),
                    );
                  },
                  child: SizedBox(
                    width: 286,
                    child: _IpadGlassSidebar(
                      // The top row stays free for the toggle floating above it, on the toolbar's line.
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Container(
                            height: MediaQuery.paddingOf(context).top + kToolbarHeight,
                            decoration: iosGlass(context)
                                ? null
                                : BoxDecoration(
                                    border: Border(bottom: BorderSide(color: context.palette.line, width: .5)),
                                  ),
                          ),
                          Expanded(
                            child: MediaQuery.removePadding(
                              context: context,
                              removeTop: true,
                              // One kept scroll position per page: another rail page's list starts at its own top.
                              child: Focus(
                                focusNode: _overlayList,
                                canRequestFocus: false,
                                skipTraversal: true,
                                // Focus and Tab order follow [_takesInput] (applied at the change itself by
                                // [_applyFocusRules]): rows can be reached from the open command on.
                                descendantsAreFocusable: _takesInput(_Region.overlay),
                                descendantsAreTraversable: _takesInput(_Region.overlay),
                                child: KeyedSubtree(
                                  key: ValueKey(widget.section),
                                  child: widget.contextList ?? const SizedBox.shrink(),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              // The same button at the same place as the toolbar's (leading slot, kToolbarHeight square), above the
              // scrim and the list: it closes what it opened, and turns a slide around mid-way.
              if (hasOverlay && _overlayShown)
                Positioned(
                  left: max(MediaQuery.paddingOf(context).left, WindowControls.of(context).width - _railWidth),
                  top: MediaQuery.paddingOf(context).top,
                  width: kToolbarHeight,
                  height: kToolbarHeight,
                  // The whole square, as the toolbar's leading slot gives its button (no Center shrinking it to 48).
                  child: const SidebarToggle(floating: true),
                ),
            ],
          ),
        ),
      ],
    );
  }
}

/// iPadOS 26 floating translucent glass sidebar for the portrait 286pt slide-over list.
class _IpadGlassSidebar extends StatelessWidget {
  const _IpadGlassSidebar({required this.child});
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    if (!ios) {
      return Material(
        elevation: 14,
        shadowColor: Colors.black38,
        color: listPaneColor(context),
        child: child,
      );
    }
    final dark = Theme.of(context).brightness == Brightness.dark;
    const corners = BorderRadius.horizontal(right: Radius.circular(24));
    return ValueListenableBuilder<bool>(
      valueListenable: reduceTransparency,
      child: child,
      builder: (ctx, reduce, content) {
        final translucent = !reduce && !MediaQuery.highContrastOf(ctx);
        final surface = translucent
            ? (dark ? const Color(0xFF1E2027) : Colors.white).withValues(alpha: dark ? .76 : .74)
            : listPaneColor(ctx);
        return DecoratedBox(
          decoration: BoxDecoration(
            borderRadius: corners,
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: dark ? .36 : .12),
                blurRadius: 28,
                offset: const Offset(6, 0),
              ),
            ],
          ),
          child: ClipRRect(
            borderRadius: corners,
            child: BackdropFilter(
              enabled: translucent,
              filter: ImageFilter.blur(sigmaX: 20, sigmaY: 20),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: surface,
                  borderRadius: corners,
                  border: Border(
                    right: BorderSide(
                      width: 0.75,
                      color: translucent
                          ? Colors.white.withValues(alpha: dark ? .16 : .82)
                          : ctx.palette.line,
                    ),
                  ),
                ),
                child: Material(type: MaterialType.transparency, child: content),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// The parts of [WorkspaceLayout] that take input in turn.
enum _Region { main, dock, overlay }

/// Tells the controls of a region whether it takes input now ([WorkspaceLayout.actsNow]).
class _RegionScope extends InheritedWidget {
  const _RegionScope({required this.actionable, required super.child});

  final bool Function() actionable;

  @override
  bool updateShouldNotify(_RegionScope oldWidget) => false;
}

/// Hit-tested only while [open] says so, asked (with the global position) when the pointer lands: between a
/// change and the frame that shows it, a pointer already follows the change.
class _InputGate extends SingleChildRenderObjectWidget {
  const _InputGate({required this.gates, required this.open, required this.reachable, super.child});

  /// Where the layout keeps its gates, to update the semantics tree at a handover ([_WorkspaceLayoutState._syncSemantics]).
  final Set<_RenderInputGate> gates;
  final bool Function(Offset global) open;

  /// Whether a screen reader finds the controls under it.
  final bool Function() reachable;

  @override
  RenderObject createRenderObject(BuildContext context) => _RenderInputGate(gates, open, reachable);

  @override
  void updateRenderObject(BuildContext context, _RenderInputGate renderObject) => renderObject
    ..open = open
    ..reachable = reachable;
}

class _RenderInputGate extends RenderProxyBox {
  _RenderInputGate(this.gates, this.open, this.reachable);

  final Set<_RenderInputGate> gates;
  bool Function(Offset global) open;
  bool Function() reachable;

  @override
  void attach(PipelineOwner owner) {
    super.attach(owner);
    gates.add(this);
  }

  @override
  void detach() {
    gates.remove(this);
    super.detach();
  }

  @override
  bool hitTest(BoxHitTestResult result, {required Offset position}) =>
      open(localToGlobal(position)) && super.hitTest(result, position: position);

  @override
  void visitChildrenForSemantics(RenderObjectVisitor visitor) {
    if (reachable()) super.visitChildrenForSemantics(visitor);
  }
}

/// The main pane's answer to choosing another page on the rail: the new page settles in with a short
/// fade, in place (nothing slides). Only a change of [section] plays it, never a rebuild of the same
/// page (a refresh, a streamed reply), and only beside the rail: phones keep their own navigation.
class SectionFade extends StatefulWidget {
  const SectionFade({super.key, required this.section, required this.child});

  final Object section;
  final Widget child;

  @override
  State<SectionFade> createState() => _SectionFadeState();
}

class _SectionFadeState extends State<SectionFade> with SingleTickerProviderStateMixin {
  late final _controller = AnimationController(vsync: this, value: 1);
  late final _opacity = Tween<double>(begin: 0.5, end: 1).animate(CurvedAnimation(parent: _controller, curve: Curves.easeOut));

  @override
  void didUpdateWidget(SectionFade oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.section == oldWidget.section) return;
    // iPhone and iPad portrait switch pages at once; the fade is for the rail.
    final duration = hasRail(context) ? motionOf(context, const Duration(milliseconds: 160)) : Duration.zero;
    if (duration == Duration.zero) {
      _controller.value = 1;
    } else {
      _controller.duration = duration;
      _controller.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => ColoredBox(
        color: chatCanvasColor(context),
        child: FadeTransition(opacity: _opacity, child: widget.child),
      );
}

class _SidebarScope extends InheritedWidget {
  const _SidebarScope({
    required this.layout,
    required this.expanded,
    required this.overlayOpen,
    required this.overlayShown,
    required this.hasContextList,
    required this.toggle,
    required this.closeOverlay,
    required this.state,
    required super.child,
  });

  final _WorkspaceLayoutState state;

  final LayoutClass layout;
  final bool expanded;
  final bool overlayOpen;
  final bool overlayShown;
  final bool hasContextList;
  final VoidCallback toggle;
  final VoidCallback closeOverlay;

  bool get listVisible => layout == LayoutClass.expanded ? expanded : overlayOpen;

  @override
  bool updateShouldNotify(_SidebarScope oldWidget) =>
      layout != oldWidget.layout ||
      expanded != oldWidget.expanded ||
      overlayOpen != oldWidget.overlayOpen ||
      overlayShown != oldWidget.overlayShown ||
      hasContextList != oldWidget.hasContextList;
}

/// Toggles the contextual list pane (docked on >=900pt, slide-over on 600..899pt).
class SidebarToggle extends StatefulWidget {
  const SidebarToggle({super.key, this.floating = false});

  /// The copy [WorkspaceLayout] floats above the portrait overlay; the toolbar's own steps aside meanwhile.
  final bool floating;

  /// Returns a [SidebarToggle] only when the current section has a context list.
  static Widget? maybe(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<_SidebarScope>();
    if (scope == null || scope.layout == LayoutClass.compact || !scope.hasContextList) return null;
    return const SidebarToggle();
  }

  @override
  State<SidebarToggle> createState() => _SidebarToggleState();
}

class _SidebarToggleState extends State<SidebarToggle> {
  final _focus = FocusNode(debugLabel: 'SidebarToggle');
  _WorkspaceLayoutState? _layout;
  bool _visible = false;

  /// Counts the times the button went away (the overlay floated its copy above, or the list went): a press
  /// made before that is no longer this button's to finish ([_WorkspaceLayoutState._togglePressUp]).
  int _shown = 0;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final layout = context.getInheritedWidgetOfExactType<_SidebarScope>()?.state;
    if (layout == _layout) return;
    _layout?._toggles.remove(this);
    _layout = layout?.._toggles.add(this);
  }

  @override
  void dispose() {
    _layout?._toggles.remove(this);
    _focus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<_SidebarScope>();
    final visible = scope != null && scope.hasContextList && (widget.floating || !scope.overlayShown);
    if (_visible && !visible) _shown++;
    _visible = visible;
    if (!visible) return const SizedBox.shrink();
    final open = scope.listVisible;
    // Says what a tap does next; the icon takes the accent while the portrait overlay is out. The
    // button stays where it is and can be pressed again mid-way to turn the list back.
    final highlighted = scope.layout == LayoutClass.medium && scope.overlayOpen;
    final ios = iosGlass(context);
    final iconWidget = TweenAnimationBuilder<Color?>(
      tween: ColorTween(end: highlighted ? context.palette.accent : context.palette.text),
      duration: motionOf(context, const Duration(milliseconds: 150)),
      builder: (context, color, _) => Icon(CupertinoIcons.sidebar_left, size: 20, color: color),
    );
    final button = IconButton(
      focusNode: _focus,
      tooltip: open ? '收起侧栏' : '打开侧栏',
      padding: EdgeInsets.zero,
      icon: ios
          ? Glass(
              radius: 19,
              capsule: true,
              covered: widget.floating ? false : null,
              child: SizedBox.square(dimension: 38, child: Center(child: iconWidget)),
            )
          : iconWidget,
      onPressed: () {
        _layout?._notePress(context);
        scope.toggle();
      },
    );
    // A click on it counts as inside the chat input (as on the desktop): a mouse does not take the input's
    // focus away, so the draft can be typed on at once. Keyboard focus on the button itself is unchanged.
    return TextFieldTapRegion(
      child: Listener(
        onPointerDown: _pressed,
        child: Semantics(
          toggled: open,
          child: ios ? GlassPress(child: button) : button,
        ),
      ),
    );
  }

  void _pressed(PointerDownEvent event) {
    final box = context.findRenderObject(), layout = _layout;
    if (event.buttons != kPrimaryButton || layout == null || box is! RenderBox || !box.attached || !box.hasSize) return;
    layout._togglePresses[event.pointer] = (
      toggle: this, shown: _shown, at: box.localToGlobal(Offset.zero) & box.size, down: event.position,
      section: layout.widget.section, layout: layout._layoutNow,
    );
  }
}

class WorkspaceScaffold extends StatefulWidget {
  const WorkspaceScaffold({
    super.key,
    this.drawer,
    required this.appBar,
    required this.body,
    this.extendBodyBehindAppBar = false,
    this.scrollUnderTabs = false,
    this.hideTabs = false,
    this.backgroundColor,
    this.maxWidth = 760,
  });

  final Widget? drawer;
  final AppBar Function(bool rail) appBar;
  final Widget body;
  final bool extendBodyBehindAppBar;
  // Lists opt in and add the scaffold's bottom padding after their last row.
  final bool scrollUnderTabs;
  /// Detail sub-pages hide the primary bottom navigation bar with the same smooth motion.
  final bool hideTabs;
  final Color? backgroundColor;
  final double maxWidth;

  @override
  State<WorkspaceScaffold> createState() => _WorkspaceScaffoldState();
}

/// AppBar leading button for [WorkspaceScaffold] when a workspace rail is shown:
/// renders [SidebarToggle] when the current section has a context list, otherwise
/// hides cleanly without occupying width.
class RailLeading extends StatelessWidget {
  const RailLeading({super.key});

  @override
  Widget build(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<_SidebarScope>();
    if (scope == null || scope.layout == LayoutClass.compact || !scope.hasContextList) {
      return const SizedBox.shrink();
    }
    return const SidebarToggle();
  }
}

class _WorkspaceScaffoldState extends State<WorkspaceScaffold> with SingleTickerProviderStateMixin {
  // Focus precedes the first IME frame, and a hardware keyboard has no inset.
  // Only editors on this page count, not text selection or an overlaid route.
  FocusNode? _editor;
  bool _keyboard = false;
  bool _tabsFromKeyboard = false;
  late final _tabsCtrl = AnimationController(
    vsync: this,
    value: 1.0,
    duration: const Duration(milliseconds: 200),
    reverseDuration: const Duration(milliseconds: 180),
  );
  bool _tabsTarget = true;

  @override
  void initState() {
    super.initState();
    FocusManager.instance.addListener(_focusChanged);
  }

  @override
  void dispose() {
    FocusManager.instance.removeListener(_focusChanged);
    _tabsCtrl.dispose();
    super.dispose();
  }

  void _syncTabs(bool reveal, {required bool still}) {
    if (still) {
      _tabsTarget = reveal;
      final target = reveal ? 1.0 : 0.0;
      if (_tabsCtrl.value != target) _tabsCtrl.value = target;
      return;
    }
    if (reveal == _tabsTarget) return;
    _tabsTarget = reveal;
    if (reveal) {
      unawaited(_tabsCtrl.forward());
    } else {
      unawaited(_tabsCtrl.reverse());
    }
  }

  void _focusChanged() {
    final focus = FocusManager.instance.primaryFocus;
    final editor = focus?.context?.findAncestorStateOfType<EditableTextState>();
    final next = editor != null && !editor.widget.readOnly &&
        editor.context.findAncestorStateOfType<_WorkspaceScaffoldState>() == this ? focus : null;
    if (next != _editor) setState(() => _editor = next);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
    // Android back can hide the keyboard while leaving the field focused.
    if (_keyboard && !keyboard && !hasRail(context)) {
      final node = _editor;
      if (node != null) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && !_keyboard && _editor == node && node.hasFocus) node.unfocus();
        });
      }
    }
    _keyboard = keyboard;
  }

  @override
  Widget build(BuildContext context) {
    final rail =
        hasRail(context) && context.getInheritedWidgetOfExactType<_SidebarScope>() != null;
    final header = WindowAppBar(context, widget.appBar(rail));
    final navigation = hasRail(context) ? null : PhoneNavigation.of(context);
    final inset = MediaQuery.viewInsetsOf(context).bottom;
    final still = MediaQuery.disableAnimationsOf(context);
    if (inset > 0) _tabsFromKeyboard = true;
    // Zero-bounce handoff with the soft keyboard:
    // - On focus: fade tabs out immediately while holding full layout height for
    //   the first ~100ms so the composer never dips down before the keyboard rises.
    // - On unfocus while soft keyboard descends: immediately reserve full tab
    //   height under the keyboard (max(inset, tabHeight) == inset) so the composer
    //   stops cleanly on top of the tabs with zero overshoot or bounce-back, then
    //   fade the tabs in place once the keyboard clears the lower 120pt.
    final wantTabs = navigation != null && !widget.hideTabs && _editor == null;
    final revealTabs = wantTabs && inset < 120;
    _syncTabs(revealTabs, still: still);
    if (revealTabs && inset == 0 && _tabsCtrl.value == 1.0) {
      _tabsFromKeyboard = false;
    }
    // A hidden tab bar must leave the scaffold, otherwise it still eats the home-indicator inset
    // and pages such as task detail sit under the Home line.
    final bottom = navigation == null || widget.hideTabs
        ? null
        : AnimatedBuilder(
            animation: _tabsCtrl,
            builder: (_, _) {
              final raw = _tabsCtrl.value;
              if (!wantTabs && raw == 0) return const SizedBox.shrink();
              final double fade;
              final double heightFactor;
              if (still) {
                fade = revealTabs ? 1.0 : 0.0;
                heightFactor = wantTabs ? 1.0 : 0.0;
              } else if (wantTabs) {
                final t = Curves.easeOutCubic.transform(raw);
                fade = t;
                // Reserve full height during soft-keyboard dismiss so the composer
                // never overshoots below the tabs and bounces back up.
                heightFactor = _tabsFromKeyboard ? 1.0 : t;
              } else {
                // Hiding: fade out first (1.0 -> 0.45) while keeping full height so
                // a rising soft keyboard lifts the composer monotonically; only
                // collapse height in the tail (0.45 -> 0.0) for hardware keyboards.
                fade = Curves.easeOut.transform(((raw - 0.45) / 0.55).clamp(0.0, 1.0));
                heightFactor = Curves.easeOutCubic.transform((raw / 0.45).clamp(0.0, 1.0));
              }
              return IgnorePointer(
                ignoring: !revealTabs,
                child: ClipRect(
                  clipBehavior: heightFactor < 1.0 ? Clip.hardEdge : Clip.none,
                  child: Align(
                    alignment: Alignment.topCenter,
                    heightFactor: heightFactor,
                    child: Opacity(
                      opacity: fade,
                      child: Transform.scale(
                        scale: 0.95 + 0.05 * fade,
                        child: PhoneTabs(navigation: navigation),
                      ),
                    ),
                  ),
                ),
              );
            },
          );
    final scaffold = Scaffold(
      backgroundColor: widget.backgroundColor ?? (navigation != null ? phoneCanvas(context) : null),
      extendBodyBehindAppBar: widget.extendBodyBehindAppBar,
      extendBody: widget.scrollUnderTabs && navigation != null && iosGlass(context),
      appBar: header,
      bottomNavigationBar: bottom,
      body: Padding(
        padding: EdgeInsets.symmetric(horizontal: hasRail(context) ? 20 : (tabletPortraitGlass(context) ? 14 : 0)).copyWith(
          top: widget.extendBodyBehindAppBar ? header.drop : 0,
        ),
        child: Center(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxWidth: widget.maxWidth),
            child: SizedBox(width: double.infinity, height: double.infinity,
              child: Actions(actions: {
                if (navigation != null) EditableTextTapOutsideIntent: CallbackAction<EditableTextTapOutsideIntent>(
                  onInvoke: (intent) { intent.focusNode.unfocus(); return null; },
                ),
              }, child: widget.body)),

          ),
        ),
      ),
    );
    return PhoneDrawerHost(
      drawer: rail ? null : widget.drawer,
      child: iosGlass(context) ? BackdropGroup(child: scaffold) : scaffold,
    );
  }
}

/// 54pt pure-icon navigation rail shared across iPad mini portrait and landscape.
class WorkspaceRail extends StatefulWidget {
  const WorkspaceRail({
    super.key,
    required this.feed,
    required this.select,
    this.board,
    this.active = Destination.history,
    this.canReselectToggle = false,
  });

  final ConversationFeed feed;
  final ValueChanged<Destination> select;
  final LeadBoard? board;
  final Destination active;
  final bool canReselectToggle;

  @override
  State<WorkspaceRail> createState() => _WorkspaceRailState();
}

class _WorkspaceRailState extends State<WorkspaceRail> {
  /// The page on show lets go of its input before the choice is acted on, not with the next frame.
  /// On portrait tablets, re-tapping the already-selected page toggles its slide-over context list.
  void _choose(Destination to) {
    final same = widget.active == to || (to == Destination.history && widget.active == Destination.compose);
    if (widget.canReselectToggle && same && WorkspaceLayout.togglePortraitListFrom(context)) return;
    WorkspaceLayout.pageChosenFrom(context);
    widget.select(to);
  }

  LeadBoard? board;

  @override
  void initState() {
    super.initState();
    board = widget.board;
    if (board == null) _load();
  }

  Future<void> _load() async {
    try {
      final result = await widget.feed.client.leadChanges('', wait: Duration.zero);
      if (mounted && board == null) setState(() => board = result?.view.board);
    } on BackendError {
      // Navigation stays available offline and with older backends.
    }
  }

  @override
  void didUpdateWidget(WorkspaceRail oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.board != null) board = widget.board;
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final manage = widget.feed.client.canManage;
    final corner = WindowControls.of(context);
    final safeTop = MediaQuery.paddingOf(context).top;
    final pendingTasks = board?.tasks.where((t) => t.needsDecision || t.status == 'wait').length ?? 0;

    return Material(
      color: railColor(context),
      shape: Border(right: BorderSide(color: p.line, width: .5)),
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SafeArea(
          right: false,
          child: ListenableBuilder(
            listenable: widget.feed,
            builder: (context, _) {
              final waitingConvs = widget.feed.conversations.where((c) => c.waits).length;
              final offline = widget.feed.loaded && widget.feed.error != null;
              final profileName = widget.feed.client.profile.name.trim();
              final avatar = profileName.isEmpty ? 'C' : String.fromCharCode(profileName.runes.first);

              Widget railItem(IconData icon, String label, Destination to, {Key? key, int badge = 0}) {
                final selected =
                    widget.active == to || (to == Destination.history && widget.active == Destination.compose);
                // The choice moves on the spot: the bar and the fill fade over to the new item, the rail itself stays put.
                return TweenAnimationBuilder<double>(
                  tween: Tween(end: selected ? 1 : 0),
                  duration: motionOf(context, const Duration(milliseconds: 160)),
                  curve: Curves.easeOut,
                  builder: (context, on, _) => SizedBox(
                    width: _railWidth,
                    height: 44,
                    child: Stack(
                      alignment: Alignment.center,
                      children: [
                        if (on > 0)
                          Positioned(
                            left: 0,
                            top: 11,
                            bottom: 11,
                            child: Opacity(
                              opacity: on,
                              child: Container(
                                width: 3,
                                decoration: BoxDecoration(
                                  color: p.accent,
                                  borderRadius: const BorderRadius.horizontal(right: Radius.circular(2)),
                                ),
                              ),
                            ),
                          ),
                        Tooltip(
                          message: label,
                          child: Semantics(
                            button: true,
                            selected: selected,
                            label: label,
                            child: iosGlass(context)
                                ? GlassPress(
                                    scale: 0.92,
                                    child: Material(
                                      color: p.accent.withValues(alpha: .13 * on),
                                      borderRadius: BorderRadius.circular(12),
                                      child: InkWell(
                                        key: key,
                                        borderRadius: BorderRadius.circular(12),
                                        onTap: () => _choose(to),
                                        child: SizedBox(
                                          width: 40,
                                          height: 40,
                                          child: Stack(
                                            alignment: Alignment.center,
                                            children: [
                                              Icon(icon, size: 20, color: Color.lerp(p.text2, p.accent, on)),
                                              if (badge > 0)
                                                Positioned(
                                                  top: 3,
                                                  right: 3,
                                                  child: Container(
                                                    constraints: const BoxConstraints(minWidth: 15, minHeight: 15),
                                                    padding: const EdgeInsets.symmetric(horizontal: 3.5),
                                                    decoration: BoxDecoration(
                                                      color: p.amber,
                                                      borderRadius: BorderRadius.circular(99),
                                                    ),
                                                    alignment: Alignment.center,
                                                    child: Text(
                                                      badge > 9 ? '9+' : '$badge',
                                                      style: TextStyle(
                                                        color: dark ? const Color(0xFF141820) : Colors.white,
                                                        fontSize: 10.5,
                                                        fontWeight: FontWeight.w700,
                                                        height: 1.1,
                                                      ),
                                                    ),
                                                  ),
                                                ),
                                            ],
                                          ),
                                        ),
                                      ),
                                    ),
                                  )
                                : Material(
                                    color: p.accent.withValues(alpha: .12 * on),
                                    borderRadius: BorderRadius.circular(11),
                                    child: InkWell(
                                      key: key,
                                      borderRadius: BorderRadius.circular(11),
                                      onTap: () => _choose(to),
                                      child: SizedBox(
                                        width: 40,
                                        height: 40,
                                        child: Stack(
                                          alignment: Alignment.center,
                                          children: [
                                            Icon(icon, size: 20, color: Color.lerp(p.text2, p.accent, on)),
                                            if (badge > 0)
                                              Positioned(
                                                top: 3,
                                                right: 3,
                                                child: Container(
                                                  constraints: const BoxConstraints(minWidth: 15, minHeight: 15),
                                                  padding: const EdgeInsets.symmetric(horizontal: 3.5),
                                                  decoration: BoxDecoration(
                                                    color: p.amber,
                                                    borderRadius: BorderRadius.circular(99),
                                                  ),
                                                  alignment: Alignment.center,
                                                  child: Text(
                                                    badge > 9 ? '9+' : '$badge',
                                                    style: TextStyle(
                                                      color: dark ? const Color(0xFF141820) : Colors.white,
                                                      fontSize: 10.5,
                                                      fontWeight: FontWeight.w700,
                                                      height: 1.1,
                                                    ),
                                                  ),
                                                ),
                                              ),
                                          ],
                                        ),
                                      ),
                                    ),
                                  ),
                          ),
                        ),
                      ],
                    ),
                  ),
                );
              }

              Widget divider() => Padding(
                    padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 15),
                    child: Divider(height: .5, thickness: .5, color: p.line),
                  );

              return Column(
                children: [
                  // Let the window buttons take the brand's slot without losing navigation space.
                  if (corner.width > 0)
                    SizedBox(height: max(48, corner.height - safeTop))
                  else ...[
                    const SizedBox(height: 8),
                    Container(
                      width: 34,
                      height: 34,
                      decoration: BoxDecoration(color: p.ink, borderRadius: BorderRadius.circular(10)),
                      alignment: Alignment.center,
                      child: Text(
                        'CF',
                        style: TextStyle(color: p.inkText, fontSize: 12.5, fontWeight: FontWeight.w800, letterSpacing: -0.4),
                      ),
                    ),
                    const SizedBox(height: 6),
                  ],
                  railItem(CupertinoIcons.search, '搜索对话', Destination.search),
                  divider(),
                  Expanded(
                    child: SingleChildScrollView(
                      primary: false,
                      child: Column(
                        children: [
                          railItem(CupertinoIcons.sparkles, '领航', Destination.lead),
                          railItem(CupertinoIcons.bubble_left_bubble_right, '对话', Destination.history, badge: waitingConvs),
                          railItem(CupertinoIcons.checkmark_square, '任务', Destination.tasks, badge: pendingTasks),
                          railItem(CupertinoIcons.number, '频道', Destination.channels),
                          railItem(CupertinoIcons.clock, '定时', Destination.schedules, key: const ValueKey('schedules')),
                          if (manage) ...[
                            divider(),
                            railItem(CupertinoIcons.cube, '项目', Destination.projects),
                            railItem(CupertinoIcons.person_2, '账号', Destination.accounts),
                            railItem(CupertinoIcons.slider_horizontal_3, '设置', Destination.settings),
                          ],
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 6),
                  Tooltip(
                    message: dark ? '切换到浅色模式' : '切换到深色模式',
                    child: GlassPress(
                      scale: 0.92,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(11),
                        onTap: () => toggleAppTheme(context),
                        child: SizedBox(
                          width: 40,
                          height: 40,
                          child: Icon(
                            dark ? CupertinoIcons.sun_max : CupertinoIcons.moon,
                            size: 19,
                            color: p.text2,
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 6),
                  Tooltip(
                    message: '切换服务器 · ${widget.feed.client.profile.name}${offline ? '（离线）' : ''}',
                    child: Semantics(
                      button: true,
                      label: '切换服务器，${widget.feed.client.profile.name}，${offline ? '连接异常' : '在线'}',
                      child: InkWell(
                        borderRadius: BorderRadius.circular(11),
                        onTap: () => _choose(Destination.servers),
                        child: SizedBox(
                          width: 42,
                          height: 42,
                          child: Center(
                            child: Stack(
                              clipBehavior: Clip.none,
                              children: [
                                Container(
                                  width: 34,
                                  height: 34,
                                  decoration: BoxDecoration(
                                    color: p.surface,
                                    borderRadius: BorderRadius.circular(10),
                                    border: Border.all(color: p.line, width: .8),
                                  ),
                                  alignment: Alignment.center,
                                  child: Text(avatar, style: TextStyle(color: p.text, fontSize: 13, fontWeight: FontWeight.w700)),
                                ),
                                Positioned(
                                  right: -2,
                                  bottom: -2,
                                  child: Container(
                                    width: 10,
                                    height: 10,
                                    decoration: BoxDecoration(
                                      color: offline ? p.amber : p.green,
                                      shape: BoxShape.circle,
                                      border: Border.all(color: railColor(context), width: 1.8),
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 10),
                ],
              );
            },
          ),
        ),
      ),
    );
  }
}

/// The section a conversation is listed under: pinned first, then 轮到谁 as on the desktop, then by day.
String conversationDateSection(Conversation conversation, DateTime now) {
  if (conversation.pinned) return '置顶';
  if (conversation.waits) return '等你回';
  if (conversation.working) return '在跑';
  final local = wallTime(conversation.updatedAt), today = wallDay(wallTime(now));
  if (!local.isBefore(today)) return '今天';
  if (!local.isBefore(today.subtract(const Duration(days: 1)))) return '昨天';
  return '更早';
}

/// Groups conversations into timeline sections (`置顶 → 等你回 → 在跑 → 今天 → 昨天 → 更早`),
/// preserving server order inside each section.
Map<String, List<Conversation>> groupConversations(Iterable<Conversation> conversations, DateTime now) {
  final sections = <String, List<Conversation>>{'置顶': [], '等你回': [], '在跑': []};
  for (final item in conversations) {
    (sections[conversationDateSection(item, now)] ??= []).add(item);
  }
  sections.removeWhere((_, items) => items.isEmpty);
  return sections;
}

/// Header colour for a conversation timeline section.
Color conversationSectionColor(String section, Palette palette, {Color? running}) {
  if (section == '等你回') return palette.amber;
  if (section == '在跑') return running ?? palette.accent;
  return palette.text3;
}

/// Where a conversation runs: its project, and which account when the project holds several.
String conversationPlace(Project? project, Conversation conversation) {
  if (project == null) return conversation.projectId;
  final account = project.accounts.length > 1 ? project.account(conversation.account) : null;
  return account == null ? project.name : '${project.name} · ${account.shortType}';
}

/// A spinner at the end of a list that has more: `onShown` runs when it scrolls into view.
class LoadMoreSpinner extends StatefulWidget {
  const LoadMoreSpinner({super.key, required this.onShown});
  final VoidCallback onShown;
  @override
  State<LoadMoreSpinner> createState() => _LoadMoreSpinnerState();
}

class _LoadMoreSpinnerState extends State<LoadMoreSpinner> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) widget.onShown();
    });
  }

  @override
  Widget build(BuildContext context) => const Padding(
        padding: EdgeInsets.symmetric(vertical: 16),
        child: Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator.adaptive(strokeWidth: 2))),
      );
}

/// Shared compact timeline row used by both the phone drawer and the tablet context list.
class ConversationTimelineTile extends StatelessWidget {
  const ConversationTimelineTile({
    super.key,
    required this.item,
    required this.place,
    required this.selected,
    required this.onTap,
    this.onLongPress,
    this.onDismiss,
    this.surfaceSelection = false,
  });

  final Conversation item;
  final String place;
  final bool selected;
  final VoidCallback onTap;
  final VoidCallback? onLongPress;
  final VoidCallback? onDismiss;
  /// True on tablets (white card over the tinted list pane); false in the phone drawer (soft accent fill).
  final bool surfaceSelection;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final tones = PhoneTones.of(context);
    final android = !surfaceSelection && !tones.ios;
    final running = android ? tones.active : p.accent;
    final statusColor = item.waits ? p.amber : item.working ? running : null;
    final radius = BorderRadius.circular(android ? 24 : 11);
    final statusText = (item.waits || item.working) ? item.standing : '';
    final placeText = item.schedule.isEmpty ? place : '$place · ${item.schedule}';
    return Material(
      color: selected ? (surfaceSelection ? p.surface : tones.selection) : Colors.transparent,
      borderRadius: radius,
      child: InkWell(
        borderRadius: radius,
        onTap: onTap,
        onLongPress: onLongPress,
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  if (statusColor != null) ...[
                    Container(width: 6.5, height: 6.5, decoration: BoxDecoration(color: statusColor, shape: BoxShape.circle)),
                    const SizedBox(width: 7),
                  ],
                  Expanded(
                    child: Text(
                      item.name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: surfaceSelection ? 13.5 : 16,
                        fontWeight: selected ? FontWeight.w600 : FontWeight.w500,
                        color: !selected ? p.text : surfaceSelection ? p.accent : android ? tones.onSelection : p.text,
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Text(relativeTime(item.updatedAt), style: TextStyle(fontSize: 11, color: p.text3)),
                ],
              ),
              const SizedBox(height: 2.5),
              Row(
                children: [
                  if (item.dispatched) ...[
                    Container(
                      margin: const EdgeInsets.only(right: 5),
                      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 0.5),
                      decoration: BoxDecoration(color: p.fill, borderRadius: BorderRadius.circular(5)),
                      child: Text('领航', style: TextStyle(fontSize: 10, fontWeight: FontWeight.w600, color: p.text2)),
                    ),
                  ],
                  if (statusText.isNotEmpty && statusColor != null) ...[
                    Text(statusText, style: TextStyle(fontSize: surfaceSelection ? 11.5 : 12, color: statusColor, fontWeight: FontWeight.w600)),
                    Text(' · ', style: TextStyle(fontSize: surfaceSelection ? 11.5 : 12, color: p.text3)),
                  ],
                  if (item.schedule.isNotEmpty) ...[
                    Icon(Icons.alarm, size: 12, color: p.text3, semanticLabel: '定时开的'),
                    const SizedBox(width: 3),
                  ],
                  Expanded(
                    child: Text(
                      placeText,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: surfaceSelection ? 11.5 : 12, color: p.text3),
                    ),
                  ),
                  if (onDismiss != null) DismissButton(onPressed: onDismiss!),
                ],
              ),
              if (item.taskTitle.isNotEmpty)
                Padding(
                  padding: const EdgeInsets.only(top: 1.5),
                  child: Text(
                    '${item.dispatched ? '领航派发' : '关联任务'} · ${item.taskTitle}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 11, color: p.accent),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Compact phone drawer (<600pt): streamlined workspace navigation + live conversation timeline directly below.
class WorkspaceDrawer extends StatefulWidget {
  const WorkspaceDrawer({
    super.key,
    required this.feed,
    required this.select,
    required this.openChannel,
    this.board,
    this.channel = '',
    this.active = Destination.history,
    this.activeConversationId,
    this.onOpenConversation,
    this.onLongPressConversation,
    this.onCompose,
    this.projectScope = '',
    this.onProjectScopeChanged,
    this.onDismiss,
    this.onArchive,
  });
  final ConversationFeed feed;
  final ValueChanged<Destination> select;
  final ValueChanged<String> openChannel;
  final Destination active;
  final String channel;
  final LeadBoard? board;
  final String? activeConversationId;
  final ValueChanged<Conversation>? onOpenConversation;
  final ValueChanged<Conversation>? onLongPressConversation;
  final VoidCallback? onCompose;
  final String projectScope;
  final ValueChanged<String>? onProjectScopeChanged;
  final ValueChanged<Conversation>? onDismiss;
  final VoidCallback? onArchive;

  @override
  State<WorkspaceDrawer> createState() => _WorkspaceDrawerState();
}

class _WorkspaceDrawerState extends State<WorkspaceDrawer> {
  LeadBoard? board;
  late String _projectScope = widget.projectScope;

  @override
  void initState() {
    super.initState();
    board = widget.board;
    if (board == null) _load();
  }

  Future<void> _load() async {
    try {
      final result = await widget.feed.client.leadChanges('', wait: Duration.zero);
      if (mounted && board == null) setState(() => board = result?.view.board);
    } on BackendError {
      // Navigation stays available offline and with older backends.
    }
  }

  @override
  void didUpdateWidget(WorkspaceDrawer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.board != null) board = widget.board;
    if (widget.projectScope != oldWidget.projectScope) _projectScope = widget.projectScope;
  }

  Future<void> _pickProject(BuildContext context) async {
    final eligible = widget.feed.projects.where((item) => item.canChat).toList()
      ..sort((a, b) => a.name.compareTo(b.name));
    final picked = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (sheet) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            ListTile(
              leading: Icon(_projectScope.isEmpty ? Icons.check : Icons.layers_outlined),
              title: const Text('全部项目'),
              onTap: () => Navigator.pop(sheet, ''),
            ),
            for (final item in eligible)
              ListTile(
                leading: Icon(_projectScope == item.id ? Icons.check : Icons.folder_outlined),
                title: Text(item.name),
                onTap: () => Navigator.pop(sheet, item.id),
              ),
          ],
        ),
      ),
    );
    if (picked != null && mounted) {
      setState(() => _projectScope = picked);
      widget.onProjectScopeChanged?.call(picked);
    }
  }

  @override
  Widget build(BuildContext context) {
    final data = board, feed = widget.feed;
    final active = widget.active;
    final p = context.palette;
    final ios = iosGlass(context);
    final manage = feed.client.canManage;
    final tones = PhoneTones.of(context);
    void go(Destination to) {
      if (!WorkspaceLayout.actsNow(context)) return;
      WorkspaceLayout.pageChosenFrom(context);
      final navigation = PhoneNavigation.of(context);
      Navigator.pop(context);
      if (to == Destination.workbench && navigation != null) {
        navigation.select(to);
      } else {
        widget.select(to);
      }
    }

    final pending = data?.tasks.where((t) => t.needsDecision || t.status == 'wait').length ?? 0;
    final pins = data?.channels.where((c) => c.pinned).toList() ?? [];
    final selectedPin = active == Destination.lead && pins.any((c) => c.id == widget.channel);

    Widget link(IconData icon, String name, Destination to) => ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
      minLeadingWidth: 24,
      horizontalTitleGap: 12,
      minTileHeight: 54,
      selected: !selectedPin && active == to,
      selectedColor: p.text,
      selectedTileColor: tones.selection,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(ios ? 12 : 25)),
      leading: SizedBox(width: 24, child: Icon(icon, size: 24, color: p.text)),
      title: Text(
        name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600, color: p.text),
      ),
      trailing: to == Destination.tasks && pending > 0
          ? Badge(backgroundColor: p.amber.withValues(alpha: .15), textColor: p.amber, label: Text('$pending'))
          : null,
      onTap: () => go(to),
    );

    final content = SafeArea(
      child: ListenableBuilder(
        listenable: feed,
        builder: (context, _) {
          final scopeName = _projectScope.isEmpty ? '全部项目' : (feed.project(_projectScope)?.name ?? _projectScope);
          final now = currentTime();
          // A running thread can be interleaved with today's completed threads.
          // Group once per heading, preserving server order inside each group.
          final sections = groupConversations(
            _projectScope.isEmpty ? feed.conversations : feed.conversations.where((item) => item.projectId == _projectScope),
            now,
          );
          final scoped = sections.values.expand((items) => items).toList();
          final running = ios ? p.accent : tones.active;

          final headerBar = Padding(
            padding: EdgeInsets.only(
              top: 10,
              bottom: 8,
              left: max(0, WindowControls.of(context).width - MediaQuery.paddingOf(context).left - 4),
            ),
            child: Row(
              children: [
                const SizedBox(width: 14),
                Flexible(
                  child: Text(
                    'CoderFleet',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700, color: p.text),
                  ),
                ),
              ],
            ),
          );
          final listView = ListView.builder(
            primary: false,
            padding: ios ? const EdgeInsets.fromLTRB(6, 52, 6, 78) : const EdgeInsets.fromLTRB(6, 0, 6, 12),
            itemCount: 1 +
                        (!feed.loaded || (scoped.isEmpty && !feed.hasMore)
                            ? 1
                            : scoped.length + (feed.hasMore ? 1 : 0)) +
                        (manage ? 1 : 0),
                    itemBuilder: (ctx, index) {
                      if (index == 0) {
                        return Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            link(ios ? CupertinoIcons.sparkles : Icons.auto_awesome_outlined, '领航', Destination.lead),
                            link(ios ? CupertinoIcons.list_bullet : Icons.checklist_rounded, '任务', Destination.tasks),
                            link(ios ? CupertinoIcons.square_grid_2x2 : Icons.grid_view_rounded, '工作台', Destination.workbench),
                            if (pins.isNotEmpty)
                              Padding(
                                padding: const EdgeInsets.only(top: 8),
                                child: SingleChildScrollView(
                                  scrollDirection: Axis.horizontal,
                                  child: Row(
                                    children: [
                                      for (final c in pins) ...[
                                        Material(
                                          color: selectedPin && c.id == widget.channel
                                              ? p.accent.withValues(alpha: .12)
                                              : p.fill,
                                          borderRadius: BorderRadius.circular(15),
                                          child: InkWell(
                                            borderRadius: BorderRadius.circular(15),
                                            onTap: () {
                                              Navigator.pop(context);
                                              widget.openChannel(c.id);
                                            },
                                            child: Padding(
                                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                              child: Row(
                                                mainAxisSize: MainAxisSize.min,
                                                children: [
                                                  Icon(
                                                    c.automatic
                                                        ? (ios ? CupertinoIcons.folder : Icons.folder_outlined)
                                                        : (ios ? CupertinoIcons.number : Icons.tag),
                                                    size: 13,
                                                    color: selectedPin && c.id == widget.channel ? p.accent : p.text2,
                                                  ),
                                                  const SizedBox(width: 4),
                                                  Text(
                                                    c.name,
                                                    style: TextStyle(
                                                      fontSize: 12.5,
                                                      fontWeight: selectedPin && c.id == widget.channel
                                                          ? FontWeight.w600
                                                          : FontWeight.w500,
                                                      color: selectedPin && c.id == widget.channel ? p.accent : p.text2,
                                                    ),
                                                  ),
                                                ],
                                              ),
                                            ),
                                          ),
                                        ),
                                        const SizedBox(width: 6),
                                      ],
                                    ],
                                  ),
                                ),
                              ),
                            const SizedBox(height: 19),
                            Padding(
                              padding: const EdgeInsets.fromLTRB(8, 0, 2, 4),
                              child: Row(
                                children: [
                                  Text(
                                    '对话',
                                    style: TextStyle(fontSize: 15, fontWeight: FontWeight.w600, color: p.text),
                                  ),
                                  const SizedBox(width: 6),
                                  Container(
                                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                                    decoration: BoxDecoration(color: p.fill, borderRadius: BorderRadius.circular(99)),
                                    child: Text('${scoped.length}', style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: p.text3)),
                                  ),
                                  const Spacer(),
                                  Material(
                                    color: _projectScope.isEmpty ? Colors.transparent : p.accent.withValues(alpha: .12),
                                    borderRadius: BorderRadius.circular(8),
                                    child: InkWell(
                                      borderRadius: BorderRadius.circular(8),
                                      onTap: () => unawaited(_pickProject(context)),
                                      child: Padding(
                                        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 10),
                                        child: Row(
                                          mainAxisSize: MainAxisSize.min,
                                          children: [
                                            ConstrainedBox(
                                              constraints: const BoxConstraints(maxWidth: 124),
                                              child: Text(
                                                scopeName,
                                                maxLines: 1,
                                                overflow: TextOverflow.ellipsis,
                                                style: TextStyle(
                                                  fontSize: 14,
                                                  fontWeight: _projectScope.isEmpty ? FontWeight.w500 : FontWeight.w600,
                                                  color: _projectScope.isEmpty ? p.text2 : p.accent,
                                                ),
                                              ),
                                            ),
                                            const SizedBox(width: 3),
                                            Icon(
                                              CupertinoIcons.chevron_down,
                                              size: 11,
                                              color: _projectScope.isEmpty ? p.text3 : p.accent,
                                            ),
                                          ],
                                        ),
                                      ),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ],
                        );
                      }
                      final convCount = (!feed.loaded || (scoped.isEmpty && !feed.hasMore))
                          ? 1
                          : scoped.length + (feed.hasMore ? 1 : 0);
                      if (index == 1 + convCount) {
                        return Padding(
                          padding: const EdgeInsets.only(top: 6),
                          child: InkWell(
                            borderRadius: BorderRadius.circular(10),
                            onTap: () {
                              Navigator.pop(context);
                              if (widget.onArchive != null) {
                                widget.onArchive!();
                              } else {
                                widget.select(Destination.archive);
                              }
                            },
                            child: Container(
                              constraints: const BoxConstraints(minHeight: 40),
                              padding: const EdgeInsets.symmetric(horizontal: 10),
                              decoration: BoxDecoration(border: Border(top: BorderSide(color: p.line, width: .5))),
                              child: Row(
                                children: [
                                  Icon(Icons.archive_outlined, size: 15, color: p.text2),
                                  const SizedBox(width: 8),
                                  Expanded(
                                    child: Text(
                                      '已归档对话',
                                      style: TextStyle(fontSize: 12.5, color: p.text2, fontWeight: FontWeight.w500),
                                    ),
                                  ),
                                  Icon(CupertinoIcons.chevron_right, size: 13, color: p.text3),
                                ],
                              ),
                            ),
                          ),
                        );
                      }
                      final convIndex = index - 1;
                      if (!feed.loaded) {
                        return Padding(
                          padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
                          child: Center(
                            child: feed.error != null
                                ? Text(feed.error!, style: TextStyle(color: p.text3, fontSize: 12.5))
                                : const CircularProgressIndicator.adaptive(),
                          ),
                        );
                      }
                      if (scoped.isEmpty && !feed.hasMore) {
                        return Padding(
                          padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
                          child: Center(
                            child: Text('暂无对话', style: TextStyle(color: p.text3, fontSize: 13)),
                          ),
                        );
                      }
                      if (convIndex == scoped.length) return LoadMoreSpinner(onShown: feed.loadMore);
                      final item = scoped[convIndex];
                      final sec = conversationDateSection(item, now);
                      final first = convIndex == 0 || conversationDateSection(scoped[convIndex - 1], now) != sec;
                      final selected = active == Destination.history &&
                          widget.activeConversationId != null &&
                          widget.activeConversationId == item.id;
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (first)
                            Padding(
                              padding: EdgeInsets.fromLTRB(8, convIndex == 0 ? 4 : 11, 8, 4),
                              child: Row(
                                children: [
                                  if (sec == '置顶') ...[
                                    Icon(ios ? CupertinoIcons.pin_fill : Icons.push_pin_outlined, size: 11.5, color: p.text3),
                                    const SizedBox(width: 4),
                                  ],
                                  Text(
                                    sec,
                                    style: TextStyle(
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w600,
                                      color: conversationSectionColor(sec, p, running: running),
                                    ),
                                  ),
                                  const SizedBox(width: 5),
                                  Text(
                                    '${sections[sec]!.length}',
                                    style: TextStyle(
                                      fontSize: 11,
                                      color: conversationSectionColor(sec, p, running: running)
                                          .withValues(alpha: .72),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ConversationTimelineTile(
                            item: item,
                            place: conversationPlace(feed.project(item.projectId), item),
                            selected: selected,
                            onTap: () {
                              if (!WorkspaceLayout.actsNow(context)) return;
                              Navigator.pop(context);
                              widget.onOpenConversation?.call(item);
                            },
                            onLongPress: widget.onLongPressConversation == null
                                ? null
                                : () => widget.onLongPressConversation!(item),
                            onDismiss: widget.onDismiss != null && item.waits && item.reminder.isNotEmpty
                                ? () => widget.onDismiss!(item)
                                : null,
                          ),
                        ],
                      );
                    },
                  );
          final footerBar = Padding(
            padding: const EdgeInsets.fromLTRB(10, 8, 0, 8),
            child: Row(children: [
              Expanded(child: Align(alignment: AlignmentDirectional.centerStart,
                child: Tooltip(message: '新对话', child: ios
                  ? GlassPress(
                      child: Glass(
                        radius: 25,
                        capsule: true,
                        tint: const Color(0xD9087CF1),
                        child: InkWell(
                          customBorder: const StadiumBorder(),
                          onTap: () {
                            if (!WorkspaceLayout.actsNow(context)) return;
                            Navigator.pop(context);
                            if (widget.onCompose != null) {
                              widget.onCompose!();
                            } else {
                              widget.select(Destination.compose);
                            }
                          },
                          child: const SizedBox(
                            height: 48,
                            child: Padding(
                              padding: EdgeInsets.symmetric(horizontal: 18),
                              child: Row(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  Icon(CupertinoIcons.square_pencil, size: 20, color: Colors.white),
                                  SizedBox(width: 8),
                                  Flexible(
                                    child: Text(
                                      '新对话',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontWeight: FontWeight.w600, fontSize: 16, color: Colors.white),
                                    ),
                                  ),
                                ],
                              ),
                            ),
                          ),
                        ),
                      ),
                    )
                  : FilledButton.icon(
                      onPressed: () {
                        Navigator.pop(context);
                        if (widget.onCompose != null) {
                          widget.onCompose!();
                        } else {
                          widget.select(Destination.compose);
                        }
                      },
                      style: FilledButton.styleFrom(
                        backgroundColor: tones.selection,
                        foregroundColor: tones.onSelection,
                        minimumSize: const Size(48, 50),
                        padding: const EdgeInsets.symmetric(horizontal: 18),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17)),
                      ),
                      icon: const Icon(Icons.edit_outlined, size: 21),
                      label: const Text('新对话', maxLines: 1, overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontWeight: FontWeight.w600, fontSize: 16)),
                    )))),
              const SizedBox(width: 8),
              phoneBarGroup(context, Row(mainAxisSize: MainAxisSize.min, children: [
                IconButton(
                  tooltip: tones.dark ? '切换到浅色模式' : '切换到深色模式',
                  onPressed: () => toggleAppTheme(context),
                  icon: Icon(
                    ios
                        ? (tones.dark ? CupertinoIcons.sun_max : CupertinoIcons.moon)
                        : (tones.dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined),
                  ),
                ),
                IconButton(tooltip: '搜索对话', onPressed: () => go(Destination.search),
                  icon: Icon(ios ? CupertinoIcons.search : Icons.search_rounded)),
                if (manage) IconButton(tooltip: '设置', onPressed: () => go(Destination.settings),
                  icon: Icon(ios ? CupertinoIcons.gear_alt : Icons.settings_outlined)),
              ])),
            ]),
          );
          final tabletSheet = tabletPortraitGlass(context);
          return Padding(
            padding: EdgeInsetsDirectional.only(
              start: 12,
              end: tabletSheet ? 12 : PhoneDrawerHost.dismissWidth,
            ),
            child: ios
                ? Stack(
                    children: [
                      Positioned.fill(
                        child: ShaderMask(
                          blendMode: BlendMode.dstIn,
                          shaderCallback: (rect) {
                            final h = rect.height > 0 ? rect.height : 1.0;
                            final topStop = (56 / h).clamp(0.0, 0.25);
                            final bottomStop = (1 - 74 / h).clamp(0.75, 1.0);
                            return LinearGradient(
                              begin: Alignment.topCenter,
                              end: Alignment.bottomCenter,
                              colors: const [Colors.transparent, Colors.black, Colors.black, Colors.transparent],
                              stops: [0.0, topStop, bottomStop, 1.0],
                            ).createShader(rect);
                          },
                          child: listView,
                        ),
                      ),
                      Positioned(top: 0, left: 0, right: 0, child: headerBar),
                      Positioned(bottom: 0, left: 0, right: 0, child: footerBar),
                    ],
                  )
                : Column(
                    children: [
                      headerBar,
                      Expanded(child: listView),
                      footerBar,
                    ],
                  ),
          );
        },
      ),
    );
    return Drawer(
      width: double.infinity,
      elevation: 0,
      backgroundColor: Colors.transparent,
      surfaceTintColor: Colors.transparent,
      shape: const RoundedRectangleBorder(),
      child: content,
    );
  }
}
