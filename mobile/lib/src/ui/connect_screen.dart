// Connect through SSH, an invitation, or a device token.
import 'dart:async';
import 'dart:math';

// flutter_markdown_plus builds on this library; one Material keeps one theme.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../backend.dart';
import '../state.dart';
import 'deploy_screen.dart';
import 'glass.dart';
import 'sidebar.dart' show hasRail, iosSubpageAppBar, phoneCanvas;
import 'theme.dart';
import 'window_controls.dart';

String newId() => List.generate(12, (_) => Random.secure().nextInt(16).toRadixString(16)).join();

class ConnectScreen extends StatefulWidget {
  const ConnectScreen({super.key, required this.state, this.canClose = false});
  final AppState state;
  final bool canClose;
  @override
  State<ConnectScreen> createState() => _ConnectScreenState();
}

class _ConnectScreenState extends State<ConnectScreen> {
  bool busy = false;
  String? error;

  Future<void> _use(FutureOr<Profile> Function() build) async {
    setState(() { busy = true; error = null; });
    try {
      await widget.state.add(await build());
      if (mounted && widget.canClose) Navigator.of(context).pop();
    } on BackendError catch (failure) {
      if (mounted) setState(() => error = failure.message);
    } on PlatformException {
      if (mounted) setState(() => error = '无法安全保存连接，请检查设备的安全存储后重试。');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _scan() async {
    final link = await Navigator.of(context).push<String>(MaterialPageRoute(builder: (_) => const ScanScreen()));
    if (link != null) await _use(() => pairDevice(link, id: newId()));
  }

  Future<void> _paste() async {
    final clip = (await Clipboard.getData('text/plain'))?.text ?? '';
    if (!mounted) return;
    final controller = TextEditingController(text: clip.startsWith('coderfleet://') ? clip : '');
    final link = await showDialog<String>(context: context, builder: (context) => AlertDialog(
      title: const Text('粘贴配对链接'),
      content: TextField(controller: controller, autofocus: true, maxLines: 3, minLines: 1, decoration: const InputDecoration(hintText: 'coderfleet://pair?…')),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('取消')),
        FilledButton(onPressed: () => Navigator.pop(context, controller.text), child: const Text('连接')),
      ],
    ));
    if (link != null && link.trim().isNotEmpty) await _use(() => pairDevice(link, id: newId()));
  }

  Future<void> _manual() async {
    final address = TextEditingController(), token = TextEditingController(), name = TextEditingController(text: 'CoderFleet');
    String? formError;
    final profile = await showModalBottomSheet<Profile>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, update) => SafeArea(
          child: SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(20, 4, 20, 20 + MediaQuery.viewInsetsOf(sheet).bottom),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('手动填写', style: Theme.of(sheet).textTheme.titleMedium),
                const SizedBox(height: 12),
                TextField(controller: name, decoration: const InputDecoration(labelText: '名称')),
                const SizedBox(height: 10),
                TextField(controller: address, keyboardType: TextInputType.url, autocorrect: false,
                    decoration: const InputDecoration(labelText: '地址', hintText: 'https://cf.example.com 或 http://192.168.1.20:8877')),
                const SizedBox(height: 10),
                TextField(controller: token, autocorrect: false, obscureText: true, decoration: const InputDecoration(labelText: '设备令牌', hintText: 'cfd_…')),
                const SizedBox(height: 8),
                Text('设备令牌在电脑上「设置 → 手机和其他电脑 → 添加手机」里生成。', style: TextStyle(color: sheet.palette.text3, fontSize: 12.5)),
                if (formError != null) ...[
                  const SizedBox(height: 8),
                  Text(formError!, style: TextStyle(color: sheet.palette.red, fontSize: 13)),
                ],
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: () {
                    final rawToken = token.text.trim();
                    if (!rawToken.startsWith('cfd_')) {
                      update(() => formError = '设备令牌以 cfd_ 开头');
                      return;
                    }
                    try {
                      final checked = checkAddress(address.text);
                      Navigator.pop(sheet, Profile(
                        id: newId(),
                        name: name.text.trim().isEmpty ? 'CoderFleet' : name.text.trim(),
                        token: rawToken,
                        addresses: [checked],
                      ));
                    } on BackendError catch (e) {
                      update(() => formError = e.message);
                    }
                  },
                  child: const Text('连接'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
    if (profile != null && mounted) await _use(() => profile);
  }

  @override
  Widget build(BuildContext context) {
    final palette = context.palette;
    return Scaffold(
      backgroundColor: iosGlass(context) && !hasRail(context) ? phoneCanvas(context) : null,
      appBar: widget.canClose
          ? WindowAppBar(context, iosSubpageAppBar(context, rail: hasRail(context), title: const Text('添加后端')))
          : null,
      body: SafeArea(child: Center(child: SingleChildScrollView(padding: const EdgeInsets.all(28), child: ConstrainedBox(
        constraints: const BoxConstraints(maxWidth: 420),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(mainAxisAlignment: MainAxisAlignment.center, children:[
            ClipRRect(borderRadius:BorderRadius.circular(9),child:Image.asset('assets/mark.png',width:32)),
            const SizedBox(width:9),const Text('CoderFleet',style:TextStyle(fontSize:21,fontWeight:FontWeight.bold))]),
          const SizedBox(height:16),
          Image.asset('assets/deploy.png',height:MediaQuery.sizeOf(context).height<690?105:185),
          const SizedBox(height: 22),
          Text('连接 CoderFleet', textAlign: TextAlign.center, style: TextStyle(fontSize: 24, fontWeight: FontWeight.w700, color: palette.text)),
          const SizedBox(height: 8),
          Text('直接部署到 Linux 服务器，或连接已有工作区。', textAlign: TextAlign.center, style: TextStyle(color: palette.text2, height: 1.5)),
          const SizedBox(height: 28),
          FilledButton.icon(
            onPressed: busy ? null : () async {
              final profile = await Navigator.push<Profile>(context, MaterialPageRoute(builder: (_) => DeployScreen(id: newId())));
              if (profile != null && mounted) await _use(() => profile);
            },
            icon: const Icon(Icons.terminal),
            label: const Text('通过 SSH 部署或连接'),
          ),
          const SizedBox(height: 16),
          OutlinedButton.icon(onPressed: busy ? null : _scan, icon: const Icon(Icons.qr_code_scanner), label: const Text('扫码连接')),
          const SizedBox(height: 10),
          OutlinedButton.icon(onPressed: busy ? null : _paste, icon: const Icon(Icons.link), label: const Text('粘贴配对链接')),
          const SizedBox(height: 4),
          TextButton(onPressed: busy ? null : _manual, child: Text('手动填写地址和令牌', style: TextStyle(color: palette.text2))),
          if (busy) const Padding(padding: EdgeInsets.only(top: 16), child: Center(child: CircularProgressIndicator.adaptive())),
          if (error != null) Padding(padding: const EdgeInsets.only(top: 16), child: Text(error!, textAlign: TextAlign.center, style: TextStyle(color: palette.red))),
        ]),
      )))),
    );
  }
}

/// Full-screen camera that returns the first CoderFleet pairing link it sees.
class ScanScreen extends StatefulWidget {
  const ScanScreen({super.key});
  @override
  State<ScanScreen> createState() => _ScanScreenState();
}

class _ScanScreenState extends State<ScanScreen> {
  final _scanner = MobileScannerController();
  bool done = false;
  bool torch = false;

  @override
  void dispose() {
    _scanner.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.black,
        appBar: WindowAppBar(context, AppBar(
          backgroundColor: Colors.black,
          foregroundColor: Colors.white,
          systemOverlayStyle: SystemUiOverlayStyle.light,
          title: const Text('扫描配对二维码', style: TextStyle(color: Colors.white)),
          actions: [
            IconButton(
              tooltip: torch ? '关闭闪光灯' : '打开闪光灯',
              icon: Icon(torch ? Icons.flash_on : Icons.flash_off, color: Colors.white),
              onPressed: () async {
                await _scanner.toggleTorch();
                if (mounted) setState(() => torch = !torch);
              },
            ),
          ],
        )),
        body: Stack(children: [
          MobileScanner(
            controller: _scanner,
            errorBuilder: (context, error) => Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const Icon(Icons.videocam_off_outlined, color: Colors.white70, size: 42),
                  const SizedBox(height: 12),
                  const Text('无法打开相机，请在系统设置中允许相机权限，或返回粘贴配对链接。',
                      textAlign: TextAlign.center, style: TextStyle(color: Colors.white, fontSize: 14, height: 1.5)),
                  const SizedBox(height: 16),
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(foregroundColor: Colors.white, side: const BorderSide(color: Colors.white54)),
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text('返回'),
                  ),
                ]),
              ),
            ),
            onDetect: (capture) {
              final value = capture.barcodes.map((code) => code.rawValue ?? '').firstWhere((value) => value.startsWith('coderfleet://pair') || value.startsWith('coderfleet://connect'), orElse: () => '');
              if (value.isEmpty || done) return;
              done = true;
              Navigator.of(context).pop(value);
            },
          ),
          Center(child: Column(mainAxisSize: MainAxisSize.min, children: [
            Container(width: 240, height: 240, decoration: BoxDecoration(border: Border.all(color: Colors.white70, width: 2), borderRadius: BorderRadius.circular(20))),
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
              decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(99)),
              child: const Text('将电脑端「设置 → 手机和其他电脑」中的二维码放入框内',
                  textAlign: TextAlign.center, style: TextStyle(color: Colors.white, fontSize: 12.5)),
            ),
          ])),
        ]),
      );
}
