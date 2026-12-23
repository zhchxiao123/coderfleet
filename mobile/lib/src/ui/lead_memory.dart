// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../models.dart';

/// One inspector in the existing sheet. Its pending rows still use the same
/// card handlers as the thread. Entry edits carry the version seen on open.
class LeadMemoryPanel extends StatefulWidget {
  const LeadMemoryPanel({
    super.key,
    required this.known,
    required this.refs,
    required this.pending,
    required this.change,
  });

  final LeadKnowledge known;
  final List<String>? refs;
  final List<Widget> pending;
  final Future<void> Function(LeadMemoryEntry, String, String, String?, String?) change;

  @override
  State<LeadMemoryPanel> createState() => _LeadMemoryPanelState();
}

class _LeadMemoryPanelState extends State<LeadMemoryPanel> {
  late String tab = widget.refs == null ? '正在用' : '当时提供';
  String query = '', scope = '';
  int limit = 30;

  Future<void> change(LeadMemoryEntry row, String action, LeadMemoryEntry? current) async {
    final base = widget.known.memoryBase;
    final editing = action == 'edit' || action == 'exception';
    final title = const {'edit': '更正', 'exception': '临时例外', 'pause': '停用', 'restore': '恢复'}[action]!;
    String text = action == 'edit' ? row.text : '', until = widget.known.memoryDay, error = '';
    bool busy = false;
    final changed = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (dialog) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          title: Text(title),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(row.scope),
                Text(row.text),
                if (action == 'restore' && current != null) Text('将替换「${current.text}」'),
                if (action == 'pause') Text(row.until.isEmpty ? '停用后保留历史。' : '常规安排立即恢复。'),
                if (editing)
                  TextFormField(
                    initialValue: text,
                    enabled: !busy,
                    onChanged: (value) => text = value,
                    decoration: const InputDecoration(labelText: '记忆内容'),
                  ),
                if (action == 'exception')
                  TextFormField(
                    initialValue: until,
                    enabled: !busy,
                    onChanged: (value) => until = value,
                    decoration: const InputDecoration(labelText: '有效至（含当天）', hintText: 'YYYY-MM-DD'),
                  ),
                if (error.isNotEmpty) Text(error, style: TextStyle(color: Theme.of(context).colorScheme.error)),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: busy ? null : () => Navigator.pop(dialog), child: const Text('取消')),
            FilledButton(
              onPressed: busy
                  ? null
                  : () async {
                      update(() => busy = true);
                      try {
                        await widget.change(
                          row,
                          action,
                          base,
                          editing ? text : null,
                          action == 'exception' ? until : null,
                        );
                        if (dialog.mounted) Navigator.pop(dialog, true);
                      } on BackendError catch (e) {
                        if (dialog.mounted) {
                          update(() {
                            busy = false;
                            error = e.message;
                          });
                        }
                      }
                    },
              child: Text('确认$title'),
            ),
          ],
        ),
      ),
    );
    if (changed == true && mounted) {
      setState(() => tab = action == 'pause' ? '历史' : '正在用');
    }
  }

  Widget entry(LeadMemoryEntry row) {
    final chain = widget.known.memories.where((e) => e.topic == row.topic);
    final current = chain.where((e) => e.active && e.until.isEmpty).firstOrNull;
    final extra = chain.where((e) => e.active && e.until.isNotEmpty).firstOrNull;
    Widget button(String action, String title) =>
        TextButton(onPressed: () => change(row, action, current), child: Text(title));
    return ExpansionTile(
      key: ValueKey('memory:${row.id}'),
      tilePadding: EdgeInsets.zero,
      title: Text(row.text, maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text(
        [
          row.scope,
          if (row.reason.isNotEmpty) row.reason else row.source,
          if (row.until.isNotEmpty) '有效至 ${row.until}',
        ].join(' · '),
      ),
      expandedCrossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (extra != null && current != null) Text('截至 ${extra.until} 采用「${extra.text}」，之后恢复「${current.text}」。'),
        if (row.locked)
          const Text('涉及限制、权限或敏感资料，请核对原文。')
        else
          Wrap(
            children: [
              if (row.active && extra == null) ...[button('edit', '更正'), button('exception', '临时例外')],
              if (row.active && (extra == null || row.until.isNotEmpty)) button('pause', '停用'),
              if (!row.active && row.until.isEmpty && extra == null && row.reason != '原文变更') button('restore', '恢复'),
            ],
          ),
        const Text('来源与变更', style: TextStyle(fontWeight: FontWeight.bold)),
        for (final e in chain.toList().reversed)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 5),
            child: SelectableText(
              [
                [if (e.at.isNotEmpty) e.at.split('T').first, e.source, if (e.reason.isNotEmpty) e.reason].join(' · '),
                e.text,
                if (e.quote.isNotEmpty) '原话　${e.quote}',
              ].join('\n'),
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final rows = widget.known.memories;
    final scopes = rows.map((e) => e.scope).toSet();
    final found = rows.where(
      (r) =>
          (!scopes.contains(scope) || r.scope == scope) &&
          [r.scope, r.text, r.quote].join(' ').toLowerCase().contains(query.trim().toLowerCase()),
    );
    final groups = {
      '正在用': found.where((r) => r.active).toList(),
      '待确认': <LeadMemoryEntry>[],
      '历史': found.where((r) => !r.active).toList().reversed.toList(),
      if (widget.refs != null) '当时提供': found.where((r) => widget.refs!.contains(r.id)).toList(),
    };
    final shown = groups[tab] ?? [];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 5,
          children: [
            for (final key in groups.keys)
              ChoiceChip(
                label: Text('$key ${key == '待确认' ? widget.pending.length : groups[key]!.length}'),
                selected: key == tab,
                showCheckmark: false,
                onSelected: (_) => setState(() {
                  tab = key;
                  limit = 30;
                }),
              ),
          ],
        ),
        if (tab == '待确认') ...[
          if (widget.pending.isEmpty) const Text('目前没有待确认的记忆。'),
          ...widget.pending,
        ] else ...[
          TextFormField(
            initialValue: query,
            decoration: const InputDecoration(hintText: '搜索记忆或原话'),
            onChanged: (value) => setState(() {
              query = value;
              limit = 30;
            }),
          ),
          DropdownButton<String>(
            isExpanded: true,
            value: scopes.contains(scope) ? scope : '',
            items: [
              for (final name in ['', ...scopes])
                DropdownMenuItem(
                  value: name,
                  child: Text(name.isEmpty ? '全部范围' : name, overflow: TextOverflow.ellipsis),
                ),
            ],
            onChanged: (value) => setState(() {
              scope = value ?? '';
              limit = 30;
            }),
          ),
          for (final row in shown.take(limit)) entry(row),
          if (shown.length > limit) TextButton(onPressed: () => setState(() => limit += 30), child: const Text('查看更多')),
          if (shown.isEmpty) const Text('没有匹配的记忆。'),
        ],
        const SizedBox(height: 12),
      ],
    );
  }
}
