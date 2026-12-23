import 'dart:async';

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
    this.load,
    this.review,
  });

  final Future<LeadRecallPage> Function(String, String, int)? load;
  final Future<void> Function(
    LeadRecollection,
    String,
    String,
    String?,
    String?,
  )?
  review;
  final LeadKnowledge known;
  final List<String>? refs;
  final List<Widget> pending;
  final Future<void> Function(LeadMemoryEntry, String, String, String?, String?)
  change;

  @override
  State<LeadMemoryPanel> createState() => _LeadMemoryPanelState();
}

class _LeadMemoryPanelState extends State<LeadMemoryPanel> {
  late String tab = widget.refs == null ? '正在用' : '当时提供';
  String query = '', scope = '';
  int limit = 30;

  Future<void> change(
    LeadMemoryEntry row,
    String action,
    LeadMemoryEntry? current,
  ) async {
    final base = widget.known.memoryBase;
    final editing = action == 'edit' || action == 'exception';
    final title = const {
      'edit': '更正',
      'exception': '临时例外',
      'pause': '停用',
      'restore': '恢复',
    }[action]!;
    String text = action == 'edit' ? row.text : '',
        until = widget.known.memoryDay,
        error = '';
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
                if (action == 'restore' && current != null)
                  Text('将替换「${current.text}」'),
                if (action == 'pause')
                  Text(row.until.isEmpty ? '停用后保留历史。' : '常规安排立即恢复。'),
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
                    decoration: const InputDecoration(
                      labelText: '有效至（含当天）',
                      hintText: 'YYYY-MM-DD',
                    ),
                  ),
                if (error.isNotEmpty)
                  Text(
                    error,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: busy ? null : () => Navigator.pop(dialog),
              child: const Text('取消'),
            ),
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
    final extra = chain
        .where((e) => e.active && e.until.isNotEmpty)
        .firstOrNull;
    Widget button(String action, String title) => TextButton(
      onPressed: () => change(row, action, current),
      child: Text(title),
    );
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
        if (extra != null && current != null)
          Text('截至 ${extra.until} 采用「${extra.text}」，之后恢复「${current.text}」。'),
        if (row.locked)
          const Text('涉及限制、权限或敏感资料，请核对原文。')
        else
          Wrap(
            children: [
              if (row.active && extra == null) ...[
                button('edit', '更正'),
                button('exception', '临时例外'),
              ],
              if (row.active && (extra == null || row.until.isNotEmpty))
                button('pause', '停用'),
              if (!row.active &&
                  row.until.isEmpty &&
                  extra == null &&
                  row.reason != '原文变更')
                button('restore', '恢复'),
            ],
          ),
        const Text('来源与变更', style: TextStyle(fontWeight: FontWeight.bold)),
        for (final e in chain.toList().reversed)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 5),
            child: SelectableText(
              [
                [
                  if (e.at.isNotEmpty) e.at.split('T').first,
                  e.source,
                  if (e.reason.isNotEmpty) e.reason,
                ].join(' · '),
                e.text,
                if (e.quote.isNotEmpty) '原话　${e.quote}',
              ].join('\n'),
            ),
          ),
      ],
    );
  }

  bool get available => widget.known.recallStamp != null && widget.load != null;
  LeadRecallPage? page;
  final search = TextEditingController();
  Timer? debounce;
  int sequence = 0, offset = 0;
  bool loading = false, failed = false, selected = false;
  String group = '';

  @override
  void initState() {
    super.initState();
    fetch();
  }

  @override
  void didUpdateWidget(LeadMemoryPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.known.recallStamp != widget.known.recallStamp ||
        oldWidget.known.memoryBase != widget.known.memoryBase) {
      fetch();
    }
  }

  @override
  void dispose() {
    debounce?.cancel();
    search.dispose();
    super.dispose();
  }

  void fetch({int start = 0, bool wait = false}) {
    final ticket = ++sequence;
    debounce?.cancel();
    failed = false;
    page = null;
    loading = available;
    offset = start;
    if (!available) return;
    debounce = Timer(Duration(milliseconds: wait ? 250 : 0), () async {
      try {
        final next = await widget.load!(query, scope, start);
        if (!mounted || ticket != sequence) return;
        setState(() {
          page = next;
          loading = false;
          if (!selected &&
              widget.refs == null &&
              !widget.known.memories.any((row) => row.active)) {
            if (widget.pending.isNotEmpty || next.candidates > 0) {
              tab = '待确认';
            } else if (next.experiences > 0 && !next.working) {
              tab = '近期经历';
            }
          }
        });
      } catch (_) {
        if (!mounted || ticket != sequence) return;
        setState(() {
          loading = false;
          failed = true;
        });
      }
    });
  }

  Future<void> review(LeadRecollection row, bool save) async {
    final base = widget.known.memoryBase;
    final choices = widget.known.memories
        .where(
          (r) =>
              r.scope == row.scope &&
              r.active &&
              !r.locked &&
              !widget.known.memories.any(
                (other) =>
                    other.active &&
                    other.topic == r.topic &&
                    other.until.isNotEmpty,
              ),
        )
        .toList();
    String? replace = choices
        .where((r) => r.id == row.previous)
        .firstOrNull
        ?.id;
    String value = row.text, error = '';
    bool busy = false;
    final done = await showDialog<bool>(
      context: context,
      barrierDismissible: false,
      builder: (dialog) => StatefulBuilder(
        builder: (context, update) => AlertDialog(
          title: Text(save ? '记到「${row.scope}」' : '不采用这条建议？'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('${row.day} · 原话　${row.text}'),
                if (save) ...[
                  TextFormField(
                    initialValue: value,
                    enabled: !busy,
                    maxLength: 300,
                    maxLines: null,
                    onChanged: (v) => value = v,
                    decoration: const InputDecoration(labelText: '确认后的记忆'),
                  ),
                  if (choices.isNotEmpty)
                    DropdownButton<String>(
                      isExpanded: true,
                      value: replace ?? '',
                      items: [
                        const DropdownMenuItem(value: '', child: Text('新增一条')),
                        for (final r in choices)
                          DropdownMenuItem(
                            value: r.id,
                            child: Text(
                              '替换 · ${r.text}',
                              overflow: TextOverflow.ellipsis,
                            ),
                          ),
                      ],
                      onChanged: busy
                          ? null
                          : (id) =>
                                update(() => replace = id == '' ? null : id),
                    ),
                  if (replace != null)
                    Text(
                      '将替换「${choices.firstWhere((r) => r.id == replace).text}」',
                    ),
                ] else
                  const Text('原话仍保留在近期经历中。'),
                if (error.isNotEmpty)
                  Text(
                    error,
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.error,
                    ),
                  ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: busy ? null : () => Navigator.pop(dialog),
              child: const Text('取消'),
            ),
            FilledButton(
              onPressed: busy
                  ? null
                  : () async {
                      update(() => busy = true);
                      try {
                        await widget.review!(
                          row,
                          base,
                          save ? 'confirm' : 'decline',
                          save ? value : null,
                          save ? replace : null,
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
              child: Text(save ? '确认保存' : '确认不采用'),
            ),
          ],
        ),
      ),
    );
    if (done == true && mounted) {
      setState(() {
        selected = true;
        if (save) {
          tab = '正在用';
          search.clear();
          query = group = scope = '';
        }
        fetch();
      });
    }
  }

  Widget experience(LeadRecollection row) => ExpansionTile(
    key: ValueKey('recall:${row.id}'),
    tilePadding: EdgeInsets.zero,
    expandedCrossAxisAlignment: CrossAxisAlignment.start,
    title: Text(row.text, maxLines: 2, overflow: TextOverflow.ellipsis),
    subtitle: Text('${row.day} · ${row.scope} · ${row.source}'),
    children: [
      SelectableText(row.text),
      if (row.earlier.isNotEmpty) Text('较早的原话　${row.earlier}'),
      if (row.pending) Text('${row.reason}，尚未写入长期记忆。'),
      if (row.previousText.isNotEmpty) Text('可能相关的现行记忆　${row.previousText}'),
      if (row.result.isNotEmpty) Text('当时的答复　${row.result}'),
      if (widget.review != null && row.canSave && page?.working == false)
        Wrap(
          children: [
            TextButton(
              onPressed: () => review(row, true),
              child: const Text('整理成记忆'),
            ),
            if (row.pending)
              TextButton(
                onPressed: () => review(row, false),
                child: const Text('不采用'),
              ),
          ],
        ),
    ],
  );

  @override
  Widget build(BuildContext context) {
    final rows = widget.known.memories;
    final scopes = {
      ...rows.map((r) => r.scope),
      ...?page?.scopes,
      if (scope.isNotEmpty) scope,
    };
    final found = rows.where(
      (r) =>
          (scope.isEmpty || r.scope == scope) &&
          [
            r.scope,
            r.text,
            r.quote,
          ].join(' ').toLowerCase().contains(query.trim().toLowerCase()),
    );
    final active = found.where((r) => r.active).toList();
    final groups = {
      '正在用': active,
      '待确认': <LeadMemoryEntry>[],
      '历史': found.where((r) => !r.active).toList().reversed.toList(),
      if (available) '近期经历': <LeadMemoryEntry>[],
      if (widget.refs != null)
        '当时提供': found.where((r) => widget.refs!.contains(r.id)).toList(),
    };
    final shown = (groups[tab] ?? []).where(
      (r) => tab != '正在用' || group.isEmpty || r.group == group,
    );
    final count = {
      '待确认': widget.pending.length + (page?.candidates ?? 0),
      '近期经历': page?.experiences ?? 0,
    };
    final recalled = tab == '近期经历' ? page?.journal : page?.pending;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          spacing: 5,
          children: [
            for (final key in groups.keys)
              ChoiceChip(
                label: Text('$key ${count[key] ?? groups[key]!.length}'),
                selected: key == tab,
                showCheckmark: false,
                onSelected: (_) => setState(() {
                  selected = true;
                  tab = key;
                  limit = 30;
                  if (offset > 0) fetch();
                }),
              ),
          ],
        ),
        if (available && tab == '正在用')
          Wrap(
            spacing: 5,
            children: [
              for (final name in ['', '关于我', '长期约定', '项目记忆'])
                ChoiceChip(
                  label: Text(
                    '${name.isEmpty ? '全部' : name} ${active.where((r) => name.isEmpty || r.group == name).length}',
                  ),
                  selected: group == name,
                  showCheckmark: false,
                  onSelected: (_) => setState(() {
                    group = name;
                    limit = 30;
                  }),
                ),
            ],
          ),
        if (available || tab != '待确认') ...[
          TextFormField(
            controller: search,
            decoration: const InputDecoration(hintText: '搜索记忆或原话'),
            onChanged: (value) => setState(() {
              query = value;
              limit = 30;
              selected = true;
              fetch(wait: true);
            }),
          ),
          DropdownButton<String>(
            isExpanded: true,
            value: scope,
            items: [
              for (final name in ['', ...scopes])
                DropdownMenuItem(
                  value: name,
                  child: Text(
                    name.isEmpty ? '全部范围' : name,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
            ],
            onChanged: (value) => setState(() {
              scope = value ?? '';
              limit = 30;
              selected = true;
              fetch();
            }),
          ),
        ],
        if (loading)
          const LinearProgressIndicator()
        else if (failed)
          TextButton(
            onPressed: () => setState(() => fetch()),
            child: const Text('经历读取失败，点此重试'),
          )
        else if (page?.working == true)
          Text('正在本机整理历史记录 · ${page!.processed} / ${page!.total}'),
        if (page?.problem.isNotEmpty == true) Text(page!.problem),
        if (tab == '待确认' || tab == '近期经历') ...[
          if (tab == '待确认' && offset == 0) ...widget.pending,
          if (!loading && !failed && page?.working != true && count[tab] == 0)
            Text(tab == '待确认' ? '目前没有待确认的记忆。' : '没有可展示的经历。含敏感信息的消息不会摘录。'),
          if (recalled != null) ...[
            for (final row in recalled) experience(row),
            Wrap(
              children: [
                if (offset > 0)
                  TextButton(
                    onPressed: () => setState(() => fetch(start: offset - 30)),
                    child: const Text('上一页'),
                  ),
                if (offset + recalled.length <
                    (tab == '近期经历' ? page!.experiences : page!.candidates))
                  TextButton(
                    onPressed: () => setState(() => fetch(start: offset + 30)),
                    child: const Text('下一页'),
                  ),
              ],
            ),
          ],
        ] else ...[
          for (final row in shown.take(limit)) entry(row),
          if (shown.length > limit)
            TextButton(
              onPressed: () => setState(() => limit += 30),
              child: const Text('查看更多'),
            ),
          if (shown.isEmpty && !loading)
            Text(
              tab == '正在用' && rows.isEmpty
                  ? '还没有长期记忆。可以从近期经历中选一条，或在聊天里说「记住：…」。'
                  : '没有匹配的记忆。',
            ),
        ],
        const SizedBox(height: 12),
      ],
    );
  }
}
