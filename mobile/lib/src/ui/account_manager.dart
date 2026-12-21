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
      if (shown.isEmpty)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 28),
          child: Center(child: Text(accounts.isEmpty ? '点右上角的 + 添加第一个账号。' : '没有异常账号', style: TextStyle(color: p.text3))),
        ),
      for (final a in shown)
        group([
          ListTile(
            onTap: a['availability'] == 'offline' ? null : () => accountDetails(a),
            leading: const CircleAvatar(child: Icon(Icons.person_outline)),
            title: Text("${a['name']}${siteLabel(a)}", style: const TextStyle(fontWeight: FontWeight.bold)),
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
                      style: TextStyle(color: (asMap(a['usage'])['error'] as String? ?? '').isNotEmpty ? p.amber : p.text3, fontSize: 12),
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
      if (a['providers'] != null) {
        _providers(a);
        return;
      }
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
        if (a['providers'] != null)
          row(Icons.hub_outlined, '模型提供商', () {
            close();
            _providers(a);
          }, note: records(a['providers']).map((p) => p['name']).join(' · '))
        else if (a['auth'] == 'env')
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

  static const _apis = {
    'openai-completions': 'OpenAI Chat Completions',
    'openai-responses': 'OpenAI Responses',
    'anthropic-messages': 'Anthropic Messages',
    'google-generative-ai': 'Gemini API',
  };
  static const _providerFields = {
    'providerName': '提供商名称',
    'api': 'API 协议',
    'baseURL': 'Base URL',
    'providerKey': '提供商 API Key',
    'models': '模型 ID（换行或逗号分隔）',
    'defaultModel': '默认模型 ID（留空用第一个）',
  };

  Future<Json> _providerInput(Json data, [Json? existing]) async {
    final String url = existing?['baseURL'] ?? data['baseURL'].trim();
    final http = Uri.tryParse(url)?.scheme == 'http';
    if (existing == null && http && !await confirmAction(context, '使用 HTTP？', '密钥和对话内容将明文传输。只在可信网络中使用。')) {
      throw BackendError('请改用 HTTPS 或确认使用 HTTP');
    }
    return {
      'name': data['providerName'].trim(),
      'api': existing?['api'] ?? data['api'],
      'baseURL': url,
      'allowHttp': http,
      'apiKey': data['providerKey'].trim(),
      'models': (data['models'] as String)
          .split(RegExp(r'[,，\n]'))
          .map((m) => m.trim())
          .where((m) => m.isNotEmpty)
          .toList(),
      'defaultModel': data['defaultModel'].trim(),
    };
  }

  Future<void> _editProvider(Json a, [Json? provider]) async {
    final path = "accounts/${a['name']}/providers";
    final result = await edit(
      context,
      provider == null ? '添加提供商' : '编辑提供商',
      {
        for (final field in _providerFields.entries)
          if (provider == null || !{'api', 'baseURL'}.contains(field.key)) field.key: field.value,
      },
      note: provider == null
          ? 'OpenAI 通常以 /v1 结尾。Messages 不含 /v1/messages。Gemini 需包含版本路径。'
          : "${_apis[provider['api']]} · ${provider['baseURL']}\n密钥留空保持不变。更换地址或协议请新建提供商。",
      initial: provider == null
          ? {}
          : {
              'providerName': provider['name'],
              'models': (provider['models'] as List).join('\n'),
              'defaultModel': provider['defaultModel'],
            },
      choices: {if (provider == null) 'api': _apis},
      hidden: {'providerKey'},
      multiple: {'models'},
      submit: (data) async {
        final input = await _providerInput(data, provider);
        await api.manage(
          provider == null ? 'POST' : 'PUT',
          provider == null ? path : "$path/${provider['id']}",
          body: input,
        );
      },
    );
    if (result != null && mounted) await refresh();
  }

  void _providers(Json a) {
    final path = "accounts/${a['name']}/providers";
    menu(
      '模型提供商',
      (close) => [
        row(Icons.add, '添加提供商', () {
          close();
          _editProvider(a);
        }, note: '新对话可选提供商，续聊沿用原提供商。'),
        for (final p in <Json>[
          {'id': 'official', 'name': 'DeepSeek 官方'},
          ...records(a['providers']),
        ])
          row(
            Icons.hub_outlined,
            p['name'],
            () {
              close();
              final official = p['id'] == 'official';
              menu(
                p['name'],
                (back) => [
                  row(Icons.edit_outlined, official ? '更新 API Key' : '编辑提供商', () {
                    back();
                    if (official) {
                      credentials(a);
                    } else {
                      _editProvider(a, p);
                    }
                  }, note: p['baseURL']),
                  if (a['defaultProvider'] != p['id'] && (!official || a['envKeys'].isNotEmpty))
                    row(Icons.check, '设为新对话默认提供商', () {
                      back();
                      mutate('$path/default', method: 'PUT', body: {'id': p['id']});
                    }),
                  if (!official)
                    row(Icons.delete_outline, '删除提供商', () {
                      back();
                      mutate("$path/${p['id']}", method: 'DELETE', confirm: '将删除密钥。使用该提供商的旧对话将无法续聊。');
                    }, danger: true),
                ],
              );
            },
            note: [
              if (a['defaultProvider'] == p['id']) '默认',
              if (p['defaultModel'] != null) p['defaultModel'],
              if (p['id'] == 'official' && a['envKeys'].isEmpty) '未配置',
            ].join(' · '),
          ),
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
    final host = await chooseSite();
    if (!mounted || host == null) return;
    final types = records(overview['accountTypes']);
    if (types.isEmpty) return;
    final type = await showAdaptiveSheet<Json>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.only(bottom: 12),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 8),
              child: Text('选择账号类型', style: Theme.of(ctx).textTheme.titleMedium),
            ),
            for (final type in types)
              ListTile(
                title: Text(type['label']),
                subtitle: Text(
                  type['chat'] == true
                      ? (type['apiKeyEnv'] != null ? '支持对话 · 仅 API Key' : type['envAuth'] == true ? '支持对话 · 可用 API Key 或登录' : '支持对话 · 终端登录')
                      : '终端使用',
                ),
                onTap: () => Navigator.pop(ctx, type),
              ),
          ],
        ),
      ),
    );
    if (!mounted || type == null) return;
    final key = type['apiKeyEnv'] as String?;
    final providers = type['id'] == 'dsh' && key != null;
    final variables = VariableRows();
    final v = await edit(
      context,
      '添加 ${type['label']}',
      {
        'name': '账号名称',
        if (key == null) 'auth': '认证方式'
        else if (!providers) 'apiKey': key
        else ...{'source': '模型提供商', 'apiKey': 'DeepSeek API Key', ..._providerFields},
        'proxy': '网络出口',
      },
      visible: (field, picked) {
        if (_providerFields.containsKey(field)) return picked['source'] == 'custom';
        return !providers || field != 'apiKey' || picked['source'] == 'official';
      },
      hidden: {'apiKey', 'providerKey'},
      multiple: {'models'},
      validate: (data) => key != null && (!providers || data['source'] == 'official') && data['apiKey'].trim().isEmpty ? '请填写 API Key' : '',
      initial: {'name': suggestAccount(type['id'], accounts)},
      choices: {
        if (providers) ...{
          'source': {'official': 'DeepSeek 官方', 'custom': '自定义提供商'},
          'api': _apis,
        },
        if (key == null) 'auth': {'login': '在终端登录', if (type['envAuth'] == true) 'env': '环境变量 / API Key'},
        'proxy': {'relay': '代理中继（需配置代理）', 'off': '直连（服务器直接出网）'},
      },
      extra: (picked) => key != null
          ? Text(!providers || picked['source'] == 'official' ? type['envHint'] ?? '' : '填写接口基础地址，不含具体请求路径。Gemini 需带版本号。')
          : picked['auth'] == 'env'
          ? Column(children: [Text(type['envHint'] ?? ''), variables.editor()])
          : const SizedBox.shrink(),
      save: '添加并配置',
      submit: (data) async {
        await api.manage(
          'POST',
          'accounts',
          body: {
            if (host['id'] != 'local') 'hostId': host['id'],
            'name': data['name'].trim(),
            'type': type['id'],
            'proxy': data['proxy'],
            'auth': key == null ? data['auth'] : 'env',
            if (data['source'] == 'custom')
              'provider': await _providerInput(data)
            else if (key != null)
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
