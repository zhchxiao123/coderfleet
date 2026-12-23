part of 'lead_board.dart';

/// One decision is featured, with the remaining tasks still in board order.
/// The entire card opens the task. No action on this page grants approval.
class _DecisionCard extends StatelessWidget {
  const _DecisionCard({required this.title, required this.task, required this.onTap});
  final String title;
  final LeadTask task;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tones = PhoneTones.of(context);
    final p = context.palette;
    final ios = tones.ios, dark = tones.dark;
    final amber = Color(dark ? 0xffffbe80 : 0xff9b4100);
    final base = ios ? tones.surface : Color(dark ? 0xff462b18 : 0xffffead5);
    final radius = BorderRadius.circular(ios ? 24 : 28);
    final description = task.line.isNotEmpty ? task.line : task.summary;
    return Semantics(
      button: true,
      child: DecoratedBox(
        decoration: BoxDecoration(
          borderRadius: radius,
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [ios ? Color.alphaBlend(amber.withValues(alpha: .065), base) : base, base],
          ),
          border: ios ? Border.all(color: amber.withValues(alpha: .29)) : null,
          boxShadow: ios
              ? [BoxShadow(color: context.soft.shadow, blurRadius: 22, offset: const Offset(0, 6))]
              : null,
        ),
        child: Material(
          type: MaterialType.transparency,
          child: InkWell(
            borderRadius: radius,
            onTap: onTap,
            child: Padding(
              padding: EdgeInsets.fromLTRB(21, ios ? 19 : 14, 18, 20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      if (!ios || task.pinned || task.needsDecision) ...[
                        Icon(task.pinned ? Icons.push_pin_outlined : Icons.schedule, color: p.amber, size: 18),
                        const SizedBox(width: 6),
                      ],
                      Expanded(
                        child: Text(
                          task.label.isEmpty ? '等你确认' : task.label,
                          style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: amber),
                        ),
                      ),
                      if (!ios)
                        Transform.rotate(
                          angle: .18,
                          child: DecoratedBox(
                            decoration: BoxDecoration(
                              color: Color(dark ? 0xffffbd80 : 0xffffbc72),
                              borderRadius: BorderRadius.circular(16),
                            ),
                            child: const Padding(
                              padding: EdgeInsets.all(9),
                              child: Icon(Icons.hourglass_top_rounded, size: 22, color: Color(0xff783400)),
                            ),
                          ),
                        ),
                    ],
                  ),
                  SizedBox(height: ios ? 12 : 6),
                  Text(
                    title,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(
                      color: p.text,
                      fontSize: ios ? 20 : 18,
                      fontWeight: FontWeight.w700,
                      height: 1.35,
                    ),
                  ),
                  if (description.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      description,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 15, color: ios ? p.text2 : p.text, height: 1.55),
                    ),
                  ],
                  const SizedBox(height: 17),
                  DecoratedBox(
                    decoration: ShapeDecoration(shape: const StadiumBorder(), color: ios ? null : amber),
                    child: Padding(
                      padding: ios
                          ? EdgeInsets.zero
                          : const EdgeInsets.symmetric(horizontal: 17, vertical: 11),
                      child: DefaultTextStyle.merge(
                        style: TextStyle(
                          fontWeight: FontWeight.w600,
                          color: ios ? p.text : base,
                          fontSize: 14,
                        ),
                        child: Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            const Text('查看任务'),
                            const SizedBox(width: 7),
                            Icon(
                              ios ? Icons.chevron_right : Icons.arrow_forward,
                              size: 17,
                              color: ios ? p.text : base,
                            ),
                          ],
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
    );
  }
}

extension _PhoneTasks on LeadBoardPanelState {
  Widget _taskRows(List<LeadTask> tasks) {
    final p = context.palette;
    final tones = PhoneTones.of(context);
    final ios = tones.ios;
    final radius = BorderRadius.circular(22);
    return Material(
      color: ios ? tones.surface : Colors.transparent,
      shape: RoundedRectangleBorder(
        borderRadius: radius,
        side: ios ? BorderSide(color: tones.edge) : BorderSide.none,
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final (i, t) in tasks.indexed) ...[
            if (i > 0) ios ? Divider(height: 1, indent: 49, color: p.line) : const SizedBox(height: 3),
            _taskRow(t, tones, i == 0, i == tasks.length - 1),
          ],
        ],
      ),
    );
  }

  Widget _taskRow(LeadTask t, PhoneTones tones, bool first, bool last) {
    final p = context.palette, ios = tones.ios;
    final channel = board.channel(t.channel);
    final waiting = t.needsDecision || t.status == 'wait';
    final running = !waiting && !t.failed && t.status == 'run';
    final color = running ? (ios ? p.text : tones.active) : taskColour(context, t);
    final icon = t.pinned
        ? Icons.push_pin_outlined
        : waiting
        ? Icons.notifications_none_rounded
        : switch (t.status) {
            'done' => Icons.check_circle_outline,
            'run' => Icons.schedule,
            'held' => Icons.pause_circle_outline,
            'suggested' => Icons.auto_awesome_outlined,
            _ => Icons.event_note_outlined,
          };
    final info = [
      if (channel != null) channel.name,
      if (t.label.isNotEmpty) t.label,
      if (t.status != 'done' && t.line.isNotEmpty) t.line,
      if (t.updated != null) relativeTime(t.updated!),
    ].join(' · ');
    return Material(
      color: ios ? Colors.transparent : tones.surface,
      borderRadius: BorderRadius.vertical(
        top: Radius.circular(first ? 22 : 5),
        bottom: Radius.circular(last ? 22 : 5),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => selectTask(t.id),
        child: Padding(
          padding: EdgeInsets.fromLTRB(15, ios ? 12 : 15, 12, ios ? 12 : 15),
          child: Row(
            children: [
              if (ios)
                Icon(icon, size: 21, color: color)
              else
                CircleAvatar(
                  radius: 21,
                  backgroundColor: Color.alphaBlend(color.withValues(alpha: .15), tones.surface),
                  child: Icon(icon, size: 21, color: color),
                ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      _taskTitle(t),
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 16, fontWeight: FontWeight.w500, color: p.text),
                    ),
                    if (info.isNotEmpty) ...[
                      const SizedBox(height: 4),
                      Text(
                        info,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: TextStyle(fontSize: 13, color: waiting ? p.amber : p.text3),
                      ),
                    ],
                  ],
                ),
              ),
              const SizedBox(width: 6),
              Icon(Icons.chevron_right_rounded, color: p.text3, size: 20),
            ],
          ),
        ),
      ),
    );
  }
}

class _PhoneFilter extends StatelessWidget {
  const _PhoneFilter({required this.bucket, required this.counts, required this.select});
  final String bucket;
  final Map<String, int> counts;
  final ValueChanged<String> select;

  @override
  Widget build(BuildContext context) {
    final tones = PhoneTones.of(context);
    final p = context.palette;
    final ios = tones.ios;
    final keys = counts.keys.toList();
    if (ios) {
      final selectedIndex = keys.indexOf(bucket).clamp(0, keys.isEmpty ? 0 : keys.length - 1);
      final look = context.soft;
      return Container(
        padding: const EdgeInsets.all(3),
        decoration: ShapeDecoration(color: p.fill, shape: const StadiumBorder()),
        child: LiquidGlassTrack(
          count: keys.length,
          selectedIndex: selectedIndex,
          height: 36,
          restingColor: look.raised,
          restingShadow: tones.dark
              ? null
              : [BoxShadow(color: Colors.black.withValues(alpha: .06), blurRadius: 5, offset: const Offset(0, 1))],
          onSelected: (index) => select(keys[index]),
          itemBuilder: (context, index, highlight) {
            final name = keys[index];
            final label = counts[name] == 0 ? name : '$name ${counts[name]}';
            return Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 6),
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontSize: 13.5,
                    color: Color.lerp(p.text2, p.text, highlight),
                    fontWeight: highlight > 0.5 ? FontWeight.w600 : FontWeight.w400,
                  ),
                ),
              ),
            );
          },
        ),
      );
    }
    final tabs = <Widget>[];
    for (final (index, name) in keys.indexed) {
      final selected = name == bucket;
      final label = Text(
        counts[name] == 0 ? name : '$name ${counts[name]}',
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(
          fontSize: 13.5,
          color: selected ? tones.onSelection : p.text,
          fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
        ),
      );
      if (index > 0) tabs.add(const SizedBox(width: 4));
      final radius = BorderRadius.horizontal(
        left: Radius.circular(index == 0 || selected ? 24 : 8),
        right: Radius.circular(index == counts.length - 1 || selected ? 24 : 8),
      );
      tabs.add(
        Expanded(
          child: Semantics(
            button: true,
            selected: selected,
            child: Material(
              color: selected ? tones.selection : tones.bar,
              borderRadius: radius,
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                onTap: () => select(name),
                child: SizedBox(
                  height: 44,
                  child: Row(
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      if (selected && counts.length == 3 && MediaQuery.sizeOf(context).width > 355) ...[
                        Icon(Icons.check, color: tones.onSelection, size: 16),
                        const SizedBox(width: 4),
                      ],
                      Flexible(child: label),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }
    return ios ? SoftTrack(children: tabs) : Row(children: tabs);
  }
}
