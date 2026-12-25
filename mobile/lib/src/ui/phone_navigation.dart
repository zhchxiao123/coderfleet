part of 'sidebar.dart';

/// Only the top-level workspace participates. Pushed conversations, dialogs and
/// sheets own their whole window and do not inherit the workspace tabs.
class PhoneNavigation extends InheritedWidget {
  const PhoneNavigation({
    super.key,
    required this.active,
    required this.select,
    required this.leadVisible,
    required this.pending,
    required super.child,
  });

  final Destination active;
  final ValueChanged<Destination> select;
  final bool leadVisible, pending;

  static PhoneNavigation? of(BuildContext context) =>
      context.dependOnInheritedWidgetOfExactType<PhoneNavigation>();

  @override
  bool updateShouldNotify(PhoneNavigation oldWidget) =>
      active != oldWidget.active ||
      pending != oldWidget.pending ||
      leadVisible != oldWidget.leadVisible ||
      select != oldWidget.select;
}

class PhoneTabs extends StatelessWidget {
  const PhoneTabs({super.key, required this.navigation});
  final PhoneNavigation navigation;

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final p = context.palette;
    final tones = PhoneTones.of(context);
    final page = switch (navigation.active) {
      Destination.tasks => 1,
      Destination.history || Destination.compose || Destination.lead => 0,
      _ => 2,
    };
    final tabs = [
      (
        Destination.history,
        '对话',
        ios ? CupertinoIcons.chat_bubble : Icons.chat_outlined,
        ios ? CupertinoIcons.chat_bubble_fill : Icons.chat_outlined,
      ),
      (
        Destination.tasks,
        '任务',
        ios ? CupertinoIcons.list_bullet : Icons.checklist_rounded,
        ios ? CupertinoIcons.list_bullet : Icons.checklist_rounded,
      ),
      (
        Destination.workbench,
        '工作台',
        ios ? CupertinoIcons.square_grid_2x2 : Icons.grid_view_rounded,
        ios ? CupertinoIcons.square_grid_2x2_fill : Icons.grid_view_rounded,
      ),
    ];
    final covered = PhoneDrawerHost.coversPage(context) || ModalRoute.isCurrentOf(context) == false;
    final duration = MediaQuery.disableAnimationsOf(context)
        ? Duration.zero
        : const Duration(milliseconds: 240);
    final Widget bar = ios
        ? LiquidGlassTrack(
            count: tabs.length,
            selectedIndex: page,
            height: 44,
            swellScaleY: 0.16,
            covered: covered,
            reselect: navigation.leadVisible,
            restingColor: tones.dark
                ? Colors.white.withValues(alpha: .14)
                : const Color(0xFF161821).withValues(alpha: .075),
            onSelected: (index) => navigation.select(tabs[index].$1),
            itemKeys: [for (final tab in tabs) ValueKey('phone-tab-${tab.$1.name}')],
            itemLabels: [for (final tab in tabs) tab.$2],
            itemBuilder: (context, index, highlight) {
              final tab = tabs[index];
              final iconColor = Color.lerp(p.text2, p.text, highlight)!;
              return Center(
                child: Transform.scale(
                  scale: 1.0 + 0.04 * highlight,
                  child: Badge(
                    isLabelVisible: index == 1 && navigation.pending,
                    backgroundColor: const Color(0xffff761f),
                    smallSize: 8,
                    offset: const Offset(3, -3),
                    child: Icon(
                      highlight > 0.5 ? tab.$4 : tab.$3,
                      size: 22,
                      color: iconColor,
                    ),
                  ),
                ),
              );
            },
          )
        : Stack(
            alignment: Alignment.center,
            children: [
              Positioned.fill(
                child: AnimatedAlign(
                  duration: duration,
                  curve: Curves.easeOutCubic,
                  alignment: AlignmentDirectional(page - 1.0, -1),
                  child: FractionallySizedBox(
                    widthFactor: 1 / 3,
                    child: Center(
                      heightFactor: 1,
                      child: Container(
                        height: 32,
                        width: 62,
                        decoration: ShapeDecoration(
                          shape: const StadiumBorder(),
                          color: tones.selection,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              Row(
                children: [
                  for (final (index, tab) in tabs.indexed)
                    Expanded(
                      child: Semantics(
                        selected: page == index,
                        button: true,
                        child: InkWell(
                          key: ValueKey('phone-tab-${tab.$1.name}'),
                          customBorder: const StadiumBorder(),
                          onTap: () => navigation.select(tab.$1),
                          child: SizedBox(
                            height: 56,
                            child: Column(
                              mainAxisAlignment: MainAxisAlignment.center,
                              children: [
                                Badge(
                                  isLabelVisible: index == 1 && navigation.pending,
                                  backgroundColor: const Color(0xffff761f),
                                  smallSize: 7,
                                  offset: const Offset(3, -2),
                                  child: Icon(
                                    tab.$3,
                                    size: 23,
                                    color: page == index ? tones.onSelection : p.text3,
                                  ),
                                ),
                                const SizedBox(height: 6),
                                Flexible(
                                  child: Text(
                                    tab.$2,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: TextStyle(
                                      fontSize: 12,
                                      fontWeight: page == index ? FontWeight.w600 : FontWeight.w500,
                                      color: page == index ? p.text : p.text2,
                                    ),
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            ],
          );
    final buttons = MediaQuery.withClampedTextScaling(
      maxScaleFactor: 1.35,
      child: Material(color: Colors.transparent, child: bar),
    );
    final tabsArea = SafeArea(
      top: false,
      bottom: !ios,
      minimum: ios ? const EdgeInsets.fromLTRB(14, 4, 14, 0) : const EdgeInsets.only(top: 12, bottom: 10),
      child: Center(
        heightFactor: 1,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxWidth: ios ? (tabletPortraitGlass(context) ? 252 : 228) : 480,
          ),
          child: ios
              ? IosTabGlass(
                  covered: covered,
                  child: buttons,
                )
              : buttons,
        ),
      ),
    );
    if (!ios) return ColoredBox(color: tones.nav, child: tabsArea);
    // Frameless 48pt pure-icon bar sitting cleanly above the home indicator
    // (safe area 34pt on iPhone portrait -> 22pt; 20-21pt on iPad/landscape -> 20pt).
    final safeBottom = MediaQuery.paddingOf(context).bottom;
    final baseBottom = safeBottom > 0 ? max(20.0, safeBottom - 12.0) : 8.0;
    final floating = Padding(
      padding: EdgeInsets.only(bottom: baseBottom),
      child: tabsArea,
    );
    return PhoneBottomVeil(strong: true, child: floating);
  }
}

/// A directory of existing actions. No separate requests or cached permissions.
class PhoneWorkbench extends StatelessWidget {
  const PhoneWorkbench({super.key, required this.feed, required this.drawer, required this.select});
  final ConversationFeed feed;
  final Widget drawer;
  final ValueChanged<Destination> select;

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final p = context.palette;
    final tones = PhoneTones.of(context);
    final floatingBar = ios && !hasRail(context);
    return WorkspaceScaffold(
      drawer: drawer,
      extendBodyBehindAppBar: floatingBar,
      scrollUnderTabs: true,
      backgroundColor: phoneCanvas(context),
      appBar: (rail) => AppBar(
        backgroundColor: ios && !rail ? Colors.transparent : phoneCanvas(context),
        surfaceTintColor: Colors.transparent,
        scrolledUnderElevation: 0,
        flexibleSpace: ios && !rail ? const PhoneTopVeil() : null,
        leadingWidth: ios && !rail ? 62 : null,
        leading: rail ? const RailLeading() : phoneBarGroup(context, const SidebarButton()),
        title: rail ? const Text('工作台') : null,
        actions: [
          phoneBarGroup(
            context,
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                IconButton(
                  tooltip: tones.dark ? '切换到浅色模式' : '切换到深色模式',
                  onPressed: () => toggleAppTheme(context),
                  icon: Icon(
                    ios
                        ? (tones.dark ? CupertinoIcons.sun_max : CupertinoIcons.moon)
                        : (tones.dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined),
                  ),
                ),
                if (feed.client.canManage)
                  IconButton(
                    tooltip: '设置',
                    onPressed: () => select(Destination.settings),
                    icon: Icon(ios ? CupertinoIcons.gear_alt : Icons.settings_outlined),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 12),
        ],
      ),
      body: ListenableBuilder(
        listenable: feed,
        builder: (context, _) {
          final manage = feed.client.canManage;
          final tools = [
            if (manage) ...[
              (
                Destination.projects,
                '项目',
                ios ? CupertinoIcons.folder_fill : Icons.folder_rounded,
                const Color(0xff008bfd),
              ),
              (
                Destination.accounts,
                '账号',
                ios ? CupertinoIcons.person_2_fill : Icons.people_rounded,
                const Color(0xff8856d5),
              ),
            ],
            (Destination.channels, '频道', ios ? CupertinoIcons.number : Icons.tag, const Color(0xff008675)),
            (
              Destination.schedules,
              '定时',
              ios ? CupertinoIcons.alarm_fill : Icons.schedule,
              const Color(0xfffb6528),
            ),
            if (manage)
              (
                Destination.operations,
                '操作记录',
                ios ? CupertinoIcons.doc_text_fill : Icons.assignment_rounded,
                Color(ios ? 0xff4266ff : 0xffc05285),
              ),
            if (feed.client.owner)
              (
                Destination.devices,
                '设备与配对',
                ios ? CupertinoIcons.device_phone_portrait : Icons.devices_rounded,
                const Color(0xff516684),
              )
            else
              (Destination.lead, '领航', ios ? CupertinoIcons.sparkles : Icons.auto_awesome_rounded, p.accent),
            if (!manage)
              (Destination.search, '搜索对话', ios ? CupertinoIcons.search : Icons.search_rounded, p.text2),
          ];
          final shape = RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(ios ? 24 : 26),
            side: ios ? BorderSide(color: tones.edge, width: 1) : BorderSide.none,
          );
          final server = Text(
            feed.client.profile.name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(
              color: ios ? p.text : tones.onSelection,
              fontSize: ios ? 15 : 21,
              fontWeight: ios ? FontWeight.w500 : FontWeight.w700,
            ),
          );
          final status = Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.circle, size: 8, color: feed.error == null ? p.green : p.amber),
              const SizedBox(width: 6),
              if (ios) ...[Flexible(child: server), const SizedBox(width: 8)],
              Text(
                feed.error != null
                    ? '正在重连'
                    : manage
                    ? '完整管理'
                    : '仅对话',
                style: TextStyle(fontSize: 13, color: p.text2),
              ),
              Icon(Icons.chevron_right_rounded, size: 18, color: p.text2),
            ],
          );
          return SafeArea(
            top: false,
            bottom: !ios,
            child: ListView(
              padding: EdgeInsets.fromLTRB(
                ios ? 19 : 17,
                floatingBar ? 10 + MediaQuery.paddingOf(context).top : 10,
                ios ? 19 : 17,
                ios ? 22 + MediaQuery.paddingOf(context).bottom : 22,
              ),
              children: [
                if (!hasRail(context)) ...[
                  Text(
                    '工作台',
                    style: TextStyle(
                      fontSize: ios ? 31 : 32,
                      fontWeight: ios ? FontWeight.w700 : FontWeight.w400,
                    ),
                  ),
                  const SizedBox(height: 20),
                ],
                if (!ios) ...[
                  Material(
                    shape: shape,
                    clipBehavior: Clip.antiAlias,
                    color: Theme.of(context).brightness == Brightness.dark
                        ? const Color(0xff185044)
                        : const Color(0xffdce6ff),
                    child: Stack(
                      children: [
                        Positioned.fill(
                          child: CustomPaint(
                            painter: _Landscape(Theme.of(context).brightness == Brightness.dark),
                          ),
                        ),
                        InkWell(
                          onTap: () => select(Destination.servers),
                          child: Container(
                            constraints: const BoxConstraints(minHeight: 136),
                            width: double.infinity,
                            padding: const EdgeInsets.fromLTRB(20, 20, 12, 44),
                            child: FractionallySizedBox(
                              widthFactor: .61,
                              alignment: AlignmentDirectional.topStart,
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [server, const SizedBox(height: 6), status],
                              ),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 14),
                ],
                LayoutBuilder(
                  builder: (context, constraints) {
                    final columns = constraints.maxWidth >= 530 ? 3 : 2;
                    return Wrap(
                      spacing: 12,
                      runSpacing: 12,
                      children: [
                        for (final (to, label, icon, color) in tools)
                          SizedBox(
                            width: (constraints.maxWidth - (columns - 1) * 12) / columns,
                            child: _ToolTile(
                              shape: shape,
                              label: label,
                              icon: icon,
                              color: color,
                              destination: to,
                              onTap: () => select(to),
                              count: to == Destination.projects && feed.projects.isNotEmpty
                                  ? feed.projects.length
                                  : null,
                            ),
                          ),
                      ],
                    );
                  },
                ),
                if (ios)
                  Padding(
                    padding: const EdgeInsets.only(top: 18),
                    child: Center(
                      child: TextButton(onPressed: () => select(Destination.servers), child: status),
                    ),
                  ),
              ],
            ),
          );
        },
      ),
    );
  }
}

Color phoneCanvas(BuildContext context) => PhoneTones.of(context).canvas;

Widget phoneBarGroup(BuildContext context, Widget child) {
  if (!iosGlass(context) || hasRail(context)) return child;
  return Center(
    widthFactor: 1,
    child: GlassPress(
      child: Glass(
        radius: 25,
        capsule: true,
        child: SizedBox(height: 44, width: child is Row ? null : 44, child: child),
      ),
    ),
  );
}

/// Native iOS circular glass back button for pushed/detail sub-pages.
/// Uses Flutter's [BackButton] by default so iOS chevron, semantics and `pageBack()` stay native.
Widget iosBackButton(
  BuildContext context, {
  VoidCallback? onPressed,
  String? tooltip,
}) {
  final ios = iosGlass(context);
  final Widget button = tooltip == null
      ? BackButton(onPressed: onPressed)
      : IconButton(
          tooltip: tooltip,
          icon: Icon(ios ? CupertinoIcons.back : Icons.arrow_back),
          onPressed: onPressed ?? () => Navigator.of(context).maybePop(),
        );
  return ios && !hasRail(context) ? phoneBarGroup(context, button) : button;
}

/// Shared clean iOS 26 sub-page AppBar (solid phoneCanvas, centered title, glass back & action pills).
AppBar iosSubpageAppBar(
  BuildContext context, {
  required Widget title,
  Widget? leading,
  List<Widget> actions = const [],
  bool rail = false,
  String? backTooltip,
  VoidCallback? onBack,
}) {
  final ios = iosGlass(context);
  final glassSub = ios && !rail;
  final canPop = Navigator.of(context).canPop();
  final resolvedLeading = leading ??
      (rail
          ? SidebarToggle.maybe(context)
          : (canPop || onBack != null)
          ? iosBackButton(context, onPressed: onBack, tooltip: backTooltip)
          : null);
  return AppBar(
    automaticallyImplyLeading: !rail && resolvedLeading == null,
    leadingWidth: glassSub && resolvedLeading != null ? 62 : null,
    leading: resolvedLeading,
    centerTitle: glassSub,
    titleSpacing: rail ? 16 : (glassSub ? 4 : null),
    backgroundColor: glassSub ? phoneCanvas(context) : null,
    surfaceTintColor: Colors.transparent,
    scrolledUnderElevation: 0,
    shape: rail ? Border(bottom: BorderSide(color: context.palette.line, width: .5)) : null,
    title: glassSub
        ? DefaultTextStyle.merge(
            style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: context.palette.text),
            child: title,
          )
        : title,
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

/// The server card illustration in the Android prototype. Draw at logical
/// resolution so the connections label remains separate and can scale.
class _Landscape extends CustomPainter {
  const _Landscape(this.dark);
  final bool dark;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 360, size.height / 132);
    final paint = Paint();
    canvas.drawCircle(const Offset(274, 59), 29, paint..color = Color(dark ? 0xffffedb7 : 0xffffbc64));
    if (dark) canvas.drawCircle(const Offset(286, 46), 26, paint..color = const Color(0xff185044));
    void ridge(Path path, int day, int night) => canvas.drawPath(
      path
        ..lineTo(360, 132)
        ..lineTo(0, 132)
        ..close(),
      paint..color = Color(dark ? night : day),
    );
    ridge(
      Path()
        ..moveTo(0, 108)
        ..quadraticBezierTo(50, 84, 105, 94)
        ..cubicTo(187, 108, 185, 44, 242, 65)
        ..quadraticBezierTo(299, 94, 360, 53),
      0xffa9c2fb,
      0xff76cdb8,
    );
    ridge(
      Path()
        ..moveTo(0, 100)
        ..quadraticBezierTo(53, 92, 106, 111)
        ..cubicTo(159, 125, 171, 89, 236, 92)
        ..cubicTo(312, 96, 315, 34, 360, 24),
      0xff506fc2,
      0xff2f7264,
    );
    ridge(
      Path()
        ..moveTo(138, 132)
        ..cubicTo(222, 104, 259, 126, 312, 88)
        ..quadraticBezierTo(339, 66, 360, 63),
      0xff193365,
      0xff0b241f,
    );
    for (final x in [307.0, 319.0, 338.0, 347.0]) {
      final y = x > 330 ? 64.0 : 90.0;
      canvas.drawPath(
        Path()
          ..moveTo(x - 5, y + 10)
          ..lineTo(x, y - 10)
          ..lineTo(x + 5, y + 10)
          ..close(),
        paint..color = Color(dark ? 0xff0b241f : 0xff193365),
      );
    }
    paint.color = dark ? const Color(0xffffedb7) : Colors.white.withValues(alpha: .82);
    for (final point in const [Offset(210, 44), Offset(315, 28), Offset(172, 28)]) {
      if (dark) {
        canvas.drawCircle(point, 1.7, paint);
      } else if (point.dx > 200) {
        canvas.drawCircle(point, 9, paint);
        canvas.drawOval(Rect.fromCenter(center: point + const Offset(0, 4), width: 38, height: 9), paint);
      }
    }
    final trail =
        (Path()
              ..moveTo(25, 132)
              ..cubicTo(98, 70, 188, 137, 252, 71))
            .computeMetrics()
            .first;
    paint
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.6
      ..color = Colors.white;
    for (double d = 0; d < trail.length; d += 9) {
      canvas.drawPath(trail.extractPath(d, d + 4), paint);
    }
    canvas.translate(250, 63);
    canvas.rotate(-.45);
    canvas.drawPath(
      Path()
        ..moveTo(-14, -11)
        ..lineTo(17, 0)
        ..lineTo(-14, 11)
        ..lineTo(-8, 1)
        ..lineTo(10, 0)
        ..lineTo(-8, -1)
        ..close(),
      paint..style = PaintingStyle.fill,
    );
  }

  @override
  bool shouldRepaint(_Landscape oldDelegate) => oldDelegate.dark != dark;
}

class _ToolTile extends StatelessWidget {
  const _ToolTile({
    required this.shape,
    required this.label,
    required this.icon,
    required this.color,
    required this.destination,
    required this.onTap,
    this.count,
  });

  final OutlinedBorder shape;
  final String label;
  final IconData icon;
  final Color color;
  final Destination destination;
  final VoidCallback onTap;
  final int? count;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final tones = PhoneTones.of(context);
    final ios = tones.ios;
    final title = Text(
      label,
      maxLines: 1,
      overflow: TextOverflow.ellipsis,
      style: TextStyle(color: p.text, fontWeight: FontWeight.w600, fontSize: 16),
    );
    final meta = count == null
        ? null
        : Text('$count 个', maxLines: 1, style: TextStyle(fontSize: 13, color: p.text3));
    final symbol = ios
        ? ShaderMask(
            blendMode: BlendMode.srcIn,
            shaderCallback: (rect) => LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color.lerp(color, Colors.white, .35)!, color, Color.lerp(color, Colors.black, .16)!],
            ).createShader(rect),
            child: switch (destination) {
              Destination.channels => const Icon(Icons.tag_rounded, size: 36),
              Destination.devices => const Icon(Icons.devices_rounded, size: 36),
              _ => Icon(icon, size: 36),
            },
          )
        : Container(
            height: 46,
            width: 46,
            decoration: BoxDecoration(
              borderRadius: BorderRadius.circular(destination == Destination.channels ? 15 : 25),
              color: Color.lerp(color, Colors.white, tones.dark ? .61 : .78),
            ),
            child: Icon(icon, color: Color.lerp(color, Colors.black, .44), size: 24),
          );
    return DecoratedBox(
      decoration: ShapeDecoration(
        shape: shape,
        shadows: ios
            ? [
                BoxShadow(
                  color: Colors.black.withValues(alpha: tones.dark ? .18 : .045),
                  blurRadius: 22,
                  offset: const Offset(0, 7),
                ),
              ]
            : null,
      ),
      child: Material(
        shape: shape,
        color: tones.surface,
        child: InkWell(
          customBorder: shape,
          onTap: onTap,
          child: Padding(
            padding: ios ? const EdgeInsets.fromLTRB(18, 19, 16, 17) : const EdgeInsets.all(15),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (ios) title else symbol,
                SizedBox(height: ios ? 30 : 18),
                Row(
                  children: [
                    if (ios) ...[symbol, const Spacer()] else Expanded(child: title),
                    if (meta != null && MediaQuery.textScalerOf(context).scale(13) <= 17) meta,
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
