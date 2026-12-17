// Motion of the iPad context list (docked in landscape, slide-over in portrait) and of switching
// pages on the rail. CF_MOTION_SHOTS=<dir> also writes key frames (PNG) of each motion.
import 'dart:async';
import 'dart:io';

// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart' show PointerDeviceKind, PointerScrollEvent, kSecondaryMouseButton;
import 'package:flutter/semantics.dart' show SemanticsAction;
import 'package:flutter/services.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;

import 'package:coderfleet_mobile/src/ui/chat_screen.dart';
import 'package:coderfleet_mobile/src/ui/sidebar.dart';

import 'fake_backend.dart';
import 'test_app.dart';

final shots = Platform.environment['CF_MOTION_SHOTS'] ?? '';

Future<void> loadIcons() async {
  if (shots.isEmpty) return;
  // Real (blurred) shadows in the pictures; tests otherwise draw them as solid bands.
  debugDisableShadows = false;
  final icons = FontLoader('packages/cupertino_icons/CupertinoIcons');
  icons.addFont(rootBundle.load('packages/cupertino_icons/assets/CupertinoIcons.ttf'));
  await icons.load();
}

/// Back to the test defaults, also when a test fails half-way.
void resetDebugVars() {
  debugDefaultTargetPlatformOverride = null;
  debugDisableShadows = true;
}

Future<void> frame(WidgetTester tester, int ms, [String? shot]) async {
  await tester.pump(Duration(milliseconds: ms));
  if (shot != null && shots.isNotEmpty) await screenshot(tester, '$shots/$shot.png');
}

/// The docked list's visible width (0 while collapsed: Offstage reports no size).
double dockWidth(WidgetTester tester) {
  final clip = find.byKey(const ValueKey('context-dock'));
  return clip.evaluate().isEmpty ? 0 : tester.getSize(clip).width;
}

Finder get overlayPanel => find.byKey(const ValueKey('context-overlay'));

/// Where the overlay list is painted (the translation moves its child, not itself).
Finder get overlayList => find.descendant(of: overlayPanel, matching: find.byType(Material)).first;

/// A lead board with tasks and a pinned channel, so 领航 and 任务 have their own lists.
void seedBoard(FakeBackend fake) {
  fake.lead!['board'] = {
    'tasks': [
      {'id': 't1', 'title': 'iPad mini 布局统一', 'status': 'wait', 'phase': 'ask', 'label': '等你拍板', 'channel': 'app',
        'summary': '验证任务双栏详情显示', 'guide': '确认后继续推进', 'group': '当前', 'active': true, 'rounds': 2, 'budget': 10},
      {'id': 't2', 'title': '桌面端同步收敛', 'status': 'run', 'phase': 'work', 'label': '正在做', 'channel': 'app',
        'summary': '收敛左轨到 52px', 'guide': '自动推进中', 'group': '当前', 'active': true, 'rounds': 1, 'budget': 8},
    ],
    'channels': [
      {'id': 'app', 'name': '移动客户端', 'pinned': true, 'projects': ['coderfleet']},
    ],
  };
}

/// CF_MOTION_SHOTS only: [action], then every 20ms of what follows as `rec-<name>-NN.png` with its measures in
/// `rec-<name>.csv` (frame 00 = the screen before the action). `taps` lists extra inputs by frame.
Future<void> recordMotion(WidgetTester tester, String name, Future<void> Function() action,
      {int frames = 14, Map<int, (String, Future<void> Function())> taps = const {}}) async {
    String measured() {
      final overlay = overlayPanel.evaluate().isEmpty ? '' : tester.getTopLeft(overlayList).dx.toStringAsFixed(1);
      final fade = tester
          .widget<FadeTransition>(find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition)).first)
          .opacity
          .value;
      final toggle = FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<SidebarToggle>();
      final input = FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<EditableText>() != null;
      final at = FocusManager.instance.primaryFocus?.context;
      var inOverlay = false, inDock = false;
      at?.visitAncestorElements((e) => !(inOverlay = e.widget.key == const ValueKey('context-overlay')));
      at?.visitAncestorElements((e) => !(inDock = e.widget.key == const ValueKey('context-dock')));
      final focus = toggle != null
          ? (toggle.floating ? 'floating toggle' : 'toolbar toggle')
          : input
              ? 'chat input'
              : inOverlay
                  ? 'overlay list'
                  : inDock
                      ? 'docked list'
                      : at?.findAncestorWidgetOfExactType<SectionFade>() != null
                      ? 'main pane'
                      : at?.findAncestorWidgetOfExactType<WorkspaceRail>() != null
                          ? 'rail'
                          : 'elsewhere';
      final toggles = find.byType(SidebarToggle).hitTestable().evaluate().length;
      final kept = find.descendant(
          of: find.byKey(const ValueKey('context-overlay'), skipOffstage: false),
          matching: find.byType(Scrollable, skipOffstage: false));
      final scroll = kept.evaluate().isEmpty ? '' : tester.state<ScrollableState>(kept.first).position.pixels.toStringAsFixed(0);
      return '${dockWidth(tester).toStringAsFixed(1)},$overlay,${fade.toStringAsFixed(3)},$focus,$toggles,$scroll';
    }

    final log = StringBuffer(
        'frame,t_ms,dock_width,overlay_left,page_opacity,focus,toggles,overlay_list_scroll,event\n00,before,${measured()},screen before the input\n');
    await screenshot(tester, '$shots/rec-$name-00.png');
    await action();
    await tester.pump();
    for (var at = 1; at <= frames; at++) {
      await tester.pump(const Duration(milliseconds: 20));
      final frame = at.toString().padLeft(2, '0');
      await screenshot(tester, '$shots/rec-$name-$frame.png');
      log.writeln('$frame,${at * 20},${measured()},${taps[at]?.$1 ?? ''}');
      await taps[at]?.$2();
    }
    File('$shots/rec-$name.csv').writeAsStringSync(log.toString());
    await settle(tester);
  }

// ── Input handover: every path a review found, one case each ─────────────────────────────────────────────
// Each case opens 检查横屏动效 with a draft, scrolls the transcript, runs its setup (the state just before the
// change), takes a snapshot, then runs the input sequence with no frame between the change and what follows it.
// The background must not have changed the chat, its draft, the transcript or list scroll, or sent a turn; the
// overlay state and the focus must be the expected ones.

/// The focus, named by where it is.
String focusLabel() {
  final at = FocusManager.instance.primaryFocus?.context;
  final toggle = at?.findAncestorWidgetOfExactType<SidebarToggle>();
  if (toggle != null) return toggle.floating ? 'floating toggle' : 'toolbar toggle';
  if (at?.findAncestorWidgetOfExactType<TextField>() != null) return 'chat input';
  var inOverlay = false, inDock = false;
  at?.visitAncestorElements((e) => !(inOverlay = e.widget.key == const ValueKey('context-overlay')));
  at?.visitAncestorElements((e) => !(inDock = e.widget.key == const ValueKey('context-dock')));
  if (inOverlay) return 'overlay list';
  if (inDock) return 'docked list';
  if (at?.findAncestorWidgetOfExactType<SectionFade>() != null) return 'main pane';
  if (at?.findAncestorWidgetOfExactType<WorkspaceRail>() != null) return 'rail';
  return 'elsewhere';
}

ScrollableState? _vertical(WidgetTester tester, Finder within, {bool largest = false}) {
  final all = find
      .descendant(of: within, matching: find.byType(Scrollable, skipOffstage: false), skipOffstage: false)
      .evaluate()
      .map((e) => (e as StatefulElement).state as ScrollableState)
      .where((s) => s.position.axis == Axis.vertical && s.position.hasContentDimensions)
      .toList();
  if (all.isEmpty) return null;
  if (largest) all.sort((a, b) => b.position.maxScrollExtent.compareTo(a.position.maxScrollExtent));
  return all.first;
}

ScrollableState? transcriptOf(WidgetTester tester) =>
    find.byType(ChatScreen).evaluate().isEmpty ? null : _vertical(tester, find.byType(ChatScreen), largest: true);

/// The context list on screen: the overlay's in portrait, the docked one in landscape.
ScrollableState? listOf(WidgetTester tester) {
  for (final key in ['context-overlay', 'context-dock']) {
    final at = find.byKey(ValueKey(key), skipOffstage: false);
    if (at.evaluate().isNotEmpty) {
      final found = _vertical(tester, at);
      if (found != null) return found;
    }
  }
  return null;
}

typedef Snapshot = ({String chat, State? screen, String draft, double? transcript, double? list, bool overlay, int sent, String focus});

Snapshot snapshotOf(WidgetTester tester, FakeBackend fake) {
  final chat = find.byType(ChatScreen);
  final field = find.descendant(of: find.descendant(of: chat, matching: find.byType(TextField)).first, matching: find.byType(EditableText));
  return (
    chat: chat.evaluate().isEmpty ? '' : tester.widget<ChatScreen>(chat).conversation?.name ?? '',
    screen: chat.evaluate().isEmpty ? null : tester.state(chat),
    draft: chat.evaluate().isEmpty ? '' : tester.widget<EditableText>(field.first).controller.text,
    transcript: transcriptOf(tester)?.position.pixels,
    list: listOf(tester)?.position.pixels,
    overlay: overlayPanel.evaluate().isNotEmpty,
    sent: fake.requests.where((r) => r['method'] == 'POST' && '${r['path']}'.endsWith('/turns')).length,
    focus: focusLabel(),
  );
}

class HandoverCase {
  const HandoverCase(this.slug, this.path, this.size,
      {this.setup, required this.act, required this.overlay, required this.focus, this.sameList = true, this.backToChat = false, this.check});

  final String slug, path;
  final Size size;

  /// The state just before the change; may return a gesture still held, handed to [act].
  final Future<TestGesture?> Function(WidgetTester tester)? setup;
  final Future<void> Function(WidgetTester tester, TestGesture? held) act;
  final bool overlay;

  /// Where the focus ends; null: not checked (the case leaves the page and comes back).
  final String? focus;

  /// The list compared is the same one before and after (not when the width changes it from overlay to dock).
  final bool sameList;

  /// The act leaves for another rail page: go back to 对话 before comparing.
  final bool backToChat;

  /// Anything else to check at the end (on 对话 again when [backToChat]).
  final void Function(WidgetTester tester)? check;
}

bool focusOnSend() =>
    FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<Tooltip>()?.message == '发送';

/// The send button as a screen reader finds it (none while it is covered or its page is being left).
final sendForReader = find.semantics.byPredicate((node) {
  final data = node.getSemanticsData();
  return (data.label.contains('发送') || data.tooltip.contains('发送')) && data.hasAction(SemanticsAction.tap);
}, describeMatch: (_) => 'the send action');

/// [change], then the screen reader taps 发送 at once (before any frame) if it still finds it.
Future<void> readerTapsSend(WidgetTester tester, Future<void> Function() change) async {
  final reader = tester.ensureSemantics();
  await tester.pump();
  expect(sendForReader, findsOne, reason: 'the reader finds 发送 before the change');
  await change();
  if (sendForReader.evaluate().isNotEmpty) tester.semantics.tap(sendForReader);
  reader.dispose();
}

/// The docked list is closed (its toggle says 打开侧栏).
void dockClosed(WidgetTester tester) => expect(find.byTooltip('打开侧栏').hitTestable(), findsOneWidget, reason: 'the docked list stays closed');

/// A two-finger trackpad scroll begun in setup and carried on in act.
TestPointer? heldPad;

Future<void> padStart(WidgetTester tester, Offset at) async {
  heldPad = TestPointer(42, PointerDeviceKind.trackpad);
  await tester.sendEventToBinding(heldPad!.panZoomStart(at));
  await tester.sendEventToBinding(heldPad!.panZoomUpdate(at, pan: const Offset(0, -60)));
  await tester.pump();
}

Future<void> padGoOn(WidgetTester tester, Offset at) async {
  await tester.sendEventToBinding(heldPad!.panZoomUpdate(at, pan: const Offset(0, -200)));
  await tester.pump(const Duration(milliseconds: 16));
  await tester.sendEventToBinding(heldPad!.panZoomUpdate(at, pan: const Offset(0, -360)));
  await tester.sendEventToBinding(heldPad!.panZoomEnd());
  heldPad = null;
}

/// A fast scroll still under way at [at]: five moves 16ms apart (a finger, or two fingers on a trackpad), not
/// lifted. Cancelled, it would end with that speed and fling on.
Future<TestGesture?> flingHeld(WidgetTester tester, Offset at, {bool trackpad = false}) async {
  if (trackpad) {
    heldPad = TestPointer(43, PointerDeviceKind.trackpad);
    await tester.sendEventToBinding(heldPad!.panZoomStart(at, timeStamp: Duration.zero));
    for (var i = 1; i <= 5; i++) {
      await tester.sendEventToBinding(heldPad!.panZoomUpdate(at, pan: Offset(0, -50.0 * i), timeStamp: Duration(milliseconds: 16 * i)));
    }
    return null;
  }
  final finger = await tester.createGesture();
  await finger.down(at, timeStamp: Duration.zero);
  for (var i = 1; i <= 5; i++) {
    await finger.moveBy(const Offset(0, -50), timeStamp: Duration(milliseconds: 16 * i));
  }
  return finger;
}

/// After the switch: frames go by with no further move (the scroll must already be where it stays), then the
/// finger or the trackpad lifts.
Future<void> framesThenLift(WidgetTester tester, TestGesture? finger) async {
  for (var i = 0; i < 20; i++) {
    await tester.pump(const Duration(milliseconds: 16));
  }
  await finger?.up();
  if (heldPad != null) {
    await tester.sendEventToBinding(heldPad!.panZoomEnd());
    heldPad = null;
  }
}

/// The docked list is open (its toggle says 收起侧栏 and can be pressed).
void dockOpen(WidgetTester tester) => expect(find.byTooltip('收起侧栏').hitTestable(), findsOneWidget, reason: 'the docked list stays open');

Future<void> cmdKey(WidgetTester tester, LogicalKeyboardKey key) async {
  await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
  await tester.sendKeyEvent(key);
  await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
}

const portrait = Size(744, 1133), landscape = Size(1133, 744);
const target = '另一个对话';

Future<void> openOverlay(WidgetTester tester) async {
  await cmdKey(tester, LogicalKeyboardKey.backslash);
  await tester.pump(const Duration(milliseconds: 1));
  await tester.pump(const Duration(milliseconds: 300));
}

Future<void> tabTo(WidgetTester tester, bool Function() there, String what) async {
  for (var i = 0; i < 80 && !there(); i++) {
    await tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await tester.pump();
  }
  expect(there(), isTrue, reason: 'Tab reaches $what');
}

bool focusOnTargetRow() {
  final at = FocusManager.instance.primaryFocus?.context;
  if (at == null || !{'overlay list', 'docked list'}.contains(focusLabel())) return false;
  for (final text in find.text(target, skipOffstage: false).evaluate()) {
    var inside = false;
    text.visitAncestorElements((e) => !(inside = e == at));
    if (inside) return true;
  }
  return false;
}

/// Puts a finger down on the target row (scrolled into view first) and keeps it there.
Future<TestGesture> pressRow(WidgetTester tester) async {
  final list = find.byKey(ValueKey(overlayPanel.evaluate().isNotEmpty ? 'context-overlay' : 'context-dock'));
  final scrollable = find.descendant(of: list, matching: find.byWidgetPredicate((w) => w is Scrollable && w.axisDirection == AxisDirection.down));
  await tester.scrollUntilVisible(find.descendant(of: list, matching: find.text(target)), 120, scrollable: scrollable.first);
  // scrollUntilVisible can leave it past the end (a jump, no bounce back): put it where it would rest.
  await tester.pump();
  final position = listOf(tester)!.position;
  position.jumpTo(position.pixels.clamp(position.minScrollExtent, position.maxScrollExtent));
  // Settled (no bounce back still under way), so the snapshot is where the list rests.
  await tester.pump(const Duration(seconds: 1));
  final gesture = await tester.startGesture(tester.getCenter(find.text(target).last));
  await tester.pump(const Duration(milliseconds: 20));
  return gesture;
}

Future<void> rail(WidgetTester tester, String page) =>
    tester.tap(find.descendant(of: find.byType(WorkspaceRail), matching: find.byTooltip(page)));

final handoverCases = <HandoverCase>[
  HandoverCase('landscape-row-cmd-space', '横屏：Tab 到列表行 → ⌘\\ 紧跟空格', landscape,
      setup: (t) async {
        await tabTo(t, focusOnTargetRow, 'the row of $target');
        return null;
      },
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await t.sendKeyEvent(LogicalKeyboardKey.space);
      },
      overlay: false, focus: 'toolbar toggle'),
  HandoverCase('portrait-row-escape-space', '竖屏：浮层里 Tab 到列表行 → Escape 紧跟空格', portrait,
      setup: (t) async {
        await openOverlay(t);
        await tabTo(t, focusOnTargetRow, 'the row of $target');
        return null;
      },
      act: (t, _) async {
        await t.sendKeyEvent(LogicalKeyboardKey.escape);
        await t.sendKeyEvent(LogicalKeyboardKey.space);
      },
      overlay: false, focus: 'toolbar toggle'),
  HandoverCase('portrait-first-frame-tap', '竖屏：点收展按钮打开，首帧点后台「对话选项」', portrait,
      act: (t, _) async {
        final options = t.getCenter(find.byTooltip('对话选项'));
        await t.tap(find.byTooltip('打开侧栏'));
        await t.pump();
        await t.tapAt(options);
      },
      overlay: false, focus: 'chat input'),
  HandoverCase('portrait-first-frame-focus', '竖屏：Tab 到后台「对话选项」→ ⌘\\ 紧跟空格', portrait,
      setup: (t) async {
        await tabTo(
            t,
            () => FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<PopupMenuButton<String>>()?.tooltip == '对话选项',
            '对话选项');
        return null;
      },
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await t.sendKeyEvent(LogicalKeyboardKey.space);
      },
      overlay: true, focus: 'floating toggle'),
  HandoverCase('portrait-first-frame-press', '竖屏：手指按住后台发送键 → ⌘\\ 打开 → 松手', portrait,
      setup: (t) async => t.startGesture(t.getCenter(find.byTooltip('发送'))),
      act: (t, held) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await held!.up();
      },
      overlay: true, focus: 'chat input'),
  HandoverCase('portrait-first-frame-drag', '竖屏：手指拖着对话滚动 → ⌘\\ 打开 → 继续拖、松手', portrait,
      setup: (t) async {
        final at = t.getCenter(find.byType(ChatScreen)) - const Offset(0, 100);
        final held = await t.startGesture(at);
        await held.moveBy(const Offset(0, 40));
        await t.pump(const Duration(milliseconds: 20));
        await held.moveBy(const Offset(0, 40));
        await t.pump(const Duration(milliseconds: 20));
        return held;
      },
      act: (t, held) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await held!.moveBy(const Offset(0, 200));
        await held.up();
      },
      // The touch on the transcript took the focus off the input already, before the change.
      overlay: true, focus: 'elsewhere'),
  HandoverCase('portrait-cmd-escape', '竖屏：输入框有焦点，⌘\\ 后无渲染帧立刻 Escape', portrait,
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await t.sendKeyEvent(LogicalKeyboardKey.escape);
      },
      overlay: false, focus: 'chat input'),
  HandoverCase('portrait-cmd-cmdenter', '竖屏：输入框有焦点，⌘\\ 后无渲染帧立刻 ⌘Enter', portrait,
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await cmdKey(t, LogicalKeyboardKey.enter);
      },
      overlay: true, focus: 'chat input'),
  HandoverCase('landscape-row-held-cmd', '横屏：手指按住列表行 → ⌘\\ 收栏 → 松手', landscape,
      setup: pressRow,
      act: (t, held) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await held!.up();
      },
      overlay: false, focus: 'chat input'),
  HandoverCase('portrait-row-held-escape', '竖屏：手指按住浮层列表行 → Escape 收起 → 松手', portrait,
      setup: (t) async {
        await t.tap(find.descendant(of: find.byType(ChatScreen), matching: find.byType(TextField)).first);
        await openOverlay(t);
        return pressRow(t);
      },
      act: (t, held) async {
        await t.sendKeyEvent(LogicalKeyboardKey.escape);
        await held!.up();
      },
      overlay: false, focus: 'chat input'),
  // Adjacent states: a change of width, and another rail page, while a row is held or focused.
  HandoverCase('rotate-row-held', '竖屏：手指按住浮层列表行 → 旋转到横屏 → 松手', portrait,
      setup: (t) async {
        await openOverlay(t);
        return pressRow(t);
      },
      act: (t, held) async {
        t.view.physicalSize = landscape;
        await t.pump();
        await held!.up();
      },
      overlay: false, focus: 'chat input', sameList: false),
  HandoverCase('rotate-row-focused', '竖屏：浮层里 Tab 到列表行 → 旋转到横屏 → 空格', portrait,
      setup: (t) async {
        await openOverlay(t);
        await tabTo(t, focusOnTargetRow, 'the row of $target');
        return null;
      },
      act: (t, _) async {
        t.view.physicalSize = landscape;
        await t.pump();
        await t.sendKeyEvent(LogicalKeyboardKey.space);
      },
      // The Space lands on the toolbar toggle the focus went to (folding the dock): a visible control.
      overlay: false, focus: 'toolbar toggle', sameList: false),
  HandoverCase('menu-row-held-landscape', '横屏：手指按住列表行 → 另一指点左轨「定时」→ 松手', landscape,
      setup: pressRow,
      act: (t, held) async {
        await rail(t, '定时');
        await t.pump();
        await held!.up();
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('menu-row-held-portrait', '竖屏：手指按住浮层列表行 → 另一指点左轨「定时」→ 松手', portrait,
      setup: (t) async {
        await openOverlay(t);
        return pressRow(t);
      },
      act: (t, held) async {
        await rail(t, '定时');
        await t.pump();
        await held!.up();
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  // Review of 1817cf92.
  HandoverCase('portrait-toggle-space-space', '竖屏：Tab 到收展按钮 → 空格打开 → 同一帧再按空格', portrait,
      setup: (t) async {
        await tabTo(t, () => focusLabel() == 'toolbar toggle', 'the toolbar toggle');
        return null;
      },
      act: (t, _) async {
        await t.sendKeyEvent(LogicalKeyboardKey.space);
        await t.sendKeyEvent(LogicalKeyboardKey.space);
      },
      overlay: false, focus: 'toolbar toggle'),
  HandoverCase('portrait-scrim-held-close-reopen', '竖屏：按住遮罩不放 → Escape 关闭 → 关闭动画走完 → ⌘\\ 再打开 → 松手', portrait,
      setup: (t) async {
        await openOverlay(t);
        return t.startGesture(const Offset(600, 700));
      },
      act: (t, held) async {
        await t.sendKeyEvent(LogicalKeyboardKey.escape);
        await t.pump(const Duration(milliseconds: 1));
        await t.pump(const Duration(milliseconds: 300));
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await t.pump(const Duration(milliseconds: 1));
        await t.pump(const Duration(milliseconds: 300));
        await held!.up();
      },
      overlay: true, focus: 'chat input'),
  // Review of the working tree after 1817cf92.
  HandoverCase('menu-send-held', '横屏：手指按住发送键 → 另一指点左轨「定时」→ 原地松手', landscape,
      setup: (t) async => t.startGesture(t.getCenter(find.byTooltip('发送'))),
      act: (t, held) async {
        await rail(t, '定时');
        await t.pump();
        await held!.up();
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('menu-send-held-before-frame', '横屏：手指按住发送键 → 另一指点左轨「定时」→ 新页画出前原地松手', landscape,
      setup: (t) async => t.startGesture(t.getCenter(find.byTooltip('发送'))),
      act: (t, held) async {
        await rail(t, '定时');
        await held!.up();
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('menu-cmdenter-before-frame', '横屏：输入框有焦点 → 点左轨「定时」→ 新页画出前 ⌘Enter', landscape,
      act: (t, _) async {
        await rail(t, '定时');
        await cmdKey(t, LogicalKeyboardKey.enter);
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('menu-transcript-drag', '横屏：手指拖着对话滚动 → 另一指点左轨「定时」→ 继续拖、松手', landscape,
      setup: (t) async {
        final held = await t.startGesture(t.getCenter(find.byType(ChatScreen)) - const Offset(0, 100));
        await held.moveBy(const Offset(0, 40));
        await t.pump(const Duration(milliseconds: 20));
        await held.moveBy(const Offset(0, 40));
        await t.pump(const Duration(milliseconds: 20));
        return held;
      },
      act: (t, held) async {
        await rail(t, '定时');
        await t.pump();
        await held!.moveBy(const Offset(0, 300));
        await held.up();
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('portrait-floating-retap', '竖屏：点收展按钮打开 → 首帧后、下一帧前在同一位置再点', portrait,
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('打开侧栏'));
        await t.tapAt(at);
        await t.pump();
        await t.tapAt(at);
      },
      overlay: false, focus: 'chat input'),
  HandoverCase('portrait-retap-before-frame', '竖屏：点收展按钮打开 → 首帧画出前在同一位置再点', portrait,
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('打开侧栏'));
        await t.tapAt(at);
        await t.tapAt(at);
      },
      overlay: false, focus: 'chat input'),
  HandoverCase('portrait-toggle-space-tab', '竖屏：Tab 到收展按钮 → 空格打开 → 下一帧前 Tab 走开', portrait,
      setup: (t) async {
        await tabTo(t, () => focusLabel() == 'toolbar toggle', 'the toolbar toggle');
        return null;
      },
      act: (t, _) async {
        await t.sendKeyEvent(LogicalKeyboardKey.space);
        await t.sendKeyEvent(LogicalKeyboardKey.tab);
      },
      overlay: true, focus: 'overlay list'),
  // Review of 2ce06d7a.
  HandoverCase('portrait-toggle-press-across-open', '竖屏：点收展按钮打开 → 首帧前在同一位置按下 → 首帧换成浮层上的按钮 → 松手', portrait,
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('打开侧栏'));
        await t.tapAt(at);
        final held = await t.startGesture(at);
        await t.pump(const Duration(milliseconds: 1));
        await t.pump(const Duration(milliseconds: 16));
        await held.up();
      },
      overlay: false, focus: 'chat input'),
  HandoverCase('portrait-toggle-press-across-close', '竖屏：浮层开着，点收展按钮关闭 → 收起途中在同一位置按下 → 收完换回工具栏按钮 → 松手', portrait,
      setup: (t) async {
        await openOverlay(t);
        return null;
      },
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('收起侧栏'));
        await t.tapAt(at);
        await t.pump(const Duration(milliseconds: 1));
        await t.pump(const Duration(milliseconds: 100));
        final held = await t.startGesture(at);
        await t.pump(const Duration(milliseconds: 150));
        await t.pump(const Duration(milliseconds: 16));
        await held.up();
      },
      overlay: true, focus: 'chat input'),
  // Review of 521a8fdc.
  HandoverCase('menu-focused-send-space', '横屏：Tab 到发送键 → 点左轨「定时」→ 新页画出前按空格', landscape,
      setup: (t) async {
        await tabTo(t, focusOnSend, 'the send button');
        return null;
      },
      act: (t, _) async {
        await rail(t, '定时');
        await t.sendKeyEvent(LogicalKeyboardKey.space);
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('menu-focused-send-enter', '横屏：Tab 到发送键 → 点左轨「定时」→ 新页画出前按回车', landscape,
      setup: (t) async {
        await tabTo(t, focusOnSend, 'the send button');
        return null;
      },
      act: (t, _) async {
        await rail(t, '定时');
        await t.sendKeyEvent(LogicalKeyboardKey.enter);
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('menu-reader-send', '竖屏：读屏点左轨「定时」→ 新页画出前读屏点发送', portrait,
      act: (t, _) => readerTapsSend(t, () => rail(t, '定时')),
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('portrait-open-reader-send', '竖屏：点收展按钮打开浮层 → 首帧前读屏点被遮住的发送', portrait,
      act: (t, _) => readerTapsSend(t, () => t.tap(find.byTooltip('打开侧栏'))),
      overlay: true, focus: 'chat input'),
  HandoverCase('portrait-toggle-secondary-across-open', '竖屏：点收展按钮打开 → 同位鼠标右键按下 → 跨过换按钮那一帧 → 松开', portrait,
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('打开侧栏'));
        await t.tapAt(at);
        final held = await t.startGesture(at, kind: PointerDeviceKind.mouse, buttons: kSecondaryMouseButton);
        await t.pump();
        await t.pump(const Duration(milliseconds: 32));
        await held.up();
      },
      overlay: true, focus: 'chat input'),
  HandoverCase('portrait-toggle-drag-return-across-open', '竖屏：点收展按钮打开 → 同位按下 → 跨过换按钮那一帧 → 拖开再拖回 → 松手', portrait,
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('打开侧栏'));
        await t.tapAt(at);
        final held = await t.startGesture(at);
        await t.pump();
        await t.pump(const Duration(milliseconds: 32));
        await held.moveTo(at + const Offset(90, 100));
        await held.moveTo(at);
        await held.up();
      },
      overlay: true, focus: 'chat input'),
  HandoverCase('rotate-floating-toggle-held', '竖屏：浮层开着，按住浮层上的收展按钮 → 旋转到横屏 → 松手', portrait,
      setup: (t) async {
        await openOverlay(t);
        return t.startGesture(t.getCenter(find.byTooltip('收起侧栏')));
      },
      act: (t, held) async {
        t.view.physicalSize = landscape;
        await t.pump();
        await t.pump(const Duration(milliseconds: 300));
        await held!.up();
      },
      overlay: false, focus: 'chat input', sameList: false, check: dockOpen),
  HandoverCase('menu-old-toggle-tap', '横屏：点左轨「定时」→ 新页画出前点原收展按钮的位置', landscape,
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('收起侧栏'));
        await rail(t, '定时');
        await t.tapAt(at);
      },
      overlay: false, focus: null, sameList: false, backToChat: true, check: dockOpen),
  // Scrolling the covered page while the overlay opens or is out: a wheel, a trackpad, a new finger drag.
  HandoverCase('portrait-first-frame-wheel', '竖屏：⌘\\ 打开 → 首帧前在被遮的对话上滚鼠标滚轮', portrait,
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await wheelOverTranscript(t);
      },
      overlay: true, focus: 'chat input'),
  HandoverCase('portrait-first-frame-trackpad', '竖屏：⌘\\ 打开 → 首帧前在被遮的对话上用触控板双指滑动', portrait,
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await trackpadOverTranscript(t);
      },
      overlay: true, focus: 'chat input'),
  HandoverCase('portrait-first-frame-new-drag', '竖屏：⌘\\ 打开 → 首帧前在被遮的对话上新按下手指拖动', portrait,
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        final held = await t.startGesture(coveredTranscriptPoint);
        await held.moveBy(const Offset(0, -60));
        await t.pump();
        await held.moveBy(const Offset(0, -240));
        await t.pump(const Duration(milliseconds: 16));
        await held.up();
      },
      overlay: true, focus: 'chat input'),
  // Review of 212abe8c.
  HandoverCase('menu-catch-tap-before-frame', '横屏：点收展按钮收起 → 收起途中点左轨「定时」→ 新页画出前在第一下的位置再点', landscape,
      act: (t, _) async {
        final at = t.getCenter(find.byTooltip('收起侧栏'));
        await t.tapAt(at);
        await t.pump();
        await t.pump(const Duration(milliseconds: 40));
        await rail(t, '定时');
        await t.tapAt(at);
      },
      overlay: false, focus: null, sameList: false, backToChat: true, check: dockClosed),
  HandoverCase('menu-cmd-fold-before-frame', '横屏：点左轨「定时」→ 新页画出前按 ⌘\\', landscape,
      act: (t, _) async {
        await rail(t, '定时');
        await cmdKey(t, LogicalKeyboardKey.backslash);
      },
      overlay: false, focus: null, sameList: false, backToChat: true, check: dockOpen),
  HandoverCase('portrait-trackpad-held-cmd', '竖屏：触控板双指正在滚动对话 → ⌘\\ 打开浮层 → 继续滑动、抬起', portrait,
      setup: (t) async {
        await padStart(t, coveredTranscriptPoint);
        return null;
      },
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await padGoOn(t, coveredTranscriptPoint);
      },
      // Scrolling the chat itself takes the focus off the input (the chat's own rule), before the overlay opens.
      overlay: true, focus: null),
  HandoverCase('landscape-list-trackpad-cmd', '横屏：触控板双指正在滚动列表 → ⌘\\ 收起 → 继续滑动、抬起', landscape,
      setup: (t) async {
        await padStart(t, dockListPoint);
        return null;
      },
      act: (t, _) async {
        await cmdKey(t, LogicalKeyboardKey.backslash);
        await padGoOn(t, dockListPoint);
      },
      overlay: false, focus: 'chat input'),
  HandoverCase('portrait-list-trackpad-escape', '竖屏：触控板双指正在滚动浮层列表 → Escape 收起 → 继续滑动、抬起', portrait,
      setup: (t) async {
        await openOverlay(t);
        await padStart(t, dockListPoint);
        return null;
      },
      act: (t, _) async {
        await t.sendKeyEvent(LogicalKeyboardKey.escape);
        await padGoOn(t, dockListPoint);
      },
      overlay: false, focus: 'chat input'),
  // Review of 4e71c3f9: a fast scroll under way when its region gives up input stops where it is (no fling).
  HandoverCase('portrait-fling-chat-toggle', '竖屏：手指快速滑动对话未抬起 → 另一指点收展按钮打开浮层 → 不再移动', portrait,
      setup: (t) => flingHeld(t, coveredTranscriptPoint),
      act: (t, held) async {
        await t.tap(find.byTooltip('打开侧栏'));
        await framesThenLift(t, held);
      },
      overlay: true, focus: null),
  HandoverCase('portrait-fling-list-scrim', '竖屏：手指快速滑动浮层列表未抬起 → 另一指点遮罩关闭 → 不再移动', portrait,
      setup: (t) async {
        await openOverlay(t);
        return flingHeld(t, dockListPoint);
      },
      act: (t, held) async {
        await t.tapAt(const Offset(600, 700));
        await framesThenLift(t, held);
      },
      overlay: false, focus: null),
  HandoverCase('landscape-fling-list-toggle', '横屏：手指快速滑动列表未抬起 → 另一指点收展按钮收起 → 不再移动', landscape,
      setup: (t) => flingHeld(t, dockListPoint),
      act: (t, held) async {
        await t.tap(find.byTooltip('收起侧栏'));
        await framesThenLift(t, held);
      },
      overlay: false, focus: null),
  for (final trackpad in [false, true]) ...[
    HandoverCase('portrait-fling-chat-cmd-${trackpad ? 'trackpad' : 'finger'}',
        '竖屏：${trackpad ? '触控板' : '手指'}快速滑动对话未抬起 → ⌘\\ 打开浮层 → 不再移动', portrait,
        setup: (t) => flingHeld(t, coveredTranscriptPoint, trackpad: trackpad),
        act: (t, held) async {
          await cmdKey(t, LogicalKeyboardKey.backslash);
          await framesThenLift(t, held);
        },
        overlay: true, focus: null),
    HandoverCase('landscape-fling-list-cmd-${trackpad ? 'trackpad' : 'finger'}',
        '横屏：${trackpad ? '触控板' : '手指'}快速滑动列表未抬起 → ⌘\\ 收起 → 不再移动', landscape,
        setup: (t) => flingHeld(t, dockListPoint, trackpad: trackpad),
        act: (t, held) async {
          await cmdKey(t, LogicalKeyboardKey.backslash);
          await framesThenLift(t, held);
        },
        overlay: false, focus: null),
    HandoverCase('portrait-fling-list-escape-${trackpad ? 'trackpad' : 'finger'}',
        '竖屏：${trackpad ? '触控板' : '手指'}快速滑动浮层列表未抬起 → Escape 收起 → 不再移动', portrait,
        setup: (t) async {
          await openOverlay(t);
          return flingHeld(t, dockListPoint, trackpad: trackpad);
        },
        act: (t, held) async {
          await t.sendKeyEvent(LogicalKeyboardKey.escape);
          await framesThenLift(t, held);
        },
        overlay: false, focus: null),
  ],
  HandoverCase('landscape-fling-chat-menu', '横屏：手指快速滑动对话未抬起 → 另一指点左轨「定时」→ 不再移动', landscape,
      setup: (t) => flingHeld(t, const Offset(800, 400)),
      act: (t, held) async {
        await rail(t, '定时');
        await framesThenLift(t, held);
      },
      overlay: false, focus: null, sameList: false, backToChat: true),
  HandoverCase('portrait-open-wheel-trackpad', '竖屏：浮层开着 → 在被遮的对话上滚滚轮、用触控板滑动', portrait,
      setup: (t) async {
        await openOverlay(t);
        return null;
      },
      act: (t, _) async {
        await wheelOverTranscript(t);
        await t.pump();
        await trackpadOverTranscript(t);
      },
      overlay: true, focus: 'chat input'),
];

/// A point on the conversation list, docked (landscape) or in the overlay (portrait).
const dockListPoint = Offset(180, 420);

/// A point of the chat to the right of the portrait overlay: covered by the scrim while the overlay is out.
const coveredTranscriptPoint = Offset(600, 500);

Future<void> wheelOverTranscript(WidgetTester tester) async {
  final mouse = TestPointer(40, PointerDeviceKind.mouse);
  await tester.sendEventToBinding(mouse.hover(coveredTranscriptPoint));
  await tester.sendEventToBinding(mouse.scroll(const Offset(0, -300)));
}

Future<void> trackpadOverTranscript(WidgetTester tester) async {
  final pad = TestPointer(41, PointerDeviceKind.trackpad);
  await tester.sendEventToBinding(pad.panZoomStart(coveredTranscriptPoint));
  await tester.sendEventToBinding(pad.panZoomUpdate(coveredTranscriptPoint, pan: const Offset(0, 120)));
  await tester.sendEventToBinding(pad.panZoomUpdate(coveredTranscriptPoint, pan: const Offset(0, 300)));
  await tester.sendEventToBinding(pad.panZoomEnd());
}


void main() {

  Future<Map<String, dynamic>> longChat(FakeBackend fake) async {
    final chat = fake.conversation('coderfleet', '检查横屏动效');
    for (var turn = 0; turn < 8; turn++) {
      fake.addTurn(chat['id'], {'prompt': '第 $turn 轮：看一下横屏的收展', 'answer': '第 $turn 轮的回答。\n\n${'这一段用来把对话撑长，好测滚动位置。' * 8}'});
    }
    return chat;
  }

  testWidgets('landscape: docked list narrows over ~200ms, reverses mid-way, keeps chat state', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final field = find.byType(TextField);
    await tester.enterText(field, '收展时别丢');
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    final transcript = find.descendant(of: find.byType(ChatScreen), matching: find.byType(Scrollable)).first;
    final position = tester.state<ScrollableState>(transcript).position;
    position.jumpTo(position.maxScrollExtent / 2);
    await tester.pump();
    final offset = position.pixels;
    final fieldLeft = tester.getTopLeft(field).dx;
    final rail = tester.getRect(find.byType(WorkspaceRail));
    expect(dockWidth(tester), 264);

    // Collapse: the list narrows and the main pane follows, frame by frame.
    await frame(tester, 0, 'landscape-collapse-000ms');
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 60, 'landscape-collapse-060ms');
    final midway = dockWidth(tester);
    expect(midway, inExclusiveRange(0, 264));
    expect(tester.getTopLeft(field).dx, inExclusiveRange(fieldLeft - 264, fieldLeft));
    // The button already says what it does next and can be pressed again at once.
    expect(find.byTooltip('打开侧栏').hitTestable(), findsOneWidget);
    // The list no longer takes taps while it goes.
    expect(find.text('全部项目').hitTestable(), findsNothing);
    await frame(tester, 60, 'landscape-collapse-120ms');
    await frame(tester, 140, 'landscape-collapse-260ms');
    expect(find.byType(OverflowBox).hitTestable(), findsNothing);
    expect(tester.getTopLeft(field).dx, lessThan(fieldLeft));
    expect(tester.getRect(find.byType(WorkspaceRail)), rail);

    // Reopen and turn around mid-way: it goes back from where it was, no jump.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 70, 'landscape-expand-070ms');
    final opening = dockWidth(tester);
    expect(opening, inExclusiveRange(0, 264));
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 16);
    expect(dockWidth(tester), closeTo(opening, 40));
    await frame(tester, 300);
    expect(find.byType(OverflowBox).hitTestable(), findsNothing);
    // And open again to the end.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 300, 'landscape-expand-done');
    expect(dockWidth(tester), 264);
    expect(tester.getTopLeft(field).dx, fieldLeft);
    expect(tester.getRect(find.byType(WorkspaceRail)), rail);

    // Same chat, same draft, same scroll position, focus kept.
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    expect(find.text('收展时别丢'), findsOneWidget);
    expect(position.pixels, offset);
    expect(tester.widget<EditableText>(find.descendant(of: field, matching: find.byType(EditableText))).focusNode.hasFocus, isTrue);

    // ⌘\ drives the same motion.
    await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    await frame(tester, 1);
    await frame(tester, 80);
    expect(dockWidth(tester), inExclusiveRange(0, 264));
    await frame(tester, 300);
    expect(find.byTooltip('打开侧栏'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('portrait: overlay slides from the rail edge with a fading scrim; closing never blocks the page', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    await tester.enterText(find.byType(TextField), '浮层后面的草稿');
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    final rail = tester.getRect(find.byType(WorkspaceRail));
    ColoredBox? scrim() => tester
        .widgetList<ColoredBox>(find.byType(ColoredBox))
        .where((box) => box.color.r == 0 && box.color.g == 0 && box.color.b == 0 && box.color.a > 0 && box.color.a < .3)
        .firstOrNull;

    // The toolbar button's place, (82, 28) here: every tap below on the toggle goes to this same point.
    final button = tester.getCenter(find.byTooltip('打开侧栏'));
    expect(button, const Offset(54 + 28, 28));
    Offset toggleAt() => tester.getCenter(find.byType(SidebarToggle).hitTestable());

    await frame(tester, 0, 'portrait-open-000ms');
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 50, 'portrait-open-050ms');
    final left = tester.getTopLeft(overlayList).dx;
    expect(left, inExclusiveRange(54 - 286, 54));
    expect(scrim()!.color.a, inExclusiveRange(0, .22));
    await frame(tester, 60, 'portrait-open-110ms');
    await frame(tester, 200, 'portrait-open-done');
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(scrim()!.color.a, closeTo(.22, .001));
    expect(tester.getRect(find.byType(WorkspaceRail)), rail);
    // Fully out: the one toggle is still at the toolbar's place, above the list, and says it closes.
    expect(find.byTooltip('收起侧栏'), findsOneWidget);
    expect(toggleAt(), button);
    expect(find.byTooltip('收起侧栏').hitTestable(at: Alignment.center), findsOneWidget);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/portrait-open-button.png');

    // The same button at the same place closes it, with the slide.
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 60, 'portrait-button-close-060ms');
    expect(tester.getTopLeft(overlayList).dx, inExclusiveRange(54 - 286, 54));
    expect(toggleAt(), button);
    await frame(tester, 300, 'portrait-button-close-done');
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    expect(find.byTooltip('打开侧栏'), findsOneWidget);
    expect(tester.getCenter(find.byTooltip('打开侧栏')), button);

    // Open, and at 60ms (the list already over the toolbar) tap the same point: it turns back and stays closed.
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 60);
    expect(tester.getTopLeft(overlayList).dx + 286, greaterThan(button.dx + 24));
    expect(toggleAt(), button);
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 400);
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    expect(find.text('浮层后面的草稿').hitTestable(), findsOneWidget);

    await tester.tapAt(button);
    await settle(tester);

    // Tap the scrim: it fades as the list slides back; mid-way the page already takes taps and keys.
    await tester.tapAt(const Offset(600, 500));
    await frame(tester, 1);
    await frame(tester, 60, 'portrait-close-060ms');
    expect(tester.getTopLeft(overlayList).dx, inExclusiveRange(54 - 286, 54));
    expect(find.text('浮层后面的草稿').hitTestable(), findsOneWidget);
    expect(find.text('全部项目').hitTestable(), findsNothing);
    await frame(tester, 300, 'portrait-close-done');
    expect(scrim(), isNull);
    expect(overlayPanel, findsNothing);

    // Rapid taps on the same point, 40ms apart: five from closed end open, four more end open again; nothing left behind.
    for (var tap = 0; tap < 5; tap++) {
      await tester.tapAt(button);
      await frame(tester, 1);
      await frame(tester, 40);
    }
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(find.byTooltip('收起侧栏'), findsOneWidget);
    for (var tap = 0; tap < 4; tap++) {
      await tester.tapAt(button);
      await frame(tester, 1);
      await frame(tester, 40);
    }
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    // The scrim still closes it too.
    await tester.tapAt(const Offset(600, 500));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    // Escape closes it the same way.
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await frame(tester, 1);
    await frame(tester, 60);
    expect(overlayPanel, findsOneWidget);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    expect(find.text('浮层后面的草稿'), findsOneWidget);

    // Opening, then rotating mid-slide: the overlay and scrim go at once, the docked list shows.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 80);
    tester.view.physicalSize = const Size(1133, 744);
    await frame(tester, 1);
    await frame(tester, 16);
    expect(scrim(), isNull);
    expect(overlayPanel, findsNothing);
    expect(find.text('浮层后面的草稿').hitTestable(), findsOneWidget);
    await settle(tester);
    expect(dockWidth(tester), 264);

    // Picking a conversation in the overlay closes it with the slide.
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    await tester.tap(find.descendant(of: overlayPanel, matching: find.text('另一个对话')));
    await frame(tester, 1);
    await frame(tester, 60);
    expect(find.text('全部项目').hitTestable(), findsNothing);
    await settle(tester);
    expect(overlayPanel, findsNothing);
    expect(scrim(), isNull);
    await teardown(tester);
  });

  testWidgets('portrait keyboard: Tab to the toggle, Space opens and closes, focus stays on the toggle', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final field = find.byType(TextField);
    await tester.enterText(field, '键盘收展');
    final fields = field.evaluate().length;
    final button = tester.getCenter(find.byTooltip('打开侧栏'));
    bool? focusedToggle() =>
        FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<SidebarToggle>()?.floating;
    bool inputFocused() =>
        tester.widget<EditableText>(find.descendant(of: field.first, matching: find.byType(EditableText))).focusNode.hasFocus;
    Future<void> space() async {
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      await tester.pump(const Duration(milliseconds: 1));
    }

    void noSearch() {
      expect(field.evaluate().length, fields, reason: 'Space must not open the search sheet');
      expect(find.byType(ModalBarrier).hitTestable(), findsNothing);
    }

    // Tab until the toolbar toggle has the focus.
    for (var i = 0; i < 40 && focusedToggle() == null; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    expect(focusedToggle(), isFalse, reason: 'Tab reaches the toolbar toggle');

    // Space opens: the focus moves with the button to the copy floating above the overlay.
    await space();
    await frame(tester, 60, 'keyboard-open-060ms');
    expect(focusedToggle(), isTrue);
    await frame(tester, 240, 'keyboard-open-done');
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(focusedToggle(), isTrue);
    noSearch();
    // Space again closes it, and the focus comes back to the toolbar's button.
    await space();
    await frame(tester, 60, 'keyboard-close-060ms');
    expect(focusedToggle(), isTrue);
    await frame(tester, 300, 'keyboard-close-done');
    expect(overlayPanel, findsNothing);
    expect(focusedToggle(), isFalse);
    noSearch();

    // Mid-way reverses, both ways, keep the focus on whichever toggle is showing.
    await space();
    await frame(tester, 60);
    final opening = tester.getTopLeft(overlayList).dx;
    expect(opening, inExclusiveRange(54 - 286, 54));
    await space();
    await frame(tester, 16);
    // Turned around from where it was: a step of at most one fast frame, toward closed.
    expect(tester.getTopLeft(overlayList).dx, inInclusiveRange(opening - 60, opening));
    expect(focusedToggle(), isTrue);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(focusedToggle(), isFalse);
    noSearch();
    await space();
    await frame(tester, 300);
    await space();
    await frame(tester, 60);
    await space();
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(focusedToggle(), isTrue);
    noSearch();
    await space();
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(focusedToggle(), isFalse);
    noSearch();

    // Touch and the shortcut leave the focus in the chat input.
    await tester.tap(field.first);
    await tester.pump();
    expect(inputFocused(), isTrue);
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(inputFocused(), isTrue);
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(inputFocused(), isTrue);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(inputFocused(), isTrue);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(find.text('键盘收展'), findsOneWidget);

    // Rotating while the floating toggle has the keyboard focus: the focus lands on the toolbar's toggle.
    for (var i = 0; i < 40 && focusedToggle() == null; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    expect(focusedToggle(), isFalse);
    await space();
    await frame(tester, 300);
    expect(focusedToggle(), isTrue);
    tester.view.physicalSize = const Size(1133, 744);
    await tester.pump();
    await tester.pump();
    expect(overlayPanel, findsNothing);
    expect(focusedToggle(), isFalse);
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    await tester.tap(field.first);
    await tester.pump();

    // Another rail page while the overlay is out: it goes at once with the page it was for.
    final rail = find.byType(WorkspaceRail);
    await tester.tapAt(button);
    await frame(tester, 1);
    await frame(tester, 60);
    expect(overlayPanel, findsOneWidget);
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('定时')));
    await frame(tester, 0);
    expect(overlayPanel, findsNothing);
    await settle(tester);
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('对话')));
    await frame(tester, 0);
    expect(overlayPanel, findsNothing);
    await settle(tester);
    expect(overlayPanel, findsNothing);
    // Back on the full-page list, which is the list itself: no toggle to slide it over again.
    expect(find.byType(SidebarToggle), findsNothing);
    await teardown(tester);
  });

  testWidgets('landscape: a rail page switch ends the dock motion; the new list is at its width at once', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    final rail = find.byType(WorkspaceRail);
    final main = find.byType(SectionFade);
    Future<void> pick(String tooltip) => tester.tap(find.descendant(of: rail, matching: find.byTooltip(tooltip)));

    // Collapsed, then 40ms into expanding, 领航: its list is at 264 on the first frame and stays there.
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(dockWidth(tester), 0);
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 40, 'switch-expand-040ms');
    expect(dockWidth(tester), inExclusiveRange(0, 264));
    await pick('领航');
    // The first frame of 领航 already has the column at its full 264 (领航 hands its own list over one
    // frame later; its column keeps the place meanwhile), and the main pane does not move after.
    await frame(tester, 0, 'switch-lead-000ms');
    expect(dockWidth(tester), 264);
    final left = tester.getTopLeft(main).dx;
    expect(left, 54 + 264);
    for (final step in [16, 16, 32, 64, 120]) {
      await frame(tester, step);
      expect(dockWidth(tester), 264);
      expect(tester.getTopLeft(main).dx, left);
    }
    await settle(tester);

    // A plain switch with the list docked: no frame without the column either.
    await pick('对话');
    await settle(tester);
    await pick('领航');
    await frame(tester, 0);
    expect(dockWidth(tester), 264);
    expect(tester.getTopLeft(main).dx, 54 + 264);
    await frame(tester, 16);
    expect(dockWidth(tester), 264);
    await settle(tester);
    // A page without a list closes the column on its first frame, with no toggle and nothing of the old list.
    await pick('对话');
    await settle(tester);
    await pick('定时');
    await frame(tester, 0);
    expect(dockWidth(tester), 0);
    expect(tester.getTopLeft(main).dx, 54);
    expect(find.byType(SidebarToggle), findsNothing);
    await frame(tester, 16);
    expect(dockWidth(tester), 0);
    await settle(tester);

    // Back on 对话: 40ms into a collapse, 定时 and quickly back to 对话. No width left in flight either way.
    await pick('对话');
    await settle(tester);
    expect(dockWidth(tester), 264);
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 40);
    expect(dockWidth(tester), inExclusiveRange(0, 264));
    await pick('定时');
    await frame(tester, 0);
    expect(dockWidth(tester), 0);
    await frame(tester, 30);
    await pick('对话');
    await frame(tester, 0, 'switch-back-chat-000ms');
    expect(dockWidth(tester), 0);
    expect(tester.getTopLeft(main).dx, 54);
    for (final step in [16, 32, 64, 120]) {
      await frame(tester, step);
      expect(dockWidth(tester), 0);
      expect(tester.getTopLeft(main).dx, 54);
    }
    // And mid-expand: 定时, then 对话 lands with the list fully open.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 40);
    expect(dockWidth(tester), inExclusiveRange(0, 264));
    await pick('定时');
    await frame(tester, 30);
    await pick('对话');
    await frame(tester, 0);
    expect(dockWidth(tester), 264);
    for (final step in [16, 32, 64, 120]) {
      await frame(tester, step);
      expect(dockWidth(tester), 264);
    }
    // A fold on the same page still reverses continuously.
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 70);
    final closing = dockWidth(tester);
    expect(closing, inExclusiveRange(0, 264));
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 16);
    expect(dockWidth(tester), closeTo(closing, 40));
    await frame(tester, 300);
    expect(dockWidth(tester), 264);

    // 领航 whose board does not come (the backend unreachable): its column holds only until 领航 has said it has
    // no list, then closes, instead of staying an empty pane.
    fake.leadDown = http.Response('offline', 502);
    await pick('领航');
    await frame(tester, 0);
    expect(dockWidth(tester), 264);
    await settle(tester);
    expect(dockWidth(tester), 0);
    expect(find.byType(SidebarToggle), findsNothing);
    fake.leadDown = null;
    await teardown(tester);
  });

  testWidgets('mouse click on the toggle keeps the chat input focused and typing goes on in the same draft', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    for (final size in const [Size(1133, 744), Size(744, 1133)]) {
      tester.view.physicalSize = size;
      final fake = FakeBackend();
      await longChat(fake);
      await pumpApp(tester, fake);
      await tester.tap(find.text('检查横屏动效').first);
      await settle(tester);
      final field = find.byType(TextField);
      await tester.enterText(field, '鼠标收展');
      bool inputFocused() =>
          tester.widget<EditableText>(find.descendant(of: field.first, matching: find.byType(EditableText))).focusNode.hasFocus;
      expect(inputFocused(), isTrue);
      // Click (mouse) the toggle to fold or open, then again to undo it: the input keeps the focus throughout.
      // (In landscape the toolbar moves with the main pane, so the button is looked up each time.)
      final landscape = size.width > 900;
      for (final round in [0, 1]) {
        await tester.tapAt(tester.getCenter(find.byType(SidebarToggle).hitTestable()), kind: PointerDeviceKind.mouse);
        await frame(tester, 1);
        await frame(tester, 60);
        expect(inputFocused(), isTrue, reason: '$size, 60ms after a mouse click');
        await frame(tester, 300);
        expect(inputFocused(), isTrue, reason: '$size, after the motion');
        // The click did what it says: folded / opened, then back.
        final listShown = landscape ? dockWidth(tester) == 264 : overlayPanel.evaluate().isNotEmpty;
        expect(listShown, landscape ? round == 1 : round == 0);
      }
      // Typing goes on into the same draft.
      expect(tester.testTextInput.hasAnyClients, isTrue);
      tester.testTextInput.enterText('鼠标收展，接着打字');
      await tester.pump();
      expect(find.text('鼠标收展，接着打字'), findsOneWidget);
      await teardown(tester);
    }
  });

  testWidgets('landscape 领航: the column waits at its width for the first answer, then shows or closes', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    final rail = find.byType(WorkspaceRail);
    final main = find.byType(SectionFade);
    Future<void> pick(String tooltip) => tester.tap(find.descendant(of: rail, matching: find.byTooltip(tooltip)));
    final listText = find.text('全部频道');
    final chatList = find.text('全部项目');

    // Slow success: the column stays at 264, empty, the main pane in place, until the board is in; then the list shows there.
    var gate = Completer<void>();
    fake.leadChangesGate = gate.future;
    await pick('领航');
    for (final step in [0, 16, 16, 32, 100, 400, 1000]) {
      await frame(tester, step);
      expect(dockWidth(tester), 264, reason: 'waiting, +${step}ms');
      expect(tester.getTopLeft(main).dx, 54 + 264);
      expect(chatList, findsNothing, reason: 'no list of the page left behind');
      expect(listText, findsNothing);
    }
    gate.complete();
    fake.leadChangesGate = null;
    await frame(tester, 0);
    await frame(tester, 16);
    await frame(tester, 16);
    expect(listText, findsOneWidget);
    expect(dockWidth(tester), 264);
    expect(tester.getTopLeft(main).dx, 54 + 264);
    await settle(tester);
    expect(dockWidth(tester), 264);

    // First answer a failure: the column waits, then closes.
    await pick('对话');
    await settle(tester);
    gate = Completer<void>();
    fake.leadChangesGate = gate.future;
    fake.leadDown = http.Response('offline', 502);
    await pick('领航');
    await frame(tester, 0);
    await frame(tester, 300);
    expect(dockWidth(tester), 264);
    gate.complete();
    fake.leadChangesGate = null;
    await settle(tester);
    expect(dockWidth(tester), 0);
    expect(tester.getTopLeft(main).dx, 54);
    expect(find.byType(SidebarToggle), findsNothing);
    fake.leadDown = null;

    // Leaving before the answer: the late answer changes nothing on the page now shown.
    await pick('对话');
    await settle(tester);
    expect(dockWidth(tester), 264);
    gate = Completer<void>();
    fake.leadChangesGate = gate.future;
    await pick('领航');
    await frame(tester, 0);
    await frame(tester, 100);
    await pick('对话');
    await frame(tester, 0);
    expect(dockWidth(tester), 264);
    expect(chatList, findsOneWidget);
    final chatLeft = tester.getTopLeft(main).dx;
    gate.complete();
    fake.leadChangesGate = null;
    for (final step in [0, 16, 32, 100]) {
      await frame(tester, step);
      expect(dockWidth(tester), 264);
      expect(chatList, findsOneWidget);
      expect(tester.getTopLeft(main).dx, chatLeft);
    }
    await settle(tester);
    await teardown(tester);
  });

  testWidgets('landscape: a second tap at the first tap\'s point mid-motion turns the dock back, never hits the list', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedDemo();
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    final dock = find.byKey(const ValueKey('context-dock'));
    Color? tab(String label) =>
        tester.widget<Text>(find.descendant(of: dock, matching: find.text(label)).first).style?.color;
    List<Color?> tabs() => [for (final label in ['全部', '领航派发', '我发起的']) tab(label)];
    final catcher = find.byKey(const ValueKey('toggle-catcher'));

    // From collapsed: open at P, at 60ms tap P again (the button has moved with the main pane; P is over the list now).
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(dockWidth(tester), 0);
    final closedAt = tester.getCenter(find.byTooltip('打开侧栏'));
    await tester.tapAt(closedAt);
    await frame(tester, 1);
    await frame(tester, 60, 'same-point-expand-060ms');
    final opening = dockWidth(tester);
    expect(opening, inExclusiveRange(0, 264));
    expect(tester.getCenter(find.byType(SidebarToggle)).dx, greaterThan(closedAt.dx + 100));
    final filters = tabs();
    // One keyboard entry only: whatever catches the second tap takes no focus.
    expect(find.byType(SidebarToggle), findsOneWidget);
    if (catcher.evaluate().isNotEmpty) expect(find.descendant(of: catcher, matching: find.byType(Focus)), findsNothing);
    await tester.tapAt(closedAt);
    await frame(tester, 16, 'same-point-expand-reversed-076ms');
    expect(dockWidth(tester), lessThanOrEqualTo(opening + 1));
    await frame(tester, 300);
    expect(dockWidth(tester), 0, reason: 'the second tap turned it back');
    expect(catcher, findsNothing);

    // From open: fold at Q, at 60ms tap Q again.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(dockWidth(tester), 264);
    final before = tabs();
    expect(before, filters, reason: 'no filter chosen by the second tap');
    final openAt = tester.getCenter(find.byTooltip('收起侧栏'));
    await tester.tapAt(openAt);
    await frame(tester, 1);
    await frame(tester, 60, 'same-point-collapse-060ms');
    final closing = dockWidth(tester);
    expect(closing, inExclusiveRange(0, 264));
    await tester.tapAt(openAt);
    await frame(tester, 16);
    expect(dockWidth(tester), greaterThanOrEqualTo(closing - 1));
    await frame(tester, 300);
    expect(dockWidth(tester), 264, reason: 'the second tap turned it back');
    expect(tabs(), before);
    expect(catcher, findsNothing);

    // Once still, the list's own controls take taps again, and the toolbar button is the toggle.
    await tester.tapAt(tester.getCenter(find.descendant(of: dock, matching: find.text('我发起的'))));
    await tester.pump();
    expect(tab('我发起的'), isNot(before[2]));
    await tester.tapAt(tester.getCenter(find.descendant(of: dock, matching: find.text('全部'))));
    await tester.pump();
    expect(tabs(), before);
    await tester.tapAt(openAt);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(dockWidth(tester), 0);
    await teardown(tester);
  });

  testWidgets('portrait: a mouse click on the scrim closes the overlay and the input keeps its focus and draft', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    await longChat(fake);
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final field = find.byType(TextField);
    await tester.enterText(field, '遮罩鼠标');
    bool inputFocused() =>
        tester.widget<EditableText>(find.descendant(of: field.first, matching: find.byType(EditableText))).focusNode.hasFocus;
    await tester.tapAt(tester.getCenter(find.byTooltip('打开侧栏')), kind: PointerDeviceKind.mouse);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(inputFocused(), isTrue);
    await tester.tapAt(const Offset(600, 500), kind: PointerDeviceKind.mouse);
    await frame(tester, 1);
    await frame(tester, 60, 'mouse-scrim-close-060ms');
    expect(overlayPanel, findsOneWidget, reason: 'still closing');
    expect(inputFocused(), isTrue, reason: 'mid-close');
    expect(tester.testTextInput.hasAnyClients, isTrue);
    await frame(tester, 300, 'mouse-scrim-close-done');
    expect(overlayPanel, findsNothing);
    expect(inputFocused(), isTrue, reason: 'after the close');
    expect(tester.testTextInput.hasAnyClients, isTrue);
    tester.testTextInput.enterText('遮罩鼠标，接着打字');
    await tester.pump();
    expect(find.text('遮罩鼠标，接着打字'), findsOneWidget);
    // A mouse click on the page itself (not the scrim) still takes the focus out of the input, as anywhere outside it.
    await tester.tapAt(const Offset(400, 400), kind: PointerDeviceKind.mouse);
    await tester.pump();
    expect(inputFocused(), isFalse);
    await teardown(tester);
  });

  testWidgets('portrait 领航: no toggle, overlay or scrim until its list is there; then it opens as usual', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    await pumpApp(tester, fake, openHistory: false);
    await settle(tester);
    final rail = find.byType(WorkspaceRail);
    Future<void> pick(String tooltip) => tester.tap(find.descendant(of: rail, matching: find.byTooltip(tooltip)));
    Future<void> shortcut() async {
      await tester.sendKeyDownEvent(LogicalKeyboardKey.controlLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.controlLeft);
      await frame(tester, 1);
      await frame(tester, 300);
    }

    void nothingToOpen(String when) {
      expect(find.byType(SidebarToggle), findsNothing, reason: when);
      expect(overlayPanel, findsNothing, reason: when);
    }

    var gate = Completer<void>();
    fake.leadChangesGate = gate.future;
    await pick('领航');
    await frame(tester, 0);
    nothingToOpen('waiting, first frame');
    await frame(tester, 200, 'portrait-lead-waiting');
    nothingToOpen('waiting');
    await shortcut();
    nothingToOpen('waiting, after ⌘\\');
    // Rotating while waiting: landscape keeps the column's place, portrait still has nothing to open.
    tester.view.physicalSize = const Size(1133, 744);
    await tester.pump();
    expect(dockWidth(tester), 264);
    tester.view.physicalSize = const Size(744, 1133);
    await tester.pump();
    await frame(tester, 16);
    nothingToOpen('waiting, rotated back');
    gate.complete();
    fake.leadChangesGate = null;
    await settle(tester);
    // The list is there: the toggle shows and opens it.
    expect(find.byType(SidebarToggle), findsOneWidget);
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 300, 'portrait-lead-open');
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(find.descendant(of: overlayPanel, matching: find.text('全部频道')), findsOneWidget);
    await tester.tapAt(const Offset(600, 500));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);

    // First answer a failure: nothing to open before or after.
    await pick('对话');
    await settle(tester);
    gate = Completer<void>();
    fake.leadChangesGate = gate.future;
    fake.leadDown = http.Response('offline', 502);
    await pick('领航');
    await frame(tester, 0);
    await frame(tester, 200);
    nothingToOpen('waiting for a failure');
    gate.complete();
    fake.leadChangesGate = null;
    await settle(tester);
    nothingToOpen('after the failure');
    await shortcut();
    nothingToOpen('after the failure, ⌘\\');
    fake.leadDown = null;
    await tester.pump(const Duration(seconds: 5));
    await settle(tester);
    await teardown(tester);
  });

  testWidgets('portrait keys with no control focused: ⌘\\ opens and closes, Escape closes; once per press', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    // Into the chat by touch only; nothing is clicked into or focused by hand.
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final layout = tester.element(find.byType(WorkspaceLayout));
    bool focusInside() {
      var inside = false;
      final focused = FocusManager.instance.primaryFocus?.context;
      if (focused == null) return false;
      (focused as Element).visitAncestorElements((e) => !(inside = e == layout));
      return inside;
    }

    expect(focusInside(), isFalse, reason: 'precondition: no control in the workspace has the focus');
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    Future<void> commandBackslash() async {
      await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
      await frame(tester, 1);
    }

    await commandBackslash();
    await frame(tester, 60, 'unfocused-cmd-open-060ms');
    expect(tester.getTopLeft(overlayList).dx, inExclusiveRange(54 - 286, 54));
    await frame(tester, 300, 'unfocused-cmd-open-done');
    expect(tester.getTopLeft(overlayList).dx, 54, reason: 'one press, one toggle');
    expect(focusInside(), isFalse, reason: 'the key did not move the focus');
    await commandBackslash();
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);

    // Opened by touch, closed by Escape with nothing focused.
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(focusInside(), isFalse, reason: 'precondition: a touch on the button focuses nothing');
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await frame(tester, 1);
    await frame(tester, 60, 'unfocused-escape-060ms');
    expect(tester.getTopLeft(overlayList).dx, inExclusiveRange(54 - 286, 54));
    await frame(tester, 300, 'unfocused-escape-done');
    expect(overlayPanel, findsNothing);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    // Escape with nothing open does nothing here.
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));

    // With the input focused, the same key still toggles once and the input keeps the focus.
    final field = find.byType(TextField);
    await tester.tap(field.first);
    await tester.pump();
    await commandBackslash();
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54, reason: 'one press, one toggle, focused case');
    expect(tester.widget<EditableText>(find.descendant(of: field.first, matching: find.byType(EditableText))).focusNode.hasFocus, isTrue);
    await commandBackslash();
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);

    // A sheet on top (search) keeps its own keys: ⌘\ there does not reach the workspace behind.
    await tester.tap(find.descendant(of: find.byType(WorkspaceRail), matching: find.byTooltip('搜索对话')));
    await settle(tester);
    expect(find.byType(ModalBarrier), findsWidgets);
    final barriers = find.byType(ModalBarrier).evaluate().length;
    FocusManager.instance.primaryFocus?.unfocus();
    await tester.pump();
    await commandBackslash();
    await frame(tester, 300);
    expect(overlayPanel, findsNothing, reason: 'not while a sheet is on top');
    expect(find.byType(ModalBarrier).evaluate().length, barriers);
    await teardown(tester);
  });

  testWidgets('phone width: ⌘\\ with nothing focused adds no list toggle', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    await longChat(fake);
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    await settle(tester);
    expect(find.byType(WorkspaceDrawer), findsNothing);
    expect(overlayPanel, findsNothing);
    await teardown(tester);
  });

  testWidgets('portrait: the floating toggle takes the toolbar button\'s whole 56×56 square, edges included', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    const edge = Offset(55, 28);
    final toolbarIcon = tester.getRect(find.byIcon(CupertinoIcons.sidebar_left));
    final floating = find.byWidgetPredicate((w) => w is SidebarToggle && w.floating);
    bool toggleHit() {
      final button = tester.renderObject(find.descendant(of: floating, matching: find.byType(IconButton)));
      return tester.hitTestOnBinding(edge).path.any((entry) => entry.target == button);
    }

    void oneToggle() {
      expect(find.byType(IconButton).hitTestable().evaluate().where((e) => (e.widget as IconButton).tooltip?.contains('侧栏') ?? false).length, 1);
      // The toolbar's SidebarToggle steps aside (builds nothing) while the overlay is out: one button, one focus stop.
      expect(find.byWidgetPredicate((w) => w is IconButton && (w.tooltip?.contains('侧栏') ?? false)), findsOneWidget,
          reason: 'one keyboard entry');
    }

    // Open at the edge point, at 60ms tap the same point again: the floating toggle takes it and turns back.
    await tester.tapAt(edge);
    await frame(tester, 1);
    await frame(tester, 60, 'edge-open-060ms');
    final opening = tester.getTopLeft(overlayList).dx;
    expect(opening, inExclusiveRange(54 - 286, 54));
    expect(toggleHit(), isTrue, reason: '(55, 28) is on the floating toggle, not the scrim or the list');
    oneToggle();
    expect(tester.getRect(find.descendant(of: floating, matching: find.byIcon(CupertinoIcons.sidebar_left))), toolbarIcon,
        reason: 'the icon stays where the toolbar draws it');
    await tester.tapAt(edge);
    await frame(tester, 16, 'edge-reversed-076ms');
    expect(tester.getTopLeft(overlayList).dx, inInclusiveRange(opening - 60, opening));
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));

    // Fully open, then the same edge point closes it with the slide (not the scrim: the toggle takes the tap).
    await tester.tapAt(edge);
    await frame(tester, 1);
    await frame(tester, 300, 'edge-open-done');
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(toggleHit(), isTrue);
    oneToggle();
    await tester.tapAt(edge);
    await frame(tester, 1);
    await frame(tester, 60, 'edge-close-060ms');
    expect(tester.getTopLeft(overlayList).dx, inExclusiveRange(54 - 286, 54));
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    expect(find.text('另一个对话'), findsNothing, reason: 'nothing in the list was picked');
    await teardown(tester);
  });

  testWidgets('portrait overlay out: Tab and Shift+Tab skip the covered main pane; Space there never acts behind the scrim', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    final field = find.byType(TextField);
    BuildContext? focused() => FocusManager.instance.primaryFocus?.context;
    bool inMain() => focused()?.findAncestorWidgetOfExactType<SectionFade>() != null;
    bool onToggle() => focused()?.findAncestorWidgetOfExactType<SidebarToggle>() != null;
    Future<void> tab({bool back = false}) async {
      if (back) await tester.sendKeyDownEvent(LogicalKeyboardKey.shiftLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      if (back) await tester.sendKeyUpEvent(LogicalKeyboardKey.shiftLeft);
      await tester.pump();
    }

    // The review's path: Tab to the toggle, Space opens, then Tab from 收起侧栏 and Space.
    for (var i = 0; i < 40 && !onToggle(); i++) {
      await tab();
    }
    expect(onToggle(), isTrue);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(find.byTooltip('收起侧栏'), findsOneWidget);
    await tab();
    expect(inMain(), isFalse, reason: 'Tab from 收起侧栏 does not reach the covered main pane (新对话)');
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await frame(tester, 300);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat), reason: 'the chat behind is still the one shown');
    expect(find.text('检查横屏动效'), findsWidgets);
    // That Space went to what Tab reached in the overlay (here the project picker of the list): Escape puts it
    // away again (or, when nothing opened, closes the overlay, which is opened again below).
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester);
    // Around the whole order, both ways: never into the main pane while the overlay is out.
    if (overlayPanel.evaluate().isEmpty) {
      await tester.tap(find.byTooltip('打开侧栏'));
      await frame(tester, 1);
      await frame(tester, 300);
    }
    for (final back in [false, true]) {
      for (var i = 0; i < 30; i++) {
        await tab(back: back);
        expect(inMain(), isFalse, reason: '${back ? 'Shift+Tab' : 'Tab'} #${i + 1} with the overlay out');
      }
    }
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    // Closed again: the main pane is back in the Tab order.
    await tester.tapAt(const Offset(600, 500));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    var reached = false;
    for (var i = 0; i < 40 && !reached; i++) {
      await tab();
      reached = inMain();
    }
    expect(reached, isTrue, reason: 'Tab reaches the main pane once the overlay is closed');

    // An input focused before the overlay opens keeps its focus and its connection; typing goes on.
    await tester.tap(field.first);
    await tester.pump();
    tester.testTextInput.enterText('浮层打开前的草稿');
    await tester.pump();
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    final input = tester.widget<EditableText>(find.descendant(of: field.first, matching: find.byType(EditableText))).focusNode;
    expect(input.hasFocus, isTrue);
    expect(tester.testTextInput.hasAnyClients, isTrue);
    tester.testTextInput.enterText('浮层打开前的草稿，接着写');
    await tester.pump();
    expect(find.text('浮层打开前的草稿，接着写'), findsOneWidget);
    await tester.tapAt(const Offset(600, 500));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(input.hasFocus, isTrue);
    await teardown(tester);
  });

  testWidgets('portrait overlay: the list keeps its scroll position across close and open; closed, it takes nothing', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    for (var i = 0; i < 80; i++) {
      fake.conversation('coderfleet', '长列表对话 $i');
    }
    await pumpApp(tester, fake);
    await settle(tester);
    final rail = find.byType(WorkspaceRail);
    Future<void> pick(String tooltip) => tester.tap(find.descendant(of: rail, matching: find.byTooltip(tooltip)));
    // Into a chat by touch from the rail's list page, then the overlay.
    await tester.tap(find.text('长列表对话 79').first);
    await settle(tester);
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    ScrollPosition listPosition() =>
        tester.state<ScrollableState>(find.descendant(of: overlayPanel, matching: find.byType(Scrollable)).first).position;
    Future<void> toggle() async {
      await tester.tap(find.byType(SidebarToggle).hitTestable());
      await frame(tester, 1);
    }

    await toggle();
    await frame(tester, 300);
    listPosition().jumpTo(580);
    await tester.pump();
    expect(listPosition().pixels, 580);
    if (shots.isNotEmpty) await screenshot(tester, '$shots/scroll-open-580.png');
    await toggle();
    await frame(tester, 400, 'scroll-closed');
    expect(overlayPanel, findsNothing);
    // Closed: the list is kept (offstage) but nothing of it takes a tap, the focus or a key.
    final keptRows = find.descendant(
        of: find.byKey(const ValueKey('context-overlay'), skipOffstage: false),
        matching: find.textContaining('长列表对话', skipOffstage: false));
    expect(keptRows, findsWidgets);
    expect(keptRows.hitTestable(), findsNothing);
    await tester.tapAt(const Offset(200, 600));
    await tester.pump();
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    for (var i = 0; i < 30; i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
      var inClosedList = false;
      FocusManager.instance.primaryFocus?.context?.visitAncestorElements(
          (element) => !(inClosedList = element.widget.key == const ValueKey('context-overlay')));
      expect(inClosedList, isFalse, reason: 'Tab #${i + 1} reached the closed list');
    }
    // Open again: the same place in the same list.
    await toggle();
    await frame(tester, 60, 'scroll-reopen-060ms');
    await frame(tester, 300, 'scroll-reopen-done');
    expect(listPosition().pixels, 580, reason: 'same list, same scroll offset');
    expect(find.descendant(of: overlayPanel, matching: find.textContaining('长列表对话')).hitTestable(), findsWidgets);
    await toggle();
    await frame(tester, 300);
    // Another page's list starts at its own top, not at this offset.
    await pick('领航');
    await settle(tester);
    await toggle();
    await frame(tester, 300);
    expect(listPosition().pixels, 0, reason: 'another list does not take the offset');
    await toggle();
    await frame(tester, 300);
    await teardown(tester);
  });

  testWidgets('held ⌘\\: one turn per press, with a control focused and with nothing focused; released, it turns back', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    for (final size in const [Size(744, 1133), Size(1133, 744)]) {
      for (final inputFocused in [false, true]) {
        tester.view.physicalSize = size;
        final fake = FakeBackend();
        await longChat(fake);
        await pumpApp(tester, fake);
        await tester.tap(find.text('检查横屏动效').first);
        await settle(tester);
        final field = find.byType(TextField);
        if (inputFocused) {
          await tester.tap(field.first);
          await tester.pump();
        }
        final where = '$size, ${inputFocused ? 'input focused' : 'nothing focused'}';
        final landscape = size.width > 900;
        double shown() => landscape ? dockWidth(tester) / 264 : (overlayPanel.evaluate().isEmpty ? 0 : (tester.getTopLeft(overlayList).dx + 232) / 286);
        final start = shown();
        await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
        // First press: turns once.
        await tester.sendKeyDownEvent(LogicalKeyboardKey.backslash);
        await frame(tester, 1);
        await frame(tester, 300);
        final turned = shown();
        expect((turned - start).abs(), closeTo(1, .01), reason: '$where: first press turns it');
        // Held: the repeats change nothing.
        for (var repeat = 0; repeat < 5; repeat++) {
          await tester.sendKeyRepeatEvent(LogicalKeyboardKey.backslash);
          await frame(tester, 1);
          await frame(tester, 60);
          expect(shown(), closeTo(turned, .01), reason: '$where: held, repeat ${repeat + 1}');
        }
        await tester.sendKeyUpEvent(LogicalKeyboardKey.backslash);
        await frame(tester, 300);
        expect(shown(), closeTo(turned, .01), reason: '$where: released');
        // Pressed again after the release: turns back.
        await tester.sendKeyDownEvent(LogicalKeyboardKey.backslash);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.backslash);
        await frame(tester, 1);
        await frame(tester, 300);
        expect(shown(), closeTo(start, .01), reason: '$where: second press turns it back');
        await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
        await tester.pump();
        if (inputFocused) {
          expect(tester.widget<EditableText>(find.descendant(of: field.first, matching: find.byType(EditableText))).focusNode.hasFocus, isTrue);
          tester.testTextInput.enterText('按住快捷键后照常打字');
          await tester.pump();
          expect(find.text('按住快捷键后照常打字'), findsOneWidget, reason: '$where: typing goes on');
        }
        await teardown(tester);
      }
    }
  });

  testWidgets('portrait: a focused background button hands its focus to the overlay; Space never opens its menu', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    BuildContext? focused() => FocusManager.instance.primaryFocus?.context;
    bool onOptions() => focused()?.findAncestorWidgetOfExactType<PopupMenuButton<String>>()?.tooltip == '对话选项';
    bool inMain() => focused()?.findAncestorWidgetOfExactType<SectionFade>() != null;
    bool onFloating() => focused()?.findAncestorWidgetOfExactType<SidebarToggle>()?.floating ?? false;
    final menu = find.text('重命名');
    Future<void> commandBackslash() async {
      await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
      await frame(tester, 1);
    }

    // Tab to 对话选项, ⌘\, Space: the review's path.
    for (var i = 0; i < 40 && !onOptions(); i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    expect(onOptions(), isTrue, reason: 'Tab reaches 对话选项');
    if (shots.isNotEmpty) await screenshot(tester, '$shots/options-focused-before.png');
    await commandBackslash();
    await frame(tester, 60, 'options-cmd-open-060ms');
    expect(inMain(), isFalse, reason: 'the focus left the covered button as the overlay came');
    expect(onFloating(), isTrue, reason: 'it went to the overlay\'s toggle');
    await frame(tester, 300, 'options-cmd-open-done');
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(onFloating(), isTrue);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await frame(tester, 1);
    await frame(tester, 300, 'options-space-after');
    expect(menu, findsNothing, reason: 'Space did not open the menu behind the scrim');
    expect(find.text('交给领航'), findsNothing);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    // Space was on the overlay's toggle: it closed the overlay, the focus back on the toolbar's toggle.
    expect(overlayPanel, findsNothing);
    expect(focused()?.findAncestorWidgetOfExactType<SidebarToggle>()?.floating, isFalse);
    // Closed: the main pane works as before, the menu opens from its button.
    await tester.tap(find.byTooltip('对话选项'));
    await settle(tester);
    expect(menu, findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester);
    expect(menu, findsNothing);

    // ⌘\ and Space in the same event batch, no frame between: Space still lands nowhere behind the scrim.
    for (var i = 0; i < 40 && !onOptions(); i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    expect(onOptions(), isTrue, reason: 'Tab reaches 对话选项 again');
    await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    expect(inMain(), isFalse, reason: 'the covered button let go of the focus before any frame');
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(menu, findsNothing, reason: 'a Space in the same batch as ⌘\\ did not open the menu');
    expect(find.text('交给领航'), findsNothing);
    expect(tester.getTopLeft(overlayList).dx, 54, reason: 'that Space hit nothing, the overlay stays out');
    expect(onFloating(), isTrue);
    await commandBackslash();
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);

    // The chat input focused before: it keeps the focus and the connection, typing goes on.
    final field = find.byType(TextField);
    await tester.tap(field.first);
    await tester.pump();
    tester.testTextInput.enterText('输入框里的草稿');
    await tester.pump();
    await commandBackslash();
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(tester.widget<EditableText>(find.descendant(of: field.first, matching: find.byType(EditableText))).focusNode.hasFocus, isTrue);
    expect(tester.testTextInput.hasAnyClients, isTrue);
    tester.testTextInput.enterText('输入框里的草稿，接着写');
    await tester.pump();
    expect(find.text('输入框里的草稿，接着写'), findsOneWidget);
    await commandBackslash();
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    await teardown(tester);
  });

  testWidgets('portrait: while the overlay is out the covered main pane offers no semantics actions; the overlay does', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    final semantics = tester.ensureSemantics();
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    final chat = tester.state<State<ChatScreen>>(find.byType(ChatScreen));
    // A tooltip is the node's tooltip (or its label): match either.
    SemanticsFinder named(Pattern name) => find.semantics.byPredicate((node) {
          final data = node.getSemanticsData();
          return name.allMatches(data.tooltip).isNotEmpty || name.allMatches(data.label).isNotEmpty;
        }, describeMatch: (_) => 'semantics named $name');
    final options = named('对话选项');
    final menu = find.text('重命名');
    final log = <String>[];
    void note(String when) {
      final nodes = options.evaluate().toList();
      final actions = nodes.map((n) => n.getSemanticsData().hasAction(SemanticsAction.tap)).toList();
      final overlayToggle = named('收起侧栏').evaluate().where((n) => n.getSemanticsData().hasAction(SemanticsAction.tap)).length;
      final overlayRow = named('另一个对话').evaluate().where((n) => n.getSemanticsData().hasAction(SemanticsAction.tap)).length;
      log.add('$when: 对话选项 nodes=${nodes.length} tap=$actions; 收起侧栏 tap nodes=$overlayToggle; overlay row 另一个对话 tap nodes=$overlayRow');
    }

    // Before: the button offers its tap.
    note('before');
    expect(options, findsOne);
    expect(options.evaluate().single.getSemanticsData().hasAction(SemanticsAction.tap), isTrue);
    await tester.tap(find.byTooltip('打开侧栏'));
    await frame(tester, 1);
    await frame(tester, 60);
    note('opening, 60ms');
    expect(options, findsNothing, reason: 'covered: not in the semantics tree while the overlay comes');
    await frame(tester, 300);
    note('open');
    expect(options, findsNothing, reason: 'covered: no semantics node, so no action to perform');
    // The overlay's own controls stay accessible.
    expect(named('收起侧栏'), findsOne);
    expect(named('收起侧栏').evaluate().single.getSemanticsData().hasAction(SemanticsAction.tap), isTrue);
    expect(named('另一个对话'), findsAtLeast(1));
    // Any tap action left in the tree: none of them opens the menu behind the scrim.
    for (final node in find.semantics.byAction(SemanticsAction.tap).evaluate().toList()) {
      final data = node.getSemanticsData();
      if ('${data.label} ${data.tooltip}'.contains('对话选项')) fail('对话选项 still offers a tap while covered');
    }
    // Close through the overlay's own accessible toggle.
    tester.semantics.tap(named('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    note('closed');
    expect(options, findsOne);
    expect(options.evaluate().single.getSemanticsData().hasAction(SemanticsAction.tap), isTrue);
    // Closed: the action works again.
    tester.semantics.tap(options);
    await settle(tester);
    expect(menu, findsOneWidget);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester);
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    if (shots.isNotEmpty) File('$shots/semantics-log.txt').writeAsStringSync('${log.join('\n')}\n');
    debugPrint('SEMANTICS ${log.join(' | ')}');
    semantics.dispose();
    await teardown(tester);
  });

  /// Opens 检查横屏动效 at [size] with a draft typed in its input; returns the chat screen's state.
  Future<State<ChatScreen>> openWithDraft(WidgetTester tester, Size size, String draft) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    fake.conversation('reminis-app', '另一个对话');
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    await tester.tap(find.byType(TextField).first);
    await tester.pump();
    tester.testTextInput.enterText(draft);
    await tester.pump();
    return tester.state<State<ChatScreen>>(find.byType(ChatScreen));
  }

  BuildContext? focused() => FocusManager.instance.primaryFocus?.context;

  /// The focus is on the list row of [name] (the row itself or a control inside it).
  bool focusOnRow(String name) {
    final at = FocusManager.instance.primaryFocus?.context;
    if (at == null) return false;
    // Inside one of the lists, not a scope above the whole page.
    var inList = false;
    at.visitAncestorElements((e) => !(inList = e.widget.key == const ValueKey('context-dock') || e.widget.key == const ValueKey('context-overlay')));
    if (!inList) return false;
    for (final text in find.text(name, skipOffstage: false).evaluate()) {
      var inside = false;
      text.visitAncestorElements((e) => !(inside = e == at));
      if (inside) return true;
    }
    return false;
  }

  Future<void> tabToRow(WidgetTester tester, String name) async {
    for (var i = 0; i < 60 && !focusOnRow(name); i++) {
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    expect(focusOnRow(name), isTrue, reason: 'Tab reaches the row of $name');
  }

  Future<void> commandBackslash(WidgetTester tester) async {
    await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
    await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
  }

  bool inputFocused(WidgetTester tester) =>
      tester.widget<EditableText>(find.descendant(of: find.byType(TextField).first, matching: find.byType(EditableText))).focusNode.hasFocus;

  testWidgets('landscape: ⌘\\ folding the list from a focused row, then Space at once, does not open that row', (tester) async {
    const draft = '收起时别切走';
    final chat = await openWithDraft(tester, const Size(1133, 744), draft);
    expect(dockWidth(tester), 264);
    await tabToRow(tester, '另一个对话');
    // ⌘\ and Space with no frame between them.
    await commandBackslash(tester);
    expect(focusOnRow('另一个对话'), isFalse, reason: 'the row let go of the focus as the fold began, before any frame');
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(dockWidth(tester), 0, reason: 'folded');
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat), reason: 'still the same chat');
    expect(find.text(draft), findsOneWidget, reason: 'its draft untouched');
    expect(focused()?.findAncestorWidgetOfExactType<SidebarToggle>(), isNotNull, reason: 'the focus went to the toggle');
    // Unfolded again: the rows are there for the keyboard as before, Space on one opens it.
    await commandBackslash(tester);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(dockWidth(tester), 264);
    await tabToRow(tester, '另一个对话');
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await settle(tester);
    expect(find.text('另一个对话'), findsWidgets);
    expect(find.text(draft), findsNothing, reason: 'the other chat is shown now');
    // The chat input focused: folding leaves it its focus and connection.
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    await tester.tap(find.byType(TextField).first);
    await tester.pump();
    await commandBackslash(tester);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(dockWidth(tester), 0);
    expect(inputFocused(tester), isTrue);
    expect(tester.testTextInput.hasAnyClients, isTrue);
    await teardown(tester);
  });

  testWidgets('portrait: Escape closing the overlay from a focused row, then Space at once, does not open that row', (tester) async {
    const draft = '收起时别切走';
    final chat = await openWithDraft(tester, const Size(744, 1133), draft);
    await commandBackslash(tester);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    expect(inputFocused(tester), isTrue, reason: 'the input kept its focus as the overlay opened');
    await tabToRow(tester, '另一个对话');
    if (shots.isNotEmpty) await screenshot(tester, '$shots/row-focused-before-escape.png');
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    expect(focusOnRow('另一个对话'), isFalse, reason: 'the row let go of the focus as the overlay began to close');
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing, reason: 'closed');
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    expect(find.text(draft), findsOneWidget);
    // Opened again: Space on a row opens it.
    await commandBackslash(tester);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    await tabToRow(tester, '另一个对话');
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await settle(tester);
    expect(find.text(draft), findsNothing, reason: 'the other chat is shown now');
    await teardown(tester);
  });

  testWidgets('portrait: a tap on the first frame of the opening lands on the scrim, not on the page behind it', (tester) async {
    const draft = '首帧不点穿';
    final chat = await openWithDraft(tester, const Size(744, 1133), draft);
    final options = tester.getCenter(find.byTooltip('对话选项'));
    final menu = find.text('重命名');
    Future<void> openByTap() async {
      await tester.tap(find.byTooltip('打开侧栏'));
      await tester.pump(); // the first frame of the opening
    }

    await openByTap();
    if (shots.isNotEmpty) await screenshot(tester, '$shots/first-frame-before-tap.png');
    await tester.tapAt(options);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(menu, findsNothing, reason: 'the menu behind the scrim did not open');
    expect(overlayPanel, findsNothing, reason: 'the tap was the scrim\'s: it closed the overlay');
    expect(tester.state<State<ChatScreen>>(find.byType(ChatScreen)), same(chat));
    expect(find.text(draft), findsOneWidget);
    // Unchanged: while it closes, and once closed, a tap there reaches the page's button again.
    await openByTap();
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    await tester.tap(find.byTooltip('收起侧栏'));
    await frame(tester, 1);
    await frame(tester, 40);
    expect(overlayPanel, findsOneWidget, reason: 'still closing');
    await tester.tapAt(options);
    await settle(tester);
    expect(menu, findsOneWidget, reason: 'while it closes the page takes the tap');
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester);
    expect(menu, findsNothing);
    await tester.tapAt(options);
    await settle(tester);
    expect(menu, findsOneWidget, reason: 'closed, the page takes the tap');
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await settle(tester);
    await teardown(tester);
  });

  testWidgets('portrait: ⌘\\ then Escape with no frame between closes the overlay again; and the other way round', (tester) async {
    const draft = '连按不留浮层';
    await openWithDraft(tester, const Size(744, 1133), draft);
    expect(inputFocused(tester), isTrue);
    await commandBackslash(tester);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing, reason: 'Escape closed what ⌘\\ had just opened');
    expect(inputFocused(tester), isTrue);
    expect(tester.testTextInput.hasAnyClients, isTrue);
    // Open, then Escape and ⌘\ with no frame between: it ends open.
    await commandBackslash(tester);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54);
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await commandBackslash(tester);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(tester.getTopLeft(overlayList).dx, 54, reason: '⌘\\ opened what Escape had just closed');
    // Escape with the overlay closed is not taken by the layout (the input still types on).
    await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    await frame(tester, 1);
    await frame(tester, 300);
    expect(overlayPanel, findsNothing);
    tester.testTextInput.enterText('$draft，接着写');
    await tester.pump();
    expect(find.text('$draft，接着写'), findsOneWidget);
    await teardown(tester);
  });

  for (final c in handoverCases) {
    testWidgets('handover ${c.slug}: ${c.path}', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      addTearDown(resetDebugVars);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = c.size;
      addTearDown(tester.view.reset);
      await loadIcons();
      final fake = FakeBackend();
      // A list long enough to scroll, the target row in its middle, the chat shown on top.
      for (var i = 24; i >= 13; i--) {
        fake.conversation('coderfleet', '列表对话 $i');
      }
      fake.conversation('reminis-app', target);
      for (var i = 12; i >= 1; i--) {
        fake.conversation('coderfleet', '列表对话 $i');
      }
      await longChat(fake);
      await pumpApp(tester, fake);
      await tester.tap(find.text('检查横屏动效').first);
      await settle(tester);
      final input = find.descendant(of: find.byType(ChatScreen), matching: find.byType(TextField)).first;
      await tester.tap(input);
      await tester.pump();
      tester.testTextInput.enterText('别被后台改掉的草稿');
      await tester.pump();
      final transcript = transcriptOf(tester)!.position;
      transcript.jumpTo(transcript.maxScrollExtent / 2);
      await tester.pump();
      final held = await c.setup?.call(tester);
      final before = snapshotOf(tester, fake);
      if (shots.isNotEmpty) {
        await recordMotion(tester, 'handover-${c.slug}', () => c.act(tester, held), frames: 16);
      } else {
        await c.act(tester, held);
      }
      await settle(tester);
      final away = snapshotOf(tester, fake);
      if (c.backToChat) {
        expect(away.chat, isNot(target), reason: 'the release did not open the held row');
        expect(away.sent, before.sent);
        await rail(tester, '对话');
        await settle(tester);
      }
      final after = snapshotOf(tester, fake);
      final line = 'HANDOVER ${c.slug} | ${c.path}\n  before: $before\n  after:  $after';
      debugPrint(line);
      if (shots.isNotEmpty) File('$shots/handover-log.txt').writeAsStringSync('$line\n', mode: FileMode.append);
      // Back on 对话 a phone-width-like portrait page may open on its list rather than a chat: compare the chat
      // and its draft when one is shown again (the held row not opening is checked on the other page above).
      if (!c.backToChat || after.screen != null) {
        expect(after.chat, before.chat, reason: 'the chat shown');
        expect(after.draft, before.draft, reason: 'the draft');
      }
      if (!c.backToChat) expect(after.screen, same(before.screen), reason: 'the same chat screen, not reopened');
      if (!c.backToChat || identical(after.screen, before.screen)) {
        expect(after.transcript, closeTo(before.transcript!, 0.5), reason: 'the transcript scroll');
      }
      if (c.sameList && before.list != null) expect(after.list, closeTo(before.list!, 0.5), reason: 'the list scroll');
      expect(after.sent, before.sent, reason: 'no turn sent');
      expect(after.overlay, c.overlay, reason: 'the overlay');
      if (c.focus != null) expect(after.focus, c.focus, reason: 'the focus');
      c.check?.call(tester);
      await teardown(tester);
    });
  }

  // Review of 521a8fdc: 领航's own send button, and a toggle press held across a page that has its own list.
  for (final size in [portrait, landscape]) {
    testWidgets('handover lead-send-space-${size.width.toInt()}: 领航：Tab 到发送键 → 点左轨「定时」→ 新页画出前按空格', (tester) async {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      addTearDown(resetDebugVars);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = size;
      addTearDown(tester.view.reset);
      final fake = FakeBackend()..seedDemo()..seedLead();
      await pumpApp(tester, fake, openHistory: false);
      await workspacePage(tester, '领航');
      await tester.enterText(find.byType(TextField).last, '领航草稿');
      await tester.pump();
      await tabTo(tester, focusOnSend, 'the send button');
      final before = fake.requests.length;
      await rail(tester, '定时');
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
      await settle(tester);
      expect(fake.requests.skip(before).where((r) => r['method'] == 'POST'), isEmpty, reason: '领航 sent nothing');
      await teardown(tester);
    });
  }

  // Review of bad29789: a scroll between frames leaves layout out of date. A handover right after it still takes
  // the covered, folded or left controls out of the screen reader's reach at once (send, a list row), and a
  // wide code block in the chat stops where it is, like the chat itself.
  Future<FakeBackend> scrolledChat(WidgetTester tester, Size size, {bool wideCode = false}) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = size;
    addTearDown(tester.view.reset);
    final fake = FakeBackend();
    for (var i = 0; i < 36; i++) {
      fake.conversation('coderfleet', '列表里的对话 $i');
    }
    final chat = fake.conversation('coderfleet', '正在看的对话');
    const fence = '```';
    for (var i = 0; i < (wideCode ? 1 : 15); i++) {
      fake.addTurn(chat['id'], {
        'prompt': '第 $i 轮',
        'answer': wideCode ? '$fence\n${'wide_code_' * 90}\n$fence' : '第 $i 轮的回答，${'把这一行撑长。' * 120}',
      });
    }
    await pumpApp(tester, fake);
    await tester.tap(find.text('正在看的对话').first);
    await settle(tester);
    await tester.enterText(find.descendant(of: find.byType(ChatScreen), matching: find.byType(TextField)).first, '留着的草稿');
    await tester.pump();
    return fake;
  }

  /// A mouse wheel turn at [at] (no frame after it): the scroll has moved, layout waits for the next frame.
  Future<void> wheelAt(WidgetTester tester, Offset at, ScrollPosition position, double by) async {
    final before = position.pixels;
    await tester.sendEventToBinding(PointerScrollEvent(position: at, scrollDelta: Offset(0, by), kind: PointerDeviceKind.mouse));
    expect(position.pixels, isNot(before), reason: 'the wheel scrolled');
  }

  final changes = <String, Future<void> Function(WidgetTester)>{
    'toggle': (t) => t.tap(find.byTooltip('打开侧栏')),
    'cmd': (t) => cmdKey(t, LogicalKeyboardKey.backslash),
    'menu': (t) => rail(t, '定时'),
  };
  for (final entry in changes.entries) {
    for (final size in entry.key == 'menu' ? [portrait, landscape] : [portrait]) {
      for (final framed in [false, true]) {
        final name = '${size == portrait ? 'portrait' : 'landscape'}-wheel-${entry.key}-reader-send${framed ? '-framed' : ''}';
        testWidgets('handover $name: 滚轮滚动对话${framed ? '（之后一帧）' : ''} → ${entry.key == 'menu' ? '点左轨「定时」' : entry.key == 'cmd' ? '⌘\\ 打开浮层' : '点收展按钮打开浮层'} → 读屏当场点发送', (tester) async {
          final reader = tester.ensureSemantics();
          final fake = await scrolledChat(tester, size);
          final position = transcriptOf(tester)!.position;
          position.jumpTo(position.maxScrollExtent / 2);
          await tester.pump();
          expect(sendForReader, findsOne, reason: 'the reader finds 发送 before');
          await wheelAt(tester, const Offset(640, 410), position, 32);
          if (framed) await tester.pump();
          await entry.value(tester);
          // The node may still be there until the frame (layout waits after the scroll): tapping it does nothing.
          if (sendForReader.evaluate().isNotEmpty) tester.semantics.tap(sendForReader);
          await settle(tester);
          expect(fake.requests.where((r) => r['method'] == 'POST' && '${r['path']}'.endsWith('/turns')), isEmpty, reason: 'nothing sent');
          reader.dispose();
          await teardown(tester);
        });
      }
    }
  }

  final rowChanges = <String, (Size, Future<void> Function(WidgetTester))>{
    'landscape-dock-toggle': (landscape, (t) => t.tap(find.byTooltip('收起侧栏').hitTestable())),
    'landscape-dock-cmd': (landscape, (t) => cmdKey(t, LogicalKeyboardKey.backslash)),
    'portrait-overlay-toggle': (portrait, (t) => t.tap(find.byTooltip('收起侧栏').hitTestable())),
    'portrait-overlay-scrim': (portrait, (t) => t.tapAt(const Offset(650, 420))),
    'portrait-overlay-escape': (portrait, (t) => t.sendKeyEvent(LogicalKeyboardKey.escape)),
    'portrait-overlay-cmd': (portrait, (t) => cmdKey(t, LogicalKeyboardKey.backslash)),
  };
  for (final entry in rowChanges.entries) {
    testWidgets('handover ${entry.key}-wheel-reader-row: 滚轮滚动列表 → 收起 → 读屏当场点另一行', (tester) async {
      final reader = tester.ensureSemantics();
      final fake = await scrolledChat(tester, entry.value.$1);
      if (entry.value.$1 == portrait) await openOverlay(tester);
      final row = find.semantics.byPredicate((node) {
        final data = node.getSemanticsData();
        return data.label.contains('列表里的对话') && data.hasAction(SemanticsAction.tap);
      }, describeMatch: (_) => 'another chat of the list');
      expect(row, findsAtLeast(1), reason: 'the reader finds the rows before');
      final chat = snapshotOf(tester, fake).chat;
      await wheelAt(tester, dockListPoint, listOf(tester)!.position, 18);
      await entry.value.$2(tester);
      if (row.evaluate().isNotEmpty) tester.semantics.tap(row.first);
      await settle(tester);
      expect(snapshotOf(tester, fake).chat, chat, reason: 'the same chat stays open');
      reader.dispose();
      await teardown(tester);
    });
  }

  for (final how in ['toggle', 'cmd', 'menu']) {
    testWidgets('handover lead-wheel-$how-reader-send: 领航：滚轮滚动 → ${how == 'menu' ? '点左轨「定时」' : '打开浮层'} → 读屏当场点发送', (tester) async {
      final reader = tester.ensureSemantics();
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      addTearDown(resetDebugVars);
      tester.view.devicePixelRatio = 1;
      tester.view.physicalSize = portrait;
      addTearDown(tester.view.reset);
      final fake = FakeBackend()..seedLead();
      seedBoard(fake);
      for (var i = 0; i < 22; i++) {
        fake.leadItems.add({'id': 'user$i', 'at': '2026-11-30T12:00:00Z', 'type': 'user', 'text': '$i ${'撑长领航的对话。' * 50}'});
      }
      await pumpApp(tester, fake, openHistory: false);
      await workspacePage(tester, '领航');
      await tester.enterText(find.byType(TextField).last, '领航草稿');
      await tester.pump();
      final position = tester
          .stateList<ScrollableState>(find.byType(Scrollable))
          .map((s) => s.position)
          .where((p) => p.hasContentDimensions && p.maxScrollExtent > 0)
          .reduce((a, b) => a.maxScrollExtent > b.maxScrollExtent ? a : b);
      position.jumpTo(position.maxScrollExtent / 2);
      await tester.pump();
      expect(sendForReader, findsOne, reason: 'the reader finds 发送 before');
      await wheelAt(tester, const Offset(630, 450), position, 38);
      await changes[how]!(tester);
      if (sendForReader.evaluate().isNotEmpty) tester.semantics.tap(sendForReader);
      await settle(tester);
      expect(fake.requests.where((r) => r['method'] == 'POST' && r['path'] == 'lead/messages'), isEmpty, reason: '领航 sent nothing');
      reader.dispose();
      await teardown(tester);
    });
  }

  // Review of ab660f06: several changes before one frame, a scroll between them. The old send button and rows
  // stay out of action however many changes come before the frame.
  final twice = <String, (Size, Future<void> Function(WidgetTester))>{
    'portrait-open-close-open': (portrait, (t) async {
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await wheelAt(t, const Offset(640, 410), transcriptOf(t)!.position, 24);
      await cmdKey(t, LogicalKeyboardKey.backslash);
    }),
    'portrait-open-close-menu': (portrait, (t) async {
      await t.tap(find.byTooltip('打开侧栏'));
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await wheelAt(t, const Offset(640, 410), transcriptOf(t)!.position, 24);
      await rail(t, '定时');
    }),
    'landscape-fold-unfold-menu': (landscape, (t) async {
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await wheelAt(t, const Offset(800, 400), transcriptOf(t)!.position, 24);
      await rail(t, '定时');
    }),
  };
  for (final entry in twice.entries) {
    testWidgets('handover ${entry.key}-reader-send: 连续切换、中间滚动，首帧前 → 读屏点旧的发送键', (tester) async {
      final reader = tester.ensureSemantics();
      final fake = await scrolledChat(tester, entry.value.$1);
      final position = transcriptOf(tester)!.position;
      position.jumpTo(position.maxScrollExtent / 2);
      await tester.pump();
      expect(sendForReader, findsOne, reason: 'the reader finds 发送 before');
      await entry.value.$2(tester);
      if (sendForReader.evaluate().isNotEmpty) tester.semantics.tap(sendForReader);
      await settle(tester);
      expect(fake.requests.where((r) => r['method'] == 'POST' && '${r['path']}'.endsWith('/turns')), isEmpty, reason: 'nothing sent');
      reader.dispose();
      await teardown(tester);
    });
  }
  final twiceRows = <String, (Size, Future<void> Function(WidgetTester))>{
    'landscape-fold-unfold-fold': (landscape, (t) async {
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await wheelAt(t, dockListPoint, listOf(t)!.position, 18);
      await cmdKey(t, LogicalKeyboardKey.backslash);
    }),
    'portrait-close-open-escape': (portrait, (t) async {
      await t.sendKeyEvent(LogicalKeyboardKey.escape);
      await cmdKey(t, LogicalKeyboardKey.backslash);
      await wheelAt(t, dockListPoint, listOf(t)!.position, 18);
      await t.sendKeyEvent(LogicalKeyboardKey.escape);
    }),
    'portrait-scroll-menu': (portrait, (t) async {
      await wheelAt(t, dockListPoint, listOf(t)!.position, 18);
      await rail(t, '定时');
    }),
  };
  for (final entry in twiceRows.entries) {
    testWidgets('handover ${entry.key}-reader-row: 连续切换、中间滚动列表，首帧前 → 读屏点旧的列表行', (tester) async {
      final reader = tester.ensureSemantics();
      final fake = await scrolledChat(tester, entry.value.$1);
      if (entry.value.$1 == portrait) await openOverlay(tester);
      final row = find.semantics.byPredicate((node) {
        final data = node.getSemanticsData();
        return data.label.contains('列表里的对话') && data.hasAction(SemanticsAction.tap);
      }, describeMatch: (_) => 'another chat of the list');
      expect(row, findsAtLeast(1), reason: 'the reader finds the rows before');
      final chat = snapshotOf(tester, fake).chat;
      await entry.value.$2(tester);
      if (row.evaluate().isNotEmpty) tester.semantics.tap(row.first);
      await settle(tester);
      if (entry.key.endsWith('menu')) {
        await rail(tester, '对话');
        await settle(tester);
        expect(snapshotOf(tester, fake).chat, isNot(contains('列表里的对话')), reason: 'no chat of the list opened');
      } else {
        expect(snapshotOf(tester, fake).chat, chat, reason: 'the same chat stays open');
      }
      reader.dispose();
      await teardown(tester);
    });
  }

  // Review of ab660f06: a tooltip's overlay may be laid out once a frame; a switch between frames lays out nothing.
  for (final size in [portrait, landscape]) {
    final name = size == portrait ? 'portrait' : 'landscape';
    testWidgets('handover $name-tooltip-wheel-click: 鼠标停在收展按钮上出提示 → 滚轮滚动对话 → 同一帧里点按钮', (tester) async {
      final reader = tester.ensureSemantics();
      await scrolledChat(tester, size);
      final position = transcriptOf(tester)!.position;
      position.jumpTo(position.maxScrollExtent / 2);
      await tester.pump();
      final toggle = tester.getCenter(find.byType(SidebarToggle).hitTestable());
      final mouse = await tester.createGesture(kind: PointerDeviceKind.mouse);
      await mouse.addPointer(location: toggle);
      await tester.pump();
      await tester.pump(const Duration(seconds: 2));
      expect(find.byType(Tooltip), findsWidgets);
      await wheelAt(tester, size == portrait ? const Offset(640, 410) : const Offset(800, 400), position, 24);
      await mouse.down(toggle);
      await mouse.up();
      await settle(tester);
      expect(tester.takeException(), isNull);
      await mouse.removePointer();
      reader.dispose();
      await teardown(tester);
    });
  }

  for (final trackpad in [false, true]) {
    testWidgets('handover portrait-fling-code-${trackpad ? 'trackpad' : 'finger'}: 竖屏：${trackpad ? '触控板' : '手指'}快速横向滑动对话里的代码块未抬起 → 打开浮层 → 不再移动', (tester) async {
      await scrolledChat(tester, portrait, wideCode: true);
      final code = tester
          .stateList<ScrollableState>(find.descendant(of: find.byType(ChatScreen), matching: find.byType(Scrollable)))
          .where((s) => s.position.axis == Axis.horizontal && s.position.maxScrollExtent > 300)
          .single;
      final position = code.position, at = tester.getCenter(find.byWidget(code.widget));
      final pad = TestPointer(51, PointerDeviceKind.trackpad);
      final finger = trackpad ? null : await tester.createGesture();
      if (trackpad) {
        await tester.sendEventToBinding(pad.panZoomStart(at, timeStamp: Duration.zero));
      } else {
        await finger!.down(at, timeStamp: Duration.zero);
      }
      for (var i = 1; i <= 6; i++) {
        final stamp = Duration(milliseconds: 12 * i);
        if (trackpad) {
          await tester.sendEventToBinding(pad.panZoomUpdate(at, pan: Offset(-20.0 * i, 0), timeStamp: stamp));
        } else {
          await finger!.moveBy(const Offset(-20, 0), timeStamp: stamp);
        }
        await tester.pump(const Duration(milliseconds: 12));
      }
      final at0 = position.pixels;
      expect(at0, greaterThan(0), reason: 'the code block scrolled');
      await tester.tap(find.byTooltip('打开侧栏'));
      // No further move: frames go by, the block stays where it was.
      for (var i = 0; i < 15; i++) {
        await tester.pump(const Duration(milliseconds: 16));
        expect(position.pixels, closeTo(at0, 0.5), reason: 'frame $i after the switch');
      }
      expect(overlayPanel, findsOneWidget);
      if (trackpad) {
        await tester.sendEventToBinding(pad.panZoomEnd());
      } else {
        await finger!.up();
      }
      await settle(tester);
      expect(position.pixels, closeTo(at0, 0.5), reason: 'after the lift');
      await teardown(tester);
    });
  }

  // Review of 212abe8c: a press held on the toolbar's toggle across a breakpoint (split view 1133 → 560 → 1133).
  testWidgets('handover split-toggle-held: 横屏：按住收展按钮 → 分屏缩到 560 → 恢复 1133 → 松手', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = landscape;
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend();
    await longChat(fake);
    await pumpApp(tester, fake);
    await tester.tap(find.text('检查横屏动效').first);
    await settle(tester);
    dockOpen(tester);
    final held = await tester.startGesture(tester.getCenter(find.byTooltip('收起侧栏')));
    tester.view.physicalSize = const Size(560, 744);
    await settle(tester);
    tester.view.physicalSize = landscape;
    await settle(tester);
    dockOpen(tester);
    await held.up();
    await settle(tester);
    debugPrint('HANDOVER split-toggle-held: dock open after the release = ${find.byTooltip('收起侧栏').hitTestable().evaluate().isNotEmpty}');
    dockOpen(tester);
    await teardown(tester);
  });

  testWidgets('handover floating-held-menu-lead: 竖屏：浮层开着，按住浮层上的收展按钮 → 点左轨「领航」（它也有列表）→ 松手', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = portrait;
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedDemo()..seedLead();
    fake.lead!['board'] = {'tasks': [], 'channels': [{'id': 'app', 'name': '示例频道', 'pinned': true, 'projects': ['coderfleet']}]};
    await pumpApp(tester, fake, openHistory: false);
    await rail(tester, '对话');
    await settle(tester);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    await tester.tap(find.byTooltip('打开侧栏').hitTestable());
    await settle(tester);
    final held = await tester.startGesture(tester.getCenter(find.byTooltip('收起侧栏').hitTestable()));
    await rail(tester, '领航');
    await settle(tester);
    expect(find.byTooltip('打开侧栏').hitTestable(), findsOneWidget, reason: '领航 has its own list and toggle');
    await held.up();
    await settle(tester);
    expect(find.byTooltip('收起侧栏').hitTestable(), findsNothing, reason: 'the release on the old page opened nothing on 领航');
    await teardown(tester);
  });

  testWidgets('reduced motion: list and overlay switch in one frame, rail pages without a fade', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    tester.platformDispatcher.accessibilityFeaturesTestValue = const FakeAccessibilityFeatures(disableAnimations: true);
    addTearDown(tester.view.reset);
    addTearDown(tester.platformDispatcher.clearAccessibilityFeaturesTestValue);
    final fake = FakeBackend()..seedLead();
    fake.conversation('coderfleet', '减少动态效果');
    await pumpApp(tester, fake);
    await tester.tap(find.byTooltip('收起侧栏'));
    await tester.pump();
    expect(find.byType(OverflowBox).hitTestable(), findsNothing);
    expect(find.byTooltip('打开侧栏'), findsOneWidget);
    await tester.tap(find.byTooltip('打开侧栏'));
    await tester.pump();
    expect(dockWidth(tester), 264);

    final rail = find.byType(WorkspaceRail);
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('定时')));
    await tester.pump();
    final fade = tester.widget<FadeTransition>(find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition)).first);
    expect(fade.opacity.value, 1);
    await settle(tester);

    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    await workspacePage(tester, '对话');
    await tester.tap(find.text('减少动态效果').first);
    await settle(tester);
    await tester.tap(find.byTooltip('打开侧栏'));
    await tester.pump();
    expect(tester.getTopLeft(overlayList).dx, 54);
    await tester.tapAt(const Offset(600, 500));
    await tester.pump();
    expect(overlayPanel, findsNothing);
    await teardown(tester);
  });

  testWidgets('rail page switch: short in-place fade of the main pane only, not replayed on refresh', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    final rail = find.byType(WorkspaceRail);
    final railRect = tester.getRect(rail);
    final railElement = tester.element(rail);
    double opacity() => tester
        .widget<FadeTransition>(find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition)).first)
        .opacity
        .value;
    final mainRect = tester.getRect(find.byType(SectionFade));

    Future<void> go(String tooltip, String name) async {
      await frame(tester, 0, 'menu-$name-000ms');
      await tester.tap(find.descendant(of: rail, matching: find.byTooltip(tooltip)));
      await frame(tester, 1);
      expect(opacity(), lessThan(.75));
      await frame(tester, 40, 'menu-$name-040ms');
      expect(opacity(), inExclusiveRange(.5, 1));
      // Nothing moves: the rail and the main pane keep their place while the page fades in.
      expect(tester.getRect(rail), railRect);
      expect(tester.element(rail), same(railElement));
      expect(tester.getRect(find.byType(SectionFade)).top, mainRect.top);
      await frame(tester, 60, 'menu-$name-100ms');
      await frame(tester, 120, 'menu-$name-done');
      expect(opacity(), 1);
      await settle(tester);
    }

    await go('领航', 'lead');
    await go('任务', 'tasks');
    await go('定时', 'schedules');
    await go('对话', 'chat');
    // Refreshes of the same page (feeds polling, the lead board updating, streamed text) never fade it again.
    Future<void> steady() async {
      for (var round = 0; round < 10; round++) {
        await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 20)));
        await tester.pump(const Duration(milliseconds: 120));
        expect(opacity(), 1);
      }
    }
    await steady();
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('领航')));
    await settle(tester);
    await steady();
    await tester.tap(find.descendant(of: rail, matching: find.byTooltip('对话')));
    await settle(tester);
    // Rapid switching: the last page wins and ends fully shown.
    for (final name in ['领航', '定时', '任务', '对话']) {
      await tester.tap(find.descendant(of: rail, matching: find.byTooltip(name)));
      await tester.pump(const Duration(milliseconds: 30));
    }
    await settle(tester);
    expect(opacity(), 1);
    expect(find.byTooltip('新对话'), findsOneWidget);
    await teardown(tester);
  });

  testWidgets('iPhone and narrow split view keep their navigation: no page fade, drawer as before', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(390, 844);
    addTearDown(tester.view.reset);
    final fake = FakeBackend()..seedLead();
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    expect(find.byType(WorkspaceDrawer), findsOneWidget);
    await tester.tap(find.descendant(of: find.byType(WorkspaceDrawer), matching: find.text('定时')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 16));
    final fades = find.descendant(of: find.byType(SectionFade), matching: find.byType(FadeTransition));
    if (fades.evaluate().isNotEmpty) expect(tester.widget<FadeTransition>(fades.first).opacity.value, 1);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    tester.view.physicalSize = const Size(560, 744);
    await settle(tester);
    expect(find.byType(WorkspaceRail), findsNothing);
    await teardown(tester);
  });

  // CF_MOTION_SHOTS only: the portrait keys with nothing focused (chat entered by touch) and the floating toggle's edge.
  testWidgets('records portrait keys with nothing focused and taps at the toggle\'s edge', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(744, 1133);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend()..seedDemo();
    for (var i = 0; i < 80; i++) {
      fake.conversation('coderfleet', '长列表对话 $i', updatedAt: DateTime.utc(2026, 1, 1).add(Duration(minutes: i)));
    }
    await pumpApp(tester, fake);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    Future<void> commandBackslash() async {
      await tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
      await tester.sendKeyEvent(LogicalKeyboardKey.backslash);
      await tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    }

    await recordMotion(tester, 'portrait-unfocused-cmd-open', commandBackslash);
    await recordMotion(tester, 'portrait-unfocused-cmd-close', commandBackslash);
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    await recordMotion(tester, 'portrait-unfocused-escape-close', () => tester.sendKeyEvent(LogicalKeyboardKey.escape));
    const edge = Offset(55, 28);
    await recordMotion(tester, 'portrait-edge-reverse', () => tester.tapAt(edge),
        frames: 16, taps: {3: ('tap the edge point (55 28) again right after this frame', () => tester.tapAt(edge))});
    await recordMotion(tester, 'portrait-edge-open', () => tester.tapAt(edge));
    await recordMotion(tester, 'portrait-edge-close', () => tester.tapAt(edge));

    // Held cmd+backslash with nothing focused: the first press opens; repeats while held change nothing; after the
    // release a press closes.
    Future<void> metaDown() => tester.sendKeyDownEvent(LogicalKeyboardKey.metaLeft);
    Future<void> metaUp() => tester.sendKeyUpEvent(LogicalKeyboardKey.metaLeft);
    await recordMotion(tester, 'portrait-held-cmd', () async {
      await metaDown();
      await tester.sendKeyDownEvent(LogicalKeyboardKey.backslash);
    }, frames: 30, taps: {
      for (final at in [12, 14, 16, 18])
        at: ('key repeat (still held) right after this frame', () => tester.sendKeyRepeatEvent(LogicalKeyboardKey.backslash)),
      19: ('key released right after this frame', () async {
        await tester.sendKeyUpEvent(LogicalKeyboardKey.backslash);
        await metaUp();
      }),
      20: ('pressed again (new press) right after this frame', () async {
        await metaDown();
        await tester.sendKeyDownEvent(LogicalKeyboardKey.backslash);
        await tester.sendKeyUpEvent(LogicalKeyboardKey.backslash);
        await metaUp();
      }),
    });

    // The overlay out: Tab steps through what can be seen, never the main pane under the scrim.
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    Future<void> tab() => tester.sendKeyEvent(LogicalKeyboardKey.tab);
    await recordMotion(tester, 'portrait-tab-overlay-out', tab, frames: 12, taps: {
      for (final at in [2, 4, 6, 8, 10]) at: ('Tab right after this frame', tab),
    });
    await tester.tapAt(const Offset(600, 500));
    await settle(tester);

    // The overlay list scrolled, closed, opened again: the same offset.
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    tester.state<ScrollableState>(find.descendant(of: overlayPanel, matching: find.byType(Scrollable)).first).position.jumpTo(580);
    await tester.pump();
    await recordMotion(tester, 'portrait-scroll-close', () => tester.tap(find.byType(SidebarToggle).hitTestable()));
    await recordMotion(tester, 'portrait-scroll-reopen', () => tester.tap(find.byType(SidebarToggle).hitTestable()));
    await tester.tap(find.byType(SidebarToggle).hitTestable());
    await settle(tester);

    // Tab to 对话选项 (a button of the page), ⌘\ opens the overlay: the focus goes to the overlay's toggle;
    // the Space that follows acts there (closes the overlay), never on the menu behind the scrim.
    for (var i = 0; i < 40; i++) {
      if (FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<PopupMenuButton<String>>()?.tooltip == '对话选项') break;
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    await recordMotion(tester, 'portrait-options-cmd-open', commandBackslash);
    await recordMotion(tester, 'portrait-options-space', () => tester.sendKeyEvent(LogicalKeyboardKey.space));
    await teardown(tester);
  }, skip: shots.isEmpty);

  // CF_MOTION_SHOTS only: the three key paths of the review of 844d2be9, frame by frame.
  testWidgets('records a fold from a focused row with Space at once (landscape)', (tester) async {
    await openWithDraft(tester, const Size(1133, 744), '收起时别切走');
    await tabToRow(tester, '另一个对话');
    await recordMotion(tester, 'landscape-row-cmd-then-space', () async {
      await commandBackslash(tester);
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
    });
    await teardown(tester);
  }, skip: shots.isEmpty);

  testWidgets('records the portrait row, first-frame tap and ⌘\\ + Escape paths', (tester) async {
    await openWithDraft(tester, const Size(744, 1133), '收起时别切走');
    final options = tester.getCenter(find.byTooltip('对话选项'));
    await commandBackslash(tester);
    await frame(tester, 1);
    await frame(tester, 300);
    await tabToRow(tester, '另一个对话');
    await recordMotion(tester, 'portrait-row-escape-then-space', () async {
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
      await tester.sendKeyEvent(LogicalKeyboardKey.space);
    });
    await tester.tap(find.byType(TextField).first);
    await tester.pump();
    await recordMotion(tester, 'portrait-first-frame-tap', () async {
      await tester.tap(find.byTooltip('打开侧栏'));
      await tester.pump();
      await tester.tapAt(options);
    });
    await recordMotion(tester, 'portrait-cmd-then-escape', () async {
      await commandBackslash(tester);
      await tester.sendKeyEvent(LogicalKeyboardKey.escape);
    });
    await teardown(tester);
  }, skip: shots.isEmpty);

  // CF_MOTION_SHOTS only: every 20ms of each motion as a numbered frame (rec-<motion>-NN.png) with its time in
  // rec-<motion>.csv. Time is the test's fake clock: 0 = the frame the tap is handled in (the motion's first
  // frame); frame 00 is the screen just before the tap; frame n is n×20ms later. `taps` lists extra taps by frame.
  testWidgets('records frame sequences of the motions', (tester) async {
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    addTearDown(resetDebugVars);
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(1133, 744);
    addTearDown(tester.view.reset);
    await loadIcons();
    final fake = FakeBackend()..seedDemo();
    fake.seedLead();
    seedBoard(fake);
    await pumpApp(tester, fake, openHistory: false);
    await tester.tap(find.text('请帮我梳理一下服务启动流程').first);
    await settle(tester);
    Future<void> record(String name, Future<void> Function() action,
        {int frames = 14, Map<int, (String, Future<void> Function())> taps = const {}}) =>
        recordMotion(tester, name, action, frames: frames, taps: taps);

    await record('landscape-collapse', () => tester.tap(find.byTooltip('收起侧栏')));
    await record('landscape-expand', () => tester.tap(find.byTooltip('打开侧栏')));
    final rail = find.byType(WorkspaceRail);
    await record('menu-lead', () => tester.tap(find.descendant(of: rail, matching: find.byTooltip('领航'))), frames: 10);
    await record('menu-tasks', () => tester.tap(find.descendant(of: rail, matching: find.byTooltip('任务'))), frames: 10);
    await record('menu-chat', () => tester.tap(find.descendant(of: rail, matching: find.byTooltip('对话'))), frames: 10);
    Future<void> pick(String name) => tester.tap(find.descendant(of: rail, matching: find.byTooltip(name)));
    Future<void> click() =>
        tester.tapAt(tester.getCenter(find.byType(SidebarToggle).hitTestable()), kind: PointerDeviceKind.mouse);
    // Mouse clicks on the toggle with a draft in the input: the input keeps the focus.
    await tester.enterText(find.byType(TextField).first, '鼠标收展的草稿');
    await tester.pump();
    await record('landscape-mouse-collapse', click);
    await record('landscape-mouse-expand', click);
    // A second tap at the first tap's point, 60ms in (the button has moved with the main pane): it turns back.
    final openAt = tester.getCenter(find.byTooltip('收起侧栏'));
    await record('landscape-same-point-collapse', () => tester.tapAt(openAt),
        frames: 16, taps: {3: ('tap again at the first tap\'s point right after this frame', () => tester.tapAt(openAt))});
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester);
    final closedAt = tester.getCenter(find.byTooltip('打开侧栏'));
    await record('landscape-same-point-expand', () => tester.tapAt(closedAt),
        frames: 16, taps: {3: ('tap again at the first tap\'s point right after this frame', () => tester.tapAt(closedAt))});
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    // 领航 whose first answer takes 160ms: the column waits at its width, empty, then the list shows in place.
    final slow = Completer<void>();
    fake.leadChangesGate = slow.future;
    await record('switch-lead-slow', () => pick('领航'), frames: 14, taps: {
      8: ('first answer of 领航 arrives right after this frame', () async {
        slow.complete();
        fake.leadChangesGate = null;
      }),
    });
    await pick('对话');
    await settle(tester);
    // Mid-way through a dock motion, another rail page: the width stops where it is going at once.
    await tester.tap(find.byTooltip('收起侧栏'));
    await settle(tester);
    await record('switch-expand-lead', () => tester.tap(find.byTooltip('打开侧栏')),
        frames: 10, taps: {2: ('tap 领航 right after this frame (40ms into the expand)', () => pick('领航'))});
    await pick('对话');
    await settle(tester);
    await record('switch-collapse-schedules-chat', () => tester.tap(find.byTooltip('收起侧栏')), frames: 12, taps: {
      2: ('tap 定时 right after this frame (40ms into the collapse)', () => pick('定时')),
      4: ('tap 对话 right after this frame', () => pick('对话')),
    });
    await tester.tap(find.byTooltip('打开侧栏'));
    await settle(tester);
    tester.view.physicalSize = const Size(744, 1133);
    await settle(tester);
    final button = tester.getCenter(find.byTooltip('打开侧栏'));
    await record('portrait-open', () => tester.tapAt(button));
    await record('portrait-button-close', () => tester.tapAt(button));
    // Open, then at 60ms tap the same point again: it turns back.
    await record('portrait-button-reverse', () => tester.tapAt(button),
        frames: 16, taps: {3: ('tap again (same point) right after this frame', () => tester.tapAt(button))});
    await record('portrait-open-again', () => tester.tapAt(button));
    await record('portrait-scrim-close', () => tester.tapAt(const Offset(600, 500)));
    await tester.enterText(find.byType(TextField).first, '竖屏鼠标的草稿');
    await tester.pump();
    await record('portrait-mouse-open', click);
    await record('portrait-mouse-close', click);
    await click();
    await settle(tester);
    await record('portrait-mouse-scrim-close', () => tester.tapAt(const Offset(600, 500), kind: PointerDeviceKind.mouse));
    // Keyboard: Tab to the toolbar toggle, then Space; the focus follows the button.
    for (var i = 0; i < 40; i++) {
      final toggle = FocusManager.instance.primaryFocus?.context?.findAncestorWidgetOfExactType<SidebarToggle>();
      if (toggle != null) break;
      await tester.sendKeyEvent(LogicalKeyboardKey.tab);
      await tester.pump();
    }
    Future<void> space() => tester.sendKeyEvent(LogicalKeyboardKey.space);
    await record('portrait-key-open', space);
    await record('portrait-key-close', space);
    await record('portrait-key-reverse', space,
        frames: 16, taps: {3: ('Space again right after this frame', space)});
    // 领航 whose first answer takes 160ms, in portrait: no toggle (nothing to open) until its list is there.
    final slowPortrait = Completer<void>();
    fake.leadChangesGate = slowPortrait.future;
    await record('portrait-lead-slow', () => pick('领航'), frames: 14, taps: {
      8: ('first answer of 领航 arrives right after this frame', () async {
        slowPortrait.complete();
        fake.leadChangesGate = null;
      }),
    });
    await record('portrait-lead-open', () => tester.tap(find.byTooltip('打开侧栏')));
    await teardown(tester);
  }, skip: shots.isEmpty);
}
