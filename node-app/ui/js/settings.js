'use strict';
// Settings: backend connections, workspace, image, proxy and container options.
(() => {
  const CF = window.CF;
  const { h } = CF;

  const LABELS = {
    PROXY_HOST: ['宿主机代理地址', '容器经 relay 转发到这个地址，一般是 host.docker.internal'],
    PROXY_HTTP_PORT: ['代理端口', '本机 Clash / V2Ray 等代理的 HTTP 端口'],
    BUILD_PLATFORM: ['镜像平台', '下载镜像时自动设置；自己构建时 Apple 芯片用 linux/arm64'],
    IMAGE_NAME: ['镜像名', ''],
    IMAGE_TAG: ['镜像标签', ''],
    IMAGE_SOURCE: ['镜像下载地址', '下载慢时可以换成镜像站的地址'],
    PROJECTS_ROOT: ['新项目放在哪', '新建空仓库或克隆的项目放在这个目录下（后端所在的机器上）'],
    BUNDLED_SKILLS: ['随 App 带的 skill', '填 on 或 off。on：Claude、Codex 账号开工前装上自带的那套 skill（测试先行、代码复审等），打法会调用它们；off：不装，并清掉装过的，打法照自己的步骤做'],
  };

  /** Starts a build, or shows the running one: the build continues in the background either way. */
  async function build(button) {
    const operation = await CF.busy(button, () => CF.api('POST', 'image/build'));
    if (!operation) return;
    CF.operationLog(operation, '构建镜像');
    CF.activity.refresh();
  }

  /** Downloads the published image instead of building it; also continues in the background. */
  async function pull(button) {
    const operation = await CF.busy(button, () => CF.api('POST', 'image/pull'));
    if (!operation) return;
    CF.operationLog(operation, '下载镜像');
    CF.activity.refresh();
  }

  const MODEL_USES = [['lead', '领航'], ['translate', '翻译'], ['titles', '对话标题']];
  const MODEL_FIELDS = [
    ['name', '名称', '在列表里认它用'], ['provider', '接口类型', 'OpenAI 兼容接口也选 openai'], ['model', '模型', '例如 claude-haiku-4-5'],
    ['apiKey', 'API Key', '只存在工作区的 models.conf'], ['baseUrl', 'Base URL（可选）', '私有网关或兼容接口的地址'], ['proxy', '出站代理（可选）', '例如 http://127.0.0.1:10808'],
  ];

  /** The models card: a list, one form for adding or changing one, and which model each use takes. */
  function modelsCard() {
    const body = h('div');
    const add = h('button.btn.small', { on: { click: () => edit(null) } }, '添加模型');
    let view = null;
    // While the form is open the list is not redrawn under it.
    let editing = false;
    const draw = next => {
      view = next;
      if (editing) return;
      const { models, uses } = view;
      const picks = MODEL_USES.map(([use, label]) => {
        const { chosen, missing } = uses[use];
        const select = h('select', { disabled: !models.length || null, on: { change: async () => {
          const next = await CF.busy(select, () => CF.api('PUT', 'model-uses', { [use]: select.value }));
          // Refused: the list shows what is stored again.
          if (!next) { draw(view); return; }
          draw(next);
          if (use === 'translate') CF.chat.translationChanged();
          CF.toast(label + '改用 ' + (select.value || models[0]?.name));
        } } },
          h('option', { value: '', selected: !chosen }, models.length ? '默认（' + models[0].name + '）' : '还没有模型'),
          models.map(model => h('option', { value: model.name, selected: chosen === model.name }, model.name)),
          missing ? h('option', { value: chosen, selected: true, disabled: true }, chosen + '（已删除）') : null);
        return h('label.field', h('span', label, missing ? h('span.hint', ' 选的模型已删除，换一个') : null), select);
      });
      body.replaceChildren(
        models.length ? h('ul.list', models.map(model => h('li.row',
          h('div.row-lead', h('div.row-main',
            h('div.row-title', h('span.name', model.name)),
            h('div.row-sub', h('span.path', [model.provider, model.model, model.proxy ? '经代理' : ''].filter(Boolean).join(' · '))))),
          h('div.row-actions',
            h('button.btn.small', { on: { click: () => edit(model) } }, '编辑'),
            h('button.btn.ghost.small', { on: { click: event => remove(model, event.currentTarget) } }, '删除'))))) : null,
        h('div.card-body', h('div', { style: 'display:grid;grid-template-columns:repeat(3,1fr);gap:0 18px' }, picks)));
    };
    const remove = async (model, button) => {
      if (!await CF.confirm('删除模型 ' + model.name + '？', '会从 models.conf 里移除，连同它的 API Key。', { danger: true, label: '删除' })) return;
      const next = await CF.busy(button, () => CF.api('DELETE', 'models/' + encodeURIComponent(model.name)));
      if (next) draw(next);
    };
    const edit = model => {
      editing = true;
      const inputs = Object.fromEntries(MODEL_FIELDS.map(([key]) => [key, key === 'provider'
        ? h('select', ['anthropic', 'openai'].map(value => h('option', { value, selected: (model?.provider ?? 'anthropic') === value }, value)))
        : h('input', { value: model?.[key] ?? '', spellcheck: false, type: key === 'apiKey' ? 'password' : 'text', autocomplete: 'off' })]));
      const close = () => { editing = false; add.disabled = false; draw(view); };
      const save = h('button.btn.primary.small', { on: { click: () => CF.busy(save, async () => {
        const values = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.trim()]));
        const next = model ? await CF.api('PUT', 'models/' + encodeURIComponent(model.name), values) : await CF.api('POST', 'models', values);
        CF.chat.translationChanged();
        view = next;
        close();
        CF.toast(model ? '已保存' : '已添加 ' + values.name);
      }) } }, model ? '保存' : '添加');
      add.disabled = true;
      body.replaceChildren(h('div.card-body',
        h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 18px' }, MODEL_FIELDS.map(([key, label, hint]) =>
          h('label.field', h('span', label, hint ? h('span.hint', ' ' + hint) : null), inputs[key]))),
        h('div.btn-row', save, h('button.btn.ghost.small', { on: { click: close } }, '取消'))));
      inputs.name.focus();
    };
    void CF.get('models').then(draw).catch(CF.fail);
    return h('div.card',
      h('div.card-head', h('div', h('h2', '模型'), h('p', '领航、翻译和对话标题调用的模型，不占项目账号的额度。')), add),
      body);
  }

  async function init(button) {
    await CF.busy(button, async () => {
      await CF.api('POST', 'workspace/init');
      await CF.app.refreshOverview();
      CF.toast('工作区已准备好');
    });
  }

  /**
   * Relay: the Goost (gost) image its containers run, on the backend's Docker host. Downloading it ahead is optional:
   * the first start of a relay project downloads it too, and both are the same operation (`relay/image`).
   */
  function relayCard(profile) {
    const where = profile?.kind === 'local' ? '这台电脑' : profile?.kind === 'ssh' ? 'SSH · ' + profile.host : '远端后端';
    const imageValue = h('dd.mono', '—');
    const stateValue = h('dd', '…');
    const hostValue = h('dd', where);
    const actions = h('div.btn-row');
    let state = null;
    let failure = '';
    const log = operation => CF.operationLog(operation, '下载 Goost 镜像');
    const download = button => void CF.busy(button, () => CF.api('POST', 'relay/image/pull')).then(operation => {
      if (!operation) return;
      CF.activity.refresh();
      void load();
    });
    const line = (...parts) => h('span', { style: 'display:inline-flex;align-items:center;gap:6px' }, ...parts);
    const draw = () => {
      if (!CF.state.connected) {
        stateValue.replaceChildren('未连接后端，连上后显示');
        actions.replaceChildren();
        return;
      }
      if (!state) { stateValue.replaceChildren(failure ? '读不到：' + failure : '…'); actions.replaceChildren(); return; }
      imageValue.replaceChildren(state.image);
      hostValue.replaceChildren(where + (state.host ? ' · ' + state.host : ''));
      const live = state.operation;
      const button = (label, run, primary) => h('button.btn.small' + (primary ? '.primary' : ''), { on: { click: event => run(event.currentTarget) } }, label);
      const logButton = live ? button('日志', () => log(live)) : null;
      if (!state.docker) {
        stateValue.replaceChildren('连不上 Docker，看不到镜像');
        actions.replaceChildren();
      } else if (live?.status === 'running') {
        stateValue.replaceChildren(line(h('span.spinner'), '下载中 · ' + CF.operationProgress(live)));
        actions.replaceChildren(logButton);
      } else if (state.exists) {
        stateValue.replaceChildren('已下载' + (state.digest ? ' · ' + state.digest.slice(0, 19) : ''));
        actions.replaceChildren(...(logButton ? [logButton] : []));
      } else if (live?.status === 'failed') {
        stateValue.replaceChildren(line(h('span.dot.failed'), '下载失败：' + (live.error || live.lastLine || '')));
        actions.replaceChildren(logButton, button('重试', download, true));
      } else {
        stateValue.replaceChildren('还没有 · 第一次启动走 relay 的项目时会自动下载');
        actions.replaceChildren(button([CF.icon('box', 13), '提前下载'], download, true));
      }
    };
    // Read on its own, so a download a container start began shows here too; quicker while one runs. Stops with the page.
    let timer = 0;
    const load = async () => {
      clearTimeout(timer);
      if (!CF.state.connected) state = null;
      else {
        const before = state?.operation;
        try { state = await CF.get('relay/image'); failure = ''; } catch (error) { state = null; failure = CF.errorText(error); }
        // A download this page had not seen: the App's 后台任务 list follows it too (and reports when it ends).
        if (state?.operation && (state.operation.id !== before?.id || state.operation.status !== before?.status)) CF.activity.refresh();
      }
      if (drawn && !card.isConnected) return;
      draw();
      drawn = true;
      timer = setTimeout(load, state?.operation?.status === 'running' ? 1500 : 5000);
    };
    let drawn = false;
    const card = h('div.card',
      h('div.card-head', h('div', h('h2', 'Relay'), h('p', '走 relay 的容器经它出网。它的镜像在后端所在的机器上下载，不经过 relay。')), actions),
      h('div.card-body', h('dl.kv', h('dt', 'Goost 镜像'), imageValue, h('dt', '状态'), stateValue, h('dt', '所在机器'), hostValue)));
    void load();
    return card;
  }

  CF.settings = {
    initBanner: () => h('div.banner', h('span.banner-icon', CF.icon('folder', 16)), h('div.text', h('strong', '工作区还没有初始化'), h('span', '会在 ' + (CF.state.overview?.workspace || '') + ' 创建配置和镜像构建文件。')),
      h('button.btn.primary.small', { on: { click: event => init(event.currentTarget) } }, '初始化')),
    imageBanner: () => h('div.banner', h('span.banner-icon', CF.icon('box', 16)), h('div.text', h('strong', '还没有容器镜像'), h('span', '下载现成的最省事；也可以在这台机器上自己构建。')),
      h('div.btn-row', h('button.btn.ghost.small', { on: { click: event => build(event.currentTarget) } }, '自己构建'),
        h('button.btn.primary.small', { on: { click: event => pull(event.currentTarget) } }, CF.icon('box', 13), '下载镜像'))),

    async mount(container) {
      const { overview, profiles, backendId } = CF.state;
      const page = h('div.page-inner', h('div.page-head', h('div', h('div.eyebrow', '连接、手机、显示'), h('h1', '通用'))));
      container.replaceChildren(h('div.page', page));
      const notice = CF.pythonNotice(overview);
      if (notice) page.append(notice);

      // Connections
      const current = profiles.find(item => item.id === backendId);
      let bundle = '';
      let appVersion = '';
      try { const info = await CF.transport.bundle?.(); bundle = info?.version || ''; appVersion = info?.app || ''; } catch { /* no bundle in development */ }
      // An SSH backend installed by an older App lacks what this App expects (background tasks, the machine helper…).
      const older = profile => profile.kind === 'ssh' && profile.version && appVersion
        && profile.version.localeCompare(appVersion, undefined, { numeric: true }) < 0;
      const name = h('input', { placeholder: '名称', maxLength: 100 });
      const url = h('input', { type: 'url', placeholder: 'https://coderfleet.example.com' });
      const token = h('input', { type: 'password', placeholder: '服务令牌', autocomplete: 'off' });
      const addRemote = h('button.btn', { on: { click: () => CF.busy(addRemote, async () => {
        const id = await CF.transport.addRemote({ name: name.value, url: url.value, token: token.value });
        name.value = url.value = token.value = '';
        await CF.app.loadProfiles(id);
      }) } }, '添加');
      const addSsh = h('button.btn.primary.small', { on: { click: async () => {
        const result = await CF.addSshBackend();
        if (result?.id) await CF.app.loadProfiles(result.id);
      } } }, CF.icon('plus', 13), '通过 SSH 添加');
      const addLink = h('button.btn.small', { on: { click: async () => {
        const result = await CF.addLinkBackend();
        if (result?.id) await CF.app.loadProfiles(result.id);
      } } }, CF.icon('link', 13), '粘贴连接链接');
      const local = overview?.backend;
      const describe = profile => profile.kind === 'local'
        ? '这台电脑 · Node 后端' + (profile.id === backendId && local ? ' ' + local.build + ' · 端口 ' + local.port : '') + ' · 由 App 启动'
        : profile.kind === 'ssh' ? 'SSH · ' + profile.host + (profile.version ? ' · 后端 ' + profile.version : '') : (profile.linked ? '另一台电脑 · ' : '服务地址 · ') + profile.url;
      const reinstall = async (profile, button) => {
        const jobId = await CF.busy(button, () => CF.transport.reinstallSsh(profile.id));
        if (!jobId) return;
        const result = await CF.followJob(jobId, (profile.version && bundle && profile.version !== bundle ? '升级' : '重新安装') + '远程后端', profile.host);
        if (result?.id) await CF.app.loadProfiles(result.id);
      };
      page.append(h('div.card',
        h('div.card-head', h('div', h('h2', '后端连接'), h('p', '这台电脑、通过 SSH 管理的远程 Linux 机器，或另一台电脑上的 CoderFleet。')), h('div.row-actions', addLink, addSsh)),
        h('ul.list', profiles.map(profile => h('li.row',
          h('div.row-lead',
            h('span.row-avatar', profile.kind === 'ssh' ? CF.icon('terminal', 16) : profile.kind === 'local' ? CF.icon('box', 16) : CF.icon('link', 16)),
            h('div.row-main', h('div.row-title', h('span.name', profile.name),
              profile.id === backendId ? h('span.badge' + (CF.state.connected ? '.green' : ''), CF.state.connected ? '已连接' : '当前') : null,
              older(profile) ? h('span.badge.amber', { title: '后端比 App（' + appVersion + '）旧，后台任务、机器助手等新功能在它上面用不了；升级后端后恢复' }, '比 App 旧') : null),
              h('div.row-sub', h('span.path', describe(profile))))),
          h('div.row-actions',
            profile.kind === 'ssh' && profile.version && bundle && profile.version !== bundle
              ? h('button.btn.small.accent', { on: { click: event => reinstall(profile, event.currentTarget) } }, '升级到 ' + bundle) : null,
            profile.id === backendId ? null : h('button.btn.small', { on: { click: () => CF.app.loadProfiles(profile.id) } }, '切换'),
            profile.kind === 'local' && profile.id === backendId && CF.transport.restartLocal ? h('button.btn.small', { title: '重启本机后端；容器里正在运行的对话不受影响', on: { click: event => CF.busy(event.currentTarget, async () => {
              await CF.transport.restartLocal(profile.id);
              await CF.app.loadProfiles(profile.id);
              CF.toast('后端已重启');
            }) } }, CF.icon('restart', 13), '重启') : null,
            (() => {
              const more = h('button.btn.ghost.icon.small', { title: '更多', on: { click: () => CF.menu(more, [
                profile.kind === 'ssh' ? { label: '重启 / 重新安装后端', icon: 'restart', run: () => reinstall(profile, more) } : null,
                profile.kind === 'local' && CF.transport.restartLocal ? { label: '重启后端', icon: 'restart', run: () => CF.busy(more, async () => {
                  // Turns run in containers, so they keep going; the new backend picks them up.
                  await CF.transport.restartLocal(profile.id);
                  await CF.app.loadProfiles(profile.id);
                  CF.toast('后端已重启');
                }) } : null,
                { label: '移除连接', icon: 'trash', danger: true, run: async () => {
                  if (!await CF.confirm('移除连接 ' + profile.name + '？', '只移除 App 里保存的连接；那台机器上的后端和数据都会保留。', { danger: true, label: '移除' })) return;
                  await CF.transport.remove(profile.id);
                  await CF.app.loadProfiles(profile.id === backendId ? '' : backendId);
                } },
              ].filter(Boolean)) } }, CF.icon('more', 15));
              return more;
            })())))),
        h('details', { style: 'padding:4px 20px 16px' },
          h('summary', { style: 'color:var(--text-2);font-size:13px;cursor:default;padding:6px 0' }, '已有服务地址和令牌'),
          h('div', { style: 'display:grid;grid-template-columns:1fr 1.6fr 1fr auto;gap:8px;margin-top:8px' }, name, url, token, addRemote),
          h('p', { style: 'color:var(--text-3);font-size:12px;margin:8px 0 0' }, '用于已经自行部署、通过 HTTPS 提供的后端。令牌保存在系统钥匙串里。'))));

      // The workspace's one time zone (CONTAINER_TIMEZONE): what every page shows, what 定时 runs by, the containers' TZ.
      const zoneLabel = () => {
        const view = CF.timeZone.view();
        if (!view) return CF.timeZone.current();
        if (view.problem) return view.chosen + '（不认识，请重新选）';
        return (view.chosen ? view.chosen : '跟随后端电脑（' + view.system + '）') + ' · ' + CF.timeZone.offset(view.zone);
      };
      const zoneButton = h('button.btn.small.zone-button', { on: { click: () => {
        const view = CF.timeZone.view();
        const chosen = view?.chosen ?? '';
        const items = [
          ...(view ? [{ id: '', label: '跟随后端电脑', hint: view.system + ' · ' + CF.timeZone.offset(view.system), selected: !chosen }] : []),
          ...CF.timeZone.all().map(zone => ({ id: zone, label: zone, hint: CF.timeZone.offset(zone), selected: zone === chosen })),
        ];
        CF.picker(zoneButton, { items, placeholder: '搜索时区，例如 Shanghai、New_York', empty: '没有这个时区', onPick: item => void CF.busy(zoneButton, async () => {
          await CF.timeZone.set(item.id);
          zoneButton.replaceChildren(zoneLabel());
          CF.app.rerender();
          CF.chat.redraw();
          const running = CF.state.projects.some(project => project.state === 'running');
          CF.toast('时间都按 ' + CF.timeZone.current() + ' 算' + (running ? '；运行中的容器重启后才换成它' : ''));
        }) });
      } } }, zoneLabel());
      page.append(h('div.card',
        h('div.card-head', h('div', h('h2', '显示'), h('p', '时区是整个工作区的：App、手机、命令行显示的时间，定时什么时候跑，容器里的时间，都按它。'))),
        h('div.card-body', h('dl.kv', h('dt', '时区'), h('dd', zoneButton), ...(CF.transport?.testNotification ? [
          h('dt', '通知'),
          h('dd', h('button.btn.small', { on: { click: async () => {
            let result;
            try { result = await CF.transport.testNotification(); } catch (error) { CF.fail(error); return; }
            if (result.ok) CF.toast('已发出，没看到的话请到系统设置的「通知」里允许 CoderFleet');
            else CF.toast('通知没有发出：' + result.error, { error: true, timeout: 8000 });
          } } }, '发一条测试通知')),
        ] : [])))));

      if (!current || !overview) return;

      // Phones
      page.append(CF.mobileCard(current));

      // The settings file exists once the workspace is initialized.
      let values;
      if (overview.initialized) { try { values = await CF.get('settings'); } catch (error) { CF.fail(error); } }

      // Models: what 领航, translation and titles call, and which one each takes.
      if (overview.initialized) page.append(modelsCard());

      // 派活选模型: which account type and model new work 领航 opens goes to.
      if (overview.initialized) page.append(CF.dispatchCard());

      // Machine helper: managed by the backend on its own machine.
      page.append(CF.helperCard());

      // Advanced: what is set up once and then left alone. Open while something there still needs doing.
      const advanced = h('details.advanced', { open: !overview.initialized || !overview.docker || !overview.image?.exists },
        h('summary', h('strong', '高级'), h('span', '工作区、Docker、容器镜像和代理，一般不用改')));
      page.append(advanced);

      // Workspace & image
      let image = overview.image;
      // These parts follow background operations live; the rest of the page (and what is typed in it) stays.
      const buildButton = overview.initialized && overview.docker ? h('button.btn.small', { on: { click: event => build(event.currentTarget) } }) : null;
      const pullButton = buildButton ? h('button.btn.small', { on: { click: event => pull(event.currentTarget) } }) : null;
      const imageValue = h('dd');
      // The name and tag are edited in the card below; here only whether it is there (and the name, before there are settings).
      const drawImage = () => imageValue.replaceChildren(...(image ? [...(overview.initialized ? [] : [h('span.mono', image.name), ' · ']), image.exists ? '已就绪' : '还没有'] : ['—']));
      let lastBuild = '';
      // A download sets the image platform: the field below must not keep (and later save) the old one.
      let syncPlatform = () => undefined;
      const drawOperations = operations => {
        if (!page.isConnected && lastBuild) return false;
        const building = operations.find(item => item.kind === 'build' && item.status === 'running');
        const pulling = operations.find(item => item.kind === 'pull' && item.status === 'running');
        if (buildButton) buildButton.replaceChildren(...(building
          ? [h('span.spinner'), '构建中 · ' + CF.operationProgress(building)]
          : [image?.exists ? '重新构建' : '自己构建']));
        if (pullButton) pullButton.replaceChildren(...(pulling
          ? [h('span.spinner'), '下载中 · ' + CF.operationProgress(pulling)]
          : [CF.icon('box', 13), image?.exists ? '重新下载镜像' : '下载镜像']));
        // A build or download just finished: read the image state (and the platform it set) again.
        const latest = operations.find(item => item.kind === 'build' || item.kind === 'pull');
        const key = latest ? latest.id + latest.status : '';
        if (lastBuild && key !== lastBuild && latest?.status !== 'running') {
          void CF.get('overview').then(next => { CF.state.overview = next; image = next.image; drawImage(); }).catch(() => undefined);
          if (latest?.kind === 'pull') syncPlatform();
        }
        lastBuild = key || 'none';
        return true;
      };
      drawImage();
      drawOperations(CF.activity.list().length ? CF.activity.list() : overview.operations);
      const unsubscribe = CF.activity.subscribe(operations => { if (!drawOperations(operations)) unsubscribe(); });
      advanced.append(h('div.card',
        h('div.card-head', h('h2', '工作区与镜像'),
          h('div.btn-row',
            overview.initialized ? null : h('button.btn.small.primary', { on: { click: event => init(event.currentTarget) } }, '初始化工作区'),
            buildButton, pullButton)),
        h('div.card-body', h('dl.kv',
          h('dt', '工作区'), h('dd.mono', overview.workspace),
          h('dt', 'Docker'), h('dd', overview.docker ? '已连接 · ' + overview.docker : '未连接'),
          h('dt', '镜像'), imageValue))));
      advanced.append(relayCard(current));

      // Proxy & containers
      if (!values) return;
      const inputs = {};
      const fields = Object.entries(LABELS).map(([key, [label, hint]]) => {
        inputs[key] = h('input', { value: values[key] ?? '', spellcheck: false });
        return h('label.field', h('span', label, hint ? h('span.hint', ' ' + hint) : null), inputs[key]);
      });
      syncPlatform = () => void CF.get('settings').then(next => { inputs.BUILD_PLATFORM.value = next.BUILD_PLATFORM; }).catch(() => undefined);
      const save = h('button.btn.primary.small', { on: { click: () => CF.busy(save, async () => {
        await CF.api('PUT', 'settings', Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.trim()])));
        CF.toast('已保存，重启项目后生效');
        await CF.app.refreshOverview();
      }) } }, '保存');
      advanced.append(h('div.card',
        h('div.card-head', h('h2', '代理与容器'), save),
        h('div.card-body', h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 18px' }, fields))));
    },
  };
})();
