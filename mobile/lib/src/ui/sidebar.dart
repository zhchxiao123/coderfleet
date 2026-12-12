// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoIcons;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../models.dart';
import '../state.dart';
import 'glass.dart';
import 'theme.dart';

enum Destination { compose, history, search, lead, schedules, archive, projects, accounts, settings, servers }

class WorkspaceDrawer extends StatelessWidget {
  const WorkspaceDrawer({super.key, required this.feed, required this.select, required this.open, this.active});
  final ConversationFeed feed;
  final ValueChanged<Destination> select;
  final ValueChanged<Conversation> open;
  final String? active;

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final manage = feed.client.canManage;
    final width = (MediaQuery.sizeOf(context).width * .88).clamp(0.0, 370.0);
    void go(Destination to) {
      Navigator.pop(context);
      select(to);
    }

    Widget link(IconData icon, String name, Destination to) => ListTile(
      minTileHeight: 46,
      leading: Icon(icon, size: 21, color: p.text),
      title: Text(name, style: const TextStyle(fontWeight: FontWeight.w500)),
      onTap: () => go(to),
    );
    Widget heading(String text) => Padding(
      padding: const EdgeInsets.fromLTRB(16, 18, 16, 6),
      child: Text(
        text,
        style: TextStyle(color: p.text2, fontWeight: FontWeight.w600, fontSize: 13),
      ),
    );
    Widget thread(Conversation c) => ListTile(
      dense: true,
      selected: c.id == active,
      selectedTileColor: p.fill,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(15)),
      title: Text(
        c.name,
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(fontSize: 15, color: p.text),
      ),
      subtitle: Text(
        [feed.project(c.projectId)?.name ?? c.projectId, if (c.standing.isNotEmpty) c.standing].join(' · '),
        style: TextStyle(
          fontSize: 12,
          color: c.waits
              ? p.amber
              : c.working
              ? p.accent
              : p.text2,
        ),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: Text(relativeTime(c.updatedAt), style: TextStyle(fontSize: 12, color: p.text2)),
      onTap: () {
        Navigator.pop(context);
        if (c.id != active) open(c);
      },
    );
    return Drawer(
      width: width,
      elevation: 0,
      backgroundColor: Colors.transparent,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.horizontal(right: Radius.circular(32))),
      clipBehavior: Clip.antiAlias,
      child: Glass(
        radius: 0,
        raised: false,
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4),
            child: Column(
              children: [
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(
                    children: [
                      const SidebarButton(close: true),
                      const SizedBox(width: 4),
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
                      IconButton(
                        tooltip: '新对话',
                        onPressed: () => go(Destination.compose),
                        icon: const Icon(CupertinoIcons.square_pencil),
                      ),
                    ],
                  ),
                ),
                Expanded(
                  child: ListenableBuilder(
                    listenable: feed,
                    builder: (context, _) {
                      final waiting = feed.conversations.where((c) => c.waits);
                      final recent = feed.conversations.where((c) => !c.waits).toList()
                        ..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
                      return ListView(
                        padding: const EdgeInsets.symmetric(horizontal: 6),
                        children: [
                          link(CupertinoIcons.bubble_left_bubble_right, '全部对话', Destination.history),
                          link(CupertinoIcons.compass, '领航', Destination.lead),
                          link(CupertinoIcons.clock, '定时任务', Destination.schedules),
                          if (manage)
                            Padding(
                              padding: const EdgeInsets.fromLTRB(4, 8, 4, 4),
                              child: DecoratedBox(
                                decoration: BoxDecoration(
                                  color: p.surface.withValues(alpha: .7),
                                  borderRadius: BorderRadius.circular(20),
                                ),
                                child: Row(
                                  children: [
                                    for (final (icon, label, target) in const [
                                      (CupertinoIcons.folder, '项目', Destination.projects),
                                      (CupertinoIcons.person_2, '账号', Destination.accounts),
                                      (CupertinoIcons.slider_horizontal_3, '管理', Destination.settings),
                                    ])
                                      Expanded(
                                        child: InkWell(
                                          onTap: () => go(target),
                                          borderRadius: BorderRadius.circular(18),
                                          child: Padding(
                                            padding: const EdgeInsets.symmetric(vertical: 12),
                                            child: Column(
                                              children: [
                                                Icon(icon, size: 21),
                                                const SizedBox(height: 5),
                                                Text(label, style: const TextStyle(fontSize: 13)),
                                              ],
                                            ),
                                          ),
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                            ),
                          if (waiting.isNotEmpty) ...[heading('等你回'), ...waiting.take(4).map(thread)],
                          if (recent.isNotEmpty) ...[heading('最近对话'), ...recent.take(10).map(thread)],
                          if (manage) link(CupertinoIcons.archivebox, '已归档', Destination.archive),
                        ],
                      );
                    },
                  ),
                ),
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
        ),
      ),
    );
  }
}
