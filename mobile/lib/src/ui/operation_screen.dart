import 'dart:async';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../models.dart';
import '../management.dart';
import 'glass.dart';
import 'sidebar.dart';
import 'theme.dart';
import 'window_controls.dart';

Future<bool> confirmAction(BuildContext context, String title, String message, {String action = '确认', bool danger = false}) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(message),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(
            style: danger ? FilledButton.styleFrom(backgroundColor: ctx.palette.red, foregroundColor: Colors.white) : null,
            onPressed: () => Navigator.pop(ctx, true),
            child: Text(action),
          ),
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
      backgroundColor: iosGlass(context) && !hasRail(context) ? phoneCanvas(context) : null,
      appBar: WindowAppBar(
        context,
        iosSubpageAppBar(
          context,
          rail: hasRail(context),
          title: Text('操作记录 · ${item?['target'] ?? ''}'),
        ),
      ),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (error != null) ...[
                  Text(error!),
                  const SizedBox(height: 10),
                  OutlinedButton(onPressed: poll, child: const Text('重新查询')),
                ] else if (running) ...[
                  const LinearProgressIndicator(),
                  const SizedBox(height: 12),
                  const Text('正在执行，可返回后到「设置 → 操作记录」查看进度。'),
                ] else if (item?['status'] == 'failed')
                  Text(item?['error'] ?? '操作失败', style: TextStyle(color: context.palette.red))
                else
                  const Text('已完成'),
                const SizedBox(height: 16),
                SelectableText(item?['output'] ?? '', style: mono),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
