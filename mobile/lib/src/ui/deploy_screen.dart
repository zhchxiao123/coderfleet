import 'dart:async';

import 'package:dartssh2/dartssh2.dart';
import 'package:flutter/services.dart';
// ignore: deprecated_member_use
import 'package:flutter/material.dart';

import '../backend.dart';
import '../models.dart';
import '../ssh.dart';
import '../version.dart';
import 'glass.dart';
import 'sidebar.dart' show hasRail, iosSubpageAppBar, phoneCanvas;
import 'theme.dart';
import 'window_controls.dart';

class DeployScreen extends StatefulWidget {
  const DeployScreen({super.key, required this.id});
  final String id;
  @override
  State<DeployScreen> createState() => _DeployState();
}

class _DeployState extends State<DeployScreen> {
  final name = TextEditingController(),
      address = TextEditingController(),
      port = TextEditingController(text: '22'),
      secret = TextEditingController();
  bool key = true, reinstall = false;
  String? status, error;
  String arch = '', docker = '', version = '';
  SshHost? verified;
  SSHClient? connection;

  @override
  void dispose() {
    connection?.close();
    for (final c in [name, address, port, secret]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<bool> trust(String type, String pin) async {
    if (!mounted) return false;
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('确认服务器身份'),
        content: SelectableText('${address.text}\n$type\n$pin\n\n请与服务器控制台显示的指纹核对，仅在一致时信任。'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('信任并连接')),
        ],
      ),
    );
    return ok == true && mounted;
  }

  Future<void> check() async {
    final parts = address.text.trim().split('@'), n = int.tryParse(port.text);
    if (parts.length != 2 || parts.any((v) => v.isEmpty) || n == null || n < 1 || n > 65535 || secret.text.isEmpty) {
      setState(() => error = '请填写 user@host、有效端口和 SSH 凭据');
      return;
    }
    final host = SshHost(user: parts.first, host: parts.last, port: n, credential: secret.text, key: key);
    setState(() {
      status = '连接 SSH 并检查环境';
      error = null;
    });
    try {
      var pin = '';
      connection = await host.open((type, digest) async {
        pin = digest;
        return trust(type, digest);
      });
      if (!mounted) return;
      final result = await remoteCommand(connection!, probeCommand, '无法检查系统环境');
      final lines = result.split('\n');
      if (lines.length < 3) throw StateError('环境检查没有返回完整结果');
      arch = switch (lines[lines.length - 3]) {
        'Linux aarch64' || 'Linux arm64' => 'arm64',
        'Linux x86_64' || 'Linux amd64' => 'x64',
        _ => throw StateError('需要 x86_64 或 arm64 Linux 服务器'),
      };
      docker = lines[lines.length - 2];
      version = lines.last;
      if (docker == 'unavailable') throw StateError('已有 Docker，但当前用户不能访问引擎或缺少 Compose V2。请检查服务与权限后重试。');
      if (docker == 'unsupported') throw StateError('自动安装需要 Ubuntu 和 root 或免密 sudo。其他系统请先准备 Docker 与 Compose V2。');
      verified = host.verified(pin, 0);
    } catch (e) {
      connection?.close();
      error = e is StateError ? e.message : '连接失败，请检查网络、地址和 SSH 凭据。私钥需为未加密的 PEM 或 OpenSSH 格式。';
    } finally {
      if (!mounted || verified == null) connection?.close();
      if (mounted) setState(() => status = null);
    }
  }

  Future<void> deploy() async {
    final host = verified!;
    void step(String s) {
      if (mounted) setState(() => status = s);
    }

    setState(() => error = null);
    try {
      if (docker == 'install') {
        step('安装 Docker 与 Compose，可能需要几分钟');
        await remoteCommand(connection!, installDocker, '安装未完成。请检查 Ubuntu 软件源、Compose V2 和 sudo 权限，再重新检查环境。', minutes: 15);
        if (!mounted) return;
        connection!.close();
        connection = await host.open();
        if (!mounted) return;
        docker = 'ready';
      }
      final reuse = version != '-' && !reinstall;
      step(reuse ? '连接已安装的服务' : '下载并安装 CoderFleet $appVersion');
      final result = installationResult(
        await remoteCommand(
          connection!,
          reuse ? existingBackend : installBackend(arch),
          reuse ? '已有服务未响应，可确认后重新安装。' : '安装未完成，请检查服务器访问 GitHub Releases 的网络、安装包版本和 Docker 权限。',
          minutes: 20,
        ),
      );
      if (!mounted) return;
      final profile = Profile(
        id: widget.id,
        name: name.text.trim().isEmpty ? host.host : name.text.trim(),
        token: result.token,
        addresses: const [],
        ssh: host.verified(host.fingerprint, result.port),
      );
      step('通过 SSH 隧道检查工作区');
      final api = BackendClient(profile);
      try {
        final info = asMap(await api.manage('GET', 'overview'));
        if (info['initialized'] == false && mounted) {
          step('初始化工作区');
          await api.manage('POST', 'workspace/init');
        }
      } finally {
        api.close();
      }
      if (mounted) Navigator.pop(context, profile);
    } catch (e) {
      // A timed-out install may already have completed remotely.
      connection?.close();
      verified = null;
      reinstall = false;
      error = e is StateError
          ? e.message
          : e is BackendError
          ? e.message
          : '连接中断或操作超时，请重新检查服务器状态。';
    } finally {
      if (!mounted) connection?.close();
      if (mounted) setState(() => status = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final checked = verified != null, busy = status != null;
    return Scaffold(
      backgroundColor: iosGlass(context) && !hasRail(context) ? phoneCanvas(context) : null,
      appBar: WindowAppBar(context, iosSubpageAppBar(context, rail: hasRail(context), title: const Text('添加服务器'))),
      body: SafeArea(
        child: Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: ListView(
              padding: const EdgeInsets.all(20),
          children: [
            Text(checked ? '确认部署环境' : '连接 Linux 服务器', style: Theme.of(context).textTheme.headlineSmall),
            const SizedBox(height: 16),
            if (!checked) ...[
              TextField(
                controller: name,
                enabled: !busy,
                decoration: const InputDecoration(labelText: '服务器名称（可选）'),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: address,
                enabled: !busy,
                autocorrect: false,
                decoration: const InputDecoration(labelText: 'SSH 地址', hintText: 'user@host'),
              ),
              const SizedBox(height: 14),
              TextField(
                controller: port,
                enabled: !busy,
                keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: '端口'),
              ),
              const SizedBox(height: 14),
              SegmentedButton<bool>(
                segments: const [
                  ButtonSegment(value: true, label: Text('SSH 私钥')),
                  ButtonSegment(value: false, label: Text('密码')),
                ],
                selected: {key},
                onSelectionChanged: busy
                    ? null
                    : (v) => setState(() {
                        key = v.single;
                        secret.clear();
                      }),
              ),
              const SizedBox(height: 14),
              if (key)
                OutlinedButton.icon(
                  onPressed: busy
                      ? null
                      : () async {
                          final content = (await Clipboard.getData(Clipboard.kTextPlain))?.text?.trim();
                          if (!mounted) return;
                          if (content == null ||
                              !content.startsWith('-----BEGIN ') ||
                              !content.contains('PRIVATE KEY-----')) {
                            setState(() => error = '剪贴板中没有完整的私钥');
                            return;
                          }
                          setState(() {
                            secret.text = '$content\n';
                            error = null;
                          });
                        },
                  icon: Icon(secret.text.isEmpty ? Icons.paste : Icons.check),
                  label: Text(secret.text.isEmpty ? '从剪贴板导入私钥' : '已导入私钥 · 重新导入'),
                )
              else
                TextField(
                  controller: secret,
                  enabled: !busy,
                  autocorrect: false,
                  enableSuggestions: false,
                  obscureText: true,
                  decoration: const InputDecoration(labelText: 'SSH 密码'),
                ),
              const SizedBox(height: 12),
              Text('为自动重连，SSH 凭据与后端令牌会保存在本机安全存储中。建议使用专用密钥。', style: TextStyle(color: context.palette.text2)),
            ] else ...[
              Card(
                child: Column(
                  children: [
                    ListTile(
                      leading: const Icon(Icons.dns_outlined),
                      title: Text(address.text),
                      subtitle: Text('Linux · $arch'),
                    ),
                    ListTile(
                      leading: const Icon(Icons.layers_outlined),
                      title: const Text('Docker 与 Compose'),
                      subtitle: Text(docker == 'install' ? '需要安装' : '已就绪'),
                    ),
                    ListTile(
                      leading: const Icon(Icons.settings_outlined),
                      title: const Text('CoderFleet'),
                      subtitle: Text(version == '-' ? '将安装 $appVersion' : '已安装 $version'),
                    ),
                  ],
                ),
              ),
              if (version != '-')
                CheckboxListTile(
                  value: reinstall,
                  onChanged: busy ? null : (v) => setState(() => reinstall = v!),
                  title: Text('重新安装 $appVersion 并重启服务'),
                ),
              if (docker == 'install')
                Text(
                  '将通过 apt 安装 Docker、Compose 和 curl，启动 Docker 并授权当前用户管理它。该权限可控制整台服务器。',
                  style: TextStyle(color: context.palette.amber),
                ),
              const SizedBox(height: 12),
              const Text('后端通过 SSH 隧道访问。新工作区将初始化在服务器上，连接后可下载开发镜像。'),
            ],
            const SizedBox(height: 20),
            if (error != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: Text(error!, style: TextStyle(color: context.palette.red)),
              ),
            if (busy) ...[
              const LinearProgressIndicator(),
              const SizedBox(height: 12),
              Text(status!),
              const Text('离开会断开 SSH，返回时请重新检查部署状态。'),
            ] else ...[
              FilledButton(
                onPressed: checked ? deploy : check,
                child: Text(
                  !checked
                      ? '检查连接'
                      : docker == 'install'
                      ? '同意安装并部署'
                      : version != '-' && !reinstall
                      ? '连接工作区'
                      : '部署 CoderFleet',
                ),
              ),
              if (checked)
                TextButton(
                  onPressed: () {
                    connection?.close();
                    setState(() {
                      verified = null;
                      error = null;
                      reinstall = false;
                    });
                  },
                  child: const Text('修改连接或重新检查'),
                ),
            ],
          ],
            ),
          ),
        ),
      ),
    );
  }
}
