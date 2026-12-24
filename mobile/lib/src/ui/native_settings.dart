import 'dart:ui' show ImageFilter;

// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart'
    show CupertinoIcons, CupertinoPageRoute, CupertinoSwitch;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'glass.dart';
import 'sidebar.dart';
import 'theme.dart';
import 'window_controls.dart';

/// Color and geometry tokens for native inset-grouped settings pages.
class SettingsPalette {
  const SettingsPalette({
    required this.ios,
    required this.dark,
    required this.canvas,
    required this.card,
    required this.cardBorder,
    required this.divider,
    required this.highlight,
    required this.icon,
    required this.chevron,
    required this.switchActive,
    required this.cardRadius,
  });

  factory SettingsPalette.of(BuildContext context) {
    final ios = iosGlass(context);
    final dark = Theme.of(context).brightness == Brightness.dark;
    final p = context.palette;
    if (ios) {
      return SettingsPalette(
        ios: true,
        dark: dark,
        canvas: dark ? const Color(0xFF0C0D11) : const Color(0xFFF4F4F6),
        card: dark ? const Color(0xFF1C1D22) : Colors.white,
        cardBorder: dark
            ? Colors.white.withValues(alpha: 0.08)
            : Colors.black.withValues(alpha: 0.05),
        divider: dark
            ? Colors.white.withValues(alpha: 0.10)
            : Colors.black.withValues(alpha: 0.08),
        highlight: dark
            ? Colors.white.withValues(alpha: 0.07)
            : Colors.black.withValues(alpha: 0.045),
        icon: p.text,
        chevron: p.text3.withValues(alpha: dark ? 0.72 : 0.58),
        switchActive: const Color(0xFF34C759),
        cardRadius: 24,
      );
    }
    return SettingsPalette(
      ios: false,
      dark: dark,
      canvas: p.canvas,
      card: p.surface,
      cardBorder: p.line,
      divider: p.line,
      highlight: p.fill,
      icon: p.text2,
      chevron: p.text3.withValues(alpha: 0.7),
      switchActive: p.accent,
      cardRadius: 20,
    );
  }

  final bool ios;
  final bool dark;
  final Color canvas;
  final Color card;
  final Color cardBorder;
  final Color divider;
  final Color highlight;
  final Color icon;
  final Color chevron;
  final Color switchActive;
  final double cardRadius;
}

/// Pushes a settings sub-page using native platform transitions
/// (horizontal slide + interactive edge-swipe back on iOS).
Future<T?> pushSettingsPage<T>(BuildContext context, WidgetBuilder builder) {
  if (iosGlass(context)) {
    return Navigator.of(context).push<T>(CupertinoPageRoute<T>(builder: builder));
  }
  return Navigator.of(context).push<T>(MaterialPageRoute<T>(builder: builder));
}

/// Frosted translucent top backdrop for scrolling iOS settings headers.
class SettingsTopBackdrop extends StatelessWidget {
  const SettingsTopBackdrop({super.key, required this.canvasColor});
  final Color canvasColor;

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    return ValueListenableBuilder<bool>(
      valueListenable: reduceTransparency,
      builder: (ctx, reduce, _) {
        final solid = !ios || reduce || MediaQuery.highContrastOf(ctx);
        if (solid) return ColoredBox(color: canvasColor);
        return ClipRect(
          child: BackdropFilter(
            filter: ImageFilter.blur(sigmaX: 24, sigmaY: 24),
            child: DecoratedBox(
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topCenter,
                  end: Alignment.bottomCenter,
                  colors: [
                    canvasColor.withValues(alpha: 0.96),
                    canvasColor.withValues(alpha: 0.90),
                    canvasColor.withValues(alpha: 0.68),
                    canvasColor.withValues(alpha: 0.0),
                  ],
                  stops: const [0.0, 0.56, 0.84, 1.0],
                ),
              ),
              child: const SizedBox.expand(),
            ),
          ),
        );
      },
    );
  }
}

/// Builds the top bar shared by root Settings and pushed Settings sub-pages.
AppBar settingsAppBar(
  BuildContext context, {
  required String title,
  bool rail = false,
  bool closeButton = false,
  List<Widget> actions = const [],
}) {
  final sp = SettingsPalette.of(context);
  final glassSub = sp.ios && !rail;
  final route = ModalRoute.of(context);
  final dismissible = (route?.impliesAppBarDismissal ?? false) || Navigator.of(context).canPop();
  Widget? leading;
  if (rail) {
    leading = SidebarToggle.maybe(context);
  } else if (glassSub && dismissible) {
    leading = closeButton
        ? phoneBarGroup(
            context,
            IconButton(
              tooltip: '关闭',
              icon: const Icon(CupertinoIcons.xmark, size: 19),
              onPressed: () => Navigator.of(context).maybePop(),
            ),
          )
        : iosBackButton(context);
  }
  return AppBar(
    automaticallyImplyLeading: !rail && leading == null,
    leadingWidth: glassSub && leading != null ? 64 : null,
    leading: leading,
    centerTitle: glassSub,
    titleSpacing: rail ? 16 : (glassSub ? 4 : null),
    backgroundColor: glassSub ? Colors.transparent : sp.canvas,
    surfaceTintColor: Colors.transparent,
    scrolledUnderElevation: 0,
    flexibleSpace: glassSub ? SettingsTopBackdrop(canvasColor: sp.canvas) : null,
    shape: rail ? Border(bottom: BorderSide(color: context.palette.line, width: .5)) : null,
    title: Text(
      title,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(
        fontSize: glassSub ? 17 : (rail ? 17 : 20),
        fontWeight: FontWeight.w600,
        color: context.palette.text,
      ),
    ),
    actions: glassSub && actions.isNotEmpty
        ? [
            phoneBarGroup(
              context,
              actions.length == 1
                  ? actions.first
                  : Row(mainAxisSize: MainAxisSize.min, children: actions),
            ),
            const SizedBox(width: 12),
          ]
        : [
            ...actions,
            if (actions.isNotEmpty) const SizedBox(width: 6),
          ],
  );
}

/// Full-page scaffold for pushed Settings sub-pages, keeping the same inset-grouped
/// look, blurred iOS top bar, iPad maxWidth centering, and window-control avoidance.
class SettingsSubpageScaffold extends StatelessWidget {
  const SettingsSubpageScaffold({
    super.key,
    required this.title,
    required this.children,
    this.actions = const [],
    this.busy = false,
    this.onRefresh,
  });

  final String title;
  final List<Widget> children;
  final List<Widget> actions;
  final bool busy;
  final Future<void> Function()? onRefresh;

  @override
  Widget build(BuildContext context) {
    final sp = SettingsPalette.of(context);
    final rail = hasRail(context);
    final floatingBar = sp.ios && !rail;
    final header = WindowAppBar(
      context,
      settingsAppBar(context, title: title, rail: false, actions: actions),
    );
    final media = MediaQuery.of(context);
    final list = ListView(
      physics: sp.ios
          ? const AlwaysScrollableScrollPhysics(parent: BouncingScrollPhysics())
          : const AlwaysScrollableScrollPhysics(),
      padding: EdgeInsets.fromLTRB(
        16,
        (floatingBar ? media.padding.top + kToolbarHeight + 8 : 8) + (floatingBar ? header.drop : 0),
        16,
        28 + media.padding.bottom + media.viewInsets.bottom,
      ),
      children: children,
    );
    final content = onRefresh != null
        ? RefreshIndicator.adaptive(
            edgeOffset: floatingBar ? media.padding.top + kToolbarHeight : 0,
            onRefresh: onRefresh!,
            child: list,
          )
        : list;
    final scaffold = Scaffold(
      backgroundColor: sp.canvas,
      extendBodyBehindAppBar: floatingBar,
      appBar: header,
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 760),
          child: Stack(
            children: [
              content,
              if (busy)
                Positioned(
                  top: floatingBar ? media.padding.top + kToolbarHeight + header.drop : 0,
                  left: 0,
                  right: 0,
                  child: const LinearProgressIndicator(minHeight: 2),
                ),
            ],
          ),
        ),
      ),
    );
    return sp.ios ? BackdropGroup(child: scaffold) : scaffold;
  }
}

/// Inset-grouped rounded card container with crisp hairline dividers between rows.
class SettingsGroup extends StatelessWidget {
  const SettingsGroup({
    super.key,
    required this.children,
    this.dividerIndent = 54,
    this.margin = const EdgeInsets.only(bottom: 14),
  });

  final List<Widget> children;
  final double dividerIndent;
  final EdgeInsetsGeometry margin;

  @override
  Widget build(BuildContext context) {
    if (children.isEmpty) return const SizedBox.shrink();
    final sp = SettingsPalette.of(context);
    final shape = RoundedSuperellipseBorder(
      borderRadius: BorderRadius.circular(sp.cardRadius),
      side: BorderSide(color: sp.cardBorder, width: 0.5),
    );
    return Container(
      margin: margin,
      decoration: ShapeDecoration(
        color: sp.card,
        shape: shape,
        shadows: sp.ios && !sp.dark
            ? [
                BoxShadow(
                  color: Colors.black.withValues(alpha: 0.03),
                  blurRadius: 12,
                  offset: const Offset(0, 2),
                ),
              ]
            : null,
      ),
      child: Material(
        color: Colors.transparent,
        shape: shape,
        clipBehavior: Clip.antiAlias,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            for (final (index, child) in children.indexed) ...[
              if (index > 0)
                Divider(
                  height: 0.5,
                  thickness: 0.5,
                  indent: dividerIndent,
                  color: sp.divider,
                ),
              child,
            ],
          ],
        ),
      ),
    );
  }
}

/// Subtle indented section title above a [SettingsGroup].
class SettingsSectionHeader extends StatelessWidget {
  const SettingsSectionHeader(
    this.title, {
    super.key,
    this.top = 12,
  });

  final String title;
  final double top;

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(16, top, 16, 8),
    child: Text(
      title,
      style: TextStyle(
        fontSize: 13,
        fontWeight: FontWeight.w500,
        color: context.palette.text3,
        letterSpacing: 0.1,
      ),
    ),
  );
}

/// Subtle indented helper description below a [SettingsGroup].
class SettingsSectionFooter extends StatelessWidget {
  const SettingsSectionFooter(
    this.text, {
    super.key,
    this.color,
  });

  final String text;
  final Color? color;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
    child: Text(
      text,
      style: TextStyle(
        fontSize: 12.5,
        height: 1.42,
        color: color ?? context.palette.text3,
      ),
    ),
  );
}

enum SettingsAccessory { none, chevron, picker }

/// A native settings list row with optional icon/leading badge, title, subtitle,
/// right-aligned muted value, and chevron / picker indicator.
class SettingsRow extends StatelessWidget {
  const SettingsRow({
    super.key,
    this.icon,
    this.leading,
    required this.title,
    this.subtitle,
    this.value,
    this.valueColor,
    this.trailing,
    this.accessory = SettingsAccessory.chevron,
    this.onTap,
    this.danger = false,
    this.warning = false,
    this.titleWeight,
    this.titleStyle,
  });

  final IconData? icon;
  final Widget? leading;
  final String title;
  final String? subtitle;
  final String? value;
  final Color? valueColor;
  final Widget? trailing;
  final SettingsAccessory accessory;
  final VoidCallback? onTap;
  final bool danger;
  final bool warning;
  final FontWeight? titleWeight;
  final TextStyle? titleStyle;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final sp = SettingsPalette.of(context);
    final accentTone = danger
        ? p.red
        : warning
        ? p.amber
        : null;
    final iconColor = accentTone ?? sp.icon;
    final titleColor = accentTone ?? p.text;
    final hasValue = value != null && value!.trim().isNotEmpty;

    Widget? accessoryWidget;
    if (trailing != null) {
      accessoryWidget = trailing;
    } else if (accessory == SettingsAccessory.chevron) {
      accessoryWidget = Icon(
        sp.ios ? CupertinoIcons.chevron_right : Icons.chevron_right_rounded,
        size: sp.ios ? 16 : 20,
        color: sp.chevron,
      );
    } else if (accessory == SettingsAccessory.picker) {
      accessoryWidget = Icon(
        sp.ios ? CupertinoIcons.chevron_up_chevron_down : Icons.unfold_more_rounded,
        size: sp.ios ? 14 : 18,
        color: sp.chevron,
      );
    }

    final rowContent = ConstrainedBox(
      constraints: const BoxConstraints(minHeight: 52),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Row(
          children: [
            if (leading != null) ...[
              leading!,
              const SizedBox(width: 14),
            ] else if (icon != null) ...[
              SizedBox(
                width: 24,
                child: Center(
                  child: Icon(icon, size: sp.ios ? 21 : 22, color: iconColor),
                ),
              ),
              const SizedBox(width: 14),
            ],
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    title,
                    style: titleStyle ??
                        TextStyle(
                          fontSize: 16,
                          fontWeight: titleWeight ?? FontWeight.w400,
                          color: titleColor,
                          height: 1.25,
                        ),
                  ),
                  if (subtitle != null && subtitle!.isNotEmpty) ...[
                    const SizedBox(height: 2.5),
                    Text(
                      subtitle!,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12.5,
                        color: p.text3,
                        height: 1.32,
                      ),
                    ),
                  ],
                ],
              ),
            ),
            if (hasValue || accessoryWidget != null) ...[
              const SizedBox(width: 12),
              ConstrainedBox(
                constraints: BoxConstraints(
                  maxWidth: MediaQuery.sizeOf(context).width * 0.36,
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (hasValue)
                      Flexible(
                        child: Text(
                          value!,
                          textAlign: TextAlign.end,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            fontSize: 15,
                            color: valueColor ?? p.text3,
                          ),
                        ),
                      ),
                    if (hasValue && accessoryWidget != null) const SizedBox(width: 5),
                    ?accessoryWidget,
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );

    if (onTap == null) return rowContent;
    return InkWell(
      onTap: onTap,
      splashFactory: sp.ios ? NoSplash.splashFactory : null,
      highlightColor: sp.highlight,
      hoverColor: sp.highlight.withValues(alpha: 0.5),
      child: rowContent,
    );
  }
}

/// Native toggle row using iOS green [CupertinoSwitch] on iOS and adaptive [Switch] on Android.
class SettingsSwitchRow extends StatelessWidget {
  const SettingsSwitchRow({
    super.key,
    this.icon,
    required this.title,
    this.subtitle,
    required this.value,
    required this.onChanged,
  });

  final IconData? icon;
  final String title;
  final String? subtitle;
  final bool value;
  final ValueChanged<bool>? onChanged;

  @override
  Widget build(BuildContext context) {
    final sp = SettingsPalette.of(context);
    final enabled = onChanged != null;
    void toggle() {
      if (!enabled) return;
      if (sp.ios) HapticFeedback.selectionClick();
      onChanged!(!value);
    }

    return Semantics(
      toggled: value,
      enabled: enabled,
      child: SettingsRow(
        icon: icon,
        title: title,
        subtitle: subtitle,
        accessory: SettingsAccessory.none,
        onTap: enabled ? toggle : null,
        trailing: sp.ios
            ? CupertinoSwitch(
                value: value,
                activeTrackColor: sp.switchActive,
                onChanged: onChanged == null
                    ? null
                    : (v) {
                        HapticFeedback.selectionClick();
                        onChanged!(v);
                      },
              )
            : Switch.adaptive(
                value: value,
                onChanged: onChanged,
              ),
      ),
    );
  }
}

/// Native picker row: displays the current label with an up/down chevron (`⇅`)
/// and opens a glass popover menu on iOS or an adaptive sheet on Android.
class SettingsPickerRow<T> extends StatelessWidget {
  const SettingsPickerRow({
    super.key,
    this.icon,
    required this.title,
    this.subtitle,
    required this.value,
    required this.options,
    required this.onChanged,
    this.enabled = true,
  });

  final IconData? icon;
  final String title;
  final String? subtitle;
  final T value;
  final Map<T, String> options;
  final ValueChanged<T> onChanged;
  final bool enabled;

  Future<void> _pick(BuildContext context) async {
    if (!enabled || options.isEmpty) return;
    final ios = iosGlass(context);
    T? chosen;
    if (ios && options.length <= 10) {
      chosen = await showGlassMenu<T>(
        context: context,
        width: 224,
        items: [
          for (final entry in options.entries)
            GlassMenuItem<T>(
              value: entry.key,
              label: entry.value,
              selected: entry.key == value,
            ),
        ],
      );
    } else {
      chosen = await showAdaptiveSheet<T>(
        context: context,
        builder: (sheet) => SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.only(bottom: 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 4, 20, 10),
                  child: Text(title, style: Theme.of(sheet).textTheme.titleMedium),
                ),
                for (final entry in options.entries)
                  ListTile(
                    title: Text(entry.value),
                    trailing: entry.key == value
                        ? Icon(
                            ios ? CupertinoIcons.check_mark : Icons.check_rounded,
                            color: sheet.palette.accent,
                            size: 19,
                          )
                        : null,
                    onTap: () => Navigator.pop(sheet, entry.key),
                  ),
              ],
            ),
          ),
        ),
      );
    }
    if (chosen != null && chosen != value) {
      if (ios) HapticFeedback.selectionClick();
      onChanged(chosen);
    }
  }

  @override
  Widget build(BuildContext context) {
    final currentLabel = options[value] ?? value.toString();
    return Builder(
      builder: (rowContext) => SettingsRow(
        icon: icon,
        title: title,
        subtitle: subtitle,
        value: currentLabel,
        accessory: SettingsAccessory.picker,
        onTap: enabled ? () => _pick(rowContext) : null,
      ),
    );
  }
}

/// Clean borderless inline text field row inside a [SettingsGroup].
class SettingsTextFieldRow extends StatelessWidget {
  const SettingsTextFieldRow({
    super.key,
    required this.label,
    required this.controller,
    this.hintText,
    this.obscureText = false,
    this.enabled = true,
    this.maxLines = 1,
    this.keyboardType,
    this.suffix,
    this.onChanged,
  });

  final String label;
  final TextEditingController controller;
  final String? hintText;
  final bool obscureText;
  final bool enabled;
  final int maxLines;
  final TextInputType? keyboardType;
  final Widget? suffix;
  final ValueChanged<String>? onChanged;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 11, 16, 11),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            label,
            style: TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w500,
              color: p.text3,
            ),
          ),
          const SizedBox(height: 3),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: controller,
                  enabled: enabled,
                  obscureText: obscureText,
                  autocorrect: false,
                  enableSuggestions: false,
                  keyboardType: keyboardType,
                  maxLines: maxLines,
                  onChanged: onChanged,
                  style: TextStyle(fontSize: 16, color: p.text),
                  decoration: InputDecoration(
                    hintText: hintText,
                    hintStyle: TextStyle(fontSize: 15.5, color: p.text3.withValues(alpha: 0.72)),
                    isDense: true,
                    filled: false,
                    contentPadding: const EdgeInsets.symmetric(vertical: 4),
                    border: InputBorder.none,
                    enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none,
                    disabledBorder: InputBorder.none,
                  ),
                ),
              ),
              ?suffix,
            ],
          ),
        ],
      ),
    );
  }
}

/// Rounded primary action button matching native iOS pill style.
class SettingsPrimaryButton extends StatelessWidget {
  const SettingsPrimaryButton({
    super.key,
    required this.label,
    required this.onPressed,
  });

  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final labelStyle = Theme.of(context).textTheme.labelLarge?.copyWith(
      fontSize: 16,
      fontWeight: FontWeight.w600,
    );
    return Padding(
      padding: const EdgeInsets.only(top: 4, bottom: 10),
      child: SizedBox(
        width: double.infinity,
        height: 50,
        child: FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: p.ink,
            foregroundColor: p.inkText,
            shape: const StadiumBorder(),
            textStyle: labelStyle,
          ),
          onPressed: onPressed,
          child: Text(label),
        ),
      ),
    );
  }
}

/// Compact circular server/workspace badge matching Codex's account avatar row.
class SettingsAvatarBadge extends StatelessWidget {
  const SettingsAvatarBadge({
    super.key,
    required this.name,
    this.online = true,
  });

  final String name;
  final bool online;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final dark = Theme.of(context).brightness == Brightness.dark;
    final trimmed = name.trim();
    final initial = trimmed.isEmpty ? 'C' : String.fromCharCode(trimmed.runes.first).toUpperCase();
    return Stack(
      clipBehavior: Clip.none,
      children: [
        Container(
          width: 34,
          height: 34,
          decoration: BoxDecoration(
            shape: BoxShape.circle,
            color: dark ? const Color(0xFF333846) : const Color(0xFFE5DFD5),
          ),
          alignment: Alignment.center,
          child: Text(
            initial,
            style: TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w600,
              color: dark ? p.text : const Color(0xFF4A4238),
            ),
          ),
        ),
        Positioned(
          right: -1,
          bottom: -1,
          child: Container(
            width: 11,
            height: 11,
            decoration: BoxDecoration(
              shape: BoxShape.circle,
              color: online ? const Color(0xFF34C759) : p.amber,
              border: Border.all(
                color: SettingsPalette.of(context).card,
                width: 2,
              ),
            ),
          ),
        ),
      ],
    );
  }
}
