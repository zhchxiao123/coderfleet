import 'dart:async';
import 'dart:convert';

// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:xterm/xterm.dart';
import 'package:url_launcher/url_launcher.dart';

import '../backend.dart';
import '../models.dart';
import '../management.dart';
import 'operation_screen.dart';
import 'theme.dart';
import 'window_controls.dart';

class TerminalScreen extends StatefulWidget {
  const TerminalScreen({super.key, required this.client, required this.path, required this.title});
  final BackendClient client;
  final String path, title;
  @override
  State<TerminalScreen> createState() => _TerminalState();
}

class _TerminalState extends State<TerminalScreen> {
  final term = Terminal(maxLines: 5000);
  final controller = TerminalController();
  String? id, error;
  int offset = 0;
  bool ended = false;
  Future<void> writes = Future.value();
  Timer? resizing;
  late final decoder = const Utf8Decoder(allowMalformed: true)
      .startChunkedConversion(StringConversionSink.fromStringSink(_Writer(term.write)));

  @override
  void initState() {
    super.initState();
    term.onOutput = (s) => send('input', {'data': base64Encode(utf8.encode(s))});
    term.onResize = (cols, rows, _, _) {
      resizing?.cancel();
      resizing = Timer(const Duration(milliseconds: 180), () => send('resize', {'cols': cols, 'rows': rows}));
    };
    start();
  }

  Future<void> close(String session) async {
    try {
      await widget.client.manage('DELETE', 'terminals/$session');
    } catch (_) {
      /* The backend also reaps idle terminals. */
    }
  }

  @override
  void dispose() {
    resizing?.cancel();
    if (id != null) unawaited(close(id!));
    decoder.close();
    controller.dispose();
    super.dispose();
  }

  Future<void> start() async {
    setState(() => error = null);
    try {
      final res = asMap(await widget.client.manage('POST', widget.path, body: {'cols': 44, 'rows': 24}));
      final session = res['terminalId'] as String;
      if (!mounted) {
        await close(session);
        return;
      }
      setState(() => id = session);
      send('resize', {'cols': term.viewWidth, 'rows': term.viewHeight});
      await read();
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  void send(String kind, Json data) {
    if (id == null || ended || error != null) return;
    writes = writes.then((_) async {
      if (!mounted || ended || error != null) return;
      try {
        await widget.client.manage('POST', 'terminals/$id/$kind', body: data);
      } catch (e) {
        if (mounted) showMessage(context, '输入未确认，请检查终端：$e');
      }
    });
  }

  Future<void> read() async {
    setState(() => error = null);
    try {
      while (mounted && !ended) {
        final chunk = asMap(await widget.client.manage('GET', 'terminals/$id?offset=$offset&wait=12000'));
        if (!mounted) return;
        decoder.add(base64Decode(chunk['data']));
        offset = chunk['offset'];
        if (chunk['exited'] == true) setState(() => ended = true);
      }
    } catch (e) {
      if (mounted) setState(() => error = e.toString());
    }
  }

  Future<void> copy() async {
    final range = controller.selection;
    if (range == null) {
      showMessage(context, '长按并选中文字后复制');
      return;
    }
    final text = term.buffer.getText(range);
    await Clipboard.setData(ClipboardData(text: text));
    if (!mounted) return;
    final url = Uri.tryParse(text.trim());
    if (url != null && url.isScheme('https') && url.host.isNotEmpty && await confirmAction(context, '用浏览器打开？', url.host)) {
      await launchUrl(url, mode: LaunchMode.externalApplication);
    } else if (mounted) {
      showMessage(context, '已复制');
    }
  }

  Future<void> paste() async {
    final value = (await Clipboard.getData('text/plain'))?.text;
    if (!mounted || value == null) return;
    if (value.contains(RegExp(r'[\r\n\x00-\x1f]')) && !await confirmAction(context, '粘贴多行或控制字符？', '内容可能立即执行。')) return;
    if (mounted) term.paste(value);
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: WindowAppBar(context, AppBar(
      title: Text(widget.title),
      actions: [
        IconButton(onPressed: copy, tooltip: '复制选中内容', icon: const Icon(Icons.copy)),
        IconButton(onPressed: paste, tooltip: '粘贴', icon: const Icon(Icons.paste)),
      ],
    )),
    body: SafeArea(
      child: Column(
        children: [
          if (error != null)
            ListTile(
              title: Text(error!),
              trailing: TextButton(onPressed: id == null ? start : read, child: Text(id == null ? '重试' : '重连')),
            )
          else if (ended)
            const ListTile(title: Text('终端已结束'))
          else if (id == null)
            const LinearProgressIndicator(),
          Expanded(
            child: TerminalView(
              term,
              controller: controller,
              textStyle: const TerminalStyle(fontSize: 13),
              padding: const EdgeInsets.all(6),
            ),
          ),
          ExcludeFocus(
            child: SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final k in {
                    'Esc': '\x1b',
                    'Tab': '\t',
                    'Ctrl+C': '\x03',
                    'Ctrl+D': '\x04',
                    '↑': '\x1b[A',
                    '↓': '\x1b[B',
                    '←': '\x1b[D',
                    '→': '\x1b[C',
                  }.entries)
                    TextButton(onPressed: () => term.onOutput?.call(k.value), child: Text(k.key)),
                ],
              ),
            ),
          ),
        ],
      ),
    ),
  );
}

class _Writer implements StringSink {
  _Writer(this.output);
  final void Function(String) output;
  @override
  void write(Object? obj) => output('$obj');
  @override
  void writeAll(Iterable objects, [String separator = '']) => output(objects.join(separator));
  @override
  void writeCharCode(int charCode) => output(String.fromCharCode(charCode));
  @override
  void writeln([Object? obj = '']) => output('$obj\n');
}
