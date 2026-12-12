import 'dart:ui' show ImageFilter;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'theme.dart';

bool iosGlass(BuildContext context) => Theme.of(context).platform == TargetPlatform.iOS;

/// The phone's accessibility setting can change while a page is open.
final reduceTransparency = ValueNotifier<bool>(true);

void listenForTransparencyChanges() {
  const EventChannel('coderfleet/transparency')
      .receiveBroadcastStream()
      .listen((value) => reduceTransparency.value = value == true, onError: (Object _) => reduceTransparency.value = true);
}

/// Blur only controls and navigation. Keep content, code and form fields opaque.
class Glass extends StatelessWidget {
  const Glass({
    super.key,
    required this.child,
    this.radius = 26,
    this.padding = EdgeInsets.zero,
    this.border,
    this.raised = true,
  });
  final Widget child;
  final double radius;
  final EdgeInsets padding;
  final Color? border;
  final bool raised;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final ios = iosGlass(context);
    final dark = Theme.of(context).brightness == Brightness.dark;
    final corners = BorderRadius.circular(radius);
    return ValueListenableBuilder<bool>(
      valueListenable: reduceTransparency,
      child: Padding(padding: padding, child: child),
      builder: (ctx, reduce, content) {
        final translucent = ios && !reduce && !MediaQuery.highContrastOf(ctx);
        final base = raised || dark ? p.surface : p.canvas;
        return DecoratedBox(
          decoration: BoxDecoration(
            borderRadius: corners,
            boxShadow: raised
                ? [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: dark ? .22 : .08),
                      blurRadius: 20,
                      offset: const Offset(0, 5),
                    ),
                  ]
                : null,
          ),
          child: ClipRRect(
            borderRadius: corners,
            child: BackdropFilter(
              enabled: translucent,
              filter: ImageFilter.blur(sigmaX: 22, sigmaY: 22),
              child: DecoratedBox(
                decoration: BoxDecoration(
                  color: translucent ? base.withValues(alpha: dark ? .75 : .72) : base,
                  borderRadius: corners,
                  border: raised
                      ? Border.all(
                          width: border != null ? 1.5 : .75,
                          color: border ?? (translucent ? Colors.white.withValues(alpha: dark ? .18 : .9) : p.line),
                        )
                      : Border(bottom: BorderSide(color: p.line, width: .5)),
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
            ? Icon(Icons.close_rounded, size: 22, color: ink)
            : Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [stroke(20), const SizedBox(height: 5), stroke(13)],
              ),
        onPressed: () {
          final scaffold = Scaffold.of(context);
          if (close) {
            scaffold.closeDrawer();
          } else {
            FocusScope.of(context).unfocus();
            scaffold.openDrawer();
          }
        },
      ),
    );
  }
}

const glassBar = Glass(radius: 0, raised: false, child: SizedBox.expand());
