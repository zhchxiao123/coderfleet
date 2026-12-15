// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../models.dart';
import '../state.dart';
import 'glass.dart';
import 'theme.dart';

enum Destination { compose, history, search, lead, tasks, channels, schedules, archive, projects, accounts, settings, servers }

/// Only the available window matters, including when the app shares the screen.
bool dockSidebar(BuildContext context) => MediaQuery.sizeOf(context).width >= 900;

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
    final docked = widget.drawer != null && dockSidebar(context);
    // Removing an open drawer leaves Scaffold's open flag set. Let it close
    // first, including its local history entry and the chat feed callback.
    final closing = docked && _scaffold.currentState?.isDrawerOpen == true;
    if (closing) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _scaffold.currentState?.closeDrawer());
    }
    // Keep the scaffold in the same slot through rotation and window resizing.
    return Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SizedBox(width: docked ? 264 : 0, child: docked ? widget.drawer : null),
      Expanded(child: Scaffold(
        key: _scaffold,
        drawer: closing ? const SizedBox.shrink() : docked ? null : widget.drawer,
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
          child: Center(child: SizedBox(width: 760, height: double.infinity, child: widget.body)),
        ),
      )),
    ]);
  }
}

class WorkspaceDrawer extends StatelessWidget {
  const WorkspaceDrawer({super.key, required this.feed, required this.select, required this.openChannel,
    this.board, this.active = Destination.history});
  final ConversationFeed feed;
  final ValueChanged<Destination> select;
  final ValueChanged<String> openChannel;
  final Destination active;
  final LeadBoard? board;

  @override
  Widget build(BuildContext context) => board != null ? _drawer(context, board) : _DrawerData(
    feed: feed, builder: _drawer,
  );

  Widget _drawer(BuildContext context, LeadBoard? data) {
    final p = context.palette;
    final manage = feed.client.canManage;
    final docked = dockSidebar(context);
    void go(Destination to) {
      if (!docked) Navigator.pop(context);
      select(to);
    }

    final pending = data?.tasks.where((t) => t.status == 'wait').length ?? 0;
    final pins = data?.channels.where((c) => c.pinned).toList() ?? [];
    Widget link(IconData icon, String name, Destination to) => ListTile(
      minTileHeight: 46,
      selected: active == to,
      selectedColor: p.accent,
      selectedTileColor: p.accent.withValues(alpha: .10),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      leading: Icon(icon, size: 21),
      title: Text(name, style: const TextStyle(fontWeight: FontWeight.w500)),
      trailing: to == Destination.tasks && pending > 0
          ? Badge(backgroundColor:p.amber.withValues(alpha:.15), textColor:p.amber, label:Text('$pending')) : null,
      onTap: () => go(to),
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
                  if (docked) const SizedBox(width: 18) else ...[const SidebarButton(close: true), const SizedBox(width: 4)],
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
            Expanded(child: ListView(
              primary: false,
              padding: const EdgeInsets.symmetric(horizontal: 6),
              children: [
                if (docked) link(CupertinoIcons.square_pencil, '新对话', Destination.compose),
                link(Icons.auto_awesome_outlined, '领航', Destination.lead),
                link(CupertinoIcons.bubble_left_bubble_right, '对话', Destination.history),
                link(Icons.checklist_rounded, '任务', Destination.tasks),
                link(Icons.tag, '频道', Destination.channels),
                if (manage) ...[
                  const Divider(height: 32),
                  link(CupertinoIcons.cube, '项目', Destination.projects),
                  link(CupertinoIcons.person_2, '账号', Destination.accounts),
                  link(CupertinoIcons.slider_horizontal_3, '设置', Destination.settings),
                ],
                if (pins.isNotEmpty) ...[
                  const Divider(height: 32),
                  Padding(padding: const EdgeInsets.all(14), child: Text('置顶频道',style: TextStyle(color:p.text3,fontSize:13))),
                  for (final c in pins) ListTile(
                    leading: Icon(c.automatic ? CupertinoIcons.folder : Icons.tag, size:20),
                    title: Text(c.name, maxLines:1, overflow: TextOverflow.ellipsis),
                    onTap: () { if (!docked) Navigator.pop(context); openChannel(c.id); },
                  ),
                ],
              ],
            )),
            const Divider(),
            ListTile(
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
        child: Padding(padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom), child: content),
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

// Outside the lead screen read once when the drawer opens. Keep navigation usable offline.
class _DrawerData extends StatefulWidget {
  const _DrawerData({required this.feed, required this.builder});
  final ConversationFeed feed;
  final Widget Function(BuildContext, LeadBoard?) builder;
  @override
  State<_DrawerData> createState() => _DrawerDataState();
}
class _DrawerDataState extends State<_DrawerData> {
  late final data = widget.feed.client.leadChanges('',wait:Duration.zero).then((value)=>value?.view.board);
  @override
  Widget build(BuildContext context) => FutureBuilder<LeadBoard?>(
    future:data, builder:(context,snapshot)=>widget.builder(context,snapshot.data),
  );
}
