part of 'workbench.dart';

extension _Settings on _WorkbenchState {
  List<Widget> settings() {
    final image = asMap(overview['image']);
    final operations = records(overview['operations']);
    final ready = overview['initialized'] == true;
    return [
      if (!ready)
        group([
          row(
            Icons.create_new_folder_outlined,
            '初始化工作区',
            () => mutate('workspace/init', message: '工作区已初始化'),
            note: overview['workspace'],
          ),
        ])
      else if (!dockerReady(overview['docker']))
        group([row(Icons.error_outline, 'Docker 不可用', widget.servers, note: '请检查 Docker 服务与当前用户权限')])
      else if (image['exists'] != true)
        group([row(Icons.download, '下载开发镜像', () => imageAction('pull'), note: '首次登录账号和启动项目需要镜像')])
      else if (accounts.isEmpty)
        group([row(Icons.person_add, '添加第一个账号', addAccount)])
      else if (projects.isEmpty)
        group([row(Icons.create_new_folder, '创建第一个项目', newProject)]),
      group([
        row(Icons.dns_outlined, '服务器与连接', widget.servers, note: api.profile.destination),
        if (api.owner) row(Icons.devices, '设备与配对', devices),
        row(Icons.layers_outlined, '开发镜像', images, note: image['name']),
        row(Icons.view_in_ar, '全部容器', containers, note: '${projects.where(running).length} 个运行中'),
        row(
          Icons.history,
          '操作记录',
          history,
          note: operations.isEmpty ? '暂无操作' : '${operationLabel(operations.first)} · ${operationStatus(operations.first)}',
        ),
      ]),
      label('自动化'),
      group([
        row(Icons.alarm, '定时任务', widget.schedules),
        row(Icons.explore_outlined, '领航开关', lead),
        row(Icons.notifications_outlined, '领航通知', notifications, note: ApplePush.supported && !api.owner ? '本机推送 · ntfy' : '锁屏提醒 · ntfy'),
        row(Icons.alt_route, '调度规则', dispatch),
        row(Icons.computer, '机器助手', helper),
      ]),
      label('设置'),
      group([
        row(Icons.auto_awesome_outlined, '模型与用途', models),
        row(Icons.tune, '网络、时区与工作区', preferences, note: overview['workspace']),
        row(Icons.system_update, '检查更新', checkUpdates, note: '后端 ${asMap(overview['backend'])['build'] ?? ''}'),
      ]),
    ];
  }

  Future<void> notifications() => run(() async {
    final client = api;
    final current = asMap(await client.manage('GET', 'lead-notifications'));
    if (!mounted || api != client) return;
    await showAdaptiveSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => LeadNotificationSettings(client: client, current: current),
    );
  });

  Future<void> checkUpdates() => run(() async {
    final updates = Updates.fromJson(asMap(await api.manage('POST', 'updates/check')));
    if (!mounted) return;
    widget.feed.updates = updates;
    showMessage(
      context,
      !updates.enabled
          ? '已关闭更新检查'
          : updates.available
          ? '有新版本 ${updates.latest}'
          : updates.latest.isEmpty
          ? '无法获取最新版本'
          : '已经是最新版本',
    );
  });
  Future<void> relay() => run(() async {
    final data = asMap(await api.manage('GET', 'relay/image'));
    if (!mounted) return;
    final op = asMap(data['operation']);
    menu(
      '代理中继镜像',
      (close) => [
        ListTile(
          title: Text(data['image']),
          subtitle: Text(
            [
              data['host'],
              data['digest'],
              !dockerReady(data['docker'])
                  ? '连不上 Docker'
                  : data['exists'] == true
                  ? '已下载'
                  : '未下载',
            ].whereType<String>().join(' · '),
          ),
        ),
        if (op.isNotEmpty)
          row(Icons.history, '日志', () {
            close();
            trackOperation(context, api, op, history: true);
          }, note: operationStatus(op)),
        if (dockerReady(data['docker']) && op['status'] != 'running')
          row(Icons.download, data['exists'] == true ? '重新下载' : '下载', () {
            close();
            mutate('relay/image/pull', operation: true, message: '已下载');
          }),
      ],
    );
  });
  Future<void> imageAction(String action) => mutate(
    'image/$action',
    operation: true,
    message: '镜像已就绪',
    confirm: action == 'build' ? '使用服务器上的 Dockerfile 构建镜像？' : '下载开发镜像到 ${api.profile.name}？已有容器需重启后才会使用新镜像。',
  );
  void images() => menu(
    '开发镜像',
    (close) => [
      row(Icons.download, '下载镜像', () {
        close();
        imageAction('pull');
      }),
      row(Icons.build_outlined, '自行构建', () {
        close();
        imageAction('build');
      }),
      row(Icons.hub_outlined, '代理中继镜像', () {
        close();
        relay();
      }),
      row(Icons.restart_alt, '重启代理中继', () {
        close();
        mutate('helper/restart-relay', operation: true, confirm: '重启会暂时中断代理连接，继续吗？');
      }),
    ],
  );
  void containers() => menu(
    '容器管理',
    (close) => [
      if (containersBusy) const ListTile(title: Text('容器操作正在进行，请在操作记录查看进度')),
      if (!containersBusy)
        for (final action in {
          'start': '全部启动',
          'restart': '全部重启',
          'stop': '全部停止',
        }.entries.where((e) => containerActions(projects).contains(e.key)))
          row(Icons.view_in_ar, action.value, () {
            close();
            mutate(
              'containers/${action.key}',
              operation: true,
              message: '操作已完成',
              confirm:
                  '${action.value}？${action.key == 'start' ? '只启动已启用的项目和 relay，运行中的不受影响。' : '这会中断当前任务。进行中的对话有 ${conversations.where((c) => ['starting', 'running'].contains(c['status'])).length} 个。'}',
            );
          }),
      for (final p in projects)
        row(Icons.folder, p['name'], () {
          close();
          details(p);
        }, note: containerState(p['state'])),
    ],
  );

  Future<void> history() => run(() async {
    final list = records(await api.manage('GET', 'operations'));
    if (!mounted) return;
    menu(
      '操作记录',
      (close) => [
        if (list.isEmpty) const ListTile(title: Text('暂无操作')),
        for (final op in list)
          row(Icons.history, operationLabel(op), () async {
            close();
            await trackOperation(context, api, op, history: true);
            if (mounted) await load();
          }, note: "${operationStatus(op)} · ${elapsedLabel(op['startedAt'])} · ${op['error'] ?? op['lastLine'] ?? ''}"),
      ],
    );
  });

  Future<void> devices() => run(() async {
    final data = asMap(await api.manage('GET', 'mobile'));
    if (!mounted) return;
    menu(
      '设备与配对',
      (close) => [
        if (records(data['devices']).isEmpty) const ListTile(title: Text('还没有配对设备')),
        for (final entry in records(data['failures']).where((f) => f['count'] >= 3))
          ListTile(leading: const Icon(Icons.warning_amber), title: Text("${entry['address']} 连续认证失败 ${entry['count']} 次")),
        for (final device in records(data['devices']))
          row(
            Icons.devices,
            device['name'],
            () {
              close();
              revoke(device);
            },
            note:
                "${device['access'] == 'full' ? '完整管理' : '仅对话'} · ${device['lastUsedAt'] == null ? '还没用过' : '最近使用 ${elapsedLabel(device['lastUsedAt'])}'} · 点按吊销",
          ),
        row(Icons.link, '邀请设备', () {
          close();
          invite(data);
        }, note: '授权管理需提供可访问的 HTTPS 入口'),
        for (final a in records(data['addresses']))
          ListTile(
            title: SelectableText(a['url']),
            subtitle: Text(a['label'] ?? ''),
            trailing: records(data['extra']).any((e) => e['url'] == a['url'])
                ? IconButton(
                    icon: const Icon(Icons.link_off),
                    tooltip: '移除地址',
                    onPressed: () {
                      close();
                      mutate(
                        'mobile',
                        method: 'PUT',
                        confirm: "移除地址 ${a['url']}？",
                        body: {'addresses': records(data['extra']).where((e) => e['url'] != a['url']).toList()},
                      );
                    },
                  )
                : null,
          ),
        row(Icons.add_link, '添加已有 HTTPS 入口', () {
          close();
          addUrl(data);
        }, note: '需要服务器已配置 HTTPS 转发'),
      ],
    );
  });
  Future<void> revoke(Json d) async {
    if (!await confirmAction(context, '吊销设备', '吊销 ${d['name']} 的访问权限？', action: '吊销', danger: true) || !mounted) return;
    await mutate("devices/${d['id']}", method: 'DELETE', message: '已吊销');
  }

  Future<void> addUrl(Json data) async {
    final value = await edit(
      context,
      '已有服务地址',
      {'urlText': 'HTTPS 地址', 'label': '名称'},
      validate: (v) => !v['urlText'].toString().trim().startsWith('https://') ? '请填写以 https:// 开头的地址' : '',
    );
    if (!mounted || value == null) return;
    await mutate(
      'mobile',
      method: 'PUT',
      body: {
        'addresses': [
          ...records(data['extra']),
          {'url': value['urlText'].toString().trim(), 'label': value['label']},
        ],
      },
    );
  }

  Future<void> invite(Json data) async {
    final value = await edit(
      context,
      '邀请你的设备',
      {'name': '设备名称', 'access': '权限'},
      choices: {
        'access': {'chat': '仅对话', 'full': '完整管理（可使用终端）'},
      },
      save: '生成邀请',
    );
    if (value == null || !mounted) return;
    await run(() async {
      if (value['access'] == 'full' && !records(data['addresses']).any((e) => e['url'].startsWith('https://'))) {
        throw BackendError('请先配置可访问的 HTTPS 入口');
      }
      final result = asMap(await api.manage('POST', 'devices', body: {...value, 'backendName': api.profile.name}));
      if (!mounted) return;
      menu(
        '仅在受信任设备上粘贴',
        (close) => [
          row(Icons.copy, '复制配对链接', () async {
            await Clipboard.setData(ClipboardData(text: result['link']));
            if (mounted) showMessage(context, '已复制配对链接');
            close();
          }, note: value['access'] == 'full' ? '一次有效，10 分钟后过期。' : '含长期对话令牌，可在设备列表中吊销。'),
        ],
      );
    });
  }

  Future<void> lead() => run(() async {
    final enabled = asMap(await api.manage('GET', 'lead'))['enabled'] == true;
    if (!mounted || !await confirmAction(context, '领航', enabled ? '暂停领航自动跟进？' : '开启领航，按已有授权自动跟进对话？')) return;
    await api.manage('PUT', 'lead/settings', body: {'enabled': !enabled});
    if (mounted) showMessage(context, enabled ? '已停用领航' : '已启用领航');
  });

  Future<void> preferences() => run(() async {
    final current = asMap(await api.manage('GET', 'settings'));
    if (!mounted) return;
    const labels = {
      'PROXY_HOST': '代理地址',
      'PROXY_HTTP_PORT': '代理端口',
      'CONTAINER_TIMEZONE': '工作区时区，留空跟随服务器',
      'CONTAINER_LOCALE': '容器语言，重启容器后生效',
      'PROJECTS_ROOT': '服务器默认项目目录',
      'IMAGE_SOURCE': '镜像源',
      'BUILD_PLATFORM': '构建平台',
      'IMAGE_NAME': '镜像名称',
      'IMAGE_TAG': '镜像标签',
      'UPDATE_CHECK': '检查更新',
    };
    const onOff = {'on': '开启', 'off': '关闭'};
    final values = await edit(
      context,
      '工作区设置',
      {
        for (final e in labels.entries)
          if (current.containsKey(e.key)) e.key: e.value,
      },
      initial: current,
      choices: {
        if (current.containsKey('CONTAINER_LOCALE'))
          'CONTAINER_LOCALE': {
            '': '镜像默认',
            for (final entry in asMap(overview['containerLocales']).entries) entry.key: entry.value.toString(),
          },
        for (final key in ['UPDATE_CHECK'])
          if (current.containsKey(key)) key: onOff,
      },
      submit: (data) async {
        data.removeWhere((k, v) => v == current[k]);
        if (data.isNotEmpty) await api.manage('PUT', 'settings', body: data);
      },
    );
    if (values == null || values.isEmpty || !mounted) return;
    await refresh();
    if (mounted) showMessage(context, '已保存，容器配置重启后生效');
  });
  Future<void> helper() => run(() async {
    final info = asMap(await api.manage('GET', 'helper'));
    if (!mounted) return;
    menu(
      '机器助手',
      (close) => [
        ListTile(
          title: Text(
            info['running'] == true
                ? info['compatible'] == false
                      ? '在运行，但版本太旧'
                      : '运行中'
                : info['installed'] == true
                ? '已停止'
                : '未安装',
          ),
          subtitle: Text(info['version'] ?? ''),
        ),
        for (final e in {
          if (info['installed'] != true)
            'install': '安装并启动'
          else ...{
            if (info['running'] == true) 'stop': '停止' else 'start': '启动',
            if (info['upgrade'] == true) 'upgrade': '升级到 ${info['bundled']}',
          },
        }.entries)
          row(Icons.computer, e.value, () {
            close();
            helperAction(e.key, e.value);
          }),
        if ((info['policyError'] ?? '') != '') ListTile(title: Text("规则文件有错，所有命令都会被拒绝：${info['policyError']}")),
        if (info['running'] == true && info['relay'] == 'missing')
          row(Icons.restart_alt, '重启代理中继', () {
            close();
            mutate('helper/restart-relay', operation: true, confirm: '重启会暂时中断代理连接，继续吗？');
          }, note: '容器连不上机器助手'),
        if (info['running'] == true && info['relay'] == 'stopped')
          const ListTile(title: Text('代理中继未运行，启动一个走 relay 的项目即可连接')),
        if (info['running'] == true)
          row(Icons.rule, '规则', () {
            close();
            policy();
          }),
        if (info['running'] == true)
          row(Icons.history, '操作审计', () {
            close();
            audit();
          }),
      ],
    );
  });
  Future<void> helperAction(String key, String text) async {
    if (await confirmAction(context, '机器助手', '$text机器助手？此操作会修改服务器上的助手服务。') && mounted) {
      await mutate('helper/$key', message: '已$text');
    }
  }

  Future<void> audit() => run(() async {
    final result = asMap(await api.manage('GET', 'helper/audit?n=50'));
    final entries = records(result['records']).reversed;
    if (!mounted) return;
    menu(
      '最近 50 条操作',
      (_) => [
        if (entries.isEmpty) const ListTile(title: Text('还没有操作。')),
        for (final item in entries)
          ListTile(
            title: SelectableText((asMap(item['args'])['argv'] as List?)?.join(' ') ?? item['tool'] ?? '', style: mono),
            subtitle: Text.rich(TextSpan(children: [
              TextSpan(text: "${elapsedLabel(item['time'])} · ${item['label'] ?? item['task'] ?? ''} · "),
              TextSpan(
                text: item['verdict'] == 'deny'
                    ? '已拒绝'
                    : item['exit_code'] == null
                    ? '已放行'
                    : '退出码 ${item['exit_code']}',
                style: TextStyle(
                  fontWeight: FontWeight.w600,
                  color: item['verdict'] == 'deny'
                      ? context.palette.red
                      : item['exit_code'] != null && item['exit_code'] != 0
                      ? context.palette.amber
                      : context.palette.green,
                ),
              ),
            ])),
          ),
      ],
    );
  });

  Future<void> policy() => run(() async {
    final result = asMap(await api.manage('GET', 'helper/policy'));
    if (!mounted) return;
    if (result['error'] != null && result['error'] != '') throw BackendError("规则文件有错，所有命令都会被拒绝：${result['error']}");
    final policy = asMap(result['policy']);
    const actions = {'allow': '直接运行', 'confirm': '先问我', 'deny': '不允许'};
    Future<void> changeRule([Json? rule]) async {
      final v = await edit(
        context,
        rule == null ? '添加规则' : '修改规则',
        {
          if (rule == null) ...{'program': '程序名', 'args': '参数条件，空格分隔（可选）'},
          'action': '操作',
        },
        initial: {'action': rule?['action'] ?? 'confirm'},
        note: rule == null ? null : "${rule['program']} ${(rule['args_any'] as List?)?.join(' ') ?? ''}",
        choices: {
          'action': {...actions, if (rule != null) 'remove': '移除规则'},
        },
      );
      if (v == null || !mounted) return;
      final args =
          rule?['args_any'] ??
          (v['args'] as String? ?? '').trim().split(RegExp(r'\s+')).where((a) => a.isNotEmpty).toList();
      final key = {'program': rule?['program'] ?? v['program'].trim(), if (args.isNotEmpty) 'args_any': args};
      final remove = v['action'] == 'remove';
      await mutate(
        'helper/policy',
        body: remove
            ? {'remove': key}
            : {
                'set': {...key, 'action': v['action']},
              },
        confirm: "确认将 ${key['program']} 的规则改为「${actions[v['action']] ?? '移除'}」？",
      );
    }

    menu(
      '机器助手 · 规则',
      (close) => [
        row(Icons.tune, '没有单独设置的命令', () async {
          close();
          final v = await edit(context, '默认规则', {'unlisted': '操作'}, initial: policy, choices: {'unlisted': actions});
          if (v != null && mounted) await mutate('helper/policy', body: v, confirm: '修改所有未单独设置的命令的默认规则？');
        }, note: actions[policy['unlisted']]),
        for (final rule in records(policy['rules']))
          row(
            Icons.terminal,
            rule['program'],
            () {
              close();
              changeRule(rule);
            },
            note: [if (rule['args_any'] != null) '带 ${rule['args_any'].join('、')} 时', actions[rule['action']]].join(' · '),
          ),
        row(Icons.add, '添加规则', () {
          close();
          changeRule();
        }),
        row(Icons.folder, '去哪些目录找程序', () async {
          close();
          final v = await edit(
            context,
            '查找目录',
            {'path': '每行一个绝对路径'},
            initial: {'path': policy['path'].join('\n')},
            multiple: {'path'},
          );
          if (v != null && mounted) {
            await mutate(
              'helper/policy',
              body: {'path': (v['path'] as String).split('\n').map((e) => e.trim()).where((e) => e.isNotEmpty).toList()},
              confirm: '修改查找程序的目录和顺序？',
            );
          }
        }),
      ],
    );
  });

  Future<void> dispatch() => run(() async {
    final result = await Future.wait([api.manage('GET', 'dispatch-rules'), api.manage('GET', 'dispatch-rules/choices')]);
    if (!mounted) return;
    final data = asMap(result.first), types = records(result.last);
    if (types.isEmpty) {
      showMessage(context, '还没有能对话的账号。');
      return;
    }
    var order = List<String>.from(data['order']);
    var sorted = pinnedFirst(types, order, (e) => e['id']);
    var models = Map<String, dynamic>.from(asMap(data['models']));
    const levels = ['简单', '一般', '难'];
    Future<void> save(List<String> next, Json entries) async {
      await mutate('dispatch-rules', method: 'PUT', body: {'order': next, 'models': entries});
      order = List<String>.from(next);
      sorted = pinnedFirst(types, order, (e) => e['id']);
      models = Map<String, dynamic>.from(entries);
    }

    Future<void> setModels(Json type) async {
      final id = type['id'], options = records(type['models']);
      final existing = List<String>.from(models[id] ?? []);
      final initial = {for (final (i, level) in levels.indexed) level: i < existing.length ? existing[i] : ''};
      final choices = <String, String>{'': '默认', for (final o in options) o['id']: o['label']};
      final values = await edit(
        context,
        type['label'],
        {for (final level in levels) level: level},
        note: type['problem'] ?? '留空使用默认模型',
        initial: initial,
        choices: {
          if (type['models'] != null)
            for (final level in levels)
              level: {...choices, if (!choices.containsKey(initial[level])) initial[level]!: '${initial[level]}（列表里没有了）'},
        },
      );
      if (values != null && mounted) {
        await save(order, {
          ...models,
          id: [for (final level in levels) values[level].trim()],
        });
      }
    }

    await showAdaptiveSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheet) => StatefulBuilder(
        builder: (sheet, update) => SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.only(bottom: 12),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(20, 4, 20, 10),
                  child: Text('派活选模型', style: Theme.of(sheet).textTheme.titleMedium),
                ),
                ListTile(title: Text(order.isEmpty ? '新活先用项目常用的账号' : '优先使用排在前面的类型，额度用到 90% 时换下一个')),
                for (final (i, type) in sorted.indexed)
                  ListTile(
                    title: Text(type['label']),
                    subtitle: Text(
                      type['takes'] != true
                          ? '不能指定模型，总用自己的默认'
                          : [for (final (j, level) in levels.indexed) "$level · ${modelLabel(type, models, j)}"].join('\n'),
                    ),
                    onTap: type['takes'] != true
                        ? null
                        : () {
                            Navigator.pop(sheet);
                            setModels(type);
                          },
                    trailing: Row(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        IconButton(
                          tooltip: '上移',
                          onPressed: i == 0 || busy
                              ? null
                              : () async {
                                  final next = sorted.map((t) => t['id'] as String).toList();
                                  next.insert(i - 1, next.removeAt(i));
                                  await save(next, models);
                                  if (sheet.mounted) update(() {});
                                },
                          icon: const Icon(Icons.arrow_upward),
                        ),
                        IconButton(
                          tooltip: '下移',
                          onPressed: i == sorted.length - 1 || busy
                              ? null
                              : () async {
                                  final next = sorted.map((t) => t['id'] as String).toList();
                                  next.insert(i + 1, next.removeAt(i));
                                  await save(next, models);
                                  if (sheet.mounted) update(() {});
                                },
                          icon: const Icon(Icons.arrow_downward),
                        ),
                      ],
                    ),
                  ),
                if (order.isNotEmpty)
                  row(Icons.restore, '不按顺序，用项目常用的账号', () async {
                    await save([], models);
                    if (sheet.mounted) update(() {});
                  }),
              ],
            ),
          ),
        ),
      ),
    );
  });

  String modelLabel(Json type, Json models, int index) {
    final ids = List<String>.from(models[type['id']] ?? []);
    if (index >= ids.length || ids[index].isEmpty) return '默认模型';
    final id = ids[index];
    if (type['models'] == null) return id;
    return records(type['models']).where((o) => o['id'] == id).firstOrNull?['label'] ?? '$id（列表里没有了）';
  }

  Future<void> models() => run(() async {
    final data = asMap(await api.manage('GET', 'models'));
    final list = records(data['models']);
    if (!mounted) return;
    menu(
      '模型与用途',
      (close) => [
        row(Icons.add, '添加模型', () {
          close();
          modelForm();
        }),
        for (final m in list)
          row(Icons.auto_awesome, m['name'], () {
            close();
            modelForm(m);
          }, note: m['model']),
        for (final e in {'lead': '领航', 'translate': '翻译', 'titles': '对话标题'}.entries)
          row(
            Icons.tune,
            e.value,
            () {
              close();
              chooseModel(e.key, e.value, list);
            },
            note: asMap(data['uses'][e.key])['missing'] == true
                ? "${data['uses'][e.key]['chosen']}（已删除，请重新选择）"
                : asMap(data['uses'][e.key])['chosen'] == ''
                ? '默认模型'
                : data['uses'][e.key]['chosen'],
          ),
      ],
    );
  });
  Future<void> modelForm([Json? current]) async {
    final path = current == null ? 'models' : "models/${current['name']}";
    final result = await edit(
      context,
      current == null ? '添加模型' : '编辑模型',
      {
        'name': '名称',
        'provider': '接口类型',
        'model': '模型 ID',
        'apiKey': 'API Key',
        'baseUrl': '服务地址',
        'proxy': '出站代理',
        if (current != null) 'action': '操作',
      },
      initial: current ?? {},
      hidden: {'apiKey'},
      choices: {
        'provider': {'anthropic': 'Anthropic', 'openai': 'OpenAI'},
        if (current != null) 'action': {'save': '保存', 'remove': '删除模型'},
      },
      submit: (data) async {
        if (data['action'] == 'remove') return;
        data.remove('action');
        await api.manage(current == null ? 'POST' : 'PUT', path, body: data);
      },
    );
    if (!mounted || result == null) return;
    if (result['action'] == 'remove') {
      await mutate(path, method: 'DELETE', confirm: '删除该模型及其 API Key？', message: '已删除');
    } else {
      showMessage(context, '已保存');
      await refresh();
    }
  }

  void chooseModel(String use, String label, List<Json> models) {
    menu(
      label,
      (close) => [
        for (final name in ['', ...models.map((m) => m['name'] as String)])
          row(Icons.auto_awesome, name.isEmpty ? '默认模型' : name, () {
            close();
            mutate('model-uses', method: 'PUT', body: {use: name});
          }),
      ],
    );
  }
}

class LeadNotificationSettings extends StatefulWidget {
  const LeadNotificationSettings({super.key, required this.client, required this.current});
  final BackendClient client;
  final Json current;

  @override
  State<LeadNotificationSettings> createState() => _LeadNotificationSettingsState();
}

class _LeadNotificationSettingsState extends State<LeadNotificationSettings> {
  bool get native => ApplePush.supported && !widget.client.owner;
  Map<String, dynamic>? apple;
  String appleError = '';
  bool registering = false;

  @override
  void initState() {
    super.initState();
    if (native) unawaited(updateApple());
  }

  Future<void> updateApple([bool? value]) async {
    setState(() { registering = true; appleError = ''; });
    try {
      final result = value == null ? await ApplePush.status(widget.client) : await ApplePush.setEnabled(widget.client, value);
      if (mounted) setState(() => apple = result);
    } on BackendError catch (e) {
      if (mounted) setState(() => appleError = e.status == 404 ? '请更新电脑端以支持原生推送' : e.message);
    } finally {
      if (mounted) setState(() => registering = false);
    }
  }

  late bool enabled = widget.current['enabled'] == true;
  final url = TextEditingController();
  final token = TextEditingController();
  bool saving = false;
  String error = '';

  @override
  void dispose() {
    url.dispose();
    token.dispose();
    super.dispose();
  }

  Future<void> save() async {
    setState(() => saving = true);
    try {
      await widget.client.manage('PUT', 'lead-notifications', body: {
        'enabled': enabled,
        if (url.text.trim().isNotEmpty) 'url': url.text.trim(),
        if (token.text.trim().isNotEmpty) 'token': token.text.trim(),
      });
      if (mounted) Navigator.pop(context);
    } on BackendError catch (e) {
      if (mounted) setState(() => error = e.message);
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final current = widget.current;
    final configured = current['configured'] == true;
    final hasToken = current['hasToken'] == true;
    final status = [
      configured ? '地址已保存' : '尚未配置',
      if (configured) hasToken ? '已设令牌' : '未设令牌',
      if (current['last'] != '') current['last'],
    ].join(' · ');
    return SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(20, 8, 20, 16 + MediaQuery.viewInsetsOf(context).bottom),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('领航通知', style: Theme.of(context).textTheme.titleLarge),
            if (native) ...[
              SwitchListTile.adaptive(
                contentPadding: EdgeInsets.zero,
                title: const Text('本机原生推送'),
                subtitle: Text(registering ? '正在连接…' : appleError.isNotEmpty ? appleError :
                  apple?['available'] != true ? '请先在电脑端配置 Apple 推送密钥' :
                  apple?['last']?.toString().isNotEmpty == true ? apple!['last'].toString() : '由 CoderFleet 接收，切换后立即生效'),
                value: apple?['enabled'] == true,
                onChanged: registering || (apple?['available'] != true && apple?['enabled'] != true) ? null : updateApple,
              ),
              if (enabled && apple?['enabled'] == true) const Text('ntfy 也已开启，两款应用可能各提醒一次。'),
              const Divider(),
            ],
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('通过 ntfy 接收锁屏提醒'),
              subtitle: Text(status),
              value: enabled,
              onChanged: saving ? null : (value) => setState(() => enabled = value),
            ),
            const Text('在手机的 ntfy 应用订阅同一主题。待审批、验收、任务卡住或失败时发送简短提醒，审批仍在 CoderFleet 里处理。'),
            const SizedBox(height: 18),
            TextField(
              controller: url,
              enabled: !saving,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              decoration: InputDecoration(labelText: '主题地址', hintText: configured ? '留空保留原地址' : 'HTTPS 地址，含主题名', border: const OutlineInputBorder()),
            ),
            const SizedBox(height: 16),
            TextField(
              controller: token,
              enabled: !saving,
              obscureText: true,
              autocorrect: false,
              enableSuggestions: false,
              decoration: InputDecoration(labelText: '访问令牌（可选）', hintText: hasToken ? '留空保留原令牌' : '只填令牌本身', border: const OutlineInputBorder()),
            ),
            const SizedBox(height: 10),
            Text('请使用私有或随机主题。地址和令牌只保存在后端，更换地址时需重填令牌。', style: TextStyle(color: context.palette.text2, fontSize: 13)),
            if (error.isNotEmpty) Text(error, style: TextStyle(color: context.palette.red)),
            const SizedBox(height: 16),
            FilledButton(onPressed: saving ? null : save, child: Text(saving ? '保存中…' : '保存')),
          ],
        ),
      ),
    );
  }
}
