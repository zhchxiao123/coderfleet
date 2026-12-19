import 'dart:math' show max;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:ios_window_control_layout/ios_window_control_layout.dart';

/// The bottom-right limit of the window buttons, in window coordinates.
/// Only the affected headers consume this. The canvas and composer stay full width.
class WindowControls extends InheritedWidget {
  const WindowControls({super.key, required this.corner, required super.child});

  final Size corner;

  static Widget watch(Widget app) => IosWindowControlLayout(
    child: Builder(
      builder: (context) => WindowControls(
        corner: resolve(
          IosWindowControlLayout.of(context),
          MediaQuery.paddingOf(context),
        ),
        child: app,
      ),
    ),
  );

  static Size resolve(IosWindowControlLayoutData layout, EdgeInsets safe) {
    if (!layout.isPad) return Size.zero;
    final geometry = layout.occlusionGeometry;
    if (geometry != null) {
      // UIKit includes clearance in each frame. An empty query means no obstruction.
      final bounds = geometry.viewBounds;
      final header = Rect.fromLTWH(
        bounds.left + safe.left,
        bounds.top + safe.top,
        bounds.width / 2,
        kToolbarHeight,
      );
      var right = 0.0, bottom = 0.0;
      for (final frame in geometry.activeOcclusionRegions) {
        if (!frame.overlaps(header)) continue;
        right = max(right, frame.right - bounds.left);
        bottom = max(bottom, frame.bottom - bounds.top);
      }
      return Size(right, bottom);
    }
    // iPadOS 26: Flutter applies only the ordinary safe area, not UIKit's
    // base layout margins. Use the adapted edge itself if adaptation added space.
    if (!layout.hasWindowControlAvoidance ||
        layout.horizontalAvoidance.left <= 0) {
      return Size.zero;
    }
    return Size(
      layout.horizontalMargins.left,
      layout.verticalAvoidance.top > 0
          ? layout.verticalMargins.top
          : safe.top + kToolbarHeight,
    );
  }

  static Size of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<WindowControls>()?.corner ??
      Size.zero;

  @override
  bool updateShouldNotify(WindowControls oldWidget) =>
      corner != oldWidget.corner;
}

/// App bars span the window or its rightmost pane. Measure the pane during
/// layout so the inset follows the dock animation as well as window resizes.
class WindowAppBar extends StatelessWidget implements PreferredSizeWidget {
  WindowAppBar(BuildContext context, this.bar, {super.key})
    : corner = WindowControls.of(context),
      drop = _drop(context, bar);

  final AppBar bar;
  final Size corner;
  final double drop;

  // Keep room for navigation, action targets and a short title. A crowded
  // single-column header can use the space below the buttons instead.
  static double _drop(BuildContext context, AppBar bar) {
    final corner = WindowControls.of(context);
    if (corner.width == 0) return 0;
    final media = MediaQuery.of(context);
    final actions = bar.actions?.length ?? 0;
    final minimum =
        kToolbarHeight +
        kMinInteractiveDimension * actions +
        (bar.title == null ? 0 : 64);
    return media.size.width - corner.width - media.padding.right < minimum
        ? max(0, corner.height - media.padding.top)
        : 0;
  }

  @override
  Size get preferredSize => Size.fromHeight(bar.preferredSize.height + drop);

  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, constraints) {
      final media = MediaQuery.of(context);
      final paneLeft = media.size.width - constraints.maxWidth;
      final padding = media.padding;
      return MediaQuery(
        data: media.copyWith(
          padding: padding.copyWith(
            top: padding.top + drop,
            left: drop > 0
                ? padding.left
                : max(padding.left, corner.width - paneLeft),
          ),
        ),
        child: bar,
      );
    },
  );
}
