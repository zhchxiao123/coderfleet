part of 'workbench.dart';

bool running(Json p) => p['state'] == 'running';

extension _Projects on _WorkbenchState {
  List<Widget> projectList() {
    final p = context.palette;
    final stopped = !dockerReady(overview['docker']) || overview['initialized'] != true
        ? <Json>[]
        : projects.where((e) => !running(e) && e['active'] == true && pendingFor(e) == null).toList();
    final missing = accounts.where((a) => !available(a)).toList();
    final image = asMap(overview['image']);
    final shown = pinnedFirst(projects, pins, (v) => v['id']).where(
      (v) =>
          (filter == 0 || running(v) == (filter == 1)) && v['name'].toString().toLowerCase().contains(query.toLowerCase()),
    );
    return [
      if (overview['initialized'] == false || image['exists'] == false || !dockerReady(overview['docker']))
        group([row(Icons.warning_amber, '检查工作区与开发镜像', () => widget.sidebar.select(Destination.settings))]),
      if (stopped.isNotEmpty || missing.isNotEmpty)
        group([
          row(
            Icons.error_outline,
            '需要处理',
            () => menu(
              '需要处理',
              (close) => [
                for (final v in stopped)
                  row(Icons.play_arrow, '启动 ${v['name']}', () {
                    close();
                    container(v, 'start');
                  }),
                for (final a in missing)
                  row(Icons.key, '${a['name']} · 需要认证', () {
                    close();
                    accountDetails(a);
                  }),
              ],
            ),
            note: '${stopped.length} 个容器未启动 · ${missing.length} 个账号需认证',
          ),
        ]),
      if (query.isNotEmpty) ActionChip(label: Text('清除搜索 · $query'), onPressed: () => change(() => query = '')),
      filters([
        '全部 ${projects.length}',
        '运行中 ${projects.where(running).length}',
        '未运行 ${projects.where((e) => !running(e)).length}',
      ]),
      const SizedBox(height: 12),
      if (shown.isEmpty)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 28),
          child: Center(child: Text(projects.isEmpty ? '还没有项目，点右上角的 + 创建。' : '没有匹配的项目', style: TextStyle(color: p.text3))),
        ),
      for (final v in shown)
        group([
          ListTile(
            onTap: v['availability'] == 'offline' ? null : () => details(v),
            leading: ClipRRect(
              borderRadius: BorderRadius.circular(11),
              child: v['name'].toString().toLowerCase() == 'coderfleet'
                  ? Image.asset('assets/mark.png', width: 40)
                  : Container(
                      width: 40,
                      height: 40,
                      color: const [
                        Color(0xff5654cd),
                        Color(0xff17867d),
                        Color(0xffc96e2f),
                        Color(0xff495d90),
                      ][v['id'].hashCode % 4],
                      child: const Icon(Icons.folder_outlined, color: Colors.white),
                    ),
            ),
            title: Text(
              "${pins.contains(v['id']) ? '置顶 · ' : ''}${v['name']}${siteLabel(v)}",
              style: const TextStyle(fontWeight: FontWeight.bold),
            ),
            subtitle: Text(
              "${records(v['accounts']).map((a) => a['name']).join(' · ')}\n${v['path'] ?? ''}",
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
            ),
            trailing: Text(
              "${v['active'] != true ? '已停用\n' : ''}${containerState(v['state'])}",
              style: TextStyle(color: running(v) ? p.green : p.text3, fontSize: 12),
            ),
          ),
          if (pendingFor(v) case final op?)
            ListTile(
              leading: const Icon(Icons.timelapse),
              title: Text('${operationLabel(op)} · ${operationStatus(op)}'),
              onTap: () async {
                await trackOperation(context, api, op, history: true);
                if (mounted) await load();
              },
            )
          else
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 0, 4, 8),
              child: Row(
                children: [
                  Expanded(
                    child: FilledButton.tonalIcon(
                      style: FilledButton.styleFrom(
                        backgroundColor: p.fill,
                        foregroundColor: p.ink,
                        minimumSize: const Size(0, 38),
                        padding: const EdgeInsets.symmetric(horizontal: 5),
                      ),
                      onPressed: v['chat'] == true && v['active'] == true ? () => startChat(v) : null,
                      icon: const Icon(Icons.chat_bubble_outline, size: 16),
                      label: const Text('对话'),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: FilledButton.tonalIcon(
                      style: FilledButton.styleFrom(
                        backgroundColor: p.fill,
                        foregroundColor: p.ink,
                        minimumSize: const Size(0, 38),
                        padding: const EdgeInsets.symmetric(horizontal: 5),
                      ),
                      onPressed: running(v) ? () => shell(v) : () => container(v, v['active'] == true ? 'start' : 'enable'),
                      icon: Icon(running(v) ? Icons.terminal : Icons.play_arrow, size: 17),
                      label: Text(
                        running(v)
                            ? '终端'
                            : v['active'] == true
                            ? '启动'
                            : '启用',
                      ),
                    ),
                  ),
                  IconButton(onPressed: () => details(v), tooltip: '项目详情', icon: const Icon(Icons.more_horiz)),
                ],
              ),
            ),
        ]),
    ];
  }

  Future<void> startChat(Json v) => run(() async {
    await widget.feed.refreshProjects();
    final project = widget.feed.project(v['id']);
    if (!mounted) return;
    if (project == null || !project.canChat) throw BackendError('此项目目前无法对话');
    widget.openChat(project);
  });
  void shell(Json v) => terminal('projects/${v['id']}/terminal', v['name']);
  void container(Json v, String action) {
    final name = v['name'];
    final verb = const {'stop': '停止', 'restart': '重启', 'disable': '停用', 'enable': '启用', 'start': '启动'}[action]!;
    final active = conversations
        .where((c) => c['projectId'] == v['id'] && ['starting', 'running'].contains(c['status']))
        .length;
    mutate(
      "projects/${v['id']}/$action",
      operation: !['enable', 'disable'].contains(action),
      message: '已$verb $name',
      confirm: ['stop', 'restart'].contains(action)
          ? '$verb $name 会中断运行中的任务。${active > 0 ? "有 $active 个正在运行。" : ""}是否继续？'
          : null,
    );
  }

  void details(Json v) {
    final path = "projects/${v['id']}";
    menu(
      v['name'],
      (close) => [
        if ((v['path'] ?? '').toString().isNotEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
            child: SelectableText(v['path'] ?? '', style: mono.copyWith(color: context.palette.text3)),
          ),
        if (v['chat'] == true)
          row(Icons.push_pin_outlined, pins.contains(v['id']) ? '取消置顶' : '置顶项目', () {
            close();
            run(() => togglePin(v['id']));
          }),
        row(Icons.folder_open, '项目文件', () {
          close();
          Navigator.push(
            context,
            MaterialPageRoute(
              builder: (_) => _Browser(api: api, project: v['id']),
            ),
          );
        }),
        if (running(v)) ...[
          row(Icons.terminal, '打开终端', () {
            close();
            shell(v);
          }),
          if (pendingFor(v) == null)
            row(Icons.restart_alt, '重启容器', () {
              close();
              container(v, 'restart');
            }),
          if (pendingFor(v) == null)
            row(Icons.stop_circle_outlined, '停止容器', () {
              close();
              container(v, 'stop');
            }),
        ] else if (v['active'] == true && pendingFor(v) == null)
          row(Icons.play_arrow, '启动容器', () {
            close();
            container(v, 'start');
          }),
        row(Icons.people_outline, '项目账号', () {
          close();
          bindings(v);
        }, note: records(v['accounts']).map((a) => a['name']).join(' · ')),
        row(Icons.data_object, '项目环境变量', () {
          close();
          projectEnv(v);
        }),
        row(Icons.storage, '挂载目录', () {
          close();
          mounts(v);
        }),
        row(Icons.layers_outlined, '项目镜像', () {
          close();
          projectImage(v);
        }, note: v['image'] == '' ? '共享镜像' : v['image']),
        row(Icons.computer, v['helper'] == 'command' ? '关闭机器操作' : '允许机器操作', () {
          close();
          mutate(
            '$path/helper',
            method: 'PUT',
            body: {'access': v['helper'] == 'command' ? 'off' : 'command'},
            confirm: '修改 ${v['name']} 的机器助手访问权限？开启后项目内的 AI 可以请求在服务器上执行命令。',
          );
        }),
        row(Icons.merge_type, '默认集成分支', () {
          close();
          mergeBranch(v);
        }, note: '${v['mergeBranch'] ?? ''}'.isEmpty ? '按主线' : '${v['mergeBranch']}'),
        row(Icons.pause_circle_outline, v['active'] == true ? '停用项目' : '启用项目', () {
          close();
          container(v, v['active'] == true ? 'disable' : 'enable');
        }),
        row(Icons.delete_outline, '移除项目', () {
          close();
          mutate(
            path,
            method: 'DELETE',
            operation: true,
            message: '已移除项目',
            confirm: '移除 ${v['name']} 的容器和项目配置？保留服务器上的项目目录和账号。',
          );
        }, danger: true),
      ],
    );
  }

  Widget accountChoices(List<Json> options, List<String> chosen, {List<String> original = const []}) {
    return StatefulBuilder(
      builder: (context, update) {
        final agy = chosen
            .skip(1)
            .any((name) => !original.contains(name) && options.any((a) => a['name'] == name && a['type'] == 'antigravity'));
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            label('账号 · 每种类型选一个，使用相同网络出口'),
            for (final a in options)
              Builder(
                builder: (context) {
                  final name = a['name'] as String;
                  final why = selectionReason(a, options, chosen);
                  return CheckboxListTile(
                    contentPadding: EdgeInsets.zero,
                    value: chosen.contains(name),
                    title: Text(name),
                    subtitle: Text(
                      "${a['typeLabel']} · ${a['proxy'] == 'off' ? '直连' : '经 relay'}${why.isEmpty ? '' : ' · $why'}",
                    ),
                    onChanged: why.isNotEmpty
                        ? null
                        : (on) => update(() {
                            if (on == true) {
                              chosen.add(name);
                            } else {
                              chosen.remove(name);
                            }
                          }),
                  );
                },
              ),
            if (agy) Text('Antigravity 要项目镜像里装有 agy，没装的话它的对话会直接失败。', style: TextStyle(color: context.palette.amber)),
          ],
        );
      },
    );
  }

  Future<void> configure(
    Json p,
    String route,
    String title,
    Json Function(Json) payload, {
    String? note,
    Widget? editor,
    Map<String, String> fields = const {},
    Json initial = const {},
    bool build = false,
  }) async {
    final path = "projects/${p['id']}";
    final v = await edit(
      context,
      title,
      {...fields, if (running(p) || build) 'after': '保存后'},
      initial: initial,
      note: note,
      choices: {
        if (running(p) || build) 'after': {'save': '仅保存', if (running(p)) 'restart': '保存并重启', if (build) 'build': '保存并构建'},
      },
      multiple: {'dockerfile'},
      extra: (_) => editor ?? const SizedBox.shrink(),
      submit: (data) async {
        if (data['after'] == 'build' && data['dockerfile'].trim().isEmpty) throw BackendError('先写 Dockerfile 再构建');
        await api.manage('PUT', '$path/$route', body: payload(data));
      },
    );
    if (!mounted || v == null) return;
    await refresh();
    if (!mounted) return;
    if (v['after'] == 'restart') {
      container(p, 'restart');
    } else if (v['after'] == 'build') {
      await mutate('$path/image/build', operation: true, message: '已构建，重启项目后生效');
    } else {
      showMessage(context, running(p) ? '已保存，重启项目后生效' : '已保存，启动项目时生效');
    }
  }

  Future<void> bindings(Json p) async {
    final original = records(p['accounts']).map((a) => a['name'] as String).toList();
    final chosen = [...original];
    await configure(
      p,
      'accounts',
      '项目账号',
      (_) {
        if (chosen.isEmpty) throw BackendError('至少选择一个账号');
        return {'accounts': chosen};
      },
      note: '至少选择一个账号。换账号后重启项目生效，原有对话记录会保留。',
      editor: accountChoices(accountsOn(p['hostId'] ?? 'local'), chosen, original: original),
    );
  }

  /// 统一交付: where 领航's branch work in the project is merged when the user names no target (MERGE_BRANCH; empty: its main line).
  Future<void> mergeBranch(Json p) async {
    final v = await edit(
      context,
      '默认集成分支',
      {'branch': '分支名'},
      initial: {'branch': '${p['mergeBranch'] ?? ''}'},
      note: '领航派的独立分支任务，你没说合到哪时就合到这里。空着：检出的是主线就合到主线，检出别的分支时领航先问你。',
      submit: (data) async => api.manage('PUT', "projects/${p['id']}/merge-branch", body: {'branch': '${data['branch'] ?? ''}'.trim()}),
    );
    if (!mounted || v == null) return;
    await refresh();
  }

  Future<void> mounts(Json p) async {
    final rows = VariableRows(mounts: List<String>.from(p['mounts'] ?? []));
    await configure(
      p,
      'mounts',
      '挂载目录',
      (_) => {'mounts': rows.specs()},
      note: '项目目录已挂载到 /workspace。其他目录会对容器内的程序可见。可选择只读。',
      editor: rows.editor(),
    );
  }

  Future<void> projectEnv(Json p) async {
    Json? current;
    await run(() async {
      current = asMap(await api.manage('GET', "projects/${p['id']}/env"));
    });
    if (!mounted || current == null) return;
    final rows = VariableRows(project: asMap(current!['vars']));
    await configure(
      p,
      'env',
      '项目环境变量',
      (_) => {'vars': rows.values(), if (current!['revision'] != null) 'revision': current!['revision']},
      note: '同名变量优先于账号配置。空值会移除变量，保存后重新启动容器生效。',
      editor: rows.editor(),
    );
  }

  Future<void> projectImage(Json p) async {
    Json? result;
    await run(() async {
      result = asMap(await api.manage('GET', "projects/${p['id']}/image"));
    });
    final image = result;
    if (!mounted || image == null) return;
    await configure(
      p,
      'image',
      '项目镜像',
      (v) => {'image': v['image'].trim(), 'dockerfile': v['dockerfile']},
      fields: {'image': '镜像名，留空使用共享镜像', 'dockerfile': 'Dockerfile'},
      initial: image,
      build: true,
      note: "共享镜像 ${image['shared']}。不填名称时构建为 ${image['suggested']}。${image['exists'] == false ? '本机还没有这个镜像。' : ''}",
    );
  }

  List<Json> accountsOn(String host) => accounts.where((a) => a['runtime'] == 'container' && (a['hostId'] ?? 'local') == host).toList();
  Future<void> newProject() async {
    if (busy) return;
    final host = await chooseSite();
    if (!mounted || host == null) return;
    final options = accountsOn(host['id']);
    if (options.isEmpty) {
      widget.sidebar.select(Destination.accounts);
      showMessage(context, '先添加一个容器账号');
      return;
    }
    final chosen = <String>[(options.where(available).firstOrNull ?? options.first)['name']];
    Json? result;
    String location = '~/coderfleet-projects';
    await run(() async {
      try {
        location = asMap(await api.manage('GET', host['id'] == 'local' ? 'settings' : "settings?hostId=${host['id']}"))['PROJECTS_ROOT'] ?? location;
      } on BackendError catch (_) {
        location = '工作区配置的默认目录';
      }
    });
    if (!mounted) return;
    final v = await edit(
      context,
      '创建项目',
      {'name': '项目名', 'mode': '项目来源', 'url': '公开 HTTPS 仓库地址', 'commit': '初始提交', 'path': '服务器路径，新建或克隆可留空', 'start': '创建后'},
      choices: {
        'mode': {'existing': '添加已有目录', 'clone': '克隆公开仓库', 'init': '新建空白 Git 仓库'},
        'commit': {'no': '不创建', 'yes': '创建初始提交'},
        'start': {'yes': '立即启动容器', 'no': '仅添加目录'},
      },
      note: '目录位于 ${host['name']}，挂载到 /workspace。新建或克隆默认放在 $location 下，不会推送到远程。',
      extra: (_) => accountChoices(options, chosen),
      directory: () => Navigator.push<String>(context, MaterialPageRoute(builder: (_) => _Browser(api: api, host: host['id']))),
      validate: (data) => chosen.isEmpty ? '至少选择一个账号' : '',
      save: '创建',
      submit: (data) async {
        result = asMap(await api.manage('POST', 'projects', body: {...projectRequest(data, chosen), if (host['id'] != 'local') 'hostId': host['id']}));
      },
    );
    if (!mounted || v == null || result == null) return;
    final response = result!;
    await run(() async {
      final completed = response['operation'] == null || await trackOperation(context, api, response);
      await refresh();
      if (!mounted || !completed) return;
      change(() {
        query = '';
        filter = 0;
      });
      final project = widget.feed.project(response['name']);
      if (project != null &&
          project.running &&
          project.canChat &&
          await confirmAction(context, '项目已创建', '在 ${project.name} 开始第一次对话？', action: '开始对话') &&
          mounted) {
        widget.openChat(project);
      }
    });
  }
}

class _Browser extends StatefulWidget {
  const _Browser({required this.api, this.project, this.host = 'local'});
  final String host;
  final BackendClient api;
  final String? project;
  @override
  State<_Browser> createState() => _BrowserState();
}

class _BrowserState extends State<_Browser> {
  final stack = <String>[];
  String path = '';
  bool get picker => widget.project == null;
  String get base => 'projects/${widget.project}/files';
  late Future<Object?> data = request();
  Future<Object?> request() =>
      widget.api.manage('GET', "${picker ? 'project-directories' : base}?${widget.host == 'local' ? '' : 'hostId=${widget.host}&'}path=${Uri.encodeQueryComponent(path)}");
  void enter(String next) {
    setState(() {
      stack.add(path);
      path = next;
      data = request();
    });
  }

  void open(Json e) {
    final encoded = Uri.encodeQueryComponent(e['path']);
    Future<FilePreview> preview([int page = 1]) async {
      final route = '$base/preview?path=$encoded';
      final data = await widget.api.manage('GET', page == 1 ? route : '$route&page=$page');
      return FilePreview.fromJson(asMap(data), loadPage: preview);
    }
    Navigator.push(
      context,
      MaterialPageRoute(
        builder: (_) => FileView(
          name: e['name'],
          load: preview,
          read: () async {
            final result = asMap(await widget.api.manage('GET', '$base/raw?path=$encoded'));
            return (name: result['name'] as String, bytes: base64Decode(result['data']));
          },
          download: (onProgress, cancel) => widget.api.downloadProjectFile(widget.project!, e['path'] as String, onProgress: onProgress, cancel: cancel),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    backgroundColor: iosGlass(context) && !hasRail(context) ? phoneCanvas(context) : null,
    appBar: WindowAppBar(
      context,
      iosSubpageAppBar(
        context,
        rail: hasRail(context),
        title: Text(picker ? '选择服务器目录' : '项目文件'),
      ),
    ),
    body: SafeArea(
      child: FutureBuilder(
        future: data,
        builder: (context, snap) {
          if (snap.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator.adaptive());
          }
          final dir = asMap(snap.data);
          return ListView(
            children: [
              if (stack.isNotEmpty)
                ListTile(
                  leading: const Icon(Icons.arrow_upward),
                  title: const Text('上一级'),
                  onTap: () => setState(() {
                    path = stack.removeLast();
                    data = request();
                  }),
                ),
              if (snap.hasError)
                ListTile(title: Text('${snap.error}'))
              else if (picker) ...[
                ListTile(
                  title: Text(dir['path']),
                  trailing: FilledButton(onPressed: () => Navigator.pop(context, dir['path']), child: const Text('选择')),
                ),
                for (final d in dir['directories'])
                  ListTile(leading: const Icon(Icons.folder), title: Text(d), onTap: () => enter(d)),
              ] else ...[
                ListTile(title: Text('/workspace/$path', style: mono)),
                for (final e in records(snap.data))
                  ListTile(
                    leading: Icon(e['isDir'] ? Icons.folder_outlined : Icons.insert_drive_file_outlined),
                    title: Text(e['name']),
                    onTap: () => e['isDir'] ? enter(e['path']) : open(e),
                  ),
              ],
            ],
          );
        },
      ),
    ),
  );
}
