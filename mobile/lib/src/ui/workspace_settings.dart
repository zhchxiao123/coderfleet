part of 'workbench.dart';

extension _Settings on _WorkbenchState {
  List<Widget> settings() {
    final ios = iosGlass(context);
    final p = context.palette;
    final image = asMap(overview['image']);
    final operations = records(overview['operations']);
    final ready = overview['initialized'] == true;
    final runningCount = projects.where(running).length;
    final backendBuild = asMap(overview['backend'])['build']?.toString() ?? '';

    Widget? setupAlert;
    if (!ready) {
      setupAlert = SettingsGroup(
        children: [
          SettingsRow(
            icon: ios ? CupertinoIcons.folder_badge_plus : Icons.create_new_folder_outlined,
            title: '初始化工作区',
            subtitle: overview['workspace']?.toString(),
            warning: true,
            onTap: () => mutate('workspace/init', message: '工作区已初始化'),
          ),
        ],
      );
    } else if (!dockerReady(overview['docker'])) {
      setupAlert = SettingsGroup(
        children: [
          SettingsRow(
            icon: ios ? CupertinoIcons.exclamationmark_triangle : Icons.error_outline,
            title: 'Docker 不可用',
            subtitle: '请检查 Docker 服务与当前用户权限',
            danger: true,
            onTap: widget.servers,
          ),
        ],
      );
    } else if (image['exists'] != true) {
      setupAlert = SettingsGroup(
        children: [
          SettingsRow(
            icon: ios ? CupertinoIcons.cloud_download : Icons.download_outlined,
            title: '下载开发镜像',
            subtitle: '首次登录账号和启动项目需要镜像',
            warning: true,
            onTap: () => imageAction('pull'),
          ),
        ],
      );
    } else if (accounts.isEmpty) {
      setupAlert = SettingsGroup(
        children: [
          SettingsRow(
            icon: ios ? CupertinoIcons.person_badge_plus : Icons.person_add_outlined,
            title: '添加第一个账号',
            onTap: addAccount,
          ),
        ],
      );
    } else if (projects.isEmpty) {
      setupAlert = SettingsGroup(
        children: [
          SettingsRow(
            icon: ios ? CupertinoIcons.folder_badge_plus : Icons.create_new_folder_outlined,
            title: '创建第一个项目',
            onTap: newProject,
          ),
        ],
      );
    }

    return [
      ?setupAlert,
      SettingsGroup(
        dividerIndent: 64,
        children: [
          SettingsRow(
            leading: SettingsAvatarBadge(
              name: api.profile.name,
              online: error == null,
            ),
            title: api.profile.name,
            titleWeight: FontWeight.w500,
            subtitle: api.profile.destination,
            value: api.owner ? 'SSH · 完整管理' : '完整管理',
            onTap: widget.servers,
          ),
          if (api.owner)
            SettingsRow(
              icon: ios ? CupertinoIcons.device_phone_portrait : Icons.devices_outlined,
              title: '设备与配对',
              onTap: devices,
            ),
        ],
      ),
      SettingsGroup(
        children: [
          SettingsRow(
            icon: ios ? CupertinoIcons.square_stack_3d_up : Icons.layers_outlined,
            title: '开发镜像',
            value: image['name']?.toString(),
            onTap: images,
          ),
          SettingsRow(
            icon: ios ? CupertinoIcons.cube : Icons.view_in_ar_outlined,
            title: '全部容器',
            value: projects.isEmpty ? '暂无项目' : '$runningCount/${projects.length} 运行中',
            valueColor: runningCount > 0 ? p.green : null,
            onTap: containers,
          ),
          SettingsRow(
            icon: ios ? CupertinoIcons.clock : Icons.history_rounded,
            title: '操作记录',
            value: operations.isEmpty ? '暂无操作' : operationStatus(operations.first),
            onTap: history,
          ),
        ],
      ),
      const SettingsSectionHeader('自动化'),
      SettingsGroup(
        children: [
          SettingsRow(
            icon: ios ? CupertinoIcons.alarm : Icons.alarm_outlined,
            title: '定时任务',
            onTap: widget.schedules,
          ),
          if (leadEnabled != null)
            SettingsSwitchRow(
              icon: ios ? CupertinoIcons.compass : Icons.explore_outlined,
              title: '领航开关',
              subtitle: leadEnabled! ? '已开启 · 自动跟进已委托任务' : '已暂停',
              value: leadEnabled!,
              onChanged: leadBusy ? null : setLeadEnabled,
            )
          else
            SettingsRow(
              icon: ios ? CupertinoIcons.compass : Icons.explore_outlined,
              title: '领航开关',
              onTap: lead,
            ),
          SettingsRow(
            icon: ios ? CupertinoIcons.bell : Icons.notifications_outlined,
            title: '领航通知',
            value: ApplePush.supported && !api.owner ? '本机推送 · ntfy' : '锁屏提醒 · ntfy',
            onTap: notifications,
          ),
          SettingsRow(
            icon: ios ? CupertinoIcons.arrow_branch : Icons.alt_route_rounded,
            title: '调度规则',
            onTap: dispatch,
          ),
          SettingsRow(
            icon: ios ? CupertinoIcons.desktopcomputer : Icons.computer_outlined,
            title: '机器助手',
            onTap: helper,
          ),
        ],
      ),
      const SettingsSectionHeader('通用'),
      SettingsGroup(
        children: [
          ValueListenableBuilder<ThemeMode>(
            valueListenable: appThemeMode,
            builder: (context, mode, _) => SettingsPickerRow<ThemeMode>(
              icon: ios ? CupertinoIcons.circle_lefthalf_fill : Icons.contrast_outlined,
              title: '外观',
              value: mode,
              options: const {
                ThemeMode.system: '跟随系统',
                ThemeMode.light: '浅色',
                ThemeMode.dark: '深色',
              },
              onChanged: (next) => unawaited(setAppThemeMode(next)),
            ),
          ),
          SettingsRow(
            icon: ios ? CupertinoIcons.sparkles : Icons.auto_awesome_outlined,
            title: '模型与用途',
            onTap: models,
          ),
          SettingsRow(
            icon: ios ? CupertinoIcons.slider_horizontal_3 : Icons.tune_rounded,
            title: '网络、时区与工作区',
            value: overview['workspace']?.toString(),
            onTap: preferences,
          ),
          SettingsRow(
            icon: ios ? CupertinoIcons.arrow_down_circle : Icons.system_update_outlined,
            title: '检查更新',
            value: backendBuild.isEmpty ? null : '后端 $backendBuild',
            onTap: checkUpdates,
          ),
        ],
      ),
      SettingsSectionFooter(
        'CoderFleet v$appVersion${backendBuild.isEmpty ? '' : ' · 后端 $backendBuild'}',
      ),
    ];
  }

  Future<void> notifications() => run(() async {
    final client = api;
    final current = asMap(await client.manage('GET', 'lead-notifications'));
    if (!mounted || api != client) return;
    await pushSettingsPage<void>(
      context,
      (_) => LeadNotificationSettings(client: client, current: current),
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
    await pushSettingsPage<void>(
      context,
      (_) => _RelayImagePage(
        api: api,
        initial: data,
        onPull: () => mutate('relay/image/pull', operation: true, message: '已下载'),
      ),
    );
  });

  Future<void> imageAction(String action) => mutate(
    'image/$action',
    operation: true,
    message: '镜像已就绪',
    confirmTitle: action == 'build' ? '构建开发镜像' : '下载开发镜像',
    confirmActionLabel: action == 'build' ? '构建' : '下载',
    confirm: action == 'build'
        ? '使用服务器上的 Dockerfile 构建镜像？'
        : '下载开发镜像到 ${api.profile.name}？已有容器需重启后才会使用新镜像。',
  );

  void images() {
    final ios = iosGlass(context);
    final image = asMap(overview['image']);
    final exists = image['exists'] == true;
    pushSettingsPage<void>(
      context,
      (page) => SettingsSubpageScaffold(
        title: '开发镜像',
        children: [
          SettingsGroup(
            dividerIndent: 16,
            children: [
              SettingsRow(
                title: '当前镜像',
                value: image['name']?.toString() ?? '未配置',
                accessory: SettingsAccessory.none,
              ),
              SettingsRow(
                title: '状态',
                value: exists ? '已就绪' : '未下载',
                valueColor: exists ? page.palette.green : page.palette.amber,
                accessory: SettingsAccessory.none,
              ),
            ],
          ),
          const SettingsSectionHeader('镜像操作'),
          SettingsGroup(
            children: [
              SettingsRow(
                icon: ios ? CupertinoIcons.cloud_download : Icons.download_outlined,
                title: '下载镜像',
                onTap: () {
                  Navigator.pop(page);
                  imageAction('pull');
                },
              ),
              SettingsRow(
                icon: ios ? CupertinoIcons.hammer : Icons.build_outlined,
                title: '自行构建',
                onTap: () {
                  Navigator.pop(page);
                  imageAction('build');
                },
              ),
            ],
          ),
          const SettingsSectionHeader('代理中继'),
          SettingsGroup(
            children: [
              SettingsRow(
                icon: ios ? CupertinoIcons.arrow_2_circlepath : Icons.hub_outlined,
                title: '代理中继镜像',
                onTap: () => relay(),
              ),
              SettingsRow(
                icon: ios ? CupertinoIcons.refresh : Icons.restart_alt_rounded,
                title: '重启代理中继',
                onTap: () {
                  Navigator.pop(page);
                  mutate(
                    'helper/restart-relay',
                    operation: true,
                    confirmTitle: '重启代理中继',
                    confirmActionLabel: '重启',
                    danger: true,
                    confirm: '重启会暂时中断代理连接，继续吗？',
                  );
                },
              ),
            ],
          ),
          const SettingsSectionFooter('已有容器需重启后才会切换到新版本镜像。'),
        ],
      ),
    );
  }

  void containers() {
    final ios = iosGlass(context);
    final actions = {
      'start': ('全部启动', ios ? CupertinoIcons.play_fill : Icons.play_arrow_rounded),
      'restart': ('全部重启', ios ? CupertinoIcons.refresh : Icons.restart_alt_rounded),
      'stop': ('全部停止', ios ? CupertinoIcons.stop_fill : Icons.stop_rounded),
    }.entries.where((e) => containerActions(projects).contains(e.key)).toList();

    pushSettingsPage<void>(
      context,
      (page) => SettingsSubpageScaffold(
        title: '全部容器',
        children: [
          if (containersBusy)
            const SettingsGroup(
              dividerIndent: 16,
              children: [
                SettingsRow(
                  title: '容器操作正在进行',
                  subtitle: '请在操作记录中查看实时进度',
                  accessory: SettingsAccessory.none,
                ),
              ],
            )
          else if (actions.isNotEmpty)
            SettingsGroup(
              children: [
                for (final entry in actions)
                  SettingsRow(
                    icon: entry.value.$2,
                    title: entry.value.$1,
                    danger: entry.key == 'stop',
                    onTap: () {
                      Navigator.pop(page);
                      mutate(
                        'containers/${entry.key}',
                        operation: true,
                        message: '操作已完成',
                        confirmTitle: entry.value.$1,
                        confirmActionLabel: entry.value.$1,
                        danger: entry.key != 'start',
                        confirm:
                            '${entry.value.$1}？${entry.key == 'start' ? '只启动已启用的项目和 relay，运行中的不受影响。' : '这会中断当前任务。进行中的对话有 ${conversations.where((c) => ['starting', 'running'].contains(c['status'])).length} 个。'}',
                      );
                    },
                  ),
              ],
            ),
          const SettingsSectionHeader('项目容器'),
          if (projects.isEmpty)
            const SettingsGroup(
              dividerIndent: 16,
              children: [
                SettingsRow(title: '暂无项目容器', accessory: SettingsAccessory.none),
              ],
            )
          else
            SettingsGroup(
              children: [
                for (final p in projects)
                  SettingsRow(
                    icon: ios ? CupertinoIcons.folder : Icons.folder_outlined,
                    title: p['name']?.toString() ?? '',
                    value: containerState(p['state']),
                    valueColor: running(p) ? page.palette.green : null,
                    onTap: () {
                      Navigator.pop(page);
                      details(p);
                    },
                  ),
              ],
            ),
        ],
      ),
    );
  }

  Future<void> history() => run(() async {
    final list = records(await api.manage('GET', 'operations'));
    if (!mounted) return;
    await pushSettingsPage<void>(
      context,
      (_) => _OperationsHistoryPage(
        api: api,
        initial: list,
        onChanged: () async {
          if (mounted) await load();
        },
      ),
    );
  });

  Future<void> devices() => run(() async {
    final data = asMap(await api.manage('GET', 'mobile'));
    if (!mounted) return;
    await pushSettingsPage<void>(
      context,
      (_) => _DevicesPage(
        api: api,
        initial: data,
        onRevoke: revoke,
        onInvite: invite,
        onAddUrl: addUrl,
        onRemoveAddress: (url, remaining) => mutate(
          'mobile',
          method: 'PUT',
          confirmTitle: '移除地址',
          confirmActionLabel: '移除',
          danger: true,
          confirm: '移除地址 $url？',
          body: {'addresses': remaining},
        ),
      ),
    );
  });

  Future<void> revoke(Json d) async {
    if (!await confirmAction(context, '吊销设备', '吊销 ${d['name']} 的访问权限？', action: '吊销', danger: true) ||
        !mounted) {
      return;
    }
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

  Future<void> setLeadEnabled(bool next) async {
    if (leadBusy) return;
    change(() => leadBusy = true);
    try {
      await api.manage('PUT', 'lead/settings', body: {'enabled': next});
      if (!mounted) return;
      change(() => leadEnabled = next);
      showMessage(context, next ? '已启用领航' : '已停用领航');
    } catch (e) {
      if (mounted) showMessage(context, e.toString());
    } finally {
      if (mounted) change(() => leadBusy = false);
    }
  }

  Future<void> lead() => run(() async {
    final enabled = asMap(await api.manage('GET', 'lead'))['enabled'] == true;
    await api.manage('PUT', 'lead/settings', body: {'enabled': !enabled});
    if (!mounted) return;
    change(() => leadEnabled = !enabled);
    showMessage(context, enabled ? '已停用领航' : '已启用领航');
  });

  Future<void> preferences() => run(() async {
    final current = asMap(await api.manage('GET', 'settings'));
    if (!mounted) return;
    final saved = await pushSettingsPage<bool>(
      context,
      (_) => _WorkspacePreferencesPage(
        api: api,
        current: current,
        containerLocales: asMap(overview['containerLocales']),
      ),
    );
    if (saved != true || !mounted) return;
    await refresh();
    if (mounted) showMessage(context, '已保存，容器配置重启后生效');
  });

  Future<void> helper() => run(() async {
    final info = asMap(await api.manage('GET', 'helper'));
    if (!mounted) return;
    await pushSettingsPage<void>(
      context,
      (_) => _HelperPage(
        api: api,
        initial: info,
        onAction: helperAction,
        onRestartRelay: () => mutate(
          'helper/restart-relay',
          operation: true,
          confirmTitle: '重启代理中继',
          confirmActionLabel: '重启',
          danger: true,
          confirm: '重启会暂时中断代理连接，继续吗？',
        ),
        onPolicy: policy,
        onAudit: audit,
      ),
    );
  });

  Future<void> helperAction(String key, String text) async {
    if (await confirmAction(
          context,
          '$text机器助手',
          '$text机器助手？此操作会修改服务器上的助手服务。',
          action: text,
          danger: key == 'stop',
        ) &&
        mounted) {
      await mutate('helper/$key', message: '已$text');
    }
  }

  Future<void> audit() => run(() async {
    final result = asMap(await api.manage('GET', 'helper/audit?n=50'));
    final entries = records(result['records']).reversed.toList();
    if (!mounted) return;
    await pushSettingsPage<void>(
      context,
      (_) => _HelperAuditPage(api: api, initial: entries),
    );
  });

  Future<void> policy() => run(() async {
    final result = asMap(await api.manage('GET', 'helper/policy'));
    if (!mounted) return;
    if (result['error'] != null && result['error'] != '') {
      throw BackendError("规则文件有错，所有命令都会被拒绝：${result['error']}");
    }
    await pushSettingsPage<void>(
      context,
      (_) => _HelperPolicyPage(
        api: api,
        initial: asMap(result['policy']),
        onMutate: (body, confirm) => mutate('helper/policy', body: body, confirm: confirm),
      ),
    );
  });

  Future<void> dispatch() => run(() async {
    final result = await Future.wait([
      api.manage('GET', 'dispatch-rules'),
      api.manage('GET', 'dispatch-rules/choices'),
    ]);
    if (!mounted) return;
    final data = asMap(result.first), types = records(result.last);
    if (types.isEmpty) {
      showMessage(context, '还没有能对话的账号。');
      return;
    }
    await pushSettingsPage<void>(
      context,
      (_) => _DispatchRulesPage(
        initialData: data,
        types: types,
        onSave: (order, models) => mutate('dispatch-rules', method: 'PUT', body: {'order': order, 'models': models}),
        modelLabel: modelLabel,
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
    if (!mounted) return;
    await pushSettingsPage<void>(
      context,
      (_) => _ModelsPage(
        api: api,
        initial: data,
        onEditModel: modelForm,
        onChooseUse: (use, name) => mutate('model-uses', method: 'PUT', body: {use: name}),
      ),
    );
  });

  Future<bool> modelForm([Json? current]) async {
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
    if (!mounted || result == null) return false;
    if (result['action'] == 'remove') {
      await mutate(
        path,
        method: 'DELETE',
        confirmTitle: '删除模型',
        confirmActionLabel: '删除',
        danger: true,
        confirm: '删除该模型及其 API Key？',
        message: '已删除',
      );
    } else {
      showMessage(context, '已保存');
      await refresh();
    }
    return true;
  }
}

class _WorkspacePreferencesPage extends StatefulWidget {
  const _WorkspacePreferencesPage({
    required this.api,
    required this.current,
    required this.containerLocales,
  });

  final BackendClient api;
  final Json current;
  final Json containerLocales;

  @override
  State<_WorkspacePreferencesPage> createState() => _WorkspacePreferencesPageState();
}

class _WorkspacePreferencesPageState extends State<_WorkspacePreferencesPage> {
  static const _textFields = [
    'PROJECTS_ROOT',
    'CONTAINER_TIMEZONE',
    'PROXY_HOST',
    'PROXY_HTTP_PORT',
    'IMAGE_SOURCE',
    'BUILD_PLATFORM',
    'IMAGE_NAME',
    'IMAGE_TAG',
  ];

  late final Map<String, TextEditingController> _controllers = {
    for (final key in _textFields)
      if (widget.current.containsKey(key))
        key: TextEditingController(text: widget.current[key]?.toString() ?? ''),
  };
  late String _locale = widget.current['CONTAINER_LOCALE']?.toString() ?? '';
  late bool _updateCheck = widget.current['UPDATE_CHECK']?.toString() != 'off';
  bool _saving = false;
  String _error = '';

  @override
  void dispose() {
    for (final c in _controllers.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final changes = <String, dynamic>{};
    for (final entry in _controllers.entries) {
      if (entry.value.text != (widget.current[entry.key]?.toString() ?? '')) {
        changes[entry.key] = entry.value.text;
      }
    }
    if (widget.current.containsKey('CONTAINER_LOCALE') &&
        _locale != (widget.current['CONTAINER_LOCALE']?.toString() ?? '')) {
      changes['CONTAINER_LOCALE'] = _locale;
    }
    if (widget.current.containsKey('UPDATE_CHECK')) {
      final next = _updateCheck ? 'on' : 'off';
      if (next != (widget.current['UPDATE_CHECK']?.toString() ?? '')) {
        changes['UPDATE_CHECK'] = next;
      }
    }
    if (changes.isEmpty) {
      Navigator.pop(context, false);
      return;
    }
    setState(() {
      _saving = true;
      _error = '';
    });
    try {
      await widget.api.manage('PUT', 'settings', body: changes);
      if (mounted) Navigator.pop(context, true);
    } on BackendError catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final current = widget.current;
    final hasWorkspaceGroup =
        current.containsKey('PROJECTS_ROOT') ||
        current.containsKey('CONTAINER_TIMEZONE') ||
        current.containsKey('CONTAINER_LOCALE');
    final hasProxyGroup = current.containsKey('PROXY_HOST') || current.containsKey('PROXY_HTTP_PORT');
    final hasImageGroup =
        current.containsKey('IMAGE_SOURCE') ||
        current.containsKey('BUILD_PLATFORM') ||
        current.containsKey('IMAGE_NAME') ||
        current.containsKey('IMAGE_TAG');

    final localeChoices = <String, String>{
      '': '镜像默认',
      for (final entry in widget.containerLocales.entries) entry.key: entry.value.toString(),
      if (_locale.isNotEmpty && !widget.containerLocales.containsKey(_locale)) _locale: _locale,
    };

    return PopScope(
      canPop: !_saving,
      child: SettingsSubpageScaffold(
        title: '网络、时区与工作区',
        busy: _saving,
        children: [
          if (hasWorkspaceGroup) ...[
            const SettingsSectionHeader('工作区与容器', top: 4),
            SettingsGroup(
              dividerIndent: 16,
              children: [
                if (_controllers.containsKey('PROJECTS_ROOT'))
                  SettingsTextFieldRow(
                    label: '服务器默认项目目录',
                    controller: _controllers['PROJECTS_ROOT']!,
                    enabled: !_saving,
                  ),
                if (_controllers.containsKey('CONTAINER_TIMEZONE'))
                  SettingsTextFieldRow(
                    label: '工作区时区',
                    hintText: '留空跟随服务器',
                    controller: _controllers['CONTAINER_TIMEZONE']!,
                    enabled: !_saving,
                  ),
                if (current.containsKey('CONTAINER_LOCALE'))
                  SettingsPickerRow<String>(
                    title: '容器语言',
                    subtitle: '重启容器后生效',
                    value: _locale,
                    options: localeChoices,
                    enabled: !_saving,
                    onChanged: (value) => setState(() => _locale = value),
                  ),
              ],
            ),
          ],
          if (hasProxyGroup) ...[
            const SettingsSectionHeader('网络代理'),
            SettingsGroup(
              dividerIndent: 16,
              children: [
                if (_controllers.containsKey('PROXY_HOST'))
                  SettingsTextFieldRow(
                    label: '代理地址',
                    controller: _controllers['PROXY_HOST']!,
                    enabled: !_saving,
                  ),
                if (_controllers.containsKey('PROXY_HTTP_PORT'))
                  SettingsTextFieldRow(
                    label: '代理端口',
                    controller: _controllers['PROXY_HTTP_PORT']!,
                    keyboardType: TextInputType.number,
                    enabled: !_saving,
                  ),
              ],
            ),
          ],
          if (hasImageGroup) ...[
            const SettingsSectionHeader('镜像配置'),
            SettingsGroup(
              dividerIndent: 16,
              children: [
                if (_controllers.containsKey('IMAGE_SOURCE'))
                  SettingsTextFieldRow(
                    label: '镜像源',
                    controller: _controllers['IMAGE_SOURCE']!,
                    enabled: !_saving,
                  ),
                if (_controllers.containsKey('BUILD_PLATFORM'))
                  SettingsTextFieldRow(
                    label: '构建平台',
                    controller: _controllers['BUILD_PLATFORM']!,
                    enabled: !_saving,
                  ),
                if (_controllers.containsKey('IMAGE_NAME'))
                  SettingsTextFieldRow(
                    label: '镜像名称',
                    controller: _controllers['IMAGE_NAME']!,
                    enabled: !_saving,
                  ),
                if (_controllers.containsKey('IMAGE_TAG'))
                  SettingsTextFieldRow(
                    label: '镜像标签',
                    controller: _controllers['IMAGE_TAG']!,
                    enabled: !_saving,
                  ),
              ],
            ),
          ],
          if (current.containsKey('UPDATE_CHECK')) ...[
            const SettingsSectionHeader('更新'),
            SettingsGroup(
              dividerIndent: 16,
              children: [
                SettingsSwitchRow(
                  title: '检查更新',
                  value: _updateCheck,
                  onChanged: _saving ? null : (v) => setState(() => _updateCheck = v),
                ),
              ],
            ),
          ],
          const SettingsSectionFooter('容器相关配置保存后需重启对应容器才会生效。'),
          if (_error.isNotEmpty)
            SettingsSectionFooter(_error, color: context.palette.red),
          SettingsPrimaryButton(
            label: _saving ? '保存中…' : '保存',
            onPressed: _saving ? null : _save,
          ),
        ],
      ),
    );
  }
}

class _RelayImagePage extends StatefulWidget {
  const _RelayImagePage({
    required this.api,
    required this.initial,
    required this.onPull,
  });

  final BackendClient api;
  final Json initial;
  final Future<void> Function() onPull;

  @override
  State<_RelayImagePage> createState() => _RelayImagePageState();
}

class _RelayImagePageState extends State<_RelayImagePage> {
  late Json _data = widget.initial;
  bool _loading = false;

  Future<void> _reload() async {
    setState(() => _loading = true);
    try {
      final next = asMap(await widget.api.manage('GET', 'relay/image'));
      if (mounted) setState(() => _data = next);
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final p = context.palette;
    final op = asMap(_data['operation']);
    final ready = dockerReady(_data['docker']);
    final exists = _data['exists'] == true;
    final statusText = !ready
        ? '连不上 Docker'
        : exists
        ? '已下载'
        : '未下载';
    return SettingsSubpageScaffold(
      title: '代理中继镜像',
      busy: _loading,
      onRefresh: _reload,
      children: [
        SettingsGroup(
          dividerIndent: 16,
          children: [
            SettingsRow(
              title: '镜像',
              value: _data['image']?.toString(),
              accessory: SettingsAccessory.none,
            ),
            if ((_data['host']?.toString() ?? '').isNotEmpty)
              SettingsRow(
                title: '宿主机',
                value: _data['host']?.toString(),
                accessory: SettingsAccessory.none,
              ),
            if ((_data['digest']?.toString() ?? '').isNotEmpty)
              SettingsRow(
                title: '摘要',
                value: _data['digest']?.toString(),
                accessory: SettingsAccessory.none,
              ),
            SettingsRow(
              title: '状态',
              value: statusText,
              valueColor: !ready
                  ? p.red
                  : exists
                  ? p.green
                  : p.amber,
              accessory: SettingsAccessory.none,
            ),
          ],
        ),
        if (op.isNotEmpty || (ready && op['status'] != 'running'))
          SettingsGroup(
            children: [
              if (op.isNotEmpty)
                SettingsRow(
                  icon: ios ? CupertinoIcons.clock : Icons.history_rounded,
                  title: '日志',
                  value: operationStatus(op),
                  onTap: () => trackOperation(context, widget.api, op, history: true),
                ),
              if (ready && op['status'] != 'running')
                SettingsRow(
                  icon: ios ? CupertinoIcons.cloud_download : Icons.download_outlined,
                  title: exists ? '重新下载' : '下载',
                  onTap: () async {
                    await widget.onPull();
                    if (mounted) await _reload();
                  },
                ),
            ],
          ),
      ],
    );
  }
}

class _OperationsHistoryPage extends StatefulWidget {
  const _OperationsHistoryPage({
    required this.api,
    required this.initial,
    required this.onChanged,
  });

  final BackendClient api;
  final List<Json> initial;
  final Future<void> Function() onChanged;

  @override
  State<_OperationsHistoryPage> createState() => _OperationsHistoryPageState();
}

class _OperationsHistoryPageState extends State<_OperationsHistoryPage> {
  late List<Json> _list = widget.initial;
  bool _loading = false;

  Future<void> _reload() async {
    setState(() => _loading = true);
    try {
      final next = records(await widget.api.manage('GET', 'operations'));
      if (mounted) setState(() => _list = next);
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final p = context.palette;
    return SettingsSubpageScaffold(
      title: '操作记录',
      busy: _loading,
      onRefresh: _reload,
      children: [
        if (_list.isEmpty)
          const SettingsGroup(
            dividerIndent: 16,
            children: [
              SettingsRow(title: '暂无操作', accessory: SettingsAccessory.none),
            ],
          )
        else
          SettingsGroup(
            children: [
              for (final op in _list)
                SettingsRow(
                  icon: ios ? CupertinoIcons.clock : Icons.history_rounded,
                  title: operationLabel(op),
                  subtitle: [
                    elapsedLabel(op['startedAt']),
                    if ((op['error'] ?? op['lastLine'] ?? '').toString().isNotEmpty)
                      '${op['error'] ?? op['lastLine']}',
                  ].where((s) => s.isNotEmpty).join(' · '),
                  value: operationStatus(op),
                  valueColor: op['status'] == 'failed'
                      ? p.red
                      : op['status'] == 'succeeded'
                      ? p.green
                      : p.amber,
                  onTap: () async {
                    await trackOperation(context, widget.api, op, history: true);
                    if (mounted) {
                      await _reload();
                      await widget.onChanged();
                    }
                  },
                ),
            ],
          ),
      ],
    );
  }
}

class _DevicesPage extends StatefulWidget {
  const _DevicesPage({
    required this.api,
    required this.initial,
    required this.onRevoke,
    required this.onInvite,
    required this.onAddUrl,
    required this.onRemoveAddress,
  });

  final BackendClient api;
  final Json initial;
  final Future<void> Function(Json device) onRevoke;
  final Future<void> Function(Json data) onInvite;
  final Future<void> Function(Json data) onAddUrl;
  final Future<void> Function(String url, List<Json> remaining) onRemoveAddress;

  @override
  State<_DevicesPage> createState() => _DevicesPageState();
}

class _DevicesPageState extends State<_DevicesPage> {
  late Json _data = widget.initial;
  bool _loading = false;

  Future<void> _reload() async {
    setState(() => _loading = true);
    try {
      final next = asMap(await widget.api.manage('GET', 'mobile'));
      if (mounted) setState(() => _data = next);
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final p = context.palette;
    final devices = records(_data['devices']);
    final failures = records(_data['failures']).where((f) => (f['count'] as num? ?? 0) >= 3).toList();
    final addresses = records(_data['addresses']);
    final extra = records(_data['extra']);

    return SettingsSubpageScaffold(
      title: '设备与配对',
      busy: _loading,
      onRefresh: _reload,
      children: [
        if (failures.isNotEmpty)
          SettingsGroup(
            children: [
              for (final entry in failures)
                SettingsRow(
                  icon: ios ? CupertinoIcons.exclamationmark_triangle : Icons.warning_amber_rounded,
                  title: "${entry['address']} 连续认证失败 ${entry['count']} 次",
                  warning: true,
                  accessory: SettingsAccessory.none,
                ),
            ],
          ),
        const SettingsSectionHeader('已配对设备', top: 4),
        SettingsGroup(
          children: [
            if (devices.isEmpty)
              const SettingsRow(title: '还没有配对设备', accessory: SettingsAccessory.none),
            for (final device in devices)
              SettingsRow(
                icon: ios ? CupertinoIcons.device_phone_portrait : Icons.devices_outlined,
                title: device['name']?.toString() ?? '',
                subtitle:
                    "${device['access'] == 'full' ? '完整管理' : '仅对话'} · ${device['lastUsedAt'] == null ? '还没用过' : '最近使用 ${elapsedLabel(device['lastUsedAt'])}'}",
                value: '吊销',
                valueColor: p.red,
                onTap: () async {
                  await widget.onRevoke(device);
                  if (mounted) await _reload();
                },
              ),
            SettingsRow(
              icon: ios ? CupertinoIcons.link : Icons.link_rounded,
              title: '邀请设备',
              subtitle: '授权管理需提供可访问的 HTTPS 入口',
              onTap: () async {
                await widget.onInvite(_data);
                if (mounted) await _reload();
              },
            ),
          ],
        ),
        const SettingsSectionHeader('服务地址'),
        SettingsGroup(
          dividerIndent: 16,
          children: [
            for (final a in addresses)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          SelectableText(
                            a['url']?.toString() ?? '',
                            style: TextStyle(fontSize: 15, color: p.text),
                          ),
                          if ((a['label']?.toString() ?? '').isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Text(
                              a['label'].toString(),
                              style: TextStyle(fontSize: 12.5, color: p.text3),
                            ),
                          ],
                        ],
                      ),
                    ),
                    if (extra.any((e) => e['url'] == a['url']))
                      IconButton(
                        icon: Icon(
                          ios ? CupertinoIcons.trash : Icons.link_off_rounded,
                          size: 19,
                          color: p.red,
                        ),
                        tooltip: '移除地址',
                        onPressed: () async {
                          final remaining = extra.where((e) => e['url'] != a['url']).toList();
                          await widget.onRemoveAddress(a['url'].toString(), remaining);
                          if (mounted) await _reload();
                        },
                      ),
                  ],
                ),
              ),
            SettingsRow(
              icon: ios ? CupertinoIcons.plus_circle : Icons.add_link_rounded,
              title: '添加已有 HTTPS 入口',
              subtitle: '需要服务器已配置 HTTPS 转发',
              onTap: () async {
                await widget.onAddUrl(_data);
                if (mounted) await _reload();
              },
            ),
          ],
        ),
      ],
    );
  }
}

class _HelperPage extends StatefulWidget {
  const _HelperPage({
    required this.api,
    required this.initial,
    required this.onAction,
    required this.onRestartRelay,
    required this.onPolicy,
    required this.onAudit,
  });

  final BackendClient api;
  final Json initial;
  final Future<void> Function(String key, String text) onAction;
  final Future<void> Function() onRestartRelay;
  final Future<void> Function() onPolicy;
  final Future<void> Function() onAudit;

  @override
  State<_HelperPage> createState() => _HelperPageState();
}

class _HelperPageState extends State<_HelperPage> {
  late Json _info = widget.initial;
  bool _loading = false;

  Future<void> _reload() async {
    setState(() => _loading = true);
    try {
      final next = asMap(await widget.api.manage('GET', 'helper'));
      if (mounted) setState(() => _info = next);
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final p = context.palette;
    final runningNow = _info['running'] == true;
    final rawInstalled = _info['installed'];
    final installed = rawInstalled == true || (rawInstalled is String && rawInstalled.isNotEmpty);
    final statusLabel = runningNow
        ? (_info['compatible'] == false ? '在运行，但版本太旧' : '运行中')
        : (installed ? '已停止' : '未安装');
    final actions = <String, String>{
      if (!installed)
        'install': '安装并启动'
      else ...{
        if (runningNow) 'stop': '停止' else 'start': '启动',
        if (_info['upgrade'] == true) 'upgrade': '升级到 ${_info['bundled']}',
      },
    };

    return SettingsSubpageScaffold(
      title: '机器助手',
      busy: _loading,
      onRefresh: _reload,
      children: [
        SettingsGroup(
          dividerIndent: 16,
          children: [
            SettingsRow(
              title: '运行状态',
              value: statusLabel,
              valueColor: runningNow
                  ? (_info['compatible'] == false ? p.amber : p.green)
                  : p.text3,
              accessory: SettingsAccessory.none,
            ),
            if ((_info['version']?.toString() ?? '').isNotEmpty)
              SettingsRow(
                title: '当前版本',
                value: _info['version']?.toString(),
                accessory: SettingsAccessory.none,
              ),
          ],
        ),
        if ((_info['policyError'] ?? '').toString().isNotEmpty)
          SettingsGroup(
            dividerIndent: 16,
            children: [
              SettingsRow(
                icon: ios ? CupertinoIcons.exclamationmark_triangle : Icons.error_outline,
                title: '规则文件有错',
                subtitle: "所有命令都会被拒绝：${_info['policyError']}",
                danger: true,
                accessory: SettingsAccessory.none,
              ),
            ],
          ),
        if (runningNow && _info['relay'] == 'missing')
          SettingsGroup(
            children: [
              SettingsRow(
                icon: ios ? CupertinoIcons.refresh : Icons.restart_alt_rounded,
                title: '重启代理中继',
                subtitle: '容器连不上机器助手',
                warning: true,
                onTap: () async {
                  await widget.onRestartRelay();
                  if (mounted) await _reload();
                },
              ),
            ],
          ),
        if (runningNow && _info['relay'] == 'stopped')
          const SettingsSectionFooter('代理中继未运行，启动一个走 relay 的项目即可连接。'),
        if (actions.isNotEmpty) ...[
          const SettingsSectionHeader('服务控制'),
          SettingsGroup(
            children: [
              for (final e in actions.entries)
                SettingsRow(
                  icon: switch (e.key) {
                    'stop' => ios ? CupertinoIcons.stop_circle : Icons.stop_circle_outlined,
                    'upgrade' => ios ? CupertinoIcons.arrow_up_circle : Icons.system_update_alt_rounded,
                    _ => ios ? CupertinoIcons.play_circle : Icons.play_circle_outline_rounded,
                  },
                  title: e.value,
                  danger: e.key == 'stop',
                  onTap: () async {
                    await widget.onAction(e.key, e.value);
                    if (mounted) await _reload();
                  },
                ),
            ],
          ),
        ],
        if (runningNow) ...[
          const SettingsSectionHeader('权限与审计'),
          SettingsGroup(
            children: [
              SettingsRow(
                icon: ios ? CupertinoIcons.shield : Icons.rule_rounded,
                title: '规则',
                onTap: widget.onPolicy,
              ),
              SettingsRow(
                icon: ios ? CupertinoIcons.doc_text_search : Icons.history_rounded,
                title: '操作审计',
                onTap: widget.onAudit,
              ),
            ],
          ),
        ],
      ],
    );
  }
}

class _HelperAuditPage extends StatefulWidget {
  const _HelperAuditPage({required this.api, required this.initial});
  final BackendClient api;
  final List<Json> initial;

  @override
  State<_HelperAuditPage> createState() => _HelperAuditPageState();
}

class _HelperAuditPageState extends State<_HelperAuditPage> {
  late List<Json> _entries = widget.initial;
  bool _loading = false;

  Future<void> _reload() async {
    setState(() => _loading = true);
    try {
      final result = asMap(await widget.api.manage('GET', 'helper/audit?n=50'));
      if (mounted) setState(() => _entries = records(result['records']).reversed.toList());
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    return SettingsSubpageScaffold(
      title: '最近 50 条操作',
      busy: _loading,
      onRefresh: _reload,
      children: [
        if (_entries.isEmpty)
          const SettingsGroup(
            dividerIndent: 16,
            children: [
              SettingsRow(title: '还没有操作。', accessory: SettingsAccessory.none),
            ],
          )
        else
          SettingsGroup(
            dividerIndent: 16,
            children: [
              for (final item in _entries)
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      SelectableText(
                        (asMap(item['args'])['argv'] as List?)?.join(' ') ?? item['tool']?.toString() ?? '',
                        style: mono.copyWith(color: p.text),
                      ),
                      const SizedBox(height: 5),
                      Text.rich(
                        TextSpan(
                          style: TextStyle(fontSize: 12.5, color: p.text3),
                          children: [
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
                                    ? p.red
                                    : item['exit_code'] != null && item['exit_code'] != 0
                                    ? p.amber
                                    : p.green,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
            ],
          ),
      ],
    );
  }
}

class _HelperPolicyPage extends StatefulWidget {
  const _HelperPolicyPage({
    required this.api,
    required this.initial,
    required this.onMutate,
  });

  final BackendClient api;
  final Json initial;
  final Future<void> Function(Json body, String confirm) onMutate;

  @override
  State<_HelperPolicyPage> createState() => _HelperPolicyPageState();
}

class _HelperPolicyPageState extends State<_HelperPolicyPage> {
  static const _actions = {'allow': '直接运行', 'confirm': '先问我', 'deny': '不允许'};
  late Json _policy = widget.initial;
  bool _loading = false;

  Future<void> _reload() async {
    setState(() => _loading = true);
    try {
      final result = asMap(await widget.api.manage('GET', 'helper/policy'));
      if (mounted) setState(() => _policy = asMap(result['policy']));
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _changeRule([Json? rule]) async {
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
        'action': {..._actions, if (rule != null) 'remove': '移除规则'},
      },
    );
    if (v == null || !mounted) return;
    final args =
        rule?['args_any'] ??
        (v['args'] as String? ?? '').trim().split(RegExp(r'\s+')).where((a) => a.isNotEmpty).toList();
    final key = {'program': rule?['program'] ?? v['program'].trim(), if (args.isNotEmpty) 'args_any': args};
    final remove = v['action'] == 'remove';
    await widget.onMutate(
      remove
          ? {'remove': key}
          : {
              'set': {...key, 'action': v['action']},
            },
      "确认将 ${key['program']} 的规则改为「${_actions[v['action']] ?? '移除'}」？",
    );
    if (mounted) await _reload();
  }

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final rules = records(_policy['rules']);
    final unlisted = _policy['unlisted']?.toString() ?? 'confirm';

    return SettingsSubpageScaffold(
      title: '机器助手 · 规则',
      busy: _loading,
      onRefresh: _reload,
      children: [
        SettingsGroup(
          children: [
            SettingsPickerRow<String>(
              icon: ios ? CupertinoIcons.slider_horizontal_3 : Icons.tune_rounded,
              title: '没有单独设置的命令',
              value: _actions.containsKey(unlisted) ? unlisted : 'confirm',
              options: _actions,
              onChanged: (next) async {
                await widget.onMutate({'unlisted': next}, '修改所有未单独设置的命令的默认规则？');
                if (mounted) await _reload();
              },
            ),
            SettingsRow(
              icon: ios ? CupertinoIcons.folder : Icons.folder_outlined,
              title: '去哪些目录找程序',
              onTap: () async {
                final v = await edit(
                  context,
                  '查找目录',
                  {'path': '每行一个绝对路径'},
                  initial: {'path': (_policy['path'] as List? ?? const []).join('\n')},
                  multiple: {'path'},
                );
                if (v != null && mounted) {
                  await widget.onMutate(
                    {'path': (v['path'] as String).split('\n').map((e) => e.trim()).where((e) => e.isNotEmpty).toList()},
                    '修改查找程序的目录和顺序？',
                  );
                  if (mounted) await _reload();
                }
              },
            ),
          ],
        ),
        const SettingsSectionHeader('命令规则'),
        SettingsGroup(
          children: [
            for (final rule in rules)
              SettingsRow(
                icon: ios ? CupertinoIcons.chevron_left_slash_chevron_right : Icons.terminal_rounded,
                title: rule['program']?.toString() ?? '',
                subtitle: rule['args_any'] != null ? '带 ${(rule['args_any'] as List).join('、')} 时' : null,
                value: _actions[rule['action']] ?? rule['action']?.toString(),
                onTap: () => _changeRule(rule),
              ),
            SettingsRow(
              icon: ios ? CupertinoIcons.plus_circle : Icons.add_rounded,
              title: '添加规则',
              onTap: () => _changeRule(),
            ),
          ],
        ),
      ],
    );
  }
}

class _DispatchRulesPage extends StatefulWidget {
  const _DispatchRulesPage({
    required this.initialData,
    required this.types,
    required this.onSave,
    required this.modelLabel,
  });

  final Json initialData;
  final List<Json> types;
  final Future<void> Function(List<String> order, Json models) onSave;
  final String Function(Json type, Json models, int index) modelLabel;

  @override
  State<_DispatchRulesPage> createState() => _DispatchRulesPageState();
}

class _DispatchRulesPageState extends State<_DispatchRulesPage> {
  static const _levels = ['简单', '一般', '难'];
  late List<String> _order = List<String>.from(widget.initialData['order'] ?? const []);
  late Json _models = Map<String, dynamic>.from(asMap(widget.initialData['models']));
  bool _saving = false;

  List<Json> get _sorted => pinnedFirst(widget.types, _order, (e) => e['id']);

  Future<void> _persist(List<String> nextOrder, Json nextModels) async {
    setState(() => _saving = true);
    try {
      await widget.onSave(nextOrder, nextModels);
      if (mounted) {
        setState(() {
          _order = List<String>.from(nextOrder);
          _models = Map<String, dynamic>.from(nextModels);
        });
      }
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  Future<void> _setModels(Json type) async {
    final id = type['id'], options = records(type['models']);
    final existing = List<String>.from(_models[id] ?? []);
    final initial = {for (final (i, level) in _levels.indexed) level: i < existing.length ? existing[i] : ''};
    final choices = <String, String>{'': '默认', for (final o in options) o['id']: o['label']};
    final values = await edit(
      context,
      type['label'],
      {for (final level in _levels) level: level},
      note: type['problem'] ?? '留空使用默认模型',
      initial: initial,
      choices: {
        if (type['models'] != null)
          for (final level in _levels)
            level: {...choices, if (!choices.containsKey(initial[level])) initial[level]!: '${initial[level]}（列表里没有了）'},
      },
    );
    if (values != null && mounted) {
      await _persist(_order, {
        ..._models,
        id: [for (final level in _levels) values[level].trim()],
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final sorted = _sorted;
    return SettingsSubpageScaffold(
      title: '调度规则',
      busy: _saving,
      children: [
        const SettingsSectionHeader('派活选模型', top: 4),
        SettingsGroup(
          dividerIndent: 16,
          children: [
            for (final (i, type) in sorted.indexed)
              SettingsRow(
                title: type['label']?.toString() ?? '',
                subtitle: type['takes'] != true
                    ? '不能指定模型，总用自己的默认'
                    : [for (final (j, level) in _levels.indexed) '$level · ${widget.modelLabel(type, _models, j)}']
                        .join('\n'),
                accessory: SettingsAccessory.none,
                onTap: type['takes'] != true || _saving ? null : () => _setModels(type),
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    IconButton(
                      tooltip: '上移',
                      visualDensity: VisualDensity.compact,
                      onPressed: i == 0 || _saving
                          ? null
                          : () {
                              final next = sorted.map((t) => t['id'] as String).toList();
                              next.insert(i - 1, next.removeAt(i));
                              _persist(next, _models);
                            },
                      icon: Icon(ios ? CupertinoIcons.chevron_up : Icons.arrow_upward_rounded, size: 18),
                    ),
                    IconButton(
                      tooltip: '下移',
                      visualDensity: VisualDensity.compact,
                      onPressed: i == sorted.length - 1 || _saving
                          ? null
                          : () {
                              final next = sorted.map((t) => t['id'] as String).toList();
                              next.insert(i + 1, next.removeAt(i));
                              _persist(next, _models);
                            },
                      icon: Icon(ios ? CupertinoIcons.chevron_down : Icons.arrow_downward_rounded, size: 18),
                    ),
                  ],
                ),
              ),
          ],
        ),
        SettingsSectionFooter(
          _order.isEmpty ? '新活先用项目常用的账号。点按支持指定模型的类型可分别配置难度模型。' : '优先使用排在前面的类型，额度用到 90% 时自动换下一个。',
        ),
        if (_order.isNotEmpty)
          SettingsGroup(
            children: [
              SettingsRow(
                icon: ios ? CupertinoIcons.arrow_counterclockwise : Icons.restore_rounded,
                title: '不按顺序，用项目常用的账号',
                onTap: _saving ? null : () => _persist([], _models),
              ),
            ],
          ),
      ],
    );
  }
}

class _ModelsPage extends StatefulWidget {
  const _ModelsPage({
    required this.api,
    required this.initial,
    required this.onEditModel,
    required this.onChooseUse,
  });

  final BackendClient api;
  final Json initial;
  final Future<bool> Function([Json? current]) onEditModel;
  final Future<void> Function(String use, String name) onChooseUse;

  @override
  State<_ModelsPage> createState() => _ModelsPageState();
}

class _ModelsPageState extends State<_ModelsPage> {
  late Json _data = widget.initial;
  bool _loading = false;

  Future<void> _reload() async {
    setState(() => _loading = true);
    try {
      final next = asMap(await widget.api.manage('GET', 'models'));
      if (mounted) setState(() => _data = next);
    } on BackendError catch (e) {
      if (mounted) showMessage(context, e.message);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ios = iosGlass(context);
    final list = records(_data['models']);
    final uses = asMap(_data['uses']);
    final baseChoices = <String, String>{
      '': '默认模型',
      for (final m in list) m['name'].toString(): m['name'].toString(),
    };

    return SettingsSubpageScaffold(
      title: '模型与用途',
      busy: _loading,
      onRefresh: _reload,
      children: [
        const SettingsSectionHeader('默认用途', top: 4),
        SettingsGroup(
          children: [
            for (final e in const {'lead': '领航', 'translate': '翻译', 'titles': '对话标题'}.entries)
              Builder(
                builder: (context) {
                  final entry = asMap(uses[e.key]);
                  final chosen = entry['chosen']?.toString() ?? '';
                  final missing = entry['missing'] == true;
                  final options = <String, String>{
                    ...baseChoices,
                    if (missing && chosen.isNotEmpty) chosen: '$chosen（已删除，请重新选择）',
                  };
                  return SettingsPickerRow<String>(
                    icon: ios ? CupertinoIcons.slider_horizontal_3 : Icons.tune_rounded,
                    title: e.value,
                    value: options.containsKey(chosen) ? chosen : '',
                    options: options,
                    onChanged: (next) async {
                      await widget.onChooseUse(e.key, next);
                      if (mounted) await _reload();
                    },
                  );
                },
              ),
          ],
        ),
        const SettingsSectionHeader('已配置模型'),
        SettingsGroup(
          children: [
            for (final m in list)
              SettingsRow(
                icon: ios ? CupertinoIcons.sparkles : Icons.auto_awesome_outlined,
                title: m['name']?.toString() ?? '',
                value: m['model']?.toString(),
                onTap: () async {
                  if (await widget.onEditModel(m) && mounted) await _reload();
                },
              ),
            SettingsRow(
              icon: ios ? CupertinoIcons.plus_circle : Icons.add_rounded,
              title: '添加模型',
              onTap: () async {
                if (await widget.onEditModel() && mounted) await _reload();
              },
            ),
          ],
        ),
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
    setState(() {
      registering = true;
      appleError = '';
    });
    try {
      final result = value == null
          ? await ApplePush.status(widget.client)
          : await ApplePush.setEnabled(widget.client, value);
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
    setState(() {
      saving = true;
      error = '';
    });
    try {
      await widget.client.manage(
        'PUT',
        'lead-notifications',
        body: {
          'enabled': enabled,
          if (url.text.trim().isNotEmpty) 'url': url.text.trim(),
          if (token.text.trim().isNotEmpty) 'token': token.text.trim(),
        },
      );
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
      if ((current['last']?.toString() ?? '').isNotEmpty) current['last'],
    ].join(' · ');

    return SettingsSubpageScaffold(
      title: '领航通知',
      busy: saving || registering,
      children: [
        if (native) ...[
          const SettingsSectionHeader('Apple 推送', top: 4),
          SettingsGroup(
            dividerIndent: 16,
            children: [
              SettingsSwitchRow(
                title: '本机原生推送',
                subtitle: registering
                    ? '正在连接…'
                    : appleError.isNotEmpty
                    ? appleError
                    : apple?['available'] != true
                    ? '请先在电脑端配置 Apple 推送密钥'
                    : apple?['last']?.toString().isNotEmpty == true
                    ? apple!['last'].toString()
                    : '由 CoderFleet 接收，切换后立即生效',
                value: apple?['enabled'] == true,
                onChanged: registering || (apple?['available'] != true && apple?['enabled'] != true)
                    ? null
                    : updateApple,
              ),
            ],
          ),
          if (enabled && apple?['enabled'] == true)
            const SettingsSectionFooter('ntfy 也已开启，两款应用可能各提醒一次。'),
        ],
        SettingsSectionHeader('ntfy 锁屏提醒', top: native ? 12 : 4),
        SettingsGroup(
          dividerIndent: 16,
          children: [
            SettingsSwitchRow(
              title: '通过 ntfy 接收锁屏提醒',
              subtitle: status,
              value: enabled,
              onChanged: saving ? null : (value) => setState(() => enabled = value),
            ),
          ],
        ),
        const SettingsSectionFooter('在手机的 ntfy 应用订阅同一主题。待审批、验收、任务卡住或失败时发送简短提醒，审批仍在 CoderFleet 里处理。'),
        SettingsGroup(
          dividerIndent: 16,
          children: [
            SettingsTextFieldRow(
              label: '主题地址',
              hintText: configured ? '留空保留原地址' : 'HTTPS 地址，含主题名',
              controller: url,
              enabled: !saving,
              obscureText: true,
            ),
            SettingsTextFieldRow(
              label: '访问令牌（可选）',
              hintText: hasToken ? '留空保留原令牌' : '只填令牌本身',
              controller: token,
              enabled: !saving,
              obscureText: true,
            ),
          ],
        ),
        const SettingsSectionFooter('请使用私有或随机主题。地址和令牌只保存在后端，更换地址时需重填令牌。'),
        if (error.isNotEmpty)
          SettingsSectionFooter(error, color: context.palette.red),
        SettingsPrimaryButton(
          label: saving ? '保存中…' : '保存',
          onPressed: saving ? null : save,
        ),
      ],
    );
  }
}
