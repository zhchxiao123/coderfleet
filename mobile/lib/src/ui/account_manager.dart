part of 'workbench.dart';

extension _Accounts on _WorkbenchState {
  List<Widget> accountList() {
    final p = context.palette;
    bool loginHint(Json a) =>
        a['auth'] != 'env' &&
        windows(a).isEmpty &&
        const {'no_credentials', 'unauthorized'}.contains(asMap(a['usage'])['error']);
    final shown = accounts.where((a) => filter != 2 || !available(a)).toList();
    if (filter == 1) {
      num order(Json a) => !available(a)
          ? 102
          : highestUsage(a) < 0
          ? 101
          : highestUsage(a);
      shown.sort((a, b) => order(a).compareTo(order(b)));
    }
    return [
      filters(['全部 ${accounts.length}', '剩余额度', '异常 ${accounts.where((a) => !available(a)).length}']),
      const SizedBox(height: 12),
      if (shown.isEmpty) Center(child: Text(accounts.isEmpty ? '点右上角的 + 添加第一个账号。' : '没有异常账号')),
      for (final a in shown)
        group([
          ListTile(
            onTap: () => accountDetails(a),
            leading: const CircleAvatar(child: Icon(Icons.person_outline)),
            title: Text(a['name'], style: const TextStyle(fontWeight: FontWeight.bold)),
            subtitle: Text(
              "${a['typeLabel']} · ${a['proxy'] == 'off' ? '直连' : '经 relay'} · ${a['auth'] == 'env' ? '环境变量' : '登录账号'}\n${a['projects'].isEmpty ? '没有项目' : a['projects'].join('、')}",
            ),
            trailing: Icon(Icons.chevron_right, color: p.text3),
          ),
          if (!available(a))
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 12, 8),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      a['auth'] == 'env'
                          ? '未配置环境变量'
                          : loginHint(a)
                          ? usageLabel(a)
                          : '需要登录',
                      style: TextStyle(color: p.amber),
                    ),
                  ),
                  FilledButton(onPressed: () => login(a), child: Text(a['auth'] == 'env' ? '配置' : '登录')),
                ],
              ),
            ),
          for (final window in windows(a)) _meter(window),
          if (!loginHint(a) && usageLabel(a).isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              child: Row(
                children: [
                  Expanded(
                    child: Text(
                      usageLabel(a),
                      style: TextStyle(color: asMap(a['usage'])['error'] != null ? p.amber : p.text3, fontSize: 12),
                    ),
                  ),
                  if (canRetryUsage(asMap(a['usage'])['error']))
                    TextButton(onPressed: busy ? null : () => usage(a), child: const Text('重试')),
                ],
              ),
            ),
        ]),
    ];
  }

  Widget _meter(Json window) {
    final p = context.palette;
    final num used = window['used'];
    final reset = resetLabel(window['resetsAt']);
    final time = reset.isEmpty ? '' : ' · $reset';
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
      child: Column(
        children: [
          Row(
            children: [
              Expanded(
                child: Text("${window['label']} 已用$time", style: TextStyle(fontSize: 12, color: p.text2)),
              ),
              Text('${used.round()}%'),
            ],
          ),
          const SizedBox(height: 6),
          LinearProgressIndicator(
            value: (used / 100).clamp(0, 1),
            borderRadius: BorderRadius.circular(8),
            minHeight: 6,
            color: used >= 90
                ? p.red
                : used >= 75
                ? p.amber
                : p.accent,
          ),
        ],
      ),
    );
  }

  void usage(Json a) => mutate("accounts/${a['name']}/usage", message: '已刷新额度');
  Future<void> login(Json a) async {
    if (a['auth'] == 'env') {
      await credentials(a);
      return;
    }
    await terminal("accounts/${a['name']}/login", "${a['name']} · 登录");
  }

  void accountDetails(Json a) {
    menu(
      a['name'],
      (close) => [
        ListTile(title: Text(a['typeLabel']), subtitle: Text("网络出口 · ${a['proxy'] == 'off' ? '直连' : '代理中继'}")),
        if (a['auth'] != 'env')
          row(Icons.login, '登录或重新授权', () {
            close();
            login(a);
          }, note: '长按选中链接，点复制可在浏览器打开'),
        if (a['usage'] != null)
          row(Icons.refresh, '刷新额度', () {
            close();
            usage(a);
          }),
        if (a['auth'] == 'env')
          row(Icons.key, a['apiKeyEnv'] == null ? '环境变量' : '更新 API Key', () {
            close();
            credentials(a);
          }, note: (a['envKeys'] as List).join(' · ')),
        for (final v in projects.where((p) => a['projects'].contains(p['name'])))
          row(Icons.folder_outlined, v['name'], () {
            close();
            details(v);
          }),
        row(Icons.delete_outline, '删除账号', () {
          close();
          if (a['projects'].isNotEmpty) {
            showMessage(context, '先解除项目绑定：${a['projects'].join('、')}');
            return;
          }
          mutate("accounts/${a['name']}", method: 'DELETE', confirm: "删除账号 ${a['name']}？服务器上的登录文件会保留。", message: '账号已删除');
        }, danger: true),
      ],
    );
  }

  Future<void> credentials(Json a) async {
    final key = a['apiKeyEnv'] as String?;
    if (key != null) {
      final result = await edit(
        context,
        '更新 API Key',
        {'apiKey': 'API Key', 'action': '操作'},
        hidden: {'apiKey'},
        choices: {
          'action': {'set': '设置密钥', 'clear': '清除密钥'},
        },
        note: '已有密钥不会显示，修改后下一轮对话生效。',
        validate: (data) => data['action'] == 'set' && data['apiKey'].trim().isEmpty ? '请填写 API Key' : '',
        submit: (data) async {
          await api.manage(
            'PUT',
            "accounts/${a['name']}/env",
            body: {
              'values': {key: data['action'] == 'clear' ? '' : data['apiKey'].trim()},
            },
          );
        },
      );
      if (result != null && mounted) await refresh();
      return;
    }
    final vars = VariableRows(keys: List<String>.from(a['envKeys']));
    final result = await edit(
      context,
      '账号环境变量',
      {},
      note: '已有的值不会显示，留空保持不变。保存后重启项目生效。',
      extra: (_) => vars.editor(),
      submit: (data) async {
        await api.manage('PUT', "accounts/${a['name']}/env", body: {'values': vars.values()});
      },
    );
    if (result != null && mounted) await refresh();
  }

  Future<void> addAccount() async {
    final types = records(overview['accountTypes']);
    if (types.isEmpty) return;
    final type = await showModalBottomSheet<Json>(
      context: context,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            for (final type in types)
              ListTile(
                title: Text(type['label']),
                subtitle: Text(type['chat'] == true ? '可在 App 里对话' : '可用终端'),
                onTap: () => Navigator.pop(ctx, type),
              ),
          ],
        ),
      ),
    );
    if (!mounted || type == null) return;
    final key = type['apiKeyEnv'] as String?;
    final variables = VariableRows();
    final v = await edit(
      context,
      '添加 ${type['label']}',
      {'name': '账号名称', if (key == null) 'auth': '认证方式' else 'apiKey': 'API Key', 'proxy': '网络出口'},
      hidden: {'apiKey'},
      note: key == null ? null : type['envHint'],
      validate: (data) => key != null && data['apiKey'].trim().isEmpty ? '请填写 API Key' : '',
      initial: {'name': suggestAccount(type['id'], accounts)},
      choices: {
        if (key == null) 'auth': {'login': '在终端登录', if (type['envAuth'] == true) 'env': '环境变量 / API Key'},
        'proxy': {'relay': '代理中继（需配置代理）', 'off': '直连（服务器直接出网）'},
      },
      extra: (picked) => picked['auth'] == 'env'
          ? Column(children: [Text(type['envHint'] ?? ''), variables.editor()])
          : const SizedBox.shrink(),
      save: '添加并配置',
      submit: (data) async {
        await api.manage(
          'POST',
          'accounts',
          body: {
            'name': data['name'].trim(),
            'type': type['id'],
            'proxy': data['proxy'],
            'auth': key == null ? data['auth'] : 'env',
            if (key != null)
              'env': {key: data['apiKey'].trim()}
            else if (data['auth'] == 'env')
              'env': variables.values(),
          },
        );
      },
    );
    if (!mounted) return;
    await load();
    if (!mounted || v == null) return;
    change(() => filter = 0);
    final a = accounts.where((a) => a['name'] == v['name'].trim()).firstOrNull;
    if (a != null && a['auth'] == 'login') await login(a);
  }
}
