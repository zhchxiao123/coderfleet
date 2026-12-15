// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../models.dart';
import '../state.dart';
import 'glass.dart';
import 'theme.dart';

enum Destination {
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

/// Only the available window matters, including when the app shares the screen.
bool dockSidebar(BuildContext context) => MediaQuery.sizeOf(context).width >= 900;

/// The sidebar belongs to the workspace, independently of the page on the right.
/// Compact windows always use a drawer and leave the wide preference untouched.
class WorkspaceLayout extends StatefulWidget {
  const WorkspaceLayout({super.key, required this.sidebar, required this.child});
  final Widget sidebar, child;

  @override
  State<WorkspaceLayout> createState() => _WorkspaceLayoutState();
}

class _WorkspaceLayoutState extends State<WorkspaceLayout> {
  bool expanded = true;

  void toggle() => setState(() => expanded = !expanded);

  @override
  Widget build(BuildContext context) {
    final wide = dockSidebar(context);
    return Row(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Offstage(
          offstage: !wide || !expanded,
          child: ExcludeFocus(excluding: !expanded, child: SizedBox(width: 264, child: wide ? widget.sidebar : null)),
        ),
        Expanded(
          child: _SidebarScope(expanded: expanded, toggle: toggle, child: widget.child),
        ),
      ],
    );
  }
}

class _SidebarScope extends InheritedWidget {
  const _SidebarScope({required this.expanded, required this.toggle, required super.child});
  final bool expanded;
  final VoidCallback toggle;

  @override
  bool updateShouldNotify(_SidebarScope oldWidget) => expanded != oldWidget.expanded;
}

class SidebarToggle extends StatelessWidget {
  const SidebarToggle({super.key});

  @override
  Widget build(BuildContext context) {
    final scope = context.dependOnInheritedWidgetOfExactType<_SidebarScope>()!;
    return IconButton(
      tooltip: scope.expanded ? '收起侧栏' : '打开侧栏',
      icon: Icon(CupertinoIcons.sidebar_left, size: 22, color: context.palette.text),
      onPressed: scope.toggle,
    );
  }
}

class WorkspaceScaffold extends StatefulWidget {
  const WorkspaceScaffold({
    super.key,
    this.drawer,
    required this.appBar,
    required this.body,
    this.onDrawerChanged,
    this.extendBodyBehindAppBar = false,
  });

  final Widget? drawer;
  final AppBar Function(bool docked) appBar;
  final Widget body;
  final ValueChanged<bool>? onDrawerChanged;
  final bool extendBodyBehindAppBar;

  @override
  State<WorkspaceScaffold> createState() => _WorkspaceScaffoldState();
}

class _WorkspaceScaffoldState extends State<WorkspaceScaffold> {
  final _scaffold = GlobalKey<ScaffoldState>();

  @override
  Widget build(BuildContext context) {
    final docked =
        widget.drawer != null && dockSidebar(context) && context.getInheritedWidgetOfExactType<_SidebarScope>() != null;
    // Removing an open drawer leaves Scaffold's open flag set. Let it close
    // first, including its local history entry and the chat feed callback.
    final closing = docked && _scaffold.currentState?.isDrawerOpen == true;
    if (closing) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _scaffold.currentState?.closeDrawer());
    }
    return Scaffold(
      key: _scaffold,
      drawer: closing
          ? const SizedBox.shrink()
          : docked
          ? null
          : widget.drawer,
      drawerEnableOpenDragGesture: !docked,
      drawerScrimColor: Colors.black.withValues(alpha: closing ? 0 : .22),
      onDrawerChanged: (open) {
        if (closing && !open) setState(() {});
        widget.onDrawerChanged?.call(open);
      },
      extendBodyBehindAppBar: widget.extendBodyBehindAppBar,
      appBar: widget.appBar(docked),
      body: Padding(
        padding: EdgeInsets.symmetric(horizontal: MediaQuery.sizeOf(context).width >= 600 ? 20 : 0),
        child: Center(
          child: SizedBox(width: 760, height: double.infinity, child: widget.body),
        ),
      ),
    );
  }
}

class WorkspaceDrawer extends StatefulWidget {
  const WorkspaceDrawer({
    super.key,
    required this.feed,
    required this.select,
    required this.openChannel,
    this.board,
    this.channel = '',
    this.active = Destination.history,
  });
  final ConversationFeed feed;
  final ValueChanged<Destination> select;
  final ValueChanged<String> openChannel;
  final Destination active;
  final String channel;
  final LeadBoard? board;

  @override
  State<WorkspaceDrawer> createState() => _WorkspaceDrawerState();
}

class _WorkspaceDrawerState extends State<WorkspaceDrawer> {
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
  void didUpdateWidget(WorkspaceDrawer oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.board != null) board = widget.board;
  }

  @override
  Widget build(BuildContext context) {
    final data = board, feed = widget.feed;
    final active = widget.active;
    final p = context.palette;
    final manage = feed.client.canManage;
    final docked = dockSidebar(context);
    void go(Destination to) {
      if (!docked) Navigator.pop(context);
      widget.select(to);
    }

    final pending = data?.tasks.where((t) => t.status == 'wait').length ?? 0;
    final pins = data?.channels.where((c) => c.pinned).toList() ?? [];
    final selectedPin = active == Destination.lead && pins.any((c) => c.id == widget.channel);
    Widget link(IconData icon, String name, Destination to, {String? channel}) => ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
      minLeadingWidth: 24,
      horizontalTitleGap: 12,
      minTileHeight: 46,
      selected: selectedPin ? channel == widget.channel : channel == null && active == to,
      selectedColor: p.accent,
      selectedTileColor: p.accent.withValues(alpha: .10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      leading: SizedBox(width: 24, child: Icon(icon, size: 21)),
      title: Text(
        name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w500),
      ),
      trailing: to == Destination.tasks && pending > 0
          ? Badge(backgroundColor: p.amber.withValues(alpha: .15), textColor: p.amber, label: Text('$pending'))
          : null,
      onTap: () {
        if (channel == null) return go(to);
        if (!docked) Navigator.pop(context);
        widget.openChannel(channel);
      },
    );
    final content = SafeArea(
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 4),
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: Row(
                children: [
                  if (docked)
                    const SizedBox(width: 18)
                  else ...[
                    const SidebarButton(close: true),
                    const SizedBox(width: 4),
                  ],
                  const Expanded(
                    child: Text(
                      'CoderFleet',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
                    ),
                  ),
                  IconButton(
                    tooltip: '搜索对话',
                    onPressed: () => go(Destination.search),
                    icon: const Icon(CupertinoIcons.search),
                  ),
                ],
              ),
            ),
            Expanded(
              child: ListView(
                primary: false,
                padding: const EdgeInsets.symmetric(horizontal: 6),
                children: [
                  link(CupertinoIcons.sparkles, '领航', Destination.lead),
                  link(CupertinoIcons.bubble_left_bubble_right, '对话', Destination.history),
                  link(CupertinoIcons.checkmark_square, '任务', Destination.tasks),
                  link(CupertinoIcons.number, '频道', Destination.channels),
                  if (manage) ...[
                    const Divider(height: 32),
                    link(CupertinoIcons.cube, '项目', Destination.projects),
                    link(CupertinoIcons.person_2, '账号', Destination.accounts),
                    link(CupertinoIcons.slider_horizontal_3, '设置', Destination.settings),
                  ],
                  if (pins.isNotEmpty) ...[
                    const Divider(height: 32),
                    Padding(
                      padding: const EdgeInsets.all(14),
                      child: Text('置顶频道', style: TextStyle(color: p.text3, fontSize: 13)),
                    ),
                    for (final c in pins)
                      link(
                        c.automatic ? CupertinoIcons.folder : CupertinoIcons.number,
                        c.name,
                        Destination.lead,
                        channel: c.id,
                      ),
                  ],
                ],
              ),
            ),
            const Divider(),
            ListTile(
              contentPadding: const EdgeInsets.symmetric(horizontal: 18),
              minLeadingWidth: 24,
              horizontalTitleGap: 12,
              leading: Icon(CupertinoIcons.rectangle_stack, color: p.text),
              title: Text(feed.client.profile.name, maxLines: 1, overflow: TextOverflow.ellipsis),
              subtitle: Text(manage ? '完整管理' : '仅对话', style: TextStyle(color: p.text2, fontSize: 12)),
              trailing: const Icon(CupertinoIcons.chevron_up_chevron_down, size: 16),
              onTap: () => go(Destination.servers),
            ),
          ],
        ),
      ),
    );
    if (docked) {
      return Material(
        color: p.surface,
        shape: Border(right: BorderSide(color: p.line, width: .5)),
        child: Padding(
          padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
          child: content,
        ),
      );
    }
    return Drawer(
      width: (MediaQuery.sizeOf(context).width * .88).clamp(0.0, 370.0),
      elevation: 0,
      backgroundColor: Colors.transparent,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.horizontal(right: Radius.circular(32))),
      clipBehavior: Clip.antiAlias,
      child: Glass(radius: 0, raised: false, child: content),
    );
  }
}
