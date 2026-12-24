// Native Flutter renderer for 领航's declarative Intelligent UI (`RichUiSpec` compiled by node-app/src/rich-ui.ts).
// Zero WebView, zero arbitrary JS: every primitive maps to native Flutter widgets inheriting SoftLook & Palette,
// and interactive local state is preserved across thread refreshes via [RichUiStateStore].
import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'theme.dart';

/// Holds per-block local interactive state (active tab, diff mode/fold, table sort/filter, checklist ticks)
/// keyed by `<messageId>:<blockId>` so background list refreshes never discard user interactions.
class RichUiStateStore {
  final Map<String, Object?> _values = {};
  static const _maxEntries = 400;

  T? read<T>(String key) {
    final value = _values[key];
    return value is T ? value : null;
  }

  void write(String key, Object? value) {
    if (!_values.containsKey(key) && _values.length >= _maxEntries) {
      _values.remove(_values.keys.first);
    }
    _values[key] = value;
  }

  void clear() => _values.clear();
}

typedef _TableState = ({int col, int dir, String query, String chip});
typedef _DiffState = ({String mode, bool changesOnly});
typedef _LineChartState = ({Set<int> hidden, int activeIdx});

class RichUiPanel extends StatefulWidget {
  const RichUiPanel({
    super.key,
    required this.spec,
    required this.stateKey,
    this.store,
    this.onConversation,
    this.onTask,
    this.onAsk,
    this.onDraft,
    this.onRefreshLive,
    this.collapsible = false,
    this.collapsedByDefault = false,
  });

  final Map<String, dynamic> spec;
  final String stateKey;
  final RichUiStateStore? store;
  final void Function(String conversationId)? onConversation;
  final void Function(String taskId)? onTask;
  final void Function(String askId)? onAsk;
  final void Function(String text)? onDraft;
  final Future<Map<String, dynamic>?> Function(Map<String, dynamic> query)? onRefreshLive;
  final bool collapsible;
  final bool collapsedByDefault;

  @override
  State<RichUiPanel> createState() => _RichUiPanelState();
}

class _RichUiPanelState extends State<RichUiPanel> {
  late final RichUiStateStore _localStore = RichUiStateStore();
  final Map<String, TextEditingController> _filterControllers = {};
  final Set<String> _copiedKeys = {};
  final Map<String, String> _flashLabels = {};
  final Map<String, Timer> _copyTimers = {};
  final Set<String> _refreshingLive = {};
  final Map<String, String> _decisionErrors = {};

  RichUiStateStore get _store => widget.store ?? _localStore;

  @override
  void dispose() {
    for (final controller in _filterControllers.values) {
      controller.dispose();
    }
    for (final timer in _copyTimers.values) {
      timer.cancel();
    }
    super.dispose();
  }

  TextEditingController _controllerFor(String key, String initial) {
    final existing = _filterControllers[key];
    if (existing != null) {
      if (existing.text != initial) {
        existing.value = TextEditingValue(text: initial, selection: TextSelection.collapsed(offset: initial.length));
      }
      return existing;
    }
    final created = TextEditingController(text: initial);
    _filterControllers[key] = created;
    return created;
  }

  void _flash(String id, String label) {
    _copyTimers[id]?.cancel();
    setState(() {
      _copiedKeys.add(id);
      _flashLabels[id] = label;
    });
    _copyTimers[id] = Timer(const Duration(milliseconds: 1400), () {
      if (mounted) {
        setState(() {
          _copiedKeys.remove(id);
          _flashLabels.remove(id);
        });
      }
    });
  }

  void _copy(String id, String text) {
    if (text.isEmpty) return;
    Clipboard.setData(ClipboardData(text: text));
    _flash(id, '已复制');
  }

  static String _shortClock(String iso) {
    if (iso.isEmpty) return '';
    final dt = DateTime.tryParse(iso)?.toLocal();
    if (dt == null) return '';
    return '${dt.hour.toString().padLeft(2, '0')}:${dt.minute.toString().padLeft(2, '0')}';
  }

  static String _str(Object? v) => v is String ? v : '';
  static List<Map<String, dynamic>> _maps(Object? v) => v is List
      ? [for (final item in v) if (item is Map) Map<String, dynamic>.from(item)]
      : const [];
  static List<String> _strings(Object? v) => v is List ? [for (final item in v) item?.toString() ?? ''] : const [];

  Color _toneColor(String tone, Palette palette, SoftLook soft) => switch (tone) {
        'good' => palette.green,
        'warn' => palette.amber,
        'bad' => palette.red,
        'info' => palette.accent,
        _ => palette.text2,
      };

  Color _toneTint(String tone, Palette palette, SoftLook soft) => switch (tone) {
        'good' => palette.green.withValues(alpha: 0.14),
        'warn' => soft.emberSoft,
        'bad' => palette.red.withValues(alpha: 0.14),
        'info' => soft.accentSoft,
        _ => palette.fill,
      };

  Color _barColor(String tone, Palette palette, SoftLook soft) => switch (tone) {
        'good' => palette.green,
        'warn' => soft.ember,
        'bad' => palette.red,
        'neutral' => palette.text3,
        _ => palette.accent,
      };

  static int _compareCell(String a, String b) {
    double? parseNum(String raw) {
      final cleaned = raw.trim().replaceFirst(RegExp(r'^[$€¥£+]'), '').replaceAll(',', '').replaceFirst(RegExp(r'(?:%|ms|kb|mb|gb|tb|s)$', caseSensitive: false), '');
      if (!RegExp(r'^-?\d+(?:\.\d+)?$').hasMatch(cleaned)) return null;
      return double.tryParse(cleaned);
    }

    final na = parseNum(a);
    final nb = parseNum(b);
    if (na != null && nb != null) return na.compareTo(nb);
    return a.toLowerCase().compareTo(b.toLowerCase());
  }

  static List<Map<String, dynamic>> _collapseDiffHunks(List<Map<String, dynamic>> hunks, {int radius = 2}) {
    final changed = <int>[];
    for (var i = 0; i < hunks.length; i++) {
      if (_str(hunks[i]['kind']) != 'same') changed.add(i);
    }
    if (changed.isEmpty) return hunks;
    final keep = List<bool>.filled(hunks.length, false);
    for (final idx in changed) {
      final start = (idx - radius).clamp(0, hunks.length - 1);
      final end = (idx + radius).clamp(0, hunks.length - 1);
      for (var i = start; i <= end; i++) {
        keep[i] = true;
      }
    }
    final out = <Map<String, dynamic>>[];
    var hidden = 0;
    for (var i = 0; i < hunks.length; i++) {
      if (keep[i]) {
        if (hidden > 0) {
          out.add({'kind': 'fold', 'count': hidden});
          hidden = 0;
        }
        out.add(hunks[i]);
      } else {
        hidden++;
      }
    }
    if (hidden > 0) out.add({'kind': 'fold', 'count': hidden});
    return out;
  }

  Widget _miniButton(
    BuildContext context, {
    Key? key,
    required String label,
    required VoidCallback onTap,
    bool active = false,
  }) {
    final palette = context.palette;
    final soft = context.soft;
    return InkWell(
      key: key,
      borderRadius: BorderRadius.circular(8),
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3.5),
        decoration: BoxDecoration(
          color: active ? soft.accentSoft : palette.fill,
          borderRadius: BorderRadius.circular(8),
        ),
        child: Text(
          label,
          style: TextStyle(
            fontSize: 11.5,
            fontWeight: FontWeight.w600,
            color: active ? palette.accent : palette.text2,
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final blocks = _maps(widget.spec['blocks']);
    if (blocks.isEmpty) return const SizedBox.shrink();
    final palette = context.palette;
    final soft = context.soft;
    final title = _str(widget.spec['title']);
    final subtitle = _str(widget.spec['subtitle']);
    final summary = _str(widget.spec['summary']).trim();
    final hasDataset = blocks.any((block) => block['binding'] != null ||
        _maps(block['tabs']).any((tab) => _maps(tab['blocks']).any((child) => child['binding'] != null)));
    final summaryKey = 'summary:${widget.stateKey}';
    final expandKey = '${widget.stateKey}:expanded';
    final isExpanded = !widget.collapsible
        ? true
        : (_store.read<bool>(expandKey) ?? !widget.collapsedByDefault);

    if (!isExpanded) {
      return Container(
        key: ValueKey('rui:${widget.stateKey}'),
        margin: const EdgeInsets.only(top: 10, bottom: 6),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(
          color: soft.block,
          borderRadius: BorderRadius.circular(SoftLook.blockRadius),
        ),
        child: Row(
          children: [
            Expanded(
              child: Row(
                children: [
                  Flexible(
                    child: Text(
                      title.isNotEmpty ? title : '结构化视图',
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600, color: palette.text),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                    decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
                    child: Text('${blocks.length} 个区块', style: TextStyle(fontSize: 11, color: palette.text3)),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 8),
            _miniButton(
              context,
              key: ValueKey('rui-expand:${widget.stateKey}'),
              label: '展开视图',
              active: true,
              onTap: () => setState(() => _store.write(expandKey, true)),
            ),
          ],
        ),
      );
    }

    return Container(
      key: ValueKey('rui:${widget.stateKey}'),
      margin: const EdgeInsets.only(top: 10, bottom: 6),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: soft.block,
        borderRadius: BorderRadius.circular(SoftLook.blockRadius),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (title.isNotEmpty || subtitle.isNotEmpty || summary.isNotEmpty || widget.collapsible) ...[
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      if (title.isNotEmpty)
                        Text(title, style: TextStyle(fontSize: 15, fontWeight: FontWeight.w700, color: palette.text, height: 1.3)),
                      if (subtitle.isNotEmpty)
                        Padding(
                          padding: const EdgeInsets.only(top: 2),
                          child: Text(subtitle, style: TextStyle(fontSize: 12.5, color: palette.text3, height: 1.35)),
                        ),
                    ],
                  ),
                ),
                if (widget.collapsible) ...[
                  const SizedBox(width: 6),
                  _miniButton(
                    context,
                    key: ValueKey('rui-collapse:${widget.stateKey}'),
                    label: '收起',
                    onTap: () => setState(() => _store.write(expandKey, false)),
                  ),
                ],
                if (summary.isNotEmpty) ...[
                  const SizedBox(width: 6),
                  _miniButton(
                    context,
                    key: ValueKey('rui-copy-summary:${widget.stateKey}'),
                    label: _copiedKeys.contains(summaryKey) ? '已复制' : (hasDataset ? '复制原始摘要' : '复制摘要'),
                    active: _copiedKeys.contains(summaryKey),
                    onTap: () => _copy(summaryKey, summary),
                  ),
                ],
              ],
            ),
            const SizedBox(height: 12),
          ],
          for (var i = 0; i < blocks.length; i++) ...[
            if (i > 0) const SizedBox(height: 12),
            _buildBlock(context, blocks[i]),
          ],
        ],
      ),
    );
  }

  Widget _buildBlock(BuildContext context, Map<String, dynamic> block) {
    final type = _str(block['type']);
    if (type == 'tabs') return _buildTabs(context, block);
    return _buildLeaf(context, block);
  }

  Widget _buildLeaf(BuildContext context, Map<String, dynamic> block) {
    if (_str(block['type']) == 'live') return _buildLive(context, block);
    return _buildStaticLeaf(context, block, keyPrefix: widget.stateKey);
  }

  Widget _buildStaticLeaf(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    if (_str(block['type']) == 'master_detail') {
      return _buildMasterDetail(context, block, keyPrefix: keyPrefix);
    }
    return _buildAtomicLeaf(context, block, keyPrefix: keyPrefix);
  }

  Widget _buildAtomicLeaf(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) => switch (_str(block['type'])) {
        'metrics' => _buildMetrics(context, block),
        'grid' => _buildGrid(context, block),
        'diff' => _buildDiff(context, block, keyPrefix: keyPrefix),
        'chart' => _buildChart(context, block, keyPrefix: keyPrefix),
        'table' => _buildTable(context, block, keyPrefix: keyPrefix),
        'checklist' => _buildChecklist(context, block, keyPrefix: keyPrefix),
        'timeline' => _buildTimeline(context, block),
        'code' => _buildCode(context, block, keyPrefix: keyPrefix),
        'callout' => _buildCallout(context, block),
        'actions' => _buildActions(context, _maps(block['items'])),
        'decision' => _buildDecision(context, block, keyPrefix: keyPrefix),
        'diagram' => _buildDiagram(context, block, keyPrefix: keyPrefix),
        _ => const SizedBox.shrink(),
      };

  Widget _blockTitle(BuildContext context, String title) => title.isEmpty
      ? const SizedBox.shrink()
      : Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Text(title, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: context.palette.text2)),
        );

  Widget _pill(BuildContext context, String text, String tone) {
    final palette = context.palette;
    final soft = context.soft;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
      decoration: BoxDecoration(color: _toneTint(tone, palette, soft), borderRadius: BorderRadius.circular(999)),
      child: Text(text, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: _toneColor(tone, palette, soft))),
    );
  }

  Widget _buildMetrics(BuildContext context, Map<String, dynamic> block) {
    final palette = context.palette;
    final soft = context.soft;
    final items = _maps(block['items']);
    if (items.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        LayoutBuilder(builder: (context, constraints) {
          final cols = constraints.maxWidth >= 520 ? (items.length.clamp(2, 4)) : (items.length == 1 ? 1 : 2);
          final gap = 8.0;
          final width = (constraints.maxWidth - gap * (cols - 1)) / cols;
          return Wrap(
            spacing: gap,
            runSpacing: gap,
            children: [
              for (final item in items)
                SizedBox(
                  width: width,
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                    decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(_str(item['label']), style: TextStyle(fontSize: 12, color: palette.text3)),
                        const SizedBox(height: 3),
                        Wrap(
                          crossAxisAlignment: WrapCrossAlignment.center,
                          spacing: 6,
                          runSpacing: 4,
                          children: [
                            Text(_str(item['value']), style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700, color: palette.text)),
                            if (_str(item['delta']).isNotEmpty) _pill(context, _str(item['delta']), _str(item['tone'])),
                          ],
                        ),
                        if (item['progress'] is num) ...[
                          const SizedBox(height: 6),
                          ClipRRect(
                            borderRadius: BorderRadius.circular(999),
                            child: Container(
                              height: 5,
                              color: palette.fill,
                              alignment: Alignment.centerLeft,
                              child: FractionallySizedBox(
                                widthFactor: ((item['progress'] as num).toDouble() / 100.0).clamp(0.0, 1.0),
                                child: Container(color: _barColor(_str(item['tone']), palette, soft)),
                              ),
                            ),
                          ),
                        ],
                        if (_str(item['note']).isNotEmpty)
                          Padding(
                            padding: const EdgeInsets.only(top: 4),
                            child: Text(_str(item['note']), style: TextStyle(fontSize: 11.5, color: palette.text3)),
                          ),
                      ],
                    ),
                  ),
                ),
            ],
          );
        }),
      ],
    );
  }

  Widget _buildGrid(BuildContext context, Map<String, dynamic> block) {
    final palette = context.palette;
    final soft = context.soft;
    final cards = _maps(block['cards']);
    if (cards.isEmpty) return const SizedBox.shrink();
    final requestedCols = block['columns'] == 3 ? 3 : 2;

    Widget cardView(Map<String, dynamic> card) {
      final kv = _maps(card['items']);
      final body = _str(card['body']);
      final badge = _str(card['badge']);
      final tone = _str(card['tone']);
      final actions = _maps(card['actions']);
      return Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(children: [
              Expanded(child: Text(_str(card['title']), style: TextStyle(fontSize: 14, fontWeight: FontWeight.w700, color: palette.text))),
              if (badge.isNotEmpty) _pill(context, badge, tone),
            ]),
            if (kv.isNotEmpty) ...[
              const SizedBox(height: 8),
              for (final entry in kv)
                Padding(
                  padding: const EdgeInsets.only(bottom: 4),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(_str(entry['label']), style: TextStyle(fontSize: 12.5, color: palette.text3)),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        _str(entry['value']),
                        textAlign: TextAlign.right,
                        style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: palette.text),
                      ),
                    ),
                  ]),
                ),
            ],
            if (body.isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(body, style: TextStyle(fontSize: 13, color: palette.text2, height: 1.45)),
            ],
            if (actions.isNotEmpty) ...[
              const SizedBox(height: 8),
              _buildActions(context, actions),
            ],
          ],
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        LayoutBuilder(builder: (context, constraints) {
          final cols = constraints.maxWidth < 520 ? 1 : requestedCols;
          if (cols == 1) {
            return Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                for (var i = 0; i < cards.length; i++) ...[
                  if (i > 0) const SizedBox(height: 8),
                  cardView(cards[i]),
                ],
              ],
            );
          }
          final gap = 10.0;
          final width = (constraints.maxWidth - gap * (cols - 1)) / cols;
          return Wrap(
            spacing: gap,
            runSpacing: gap,
            children: [for (final card in cards) SizedBox(width: width, child: cardView(card))],
          );
        }),
      ],
    );
  }

  Widget _buildTabs(BuildContext context, Map<String, dynamic> block) {
    final tabs = _maps(block['tabs']);
    if (tabs.isEmpty) return const SizedBox.shrink();
    final palette = context.palette;
    final soft = context.soft;
    final blockId = _str(block['id']);
    final key = '${widget.stateKey}:$blockId';
    var activeId = _store.read<String>(key) ?? _str(tabs.first['id']);
    if (!tabs.any((t) => _str(t['id']) == activeId)) activeId = _str(tabs.first['id']);
    final active = tabs.firstWhere((t) => _str(t['id']) == activeId, orElse: () => tabs.first);
    final children = _maps(active['blocks']);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        Align(
          alignment: Alignment.centerLeft,
          child: Container(
            padding: const EdgeInsets.all(3),
            decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(11)),
            child: Wrap(
              spacing: 4,
              runSpacing: 4,
              children: [
                for (final tab in tabs)
                  InkWell(
                    key: ValueKey('rui-tab:$blockId:${_str(tab['id'])}'),
                    borderRadius: BorderRadius.circular(8),
                    onTap: () => setState(() => _store.write(key, _str(tab['id']))),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5),
                      decoration: BoxDecoration(
                        color: _str(tab['id']) == activeId ? soft.raised : Colors.transparent,
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Text(
                          _str(tab['label']),
                          style: TextStyle(
                            fontSize: 12.5,
                            fontWeight: _str(tab['id']) == activeId ? FontWeight.w600 : FontWeight.w500,
                            color: _str(tab['id']) == activeId ? palette.text : palette.text2,
                          ),
                        ),
                        if (_str(tab['badge']).isNotEmpty) ...[
                          const SizedBox(width: 6),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                            decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
                            child: Text(_str(tab['badge']), style: TextStyle(fontSize: 11, color: palette.text3)),
                          ),
                        ],
                      ]),
                    ),
                  ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 10),
        for (var i = 0; i < children.length; i++) ...[
          if (i > 0) const SizedBox(height: 10),
          _buildLeaf(context, children[i]),
        ],
      ],
    );
  }

  Widget _buildDiff(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final blockId = _str(block['id']);
    final key = '$keyPrefix:$blockId';
    final modes = [
      (id: 'diff', label: '对比'),
      (id: 'before', label: _str(block['beforeLabel']).isEmpty ? '原文' : _str(block['beforeLabel'])),
      (id: 'after', label: _str(block['afterLabel']).isEmpty ? '改后' : _str(block['afterLabel'])),
    ];
    final hunks = _maps(block['hunks']);
    final collapsed = _collapseDiffHunks(hunks);
    final hasFold = collapsed.any((line) => _str(line['kind']) == 'fold');

    final stored = _store.read<_DiffState>(key);
    final mode = stored != null && modes.any((m) => m.id == stored.mode) ? stored.mode : 'diff';
    final changesOnly = stored?.changesOnly ?? false;
    final visibleHunks = changesOnly && hasFold ? collapsed : hunks;

    final added = block['addedCount'] is int ? block['addedCount'] as int : 0;
    final removed = block['removedCount'] is int ? block['removedCount'] as int : 0;
    final title = _str(block['title']);
    final copyKey = 'diff:$key';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 8,
          runSpacing: 6,
          children: [
            Row(mainAxisSize: MainAxisSize.min, children: [
              if (title.isNotEmpty) ...[
                Text(title, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2)),
                const SizedBox(width: 8),
              ],
              Text('+$added', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.green)),
              const SizedBox(width: 6),
              Text('−$removed', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.red)),
            ]),
            Wrap(
              spacing: 6,
              runSpacing: 4,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                if (hasFold && mode == 'diff')
                  _miniButton(
                    context,
                    key: ValueKey('rui-diff-fold:$blockId'),
                    label: '仅看变更',
                    active: changesOnly,
                    onTap: () => setState(() => _store.write(key, (mode: mode, changesOnly: !changesOnly))),
                  ),
                _miniButton(
                  context,
                  key: ValueKey('rui-diff-copy:$blockId'),
                  label: _copiedKeys.contains(copyKey) ? '已复制' : '复制',
                  active: _copiedKeys.contains(copyKey),
                  onTap: () {
                    final text = mode == 'before'
                        ? _str(block['before'])
                        : mode == 'after'
                            ? _str(block['after'])
                            : hunks
                                .map((line) => '${_str(line['kind']) == 'added' ? '+ ' : _str(line['kind']) == 'removed' ? '- ' : '  '}${_str(line['text'])}')
                                .join('\n');
                    _copy(copyKey, text);
                  },
                ),
                Container(
                  padding: const EdgeInsets.all(2),
                  decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(9)),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    for (final m in modes)
                      InkWell(
                        key: ValueKey('rui-diff:$blockId:${m.id}'),
                        borderRadius: BorderRadius.circular(7),
                        onTap: () => setState(() => _store.write(key, (mode: m.id, changesOnly: changesOnly))),
                        child: Container(
                          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
                          decoration: BoxDecoration(
                            color: mode == m.id ? soft.raised : Colors.transparent,
                            borderRadius: BorderRadius.circular(7),
                          ),
                          child: Text(
                            m.label,
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: mode == m.id ? FontWeight.w600 : FontWeight.w400,
                              color: mode == m.id ? palette.text : palette.text2,
                            ),
                          ),
                        ),
                      ),
                  ]),
                ),
              ],
            ),
          ],
        ),
        const SizedBox(height: 8),
        Container(
          width: double.infinity,
          padding: const EdgeInsets.symmetric(vertical: 8),
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(10)),
          child: mode == 'before' || mode == 'after'
              ? Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 2),
                  child: Text(
                    _str(block[mode]).isEmpty ? '（空）' : _str(block[mode]),
                    style: TextStyle(fontFamily: 'monospace', fontSize: 12, height: 1.5, color: palette.text),
                  ),
                )
              : Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    for (final hunk in visibleHunks)
                      if (_str(hunk['kind']) == 'fold')
                        InkWell(
                          onTap: () => setState(() => _store.write(key, (mode: mode, changesOnly: false))),
                          child: Container(
                            margin: const EdgeInsets.symmetric(vertical: 3),
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                            color: palette.fill,
                            alignment: Alignment.center,
                            child: Text(
                              '⋯ 已折叠 ${hunk['count']} 行未变更（点击展开全部） ⋯',
                              style: TextStyle(fontSize: 11.5, color: palette.text3),
                            ),
                          ),
                        )
                      else
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 1.5),
                          color: _str(hunk['kind']) == 'added'
                              ? palette.green.withValues(alpha: 0.12)
                              : _str(hunk['kind']) == 'removed'
                                  ? palette.red.withValues(alpha: 0.11)
                                  : Colors.transparent,
                          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            SizedBox(
                              width: 16,
                              child: Text(
                                _str(hunk['kind']) == 'added' ? '+' : _str(hunk['kind']) == 'removed' ? '−' : ' ',
                                style: TextStyle(
                                  fontFamily: 'monospace',
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                  color: _str(hunk['kind']) == 'added'
                                      ? palette.green
                                      : _str(hunk['kind']) == 'removed'
                                          ? palette.red
                                          : palette.text3,
                                ),
                              ),
                            ),
                            Expanded(
                              child: Text(
                                _str(hunk['text']),
                                style: TextStyle(
                                  fontFamily: 'monospace',
                                  fontSize: 12,
                                  height: 1.45,
                                  color: palette.text,
                                  decoration: _str(hunk['kind']) == 'removed' ? TextDecoration.lineThrough : null,
                                ),
                              ),
                            ),
                          ]),
                        ),
                  ],
                ),
        ),
      ],
    );
  }

  static const _fallbackTones = ['info', 'good', 'warn', 'bad'];

  String _formatChartNum(num value, String unit) {
    final d = value.toDouble();
    final str = (d.abs() < 10 && d != d.roundToDouble())
        ? d.toStringAsFixed(2).replaceFirst(RegExp(r'\.?0+$'), '')
        : ((d * 100).round() / 100).toString().replaceFirst(RegExp(r'\.0$'), '');
    if (unit.isEmpty) return str;
    if (unit == r'$' || unit == '¥' || unit == '€') return '$unit$str';
    return '$str$unit';
  }

  Widget _buildChart(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final variant = _str(block['variant']);
    if (variant == 'line') return _buildLineChart(context, block, keyPrefix: keyPrefix);
    if (variant == 'stacked') return _buildStackedChart(context, block);

    final palette = context.palette;
    final soft = context.soft;
    final items = _maps(block['items']);
    if (items.isEmpty) return const SizedBox.shrink();

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (var i = 0; i < items.length; i++) ...[
                if (i > 0) const SizedBox(height: 8),
                Row(children: [
                  Expanded(
                    child: Text(
                      _str(items[i]['label']),
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: palette.text),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    _str(items[i]['display']).isEmpty ? '${items[i]['value'] ?? ''}' : _str(items[i]['display']),
                    style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: palette.text2),
                  ),
                ]),
                const SizedBox(height: 4),
                ClipRRect(
                  borderRadius: BorderRadius.circular(999),
                  child: Container(
                    height: 7,
                    color: palette.fill,
                    alignment: Alignment.centerLeft,
                    child: FractionallySizedBox(
                      widthFactor: ((items[i]['ratio'] is num ? (items[i]['ratio'] as num).toDouble() : 0.0)).clamp(0.0, 1.0),
                      child: Container(color: _barColor(_str(items[i]['tone']), palette, soft)),
                    ),
                  ),
                ),
                if (_str(items[i]['note']).isNotEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 2),
                    child: Text(_str(items[i]['note']), style: TextStyle(fontSize: 11.5, color: palette.text3)),
                  ),
              ],
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildLineChart(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final categories = _strings(block['categories']);
    final series = _maps(block['series']);
    if (categories.isEmpty || series.isEmpty) return const SizedBox.shrink();
    final blockId = _str(block['id']);
    final unit = _str(block['unit']);
    final key = '$keyPrefix:$blockId:line';
    final stored = _store.read<_LineChartState>(key);
    final hidden = stored != null ? Set<int>.from(stored.hidden) : <int>{};
    final activeIdx = stored != null && stored.activeIdx >= 0 && stored.activeIdx < categories.length
        ? stored.activeIdx
        : categories.length - 1;

    final parsedSeries = <({int idx, String name, Color color, List<double?> values})>[];
    var peak = (block['max'] is num ? (block['max'] as num).toDouble() : 0.0);
    for (var i = 0; i < series.length; i++) {
      final s = series[i];
      final tone = _str(s['tone']).isNotEmpty ? _str(s['tone']) : _fallbackTones[i % _fallbackTones.length];
      final vals = s['values'] is List
          ? [for (final v in s['values'] as List) v is num ? v.toDouble() : null]
          : <double?>[];
      if (!hidden.contains(i)) {
        for (final v in vals) {
          if (v != null && v > peak) peak = v;
        }
      }
      parsedSeries.add((idx: i, name: _str(s['name']), color: _barColor(tone, palette, soft), values: vals));
    }
    if (peak <= 0) peak = 1;
    final visible = [for (final s in parsedSeries) if (!hidden.contains(s.idx)) s];

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        Container(
          key: ValueKey('rui-line:$blockId'),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Wrap(
                spacing: 8,
                runSpacing: 6,
                crossAxisAlignment: WrapCrossAlignment.center,
                alignment: WrapAlignment.spaceBetween,
                children: [
                  Wrap(
                    spacing: 8,
                    runSpacing: 4,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
                        decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
                        child: Text(categories[activeIdx], style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: palette.text)),
                      ),
                      for (final s in visible)
                        Row(mainAxisSize: MainAxisSize.min, children: [
                          Container(width: 7, height: 7, decoration: BoxDecoration(color: s.color, shape: BoxShape.circle)),
                          const SizedBox(width: 4),
                          Text('${s.name} ', style: TextStyle(fontSize: 11.5, color: palette.text2)),
                          Builder(builder: (_) {
                            final rawVal = activeIdx < s.values.length ? s.values[activeIdx] : null;
                            return Text(
                              rawVal == null ? '未知' : _formatChartNum(rawVal, unit),
                              style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: rawVal == null ? palette.amber : palette.text),
                            );
                          }),
                        ]),
                    ],
                  ),
                  Wrap(
                    spacing: 6,
                    runSpacing: 4,
                    children: [
                      for (final s in parsedSeries)
                        InkWell(
                          key: ValueKey('rui-line-series:$blockId:${s.idx}'),
                          borderRadius: BorderRadius.circular(999),
                          onTap: () => setState(() {
                            final next = Set<int>.from(hidden);
                            if (next.contains(s.idx)) {
                              next.remove(s.idx);
                            } else if (parsedSeries.length - next.length > 1) {
                              next.add(s.idx);
                            }
                            _store.write(key, (hidden: next, activeIdx: activeIdx));
                          }),
                          child: Opacity(
                            opacity: hidden.contains(s.idx) ? 0.4 : 1.0,
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                              decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
                              child: Row(mainAxisSize: MainAxisSize.min, children: [
                                Container(width: 7, height: 7, decoration: BoxDecoration(color: s.color, shape: BoxShape.circle)),
                                const SizedBox(width: 4),
                                Text(
                                  s.name,
                                  style: TextStyle(
                                    fontSize: 11,
                                    color: palette.text2,
                                    decoration: hidden.contains(s.idx) ? TextDecoration.lineThrough : null,
                                  ),
                                ),
                              ]),
                            ),
                          ),
                        ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: 10),
              LayoutBuilder(builder: (context, constraints) {
                final width = constraints.maxWidth;
                const height = 156.0;
                const padL = 42.0;
                const padR = 12.0;
                return GestureDetector(
                  behavior: HitTestBehavior.opaque,
                  onTapDown: (details) {
                    if (categories.length <= 1) return;
                    final plotW = math.max(1.0, width - padL - padR);
                    final rel = ((details.localPosition.dx - padL) / plotW).clamp(0.0, 1.0);
                    final idx = (rel * (categories.length - 1)).round().clamp(0, categories.length - 1);
                    setState(() => _store.write(key, (hidden: hidden, activeIdx: idx)));
                  },
                  child: SizedBox(
                    width: width,
                    height: height,
                    child: CustomPaint(
                      painter: _LineChartPainter(
                        categories: categories,
                        series: visible,
                        peak: peak,
                        activeIdx: activeIdx,
                        gridColor: palette.line,
                        axisColor: palette.text3,
                        guideColor: palette.accent,
                        gapColor: palette.amber,
                        surfaceColor: soft.raised,
                        formatVal: (v) => _formatChartNum(v, unit),
                      ),
                    ),
                  ),
                );
              }),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildStackedChart(BuildContext context, Map<String, dynamic> block) {
    final palette = context.palette;
    final soft = context.soft;
    final stacks = _maps(block['stacks']);
    if (stacks.isEmpty) return const SizedBox.shrink();
    final legend = <String, Color>{};
    for (final st in stacks) {
      final segs = _maps(st['segments']);
      for (var i = 0; i < segs.length; i++) {
        final label = _str(segs[i]['label']);
        final tone = _str(segs[i]['tone']).isNotEmpty ? _str(segs[i]['tone']) : _fallbackTones[i % _fallbackTones.length];
        legend.putIfAbsent(label, () => _barColor(tone, palette, soft));
      }
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        Container(
          key: ValueKey('rui-stacked:${_str(block['id'])}'),
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Wrap(
                spacing: 10,
                runSpacing: 4,
                children: [
                  for (final entry in legend.entries)
                    Row(mainAxisSize: MainAxisSize.min, children: [
                      Container(width: 8, height: 8, decoration: BoxDecoration(color: entry.value, shape: BoxShape.circle)),
                      const SizedBox(width: 4),
                      Text(entry.key, style: TextStyle(fontSize: 11.5, color: palette.text2)),
                    ]),
                ],
              ),
              const SizedBox(height: 10),
              for (var i = 0; i < stacks.length; i++) ...[
                if (i > 0) const SizedBox(height: 9),
                Row(children: [
                  Expanded(
                    child: Text(_str(stacks[i]['label']), overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w500, color: palette.text)),
                  ),
                  const SizedBox(width: 8),
                  Text(_str(stacks[i]['totalDisplay']), style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2)),
                ]),
                const SizedBox(height: 4),
                ClipRRect(
                  borderRadius: BorderRadius.circular(999),
                  child: SizedBox(
                    height: 9,
                    child: Row(
                      children: [
                        for (var si = 0; si < _maps(stacks[i]['segments']).length; si++)
                          Builder(builder: (context) {
                            final seg = _maps(stacks[i]['segments'])[si];
                            final ratio = seg['ratio'] is num ? (seg['ratio'] as num).toDouble() : 0.0;
                            final flex = math.max(1, (ratio * 1000).round());
                            final tone = _str(seg['tone']).isNotEmpty ? _str(seg['tone']) : _fallbackTones[si % _fallbackTones.length];
                            return Expanded(
                              flex: flex,
                              child: Container(
                                margin: si == 0 ? EdgeInsets.zero : const EdgeInsets.only(left: 1),
                                color: _barColor(tone, palette, soft),
                              ),
                            );
                          }),
                      ],
                    ),
                  ),
                ),
              ],
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildTable(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final columns = _strings(block['columns']);
    final rawRows = block['rows'] is List ? [for (final r in block['rows'] as List) _strings(r)] : const <List<String>>[];
    if (columns.isEmpty) return const SizedBox.shrink();
    final sortable = block['sortable'] != false;
    final blockId = _str(block['id']);
    final key = '$keyPrefix:$blockId';

    final rawActionsList = block['rowActions'] is List ? block['rowActions'] as List : null;
    final hasRowActions = rawActionsList != null && rawActionsList.any((entry) => entry is List && entry.isNotEmpty);
    final entries = <({List<String> cells, List<Map<String, dynamic>> actions})>[
      for (var i = 0; i < rawRows.length; i++)
        (
          cells: rawRows[i],
          actions: hasRowActions && i < rawActionsList.length ? _maps(rawActionsList[i]) : const <Map<String, dynamic>>[],
        ),
    ];

    final filterCol = block['filterColumn'] is int && (block['filterColumn'] as int) >= 0 && (block['filterColumn'] as int) < columns.length
        ? block['filterColumn'] as int
        : -1;
    final chipCounts = <String, int>{};
    if (filterCol >= 0) {
      for (final entry in entries) {
        final v = filterCol < entry.cells.length ? entry.cells[filterCol].trim() : '';
        if (v.isNotEmpty) chipCounts[v] = (chipCounts[v] ?? 0) + 1;
      }
    }
    final chipValues = chipCounts.length >= 2 ? chipCounts.keys.toList() : const <String>[];

    final stored = _store.read<_TableState>(key);
    final state = stored != null
        ? (col: stored.col, dir: stored.dir, query: stored.query, chip: chipCounts.containsKey(stored.chip) ? stored.chip : '')
        : (col: -1, dir: 0, query: '', chip: '');
    final searchEnabled = entries.length >= 6 || state.query.isNotEmpty;
    final needle = state.query.trim().toLowerCase();
    final rows = [
      for (final entry in entries)
        if ((filterCol < 0 || state.chip.isEmpty || (filterCol < entry.cells.length && entry.cells[filterCol].trim() == state.chip)) &&
            (needle.isEmpty || entry.cells.any((cell) => cell.toLowerCase().contains(needle))))
          entry,
    ];
    if (state.col >= 0 && state.col < columns.length && state.dir != 0) {
      rows.sort((a, b) =>
          _compareCell(state.col < a.cells.length ? a.cells[state.col] : '', state.col < b.cells.length ? b.cells[state.col] : '') * state.dir);
    }

    final title = _str(block['title']);
    final showHeader = title.isNotEmpty || searchEnabled || chipValues.isNotEmpty;
    final filtered = needle.isNotEmpty || state.chip.isNotEmpty;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (showHeader) ...[
          Wrap(
            alignment: WrapAlignment.spaceBetween,
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 8,
            runSpacing: 6,
            children: [
              Text(title, style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2)),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (searchEnabled) ...[
                    SizedBox(
                      width: 148,
                      height: 30,
                      child: TextField(
                        key: ValueKey('rui-filter:$blockId'),
                        controller: _controllerFor(key, state.query),
                        style: TextStyle(fontSize: 12, color: palette.text),
                        decoration: InputDecoration(
                          hintText: '筛选表格…',
                          hintStyle: TextStyle(fontSize: 12, color: palette.text3),
                          isDense: true,
                          contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
                          filled: true,
                          fillColor: soft.raised,
                          border: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: palette.line)),
                          enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: palette.line)),
                          focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(8), borderSide: BorderSide(color: palette.accent)),
                        ),
                        onChanged: (value) => setState(() => _store.write(key, (col: state.col, dir: state.dir, query: value, chip: state.chip))),
                      ),
                    ),
                    const SizedBox(width: 6),
                  ],
                  if (searchEnabled || chipValues.isNotEmpty)
                    Text(
                      filtered ? '${rows.length} / ${entries.length}' : '${entries.length} 行',
                      style: TextStyle(fontSize: 11.5, color: palette.text3),
                    ),
                ],
              ),
            ],
          ),
          const SizedBox(height: 8),
        ],
        if (chipValues.isNotEmpty) ...[
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              _miniButton(
                context,
                key: ValueKey('rui-table-chip:$blockId:'),
                label: '全部 (${entries.length})',
                active: state.chip.isEmpty,
                onTap: () => setState(() => _store.write(key, (col: state.col, dir: state.dir, query: state.query, chip: ''))),
              ),
              for (final val in chipValues)
                _miniButton(
                  context,
                  key: ValueKey('rui-table-chip:$blockId:$val'),
                  label: '$val (${chipCounts[val]})',
                  active: state.chip == val,
                  onTap: () => setState(() => _store.write(key, (col: state.col, dir: state.dir, query: state.query, chip: state.chip == val ? '' : val))),
                ),
            ],
          ),
          const SizedBox(height: 8),
        ],
        Container(
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
          clipBehavior: Clip.antiAlias,
          child: rows.isEmpty
              ? Padding(
                  padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 12),
                  child: Text('没有匹配的行', textAlign: TextAlign.center, style: TextStyle(fontSize: 12.5, color: palette.text3)),
                )
              : SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Table(
                    defaultColumnWidth: const IntrinsicColumnWidth(),
                    border: TableBorder(horizontalInside: BorderSide(color: palette.line)),
                    children: [
                      TableRow(children: [
                        for (var i = 0; i < columns.length; i++)
                          InkWell(
                            key: ValueKey('rui-col:$blockId:$i'),
                            onTap: !sortable
                                ? null
                                : () => setState(() {
                                      if (state.col != i || state.dir == 0) {
                                        _store.write(key, (col: i, dir: 1, query: state.query, chip: state.chip));
                                      } else if (state.dir == 1) {
                                        _store.write(key, (col: i, dir: -1, query: state.query, chip: state.chip));
                                      } else {
                                        _store.write(key, (col: -1, dir: 0, query: state.query, chip: state.chip));
                                      }
                                    }),
                            child: Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                              child: Row(mainAxisSize: MainAxisSize.min, children: [
                                Text(columns[i], style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: palette.text2)),
                                if (state.col == i && state.dir != 0)
                                  Padding(
                                    padding: const EdgeInsets.only(left: 4),
                                    child: Text(state.dir == 1 ? '↑' : '↓', style: TextStyle(fontSize: 11, color: palette.accent)),
                                  ),
                              ]),
                            ),
                          ),
                        if (hasRowActions)
                          Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                            child: Text('操作', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: palette.text2)),
                          ),
                      ]),
                      for (final entry in rows)
                        TableRow(children: [
                          for (var i = 0; i < columns.length; i++)
                            Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                              child: Text(i < entry.cells.length ? entry.cells[i] : '', style: TextStyle(fontSize: 12.5, color: palette.text)),
                            ),
                          if (hasRowActions)
                            Padding(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                              child: entry.actions.isEmpty ? const SizedBox.shrink() : _buildActions(context, entry.actions, compact: true),
                            ),
                        ]),
                    ],
                  ),
                ),
        ),
      ],
    );
  }

  Widget _buildChecklist(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final items = _maps(block['items']);
    if (items.isEmpty) return const SizedBox.shrink();
    final blockId = _str(block['id']);
    final key = '$keyPrefix:$blockId';
    var checked = _store.read<Map<String, bool>>(key);
    if (checked == null) {
      checked = {for (final item in items) _str(item['id']): item['checked'] == true};
      _store.write(key, checked);
    }
    final doneCount = items.where((item) => checked![_str(item['id'])] == true).length;
    final ratio = items.isEmpty ? 0.0 : doneCount / items.length;
    final customLabel = _str(block['submitLabel']);
    final baseSubmitLabel = customLabel.isNotEmpty ? customLabel : '将已选填入回复';
    final showSubmit = widget.onDraft != null && (doneCount > 0 || customLabel.isNotEmpty);
    final submitFlashKey = 'check-submit:$key';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(children: [
          Expanded(
            child: Text(
              _str(block['title']).isEmpty ? '检查清单' : _str(block['title']),
              style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2),
            ),
          ),
          Container(
            key: ValueKey('rui-check-count:$blockId'),
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
            decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
            child: Text('$doneCount / ${items.length}', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2)),
          ),
        ]),
        const SizedBox(height: 6),
        ClipRRect(
          borderRadius: BorderRadius.circular(999),
          child: Container(
            height: 4,
            color: palette.fill,
            alignment: Alignment.centerLeft,
            child: FractionallySizedBox(
              widthFactor: ratio.clamp(0.0, 1.0),
              child: Container(color: doneCount == items.length ? palette.green : palette.accent),
            ),
          ),
        ),
        const SizedBox(height: 8),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
          child: Column(
            children: [
              for (final item in items)
                InkWell(
                  key: ValueKey('rui-check:$blockId:${_str(item['id'])}'),
                  borderRadius: BorderRadius.circular(8),
                  onTap: () => setState(() {
                    final id = _str(item['id']);
                    checked![id] = !(checked[id] ?? false);
                  }),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 5),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      SizedBox(
                        width: 22,
                        height: 22,
                        child: Checkbox(
                          value: checked[_str(item['id'])] == true,
                          onChanged: (value) => setState(() => checked![_str(item['id'])] = value == true),
                          materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(
                            _str(item['label']),
                            style: TextStyle(
                              fontSize: 13,
                              color: checked[_str(item['id'])] == true ? palette.text3 : palette.text,
                              decoration: checked[_str(item['id'])] == true ? TextDecoration.lineThrough : null,
                            ),
                          ),
                          if (_str(item['note']).isNotEmpty)
                            Text(_str(item['note']), style: TextStyle(fontSize: 11.5, color: palette.text3)),
                        ]),
                      ),
                    ]),
                  ),
                ),
            ],
          ),
        ),
        if (showSubmit) ...[
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerRight,
            child: InkWell(
              key: ValueKey('rui-check-submit:$blockId'),
              borderRadius: BorderRadius.circular(999),
              onTap: doneCount == 0
                  ? null
                  : () {
                      final picked = [for (final item in items) if (checked![_str(item['id'])] == true) item];
                      if (picked.isEmpty) return;
                      final title = _str(block['title']);
                      final customPrefix = _str(block['submitPrefix']);
                      final prefix = customPrefix.isNotEmpty
                          ? customPrefix
                          : (title.isNotEmpty ? '针对「$title」，已选择以下 ${picked.length} 项：' : '已选择以下 ${picked.length} 项：');
                      final text = '$prefix\n${picked.map((item) => '- ${_str(item['label'])}').join('\n')}';
                      widget.onDraft?.call(text);
                      _flash(submitFlashKey, '已填入输入框');
                    },
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  color: doneCount == 0 ? palette.fill : palette.accent,
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  _copiedKeys.contains(submitFlashKey)
                      ? (_flashLabels[submitFlashKey] ?? '已填入输入框')
                      : (doneCount > 0 ? '$baseSubmitLabel ($doneCount)' : baseSubmitLabel),
                  style: TextStyle(
                    fontSize: 12.5,
                    fontWeight: FontWeight.w600,
                    color: doneCount == 0 ? palette.text3 : Colors.white,
                  ),
                ),
              ),
            ),
          ),
        ],
      ],
    );
  }

  Widget _buildTimeline(BuildContext context, Map<String, dynamic> block) {
    final palette = context.palette;
    final soft = context.soft;
    final items = _maps(block['items']);
    if (items.isEmpty) return const SizedBox.shrink();

    (String glyph, Color fg, Color bg) statusVisual(String status) => switch (status) {
          'done' => ('✓', palette.green, palette.green.withValues(alpha: 0.16)),
          'active' => ('●', palette.accent, soft.accentSoft),
          'blocked' => ('!', palette.amber, soft.emberSoft),
          'failed' => ('✕', palette.red, palette.red.withValues(alpha: 0.15)),
          _ => ('', palette.text3, palette.fill),
        };

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
          child: Column(
            children: [
              for (var i = 0; i < items.length; i++) ...[
                Builder(builder: (context) {
                  final item = items[i];
                  final status = _str(item['status']);
                  final (glyph, fg, bg) = statusVisual(status);
                  final last = i == items.length - 1;
                  return IntrinsicHeight(
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        SizedBox(
                          width: 22,
                          child: Column(
                            children: [
                              Container(
                                width: 19,
                                height: 19,
                                alignment: Alignment.center,
                                decoration: BoxDecoration(
                                  color: bg,
                                  shape: BoxShape.circle,
                                  border: status == 'pending' || status.isEmpty ? Border.all(color: palette.line, width: 1.5) : null,
                                ),
                                child: Text(glyph, style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: fg)),
                              ),
                              if (!last)
                                Expanded(
                                  child: Container(
                                    width: 1.5,
                                    margin: const EdgeInsets.symmetric(vertical: 2),
                                    color: palette.line,
                                  ),
                                ),
                            ],
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Padding(
                            padding: EdgeInsets.only(bottom: last ? 0 : 10),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Row(children: [
                                  Expanded(
                                    child: Text(
                                      _str(item['title']),
                                      style: TextStyle(
                                        fontSize: 13,
                                        fontWeight: status == 'pending' ? FontWeight.w500 : FontWeight.w600,
                                        color: status == 'pending' ? palette.text2 : palette.text,
                                      ),
                                    ),
                                  ),
                                  if (_str(item['meta']).isNotEmpty) ...[
                                    const SizedBox(width: 8),
                                    Text(_str(item['meta']), style: TextStyle(fontSize: 11.5, color: palette.text3)),
                                  ],
                                ]),
                                if (_str(item['detail']).isNotEmpty)
                                  Padding(
                                    padding: const EdgeInsets.only(top: 2),
                                    child: Text(_str(item['detail']), style: TextStyle(fontSize: 12.5, color: palette.text2, height: 1.4)),
                                  ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                }),
              ],
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildCode(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final blockId = _str(block['id']);
    final content = _str(block['content']);
    final label = _str(block['filename']).isNotEmpty ? _str(block['filename']) : _str(block['title']);
    final language = _str(block['language']);
    final copyKey = 'code:$keyPrefix:$blockId';

    return Container(
      decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
            decoration: BoxDecoration(border: Border(bottom: BorderSide(color: palette.line))),
            child: Row(
              children: [
                Expanded(
                  child: Row(
                    children: [
                      if (label.isNotEmpty)
                        Flexible(
                          child: Text(
                            label,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2),
                          ),
                        ),
                      if (language.isNotEmpty) ...[
                        if (label.isNotEmpty) const SizedBox(width: 6),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                          decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
                          child: Text(language, style: TextStyle(fontFamily: 'monospace', fontSize: 11, color: palette.text3)),
                        ),
                      ],
                    ],
                  ),
                ),
                const SizedBox(width: 8),
                _miniButton(
                  context,
                  key: ValueKey('rui-code-copy:$blockId'),
                  label: _copiedKeys.contains(copyKey) ? '已复制' : '复制',
                  active: _copiedKeys.contains(copyKey),
                  onTap: () => _copy(copyKey, content),
                ),
              ],
            ),
          ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            child: Text(
              content,
              style: TextStyle(fontFamily: 'monospace', fontSize: 12, height: 1.55, color: palette.text),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildCallout(BuildContext context, Map<String, dynamic> block) {
    final palette = context.palette;
    final soft = context.soft;
    final tone = _str(block['tone']).isEmpty ? 'info' : _str(block['tone']);
    final title = _str(block['title']);
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: soft.raised,
        borderRadius: BorderRadius.circular(12),
        border: Border(left: BorderSide(color: _toneColor(tone, palette, soft), width: 3)),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (title.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(bottom: 3),
            child: Text(title, style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: palette.text)),
          ),
        Text(_str(block['text']), style: TextStyle(fontSize: 13, color: palette.text2, height: 1.45)),
      ]),
    );
  }

  Widget _buildActions(BuildContext context, List<Map<String, dynamic>> items, {bool compact = false}) {
    if (items.isEmpty) return const SizedBox.shrink();
    final palette = context.palette;
    final soft = context.soft;
    return Wrap(
      spacing: compact ? 4 : 6,
      runSpacing: compact ? 4 : 6,
      children: [
        for (final action in items)
          InkWell(
            key: ValueKey('rui-action:${_str(action['kind'])}:${_str(action['label'])}'),
            borderRadius: BorderRadius.circular(999),
            onTap: () {
              switch (_str(action['kind'])) {
                case 'conversation':
                  final id = _str(action['conversationId']);
                  if (id.isNotEmpty) widget.onConversation?.call(id);
                case 'task':
                  final id = _str(action['taskId']);
                  if (id.isNotEmpty) widget.onTask?.call(id);
                case 'ask':
                  final id = _str(action['askId']);
                  if (id.isNotEmpty) widget.onAsk?.call(id);
                case 'draft':
                  final text = _str(action['text']);
                  if (text.isNotEmpty) widget.onDraft?.call(text);
              }
            },
            child: Container(
              padding: EdgeInsets.symmetric(horizontal: compact ? 9 : 12, vertical: compact ? 3.5 : 6),
              decoration: BoxDecoration(
                color: _str(action['style']) == 'primary' ? palette.accent : soft.raised,
                borderRadius: BorderRadius.circular(999),
                border: _str(action['style']) == 'primary' ? null : Border.all(color: palette.line),
              ),
              child: Text(
                _str(action['label']),
                style: TextStyle(
                  fontSize: compact ? 11.5 : 12.5,
                  fontWeight: FontWeight.w600,
                  color: _str(action['style']) == 'primary' ? Colors.white : palette.text,
                ),
              ),
            ),
          ),
      ],
    );
  }

  Widget _buildMasterDetail(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final items = _maps(block['items']);
    if (items.isEmpty) return const SizedBox.shrink();
    final blockId = _str(block['id']);
    final key = '$keyPrefix:$blockId:md';
    var activeId = _store.read<String>(key) ?? _str(items.first['id']);
    if (!items.any((it) => _str(it['id']) == activeId)) activeId = _str(items.first['id']);
    final active = items.firstWhere((it) => _str(it['id']) == activeId, orElse: () => items.first);
    final children = _maps(active['blocks']);
    final preferSplit = _str(block['layout']) != 'stacked';

    Widget itemTile(Map<String, dynamic> item, {bool horizontal = false}) {
      final id = _str(item['id']);
      final selected = id == activeId;
      final subtitle = _str(item['subtitle']);
      final badge = _str(item['badge']);
      final tone = _str(item['tone']);
      return InkWell(
        key: ValueKey('rui-md:$blockId:$id'),
        borderRadius: BorderRadius.circular(10),
        onTap: () => setState(() => _store.write(key, id)),
        child: Container(
          width: horizontal ? 176 : null,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          decoration: BoxDecoration(
            color: selected ? soft.accentSoft : soft.raised,
            borderRadius: BorderRadius.circular(10),
            border: Border.all(color: selected ? palette.accent.withValues(alpha: 0.55) : palette.line),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Text(
                      _str(item['title']),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12.5,
                        fontWeight: selected ? FontWeight.w700 : FontWeight.w600,
                        color: selected ? palette.accent : palette.text,
                      ),
                    ),
                  ),
                  if (badge.isNotEmpty) ...[
                    const SizedBox(width: 6),
                    _pill(context, badge, tone),
                  ],
                ],
              ),
              if (subtitle.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(
                  subtitle,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 11.5, color: palette.text3),
                ),
              ],
            ],
          ),
        ),
      );
    }

    Widget detailPane() => Container(
          key: ValueKey('rui-md-detail:$blockId:$activeId'),
          padding: const EdgeInsets.all(11),
          decoration: BoxDecoration(
            color: soft.block,
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: palette.line),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(_str(active['title']), style: TextStyle(fontSize: 13.5, fontWeight: FontWeight.w700, color: palette.text)),
                        if (_str(active['subtitle']).isNotEmpty)
                          Text(_str(active['subtitle']), style: TextStyle(fontSize: 11.5, color: palette.text3)),
                      ],
                    ),
                  ),
                  if (_str(active['badge']).isNotEmpty) _pill(context, _str(active['badge']), _str(active['tone'])),
                ],
              ),
              if (children.isNotEmpty) ...[
                const SizedBox(height: 10),
                for (var i = 0; i < children.length; i++) ...[
                  if (i > 0) const SizedBox(height: 10),
                  _buildAtomicLeaf(context, children[i], keyPrefix: '$keyPrefix:$blockId:$activeId'),
                ],
              ],
            ],
          ),
        );

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        LayoutBuilder(builder: (context, constraints) {
          final useSplit = preferSplit && constraints.maxWidth >= 560;
          if (useSplit) {
            return Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                SizedBox(
                  width: 210,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      for (var i = 0; i < items.length; i++) ...[
                        if (i > 0) const SizedBox(height: 6),
                        itemTile(items[i]),
                      ],
                    ],
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(child: detailPane()),
              ],
            );
          }
          return Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (var i = 0; i < items.length; i++) ...[
                      if (i > 0) const SizedBox(width: 6),
                      itemTile(items[i], horizontal: true),
                    ],
                  ],
                ),
              ),
              const SizedBox(height: 8),
              detailPane(),
            ],
          );
        }),
      ],
    );
  }

  bool _isDecisionFieldVisible(Map<String, dynamic> field, Map<String, Object?> values) {
    final cond = field['showWhen'];
    if (cond is! Map) return true;
    final ref = _str(cond['field']);
    if (ref.isEmpty) return true;
    final cur = values[ref];
    final expected = cond['equals'];
    if (expected is bool) return (cur == true) == expected;
    return cur?.toString() == expected?.toString();
  }

  List<({String label, String display, String tone})> _evaluateEstimates(
    List<Map<String, dynamic>> estimates,
    Map<String, Object?> values,
  ) {
    final out = <({String label, String display, String tone})>[];
    for (final est in estimates) {
      final formula = est['formula'];
      if (formula is! Map) continue;
      final op = _str(formula['op']) == 'product' ? 'product' : 'linear';
      final terms = _maps(formula['terms']);
      double acc = formula['base'] is num ? (formula['base'] as num).toDouble() : (op == 'product' ? 1.0 : 0.0);
      for (final term in terms) {
        final rawVal = values[_str(term['field'])];
        if (term.containsKey('whenEquals')) {
          final expected = term['whenEquals'];
          final matched = expected is bool ? (rawVal == true) == expected : rawVal?.toString() == expected?.toString();
          if (matched) {
            final weight = term['weight'] is num ? (term['weight'] as num).toDouble() : null;
            final add = term['add'] is num ? (term['add'] as num).toDouble() : null;
            if (op == 'product') {
              acc *= weight ?? 1.0;
            } else {
              acc += add ?? weight ?? 0.0;
            }
          }
          continue;
        }
        final numVal = rawVal is num
            ? rawVal.toDouble()
            : rawVal is List
                ? rawVal.length.toDouble()
                : rawVal == true
                    ? 1.0
                    : 0.0;
        final weight = term['weight'] is num ? (term['weight'] as num).toDouble() : 1.0;
        final add = term['add'] is num ? (term['add'] as num).toDouble() : 0.0;
        if (op == 'product') {
          acc *= numVal * weight + add;
        } else {
          acc += numVal * weight + add;
        }
      }
      final decimals = est['decimals'] is int
          ? (est['decimals'] as int).clamp(0, 4)
          : (acc.abs() < 10 && acc != acc.roundToDouble() ? 2 : 0);
      final rounded = double.parse(acc.toStringAsFixed(decimals));
      final formatted = decimals > 0 ? rounded.toStringAsFixed(decimals) : rounded.round().toString();
      final unit = _str(est['unit']);
      final display = unit.isEmpty
          ? formatted
          : (unit.startsWith(r'$') || unit.startsWith('¥') ? '$unit$formatted' : '$formatted$unit');
      out.add((label: _str(est['label']), display: display, tone: _str(est['tone'])));
    }
    return out;
  }

  String _formatNumberVal(double value, String unit) {
    final s = (value == value.roundToDouble())
        ? value.round().toString()
        : value.toStringAsFixed(2).replaceFirst(RegExp(r'\.?0+$'), '');
    if (unit.isEmpty) return s;
    if (unit == r'$' || unit == '¥' || unit == '€') return '$unit$s';
    return '$s$unit';
  }

  Widget _buildDecision(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final fields = _maps(block['fields']);
    if (fields.isEmpty) return const SizedBox.shrink();
    final blockId = _str(block['id']);
    final key = '$keyPrefix:$blockId';
    var values = _store.read<Map<String, Object?>>(key);
    if (values == null) {
      values = <String, Object?>{};
      for (final field in fields) {
        final fid = _str(field['id']);
        switch (_str(field['kind'])) {
          case 'single':
            values[fid] = _str(field['defaultValue']);
          case 'multi':
            values[fid] = List<String>.from(_strings(field['defaultValues']));
          case 'toggle':
            values[fid] = field['defaultValue'] == true;
          case 'number':
            final min = field['min'] is num ? (field['min'] as num).toDouble() : 0.0;
            values[fid] = field['defaultValue'] is num ? (field['defaultValue'] as num).toDouble() : min;
          case 'text':
            values[fid] = _str(field['defaultValue']);
        }
      }
      _store.write(key, values);
    }
    final visibleFields = [for (final f in fields) if (_isDecisionFieldVisible(f, values)) f];
    final estimates = _maps(block['estimates']);
    final computedEstimates = estimates.isEmpty ? const <({String label, String display, String tone})>[] : _evaluateEstimates(estimates, values);
    final submitLabel = _str(block['submitLabel']).isNotEmpty ? _str(block['submitLabel']) : '确认拍板';
    final submitFlashKey = 'decision-submit:$key';
    final errorText = _decisionErrors[key] ?? '';

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _blockTitle(context, _str(block['title'])),
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              for (var i = 0; i < visibleFields.length; i++) ...[
                if (i > 0) const SizedBox(height: 12),
                _buildDecisionField(context, visibleFields[i], values, key),
              ],
              if (computedEstimates.isNotEmpty) ...[
                const SizedBox(height: 12),
                Container(
                  key: ValueKey('rui-dec-estimates:$blockId'),
                  padding: const EdgeInsets.all(10),
                  decoration: BoxDecoration(
                    color: soft.block,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: palette.line),
                  ),
                  child: Wrap(
                    spacing: 12,
                    runSpacing: 8,
                    children: [
                      for (var i = 0; i < computedEstimates.length; i++)
                        Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(computedEstimates[i].label, style: TextStyle(fontSize: 11, color: palette.text3)),
                            const SizedBox(height: 1),
                            Text(
                              computedEstimates[i].display,
                              key: ValueKey('rui-dec-est:$blockId:$i'),
                              style: TextStyle(
                                fontSize: 14.5,
                                fontWeight: FontWeight.w700,
                                color: computedEstimates[i].tone.isNotEmpty
                                    ? _toneColor(computedEstimates[i].tone, palette, soft)
                                    : palette.text,
                              ),
                            ),
                          ],
                        ),
                    ],
                  ),
                ),
              ],
              if (errorText.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(errorText, key: ValueKey('rui-decision-err:$blockId'), style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.red)),
              ],
              const SizedBox(height: 10),
              Align(
                alignment: Alignment.centerRight,
                child: InkWell(
                  key: ValueKey('rui-decision-submit:$blockId'),
                  borderRadius: BorderRadius.circular(999),
                  onTap: () {
                    final activeFields = [for (final f in fields) if (_isDecisionFieldVisible(f, values!)) f];
                    final missing = <String>[];
                    for (final field in activeFields) {
                      if (_str(field['kind']) == 'single' && field['required'] == true) {
                        final cur = _str(values![_str(field['id'])]);
                        if (cur.isEmpty) missing.add(_str(field['label']));
                      }
                    }
                    if (missing.isNotEmpty) {
                      setState(() => _decisionErrors[key] = '请先选择：${missing.join('、')}');
                      return;
                    }
                    final lines = <String>[];
                    for (final field in activeFields) {
                      final fid = _str(field['id']);
                      final label = _str(field['label']);
                      switch (_str(field['kind'])) {
                        case 'single':
                          final v = _str(values![fid]);
                          if (v.isNotEmpty) lines.add('- $label：$v');
                        case 'multi':
                          final picked = values![fid] is List ? [for (final s in values[fid] as List) s.toString()] : const <String>[];
                          if (picked.isNotEmpty) lines.add('- $label：${picked.join('、')}');
                        case 'toggle':
                          lines.add('- $label：${values![fid] == true ? '是' : '否'}');
                        case 'number':
                          final n = values![fid] is num ? (values[fid] as num).toDouble() : 0.0;
                          lines.add('- $label：${_formatNumberVal(n, _str(field['unit']))}');
                        case 'text':
                          final t = _str(values![fid]).trim();
                          if (t.isNotEmpty) lines.add('- $label：$t');
                      }
                    }
                    if (estimates.isNotEmpty) {
                      final computed = _evaluateEstimates(estimates, values!);
                      if (computed.isNotEmpty) {
                        lines.add('- 实时推演：${computed.map((e) => '${e.label} ${e.display}').join(' / ')}');
                      }
                    }
                    if (lines.isEmpty) {
                      setState(() => _decisionErrors[key] = '请至少选择或填写一项后再提交。');
                      return;
                    }
                    setState(() => _decisionErrors.remove(key));
                    final title = _str(block['title']);
                    final customPrefix = _str(block['submitPrefix']);
                    final prefix = customPrefix.isNotEmpty ? customPrefix : (title.isNotEmpty ? '确认拍板「$title」：' : '确认拍板：');
                    widget.onDraft?.call('$prefix\n${lines.join('\n')}');
                    _flash(submitFlashKey, '已填入输入框');
                  },
                  child: Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 7),
                    decoration: BoxDecoration(color: palette.accent, borderRadius: BorderRadius.circular(999)),
                    child: Text(
                      _copiedKeys.contains(submitFlashKey) ? (_flashLabels[submitFlashKey] ?? '已填入输入框') : submitLabel,
                      style: const TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600, color: Colors.white),
                    ),
                  ),
                ),
              ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _buildDecisionField(BuildContext context, Map<String, dynamic> field, Map<String, Object?> values, String stateKey) {
    final palette = context.palette;
    final soft = context.soft;
    final fid = _str(field['id']);
    final kind = _str(field['kind']);
    final label = _str(field['label']);
    final note = _str(field['note']);
    final required = field['required'] == true;

    Widget head({Widget? trailing}) => Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Row(
                    children: [
                      Flexible(child: Text(label, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: palette.text))),
                      if (required) Text(' *', style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: palette.red)),
                    ],
                  ),
                ),
                ?trailing,
              ],
            ),
            if (note.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 2),
                child: Text(note, style: TextStyle(fontSize: 11.5, color: palette.text3)),
              ),
          ],
        );

    if (kind == 'number') {
      final min = field['min'] is num ? (field['min'] as num).toDouble() : 0.0;
      final max = field['max'] is num ? (field['max'] as num).toDouble() : math.max(min + 1, 100.0);
      final step = field['step'] is num && (field['step'] as num) > 0 ? (field['step'] as num).toDouble() : 1.0;
      final unit = _str(field['unit']);
      final current = (values[fid] is num ? (values[fid] as num).toDouble() : min).clamp(min, max);
      final rawDivs = ((max - min) / step).round();
      final divisions = rawDivs >= 1 && rawDivs <= 200 ? rawDivs : null;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          head(
            trailing: Container(
              key: ValueKey('rui-dec-num-val:$fid'),
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              decoration: BoxDecoration(color: soft.accentSoft, borderRadius: BorderRadius.circular(999)),
              child: Text(
                _formatNumberVal(current, unit),
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: palette.accent),
              ),
            ),
          ),
          SliderTheme(
            data: SliderTheme.of(context).copyWith(
              trackHeight: 4,
              thumbShape: const RoundSliderThumbShape(enabledThumbRadius: 7),
              overlayShape: const RoundSliderOverlayShape(overlayRadius: 14),
              activeTrackColor: palette.accent,
              inactiveTrackColor: palette.fill,
              thumbColor: palette.accent,
            ),
            child: Slider(
              key: ValueKey('rui-dec-num:$fid'),
              value: current,
              min: min,
              max: max,
              divisions: divisions,
              onChanged: (v) => setState(() {
                final snapped = min + ((v - min) / step).round() * step;
                values[fid] = double.parse(snapped.clamp(min, max).toStringAsFixed(4));
              }),
            ),
          ),
        ],
      );
    }

    if (kind == 'toggle') {
      final on = values[fid] == true;
      return Row(
        children: [
          Expanded(child: head()),
          const SizedBox(width: 10),
          InkWell(
            key: ValueKey('rui-dec-toggle:$fid'),
            borderRadius: BorderRadius.circular(999),
            onTap: () => setState(() => values[fid] = !on),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 5),
              decoration: BoxDecoration(
                color: on ? palette.accent : palette.fill,
                borderRadius: BorderRadius.circular(999),
              ),
              child: Text(
                on ? '是' : '否',
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: on ? Colors.white : palette.text2),
              ),
            ),
          ),
        ],
      );
    }

    if (kind == 'single' || kind == 'multi') {
      final options = _strings(field['options']);
      final currentSingle = _str(values[fid]);
      final currentMulti = values[fid] is List ? List<String>.from(values[fid] as List) : <String>[];
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          head(),
          const SizedBox(height: 6),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final option in options)
                Builder(builder: (context) {
                  final on = kind == 'single' ? currentSingle == option : currentMulti.contains(option);
                  return InkWell(
                    key: ValueKey('rui-dec:$fid:$option'),
                    borderRadius: BorderRadius.circular(999),
                    onTap: () => setState(() {
                      _decisionErrors.remove(stateKey);
                      if (kind == 'single') {
                        values[fid] = option;
                      } else {
                        final next = List<String>.from(currentMulti);
                        if (next.contains(option)) {
                          next.remove(option);
                        } else {
                          next.add(option);
                        }
                        values[fid] = next;
                      }
                    }),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 11, vertical: 5.5),
                      decoration: BoxDecoration(
                        color: on ? soft.accentSoft : palette.fill,
                        borderRadius: BorderRadius.circular(999),
                        border: on ? Border.all(color: palette.accent.withValues(alpha: 0.45)) : null,
                      ),
                      child: Text(
                        option,
                        style: TextStyle(
                          fontSize: 12.5,
                          fontWeight: on ? FontWeight.w600 : FontWeight.w500,
                          color: on ? palette.accent : palette.text2,
                        ),
                      ),
                    ),
                  );
                }),
            ],
          ),
        ],
      );
    }

    // text
    final controller = _controllerFor('$stateKey:$fid', _str(values[fid]));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        head(),
        const SizedBox(height: 6),
        TextField(
          key: ValueKey('rui-dec-text:$fid'),
          controller: controller,
          style: TextStyle(fontSize: 12.5, color: palette.text),
          decoration: InputDecoration(
            hintText: _str(field['placeholder']).isNotEmpty ? _str(field['placeholder']) : '可选补充说明…',
            hintStyle: TextStyle(fontSize: 12.5, color: palette.text3),
            isDense: true,
            contentPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
            filled: true,
            fillColor: soft.block,
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(9), borderSide: BorderSide(color: palette.line)),
            enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(9), borderSide: BorderSide(color: palette.line)),
            focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(9), borderSide: BorderSide(color: palette.accent)),
          ),
          onChanged: (value) => values[fid] = value,
        ),
      ],
    );
  }

  Widget _buildDiagram(BuildContext context, Map<String, dynamic> block, {required String keyPrefix}) {
    final palette = context.palette;
    final soft = context.soft;
    final blockId = _str(block['id']);
    final source = _str(block['source']);
    final title = _str(block['title']).isNotEmpty ? _str(block['title']) : '结构图';
    final caption = _str(block['caption']);
    final copyKey = 'diagram:$keyPrefix:$blockId';
    final modeKey = '$keyPrefix:$blockId:diagMode';
    final parsed = _FlowDiagram.tryParse(source);
    final showSource = parsed == null || (_store.read<bool>(modeKey) ?? false);

    return Container(
      decoration: BoxDecoration(color: soft.raised, borderRadius: BorderRadius.circular(12)),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
            decoration: BoxDecoration(border: Border(bottom: BorderSide(color: palette.line))),
            child: Row(
              children: [
                Expanded(
                  child: Row(
                    children: [
                      Flexible(
                        child: Text(
                          title,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2),
                        ),
                      ),
                      const SizedBox(width: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                        decoration: BoxDecoration(color: palette.fill, borderRadius: BorderRadius.circular(999)),
                        child: Text('mermaid', style: TextStyle(fontFamily: 'monospace', fontSize: 11, color: palette.text3)),
                      ),
                    ],
                  ),
                ),
                if (parsed != null) ...[
                  const SizedBox(width: 6),
                  _miniButton(
                    context,
                    key: ValueKey('rui-diagram-toggle:$blockId'),
                    label: showSource ? '图示' : '源码',
                    active: showSource,
                    onTap: () => setState(() => _store.write(modeKey, !showSource)),
                  ),
                ],
                const SizedBox(width: 6),
                _miniButton(
                  context,
                  key: ValueKey('rui-diagram-copy:$blockId'),
                  label: _copiedKeys.contains(copyKey) ? '已复制' : '复制',
                  active: _copiedKeys.contains(copyKey),
                  onTap: () => _copy(copyKey, source),
                ),
              ],
            ),
          ),
          if (!showSource)
            SingleChildScrollView(
              key: ValueKey('rui-diagram-canvas:$blockId'),
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.all(12),
              child: CustomPaint(
                size: parsed.canvasSize,
                painter: _FlowDiagramPainter(
                  diagram: parsed,
                  nodeFill: soft.block,
                  nodeBorder: palette.accent.withValues(alpha: 0.45),
                  edgeColor: palette.text3,
                  textColor: palette.text,
                  labelFill: soft.raised,
                ),
              ),
            )
          else
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
              child: Text(
                source,
                key: ValueKey('rui-diagram-source:$blockId'),
                style: TextStyle(fontFamily: 'monospace', fontSize: 12, height: 1.55, color: palette.text),
              ),
            ),
          if (caption.isNotEmpty)
            Container(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 9),
              decoration: BoxDecoration(border: Border(top: BorderSide(color: palette.line))),
              child: Text(caption, style: TextStyle(fontSize: 11.5, color: palette.text3)),
            ),
        ],
      ),
    );
  }

  Widget _buildLive(BuildContext context, Map<String, dynamic> block) {
    final palette = context.palette;
    final soft = context.soft;
    final blockId = _str(block['id']);
    final binding = block['binding'];
    final suffix = binding == null ? '' : jsonEncode([binding, block['limit']]);
    final stateKey = '${widget.stateKey}:live:$blockId$suffix';
    final current = _store.read<Map<String, dynamic>>(stateKey) ?? block;
    final children = _maps(current['blocks']);
    final title = _str(current['title']).isNotEmpty ? _str(current['title']) : (_str(block['title']).isNotEmpty ? _str(block['title']) : '实况');
    final clock = _shortClock(_str(current['resolvedAt']));
    final refreshing = _refreshingLive.contains(stateKey);
    final flashKey = 'live:$stateKey';

    return Container(
      key: ValueKey('rui-live:$blockId'),
      padding: const EdgeInsets.all(11),
      decoration: BoxDecoration(
        color: soft.raised.withValues(alpha: 0.72),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: palette.line),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Container(
                width: 7,
                height: 7,
                decoration: BoxDecoration(color: palette.green, shape: BoxShape.circle),
              ),
              const SizedBox(width: 7),
              Expanded(
                child: Text(
                  title,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: palette.text2),
                ),
              ),
              Text(
                clock.isNotEmpty ? '实况 · $clock' : '实况',
                style: TextStyle(fontSize: 11.5, color: palette.text3),
              ),
              if (widget.onRefreshLive != null) ...[
                const SizedBox(width: 6),
                _miniButton(
                  context,
                  key: ValueKey('rui-live-refresh:$blockId'),
                  label: refreshing
                      ? '刷新中…'
                      : (_copiedKeys.contains(flashKey) ? (_flashLabels[flashKey] ?? '已刷新') : '刷新'),
                  active: refreshing || _copiedKeys.contains(flashKey),
                  onTap: () async {
                    if (refreshing) return;
                    setState(() => _refreshingLive.add(stateKey));
                    try {
                      final fresh = await widget.onRefreshLive!({
                        'source': _str(block['source']),
                        'binding': ?binding,
                        if (_str(block['title']).isNotEmpty) 'title': _str(block['title']),
                        if (_str(block['projectId']).isNotEmpty) 'projectId': _str(block['projectId']),
                        if (_str(block['status']).isNotEmpty) 'status': _str(block['status']),
                        if (block['days'] is num) 'days': block['days'],
                        'limit': block['limit'] is int ? block['limit'] : 8,
                      });
                      if (!mounted) return;
                      if (fresh == null || fresh['blocks'] is! List) throw StateError('未收到数据');
                      _store.write(stateKey, {...block, ...fresh});
                      _flash(flashKey, '已刷新');
                    } catch (error) {
                      if (!mounted) return;
                      if (binding != null) {
                        _store.write(stateKey, {...current, 'refreshWarning': '刷新失败，仍显示上次数据。$error'});
                      }
                      _flash(flashKey, '刷新失败');
                    } finally {
                      if (mounted) setState(() => _refreshingLive.remove(stateKey));
                    }
                  },
                ),
              ],
            ],
          ),
          if (current['refreshWarning'] != null) ...[
            const SizedBox(height: 10),
            _buildCallout(context, {'tone': 'warn', 'text': current['refreshWarning']}),
          ],
          if (children.isNotEmpty) ...[
            const SizedBox(height: 10),
            for (var i = 0; i < children.length; i++) ...[
              if (i > 0) const SizedBox(height: 10),
              _buildStaticLeaf(context, children[i], keyPrefix: binding != null ? stateKey : '${widget.stateKey}:$blockId'),
            ],
          ],
        ],
      ),
    );
  }
}

class _LineChartPainter extends CustomPainter {
  const _LineChartPainter({
    required this.categories,
    required this.series,
    required this.peak,
    required this.activeIdx,
    required this.gridColor,
    required this.axisColor,
    required this.guideColor,
    required this.gapColor,
    required this.surfaceColor,
    required this.formatVal,
  });

  final List<String> categories;
  final List<({int idx, String name, Color color, List<double?> values})> series;
  final double peak;
  final int activeIdx;
  final Color gridColor;
  final Color axisColor;
  final Color guideColor;
  final Color gapColor;
  final Color surfaceColor;
  final String Function(num) formatVal;

  @override
  void paint(Canvas canvas, Size size) {
    const padL = 42.0;
    const padR = 12.0;
    const padT = 10.0;
    const padB = 22.0;
    final plotW = math.max(1.0, size.width - padL - padR);
    final plotH = math.max(1.0, size.height - padT - padB);
    final count = categories.length;

    double xAt(int i) => count <= 1 ? padL + plotW / 2 : padL + (i / (count - 1)) * plotW;
    double yAt(double v) => padT + plotH - (v / peak).clamp(0.0, 1.0) * plotH;

    final gridPaint = Paint()
      ..color = gridColor
      ..strokeWidth = 1;

    // Horizontal grid lines + Y labels (0, 50%, 100%)
    for (var step = 0; step <= 2; step++) {
      final frac = step / 2;
      final y = padT + plotH * (1 - frac);
      canvas.drawLine(Offset(padL, y), Offset(size.width - padR, y), gridPaint);
      final tp = TextPainter(
        text: TextSpan(text: formatVal(peak * frac), style: TextStyle(fontSize: 10, color: axisColor)),
        textDirection: TextDirection.ltr,
      )..layout(maxWidth: padL - 6);
      tp.paint(canvas, Offset(padL - tp.width - 6, y - tp.height / 2));
    }

    // Dashed vertical gap markers for dates where all visible series are unknown (`null`)
    if (series.isNotEmpty) {
      final gapPaint = Paint()
        ..color = gapColor.withValues(alpha: 0.45)
        ..strokeWidth = 1.2;
      for (var i = 0; i < count; i++) {
        final allNull = series.every((s) => i >= s.values.length || s.values[i] == null);
        if (!allNull) continue;
        final gx = xAt(i);
        for (var y = padT; y < padT + plotH; y += 6) {
          canvas.drawLine(Offset(gx, y), Offset(gx, math.min(y + 3, padT + plotH)), gapPaint);
        }
      }
    }

    // Active vertical guide line
    final guideX = xAt(activeIdx.clamp(0, math.max(0, count - 1)));
    canvas.drawLine(
      Offset(guideX, padT),
      Offset(guideX, padT + plotH),
      Paint()
        ..color = guideColor.withValues(alpha: 0.35)
        ..strokeWidth = 1.2,
    );

    // Draw series fills and strokes (splitting cleanly across `null` gaps so unknown points never plot as 0)
    for (final s in series) {
      if (s.values.isEmpty) continue;
      final segments = <List<({int idx, Offset pt})>>[];
      var current = <({int idx, Offset pt})>[];
      for (var i = 0; i < count; i++) {
        final v = i < s.values.length ? s.values[i] : null;
        if (v != null) {
          current.add((idx: i, pt: Offset(xAt(i), yAt(v))));
        } else if (current.isNotEmpty) {
          segments.add(current);
          current = <({int idx, Offset pt})>[];
        }
      }
      if (current.isNotEmpty) segments.add(current);

      final fillPaint = Paint()
        ..shader = LinearGradient(
          begin: Alignment.topCenter,
          end: Alignment.bottomCenter,
          colors: [s.color.withValues(alpha: 0.16), s.color.withValues(alpha: 0.0)],
        ).createShader(Rect.fromLTWH(padL, padT, plotW, plotH));
      final strokePaint = Paint()
        ..color = s.color
        ..strokeWidth = 2.1
        ..style = PaintingStyle.stroke
        ..strokeCap = StrokeCap.round
        ..strokeJoin = StrokeJoin.round;

      for (final seg in segments) {
        if (seg.length >= 2) {
          final linePath = Path()..moveTo(seg.first.pt.dx, seg.first.pt.dy);
          final fillPath = Path()
            ..moveTo(seg.first.pt.dx, padT + plotH)
            ..lineTo(seg.first.pt.dx, seg.first.pt.dy);
          for (var j = 1; j < seg.length; j++) {
            linePath.lineTo(seg[j].pt.dx, seg[j].pt.dy);
            fillPath.lineTo(seg[j].pt.dx, seg[j].pt.dy);
          }
          fillPath
            ..lineTo(seg.last.pt.dx, padT + plotH)
            ..close();
          canvas.drawPath(fillPath, fillPaint);
          canvas.drawPath(linePath, strokePaint);
        }
        for (final item in seg) {
          final isActive = item.idx == activeIdx;
          if (isActive || count <= 10 || seg.length == 1) {
            canvas.drawCircle(item.pt, isActive ? 4.5 : 2.6, Paint()..color = surfaceColor);
            canvas.drawCircle(item.pt, isActive ? 3.2 : 2.0, Paint()..color = s.color);
          }
        }
      }
    }

    // X-axis category labels (first, middle, last)
    final indices = <int>{0, if (count > 2) count ~/ 2, count - 1}.toList()..sort();
    for (final i in indices) {
      final tp = TextPainter(
        text: TextSpan(text: categories[i], style: TextStyle(fontSize: 10, color: axisColor)),
        textDirection: TextDirection.ltr,
      )..layout(maxWidth: 72);
      final x = (xAt(i) - tp.width / 2).clamp(padL, size.width - padR - tp.width);
      tp.paint(canvas, Offset(x, padT + plotH + 5));
    }
  }

  @override
  bool shouldRepaint(covariant _LineChartPainter old) =>
      old.categories != categories ||
      old.series != series ||
      old.peak != peak ||
      old.activeIdx != activeIdx ||
      old.gridColor != gridColor;
}

class _FlowNode {
  _FlowNode({required this.id, required this.label, required this.shape});
  final String id;
  String label;
  String shape;
  Rect rect = Rect.zero;
}

class _FlowEdge {
  const _FlowEdge({required this.from, required this.to, required this.label, required this.dashed});
  final String from;
  final String to;
  final String label;
  final bool dashed;
}

class _FlowDiagram {
  const _FlowDiagram({
    required this.horizontal,
    required this.nodes,
    required this.edges,
    required this.canvasSize,
  });

  final bool horizontal;
  final List<_FlowNode> nodes;
  final List<_FlowEdge> edges;
  final Size canvasSize;

  static final _headerRe = RegExp(r'^\s*(?:graph|flowchart)\s+(LR|RL|TD|TB|BT)\b', caseSensitive: false);
  static final _edgeRe = RegExp(r'^\s*([A-Za-z0-9_.-]+)(?:\s*(\[\[.*?\]\]|\(\(.*?\)\)|\[.*?\]|\(.*?\)|\{.*?\}))?\s*(-->|-\.->|==>|---)\s*(?:\|([^|]+)\|\s*)?([A-Za-z0-9_.-]+)(?:\s*(\[\[.*?\]\]|\(\(.*?\)\)|\[.*?\]|\(.*?\)|\{.*?\}))?');
  static final _labeledEdgeRe = RegExp(r'^\s*([A-Za-z0-9_.-]+)(?:\s*(\[.*?\]|\(.*?\)|\{.*?\}))?\s*--\s*([^-]+?)\s*-->\s*([A-Za-z0-9_.-]+)(?:\s*(\[.*?\]|\(.*?\)|\{.*?\}))?');

  static ({String label, String shape}) _unwrap(String id, String? token) {
    if (token == null || token.isEmpty) return (label: id, shape: 'rect');
    var shape = 'rect';
    var inner = token;
    if (token.startsWith('((') && token.endsWith('))')) {
      shape = 'pill';
      inner = token.substring(2, token.length - 2);
    } else if (token.startsWith('[[') && token.endsWith(']]')) {
      inner = token.substring(2, token.length - 2);
    } else if (token.startsWith('{') && token.endsWith('}')) {
      shape = 'diamond';
      inner = token.substring(1, token.length - 1);
    } else if (token.startsWith('(') && token.endsWith(')')) {
      shape = 'pill';
      inner = token.substring(1, token.length - 1);
    } else if (token.startsWith('[') && token.endsWith(']')) {
      inner = token.substring(1, token.length - 1);
    }
    inner = inner.trim();
    if (inner.length >= 2 && ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'")))) {
      inner = inner.substring(1, inner.length - 1);
    }
    return (label: inner.isEmpty ? id : inner, shape: shape);
  }

  static _FlowDiagram? tryParse(String source) {
    final lines = source.split(RegExp(r'\r?\n')).map((l) => l.trim()).where((l) => l.isNotEmpty && !l.startsWith('%%')).toList();
    if (lines.isEmpty) return null;
    final header = _headerRe.firstMatch(lines.first);
    if (header == null) return null;
    final dir = header.group(1)!.toUpperCase();
    final horizontal = dir == 'LR' || dir == 'RL';

    final nodeMap = <String, _FlowNode>{};
    final edges = <_FlowEdge>[];
    _FlowNode ensureNode(String id, String? token) {
      final parsed = _unwrap(id, token);
      final existing = nodeMap[id];
      if (existing != null) {
        if (token != null && token.isNotEmpty) {
          existing.label = parsed.label;
          existing.shape = parsed.shape;
        }
        return existing;
      }
      final created = _FlowNode(id: id, label: parsed.label, shape: parsed.shape);
      nodeMap[id] = created;
      return created;
    }

    for (final raw in lines.skip(1)) {
      if (raw.startsWith('subgraph ') || raw == 'end' || raw.startsWith('style ') || raw.startsWith('classDef ') || raw.startsWith('class ')) {
        continue;
      }
      final lm = _labeledEdgeRe.firstMatch(raw);
      if (lm != null) {
        final a = ensureNode(lm.group(1)!, lm.group(2));
        final b = ensureNode(lm.group(4)!, lm.group(5));
        edges.add(_FlowEdge(from: a.id, to: b.id, label: lm.group(3)!.trim(), dashed: false));
        continue;
      }
      final m = _edgeRe.firstMatch(raw);
      if (m != null) {
        final a = ensureNode(m.group(1)!, m.group(2));
        final b = ensureNode(m.group(5)!, m.group(6));
        edges.add(_FlowEdge(from: a.id, to: b.id, label: (m.group(4) ?? '').trim(), dashed: m.group(3) == '-.->'));
      }
    }
    if (nodeMap.isEmpty || edges.isEmpty || nodeMap.length > 24) return null;

    // Assign topological layers via longest-path BFS (cycle-safe)
    final indeg = <String, int>{for (final id in nodeMap.keys) id: 0};
    final adj = <String, List<String>>{for (final id in nodeMap.keys) id: []};
    for (final e in edges) {
      adj[e.from]!.add(e.to);
      indeg[e.to] = (indeg[e.to] ?? 0) + 1;
    }
    final layer = <String, int>{};
    final queue = <String>[for (final entry in indeg.entries) if (entry.value == 0) entry.key];
    if (queue.isEmpty) queue.add(nodeMap.keys.first);
    for (final q in queue) {
      layer[q] = 0;
    }
    var guard = 0;
    while (queue.isNotEmpty && guard < 200) {
      guard++;
      final u = queue.removeAt(0);
      final lu = layer[u] ?? 0;
      for (final v in adj[u]!) {
        final nextL = math.min(12, lu + 1);
        if ((layer[v] ?? -1) < nextL) {
          layer[v] = nextL;
          queue.add(v);
        }
      }
    }
    for (final id in nodeMap.keys) {
      layer.putIfAbsent(id, () => 0);
    }

    final grouped = <int, List<_FlowNode>>{};
    for (final node in nodeMap.values) {
      grouped.putIfAbsent(layer[node.id]!, () => []).add(node);
    }
    final sortedLayers = grouped.keys.toList()..sort();

    const nodeW = 118.0;
    const nodeH = 38.0;
    const gapMain = 46.0;
    const gapCross = 18.0;
    const pad = 12.0;

    final maxCrossCount = grouped.values.fold<int>(1, (m, l) => math.max(m, l.length));
    double maxX = 0;
    double maxY = 0;

    for (var li = 0; li < sortedLayers.length; li++) {
      final col = grouped[sortedLayers[li]]!;
      if (horizontal) {
        final totalH = col.length * nodeH + (col.length - 1) * gapCross;
        final fullH = maxCrossCount * nodeH + (maxCrossCount - 1) * gapCross;
        final startY = pad + (fullH - totalH) / 2;
        final x = pad + li * (nodeW + gapMain);
        for (var j = 0; j < col.length; j++) {
          final y = startY + j * (nodeH + gapCross);
          col[j].rect = Rect.fromLTWH(x, y, nodeW, nodeH);
          maxX = math.max(maxX, x + nodeW);
          maxY = math.max(maxY, y + nodeH);
        }
      } else {
        final totalW = col.length * nodeW + (col.length - 1) * gapCross;
        final fullW = maxCrossCount * nodeW + (maxCrossCount - 1) * gapCross;
        final startX = pad + (fullW - totalW) / 2;
        final y = pad + li * (nodeH + gapMain);
        for (var j = 0; j < col.length; j++) {
          final x = startX + j * (nodeW + gapCross);
          col[j].rect = Rect.fromLTWH(x, y, nodeW, nodeH);
          maxX = math.max(maxX, x + nodeW);
          maxY = math.max(maxY, y + nodeH);
        }
      }
    }

    return _FlowDiagram(
      horizontal: horizontal,
      nodes: nodeMap.values.toList(),
      edges: edges,
      canvasSize: Size(maxX + pad, maxY + pad),
    );
  }
}

class _FlowDiagramPainter extends CustomPainter {
  const _FlowDiagramPainter({
    required this.diagram,
    required this.nodeFill,
    required this.nodeBorder,
    required this.edgeColor,
    required this.textColor,
    required this.labelFill,
  });

  final _FlowDiagram diagram;
  final Color nodeFill;
  final Color nodeBorder;
  final Color edgeColor;
  final Color textColor;
  final Color labelFill;

  @override
  void paint(Canvas canvas, Size size) {
    final byId = {for (final n in diagram.nodes) n.id: n};
    final edgePaint = Paint()
      ..color = edgeColor
      ..strokeWidth = 1.5
      ..style = PaintingStyle.stroke;
    final arrowPaint = Paint()
      ..color = edgeColor
      ..style = PaintingStyle.fill;

    for (final e in diagram.edges) {
      final a = byId[e.from];
      final b = byId[e.to];
      if (a == null || b == null) continue;
      final start = diagram.horizontal
          ? Offset(a.rect.right, a.rect.center.dy)
          : Offset(a.rect.center.dx, a.rect.bottom);
      final end = diagram.horizontal
          ? Offset(b.rect.left, b.rect.center.dy)
          : Offset(b.rect.center.dx, b.rect.top);
      final mid = Offset((start.dx + end.dx) / 2, (start.dy + end.dy) / 2);
      final path = Path()..moveTo(start.dx, start.dy);
      if (diagram.horizontal) {
        path.cubicTo(mid.dx, start.dy, mid.dx, end.dy, end.dx, end.dy);
      } else {
        path.cubicTo(start.dx, mid.dy, end.dx, mid.dy, end.dx, end.dy);
      }
      canvas.drawPath(path, edgePaint);

      // Arrowhead
      final angle = diagram.horizontal ? 0.0 : math.pi / 2;
      const arrowLen = 7.0;
      const arrowHalf = 3.5;
      final tip = end;
      final p1 = Offset(tip.dx - arrowLen * math.cos(angle) - arrowHalf * math.sin(angle),
          tip.dy - arrowLen * math.sin(angle) + arrowHalf * math.cos(angle));
      final p2 = Offset(tip.dx - arrowLen * math.cos(angle) + arrowHalf * math.sin(angle),
          tip.dy - arrowLen * math.sin(angle) - arrowHalf * math.cos(angle));
      canvas.drawPath(Path()..moveTo(tip.dx, tip.dy)..lineTo(p1.dx, p1.dy)..lineTo(p2.dx, p2.dy)..close(), arrowPaint);

      if (e.label.isNotEmpty) {
        final tp = TextPainter(
          text: TextSpan(text: e.label, style: TextStyle(fontSize: 10, color: textColor)),
          textDirection: TextDirection.ltr,
        )..layout(maxWidth: 80);
        final box = Rect.fromCenter(center: mid, width: tp.width + 8, height: tp.height + 4);
        canvas.drawRRect(RRect.fromRectAndRadius(box, const Radius.circular(4)), Paint()..color = labelFill);
        tp.paint(canvas, Offset(mid.dx - tp.width / 2, mid.dy - tp.height / 2));
      }
    }

    final fillPaint = Paint()..color = nodeFill;
    final borderPaint = Paint()
      ..color = nodeBorder
      ..strokeWidth = 1.4
      ..style = PaintingStyle.stroke;

    for (final n in diagram.nodes) {
      final radius = n.shape == 'pill' ? 19.0 : 9.0;
      final rrect = RRect.fromRectAndRadius(n.rect, Radius.circular(radius));
      canvas.drawRRect(rrect, fillPaint);
      canvas.drawRRect(rrect, borderPaint);
      final tp = TextPainter(
        text: TextSpan(text: n.label, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w600, color: textColor)),
        textAlign: TextAlign.center,
        textDirection: TextDirection.ltr,
        maxLines: 2,
        ellipsis: '…',
      )..layout(maxWidth: n.rect.width - 14);
      tp.paint(canvas, Offset(n.rect.center.dx - tp.width / 2, n.rect.center.dy - tp.height / 2));
    }
  }

  @override
  bool shouldRepaint(covariant _FlowDiagramPainter old) =>
      old.diagram != diagram || old.nodeFill != nodeFill || old.nodeBorder != nodeBorder;
}
