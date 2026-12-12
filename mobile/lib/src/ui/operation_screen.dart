import 'dart:async';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../models.dart';
import '../management.dart';
import 'theme.dart';

Future<bool> confirmAction(BuildContext context, String title, String message, {String action = '确认'}) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(message),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(action)),
        ],
      ),
    ) ??
    false;

Future<bool> trackOperation(BuildContext context, BackendClient client, Json response, {bool history = false}) async {
  final item = asMap(response['operation'] ?? response);
  final id = item['id'];
  if (id is! String || id.isEmpty) throw BackendError('没有收到操作编号，请检查操作记录');
  return await Navigator.push<bool>(
        context,
        MaterialPageRoute(
          builder: (_) => OperationScreen(client: client, id: id, history: history),
        ),
      ) ??
      false;
}

class OperationScreen extends StatefulWidget {
  const OperationScreen({super.key, required this.client, required this.id, this.history = false});
  final BackendClient client;
  final String id;
  final bool history;
  @override
  State<OperationScreen> createState() => _OperationState();
}

class _OperationState extends State<OperationScreen> {
  Json? item;
  String? error;
  Timer? timer;
  @override
  void initState() {
    super.initState();
    poll();
  }

  @override
  void dispose() {
    timer?.cancel();
    super.dispose();
  }

  Future<void> poll() async {
    try {
      final result = asMap(await widget.client.manage('GET', 'operations/${widget.id}'));
      if (!mounted) return;
      setState(() {
        item = result;
        error = null;
      });
      if (result['status'] == 'running') {
        timer = Timer(const Duration(seconds: 1), poll);
      } else if (!widget.history && result['status'] == 'succeeded' && ModalRoute.of(context)!.isCurrent) {
        Navigator.pop(context, true);
      }
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  @override
  Widget build(BuildContext context) {
    final running = item == null || item?['status'] == 'running';
    return Scaffold(
      appBar: AppBar(title: Text('操作记录 · ${item?['target'] ?? ''}')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (error != null) ...[
              Text(error!),
              OutlinedButton(onPressed: poll, child: const Text('重新查询')),
            ] else if (running) ...[
              const LinearProgressIndicator(),
              const SizedBox(height: 12),
              const Text('正在执行，可返回后到「管理 → 操作记录」查看进度。'),
            ] else if (item?['status'] == 'failed')
              Text(item?['error'] ?? '操作失败', style: TextStyle(color: context.palette.red))
            else
              const Text('已完成'),
            const SizedBox(height: 16),
            SelectableText(item?['output'] ?? '', style: mono),
          ],
        ),
      ),
    );
  }
}

class PatchScreen extends StatelessWidget {
  const PatchScreen({super.key, required this.client, required this.conversation});
  final BackendClient client;
  final String conversation;
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('代码差异')),
    body: FutureBuilder(
      future: client.manage('GET', 'conversations/$conversation/job/diff'),
      builder: (context, snapshot) {
        if (snapshot.hasError) return Center(child: Text('${snapshot.error}'));
        if (!snapshot.hasData) return const Center(child: CircularProgressIndicator.adaptive());
        final result = asMap(snapshot.data);
        final lines = (result['patch'] as String).split('\n');
        return SelectionArea(
          child: ListView.builder(
            padding: const EdgeInsets.all(12),
            itemCount: lines.length + 1,
            itemBuilder: (ctx, i) {
              if (i == lines.length) return Text(result['truncated'] == true ? '内容过长，仅显示前 512 KB' : '');
              final line = lines[i], p = context.palette;
              final color = line.startsWith('+')
                  ? p.green
                  : line.startsWith('-')
                  ? p.red
                  : line.startsWith('@@')
                  ? p.accent
                  : p.text;
              return Text(line, style: mono.copyWith(color: color));
            },
          ),
        );
      },
    ),
  );
}
