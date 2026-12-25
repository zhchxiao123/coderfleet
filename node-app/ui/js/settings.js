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
    IMAGE_SOURCE: ['镜像下载来源', '支持仓库名、带标签或摘要的完整镜像引用'],
    PROJECTS_ROOT: ['新项目放在哪', '新建空仓库或克隆的项目放在这个目录下（后端所在的机器上）'],
  };


  /**
   * How every part of this page is laid out (also 手机和其他电脑 and 机器助手, whose files load before this one and
   * call these when they draw): a section has its title, one line about it and its buttons above its cards; a card
   * is lines of one setting each, what it is on the left and its value or control on the right.
   */
  CF.setting = {
    head: (title, about, ...actions) => h('div.set-head', h('div', h('h2', title), about ? h('p', about) : null), actions.some(Boolean) ? h('div.set-actions', actions) : null),
    section: (title, about, actions, ...body) => h('section.set-section', CF.setting.head(title, about, actions), body),
    row: (label, hint, ...control) => h('div.set-row', h('div.set-label', h('strong', label), hint ? h('small', hint) : null), h('div.set-control', control)),
    label: text => h('div.set-sublabel', text),
  };
  const { section, row } = CF.setting;

  CF.hostBadge = item => item.hostId && item.hostId !== 'local'
    ? h('span.badge', { title: item.reason || item.hostName }, item.reason || item.hostName) : null;

  CF.pickHost = choose => {
    const hosts = (CF.state.overview?.hosts || []).filter(item => !item.revoked);
    if (hosts.length < 2) return false;
    const sheet = CF.sheet({ title: '选择执行机', subtitle: '项目目录、账号和容器都保存在所选机器上。' }, () => h('div.card',
      hosts.map(item => row(item.name, item.reason || item.projectCount + ' 个项目 · ' + item.accountCount + ' 个账号',
        h('button.btn.small', { disabled: !!item.reason, on: { click: () => { sheet.close(); choose(item); } } }, '选择')))));
    return true;
  };

  // Keep each panel mounted, including unsaved inputs and in-flight requests.
  function tabs(prefix, initial, changed) {
    const nav = h('div.set-nav', { role: 'tablist', 'aria-label': '设置分组' });
    const panels = h('div.set-panels');
    const entries = new Map();
    const activate = key => {
      for (const [id, { button, panel }] of entries) {
        button.setAttribute('aria-selected', String(id === key));
        button.tabIndex = id === key ? 0 : -1;
        panel.hidden = id !== key;
      }
    };
    const add = (key, label, ...content) => {
      const id = prefix + '-' + key;
      const panel = h('div.set-panel', { id, role: 'tabpanel', 'aria-labelledby': id + '-tab', hidden: true }, content);
      const button = h('button', { id: id + '-tab', type: 'button', role: 'tab', 'aria-controls': id, on: { click: () => {
        initial = key;
        activate(key);
        changed?.(key);
      } } }, label);
      nav.append(button);
      panels.append(panel);
      entries.set(key, { button, panel });
      activate(entries.has(initial) ? initial : entries.keys().next().value);
      return panel;
    };
    nav.onkeydown = event => {
      const items = [...nav.children];
      const index = items.indexOf(event.target);
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: items.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = items[(next + items.length) % items.length];
      target.focus();
      target.click();
    };
    return { nav, panels, add };
  }

  function browseRoot(item, input) {
    const pick = async () => {
      if (item.id === 'local' && CF.app.isLocal() && CF.transport.pickDirectory) {
        const path = await CF.transport.pickDirectory();
        if (path) input.value = path;
        return;
      }
      const backend = CF.state.backendId;
      const list = h('div.root-list');
      const sheet = CF.sheet({ title: '选择项目父目录', subtitle: item.name + ' · 其他位置可以在设置中手动输入绝对路径。' }, () => list);
      const show = async path => {
        if (backend !== CF.state.backendId) return sheet.close();
        list.textContent = '正在读取…';
        sheet.foot();
        sheet.error('');
        const go = (label, target) => h('button.btn.ghost.small', { on: { click: () => show(target) } }, label);
        try {
          const dir = await CF.get('project-roots?hostId=' + encodeURIComponent(item.id) + '&path=' + encodeURIComponent(path));
          list.replaceChildren(h('div.set-actions', go('主目录', ''), dir.root && go('当前默认目录', dir.root),
            dir.parent && go('上一级', dir.parent)), h('p.mono', dir.path),
            ...dir.directories.map(child => go([CF.icon('folder', 14), child.split('/').pop()], child)));
          if (!dir.selectable) list.append(h('small.hint', '此位置不可选，请进入可写的子目录。'));
          sheet.foot(h('button.btn', { on: { click: sheet.close } }, '取消'),
            h('button.btn.primary', { disabled: !dir.selectable, on: { click: () => { input.value = dir.path; sheet.close(); } } }, '选择此目录'));
        } catch (error) {
          sheet.error(error);
          list.replaceChildren(go('返回主目录', ''));
        }
      };
      await show('');
    };
    return h('button.btn.small', { type: 'button', on: { click: event => CF.busy(event.currentTarget, pick) } }, CF.icon('folder', 14), '浏览');
  }

  const changes = (fields, settings) => Object.fromEntries(Object.entries(fields)
    .filter(([key, field]) => field.value.trim() !== (settings[key] || '')).map(([key, field]) => [key, field.value.trim()]));

  function fleetSettings() {
    const backend = CF.state.backendId;
    const card = h('div.card');
    const button = (title, run) => h('button.btn.small', { on: { click: e => CF.busy(e.currentTarget, run) } }, title);
    const edit = item => {
      const name = h('input', { value: item?.name || '', placeholder: '例如 编译机', autofocus: true });
      const sheet = CF.sheet({ title: item ? '重命名执行机' : '邀请执行机' }, () => h('label.field', '机器名称', name));
      sheet.foot(button(item ? '保存' : '生成加入码', async () => {
        try {
          const result = await CF.api(item ? 'PATCH' : 'POST', item ? 'hosts/' + item.id : 'hosts/invites', { name: name.value.trim() });
          sheet.close();
          if (item) return refresh();
          CF.sheet({ title: '加入当前舰队', subtitle: '在执行机运行 coderfleet-backend host join，输入此后端的 HTTPS 地址和下方加入码。十分钟内可用一次。' },
            () => h('input.mono', { readOnly: true, value: result.code, on: { click: e => e.target.select() } }));
        } catch (error) { sheet.error(error); }
      }));
    };
    const manage = async item => {
      const suffix = '?hostId=' + item.id;
      const settings = await CF.get('settings' + suffix);
      if (backend !== CF.state.backendId) return;
      const fields = {};
      const field = (key, label = LABELS[key][0]) => {
        const value = settings[key] || '';
        const input = fields[key] = key === 'BUILD_PLATFORM'
          ? h('select', [...new Set([value, 'linux/amd64', 'linux/arm64'])].map(v => h('option', { value: v }, v || '默认')))
          : h('input', { value, spellcheck: false });
        input.setAttribute('aria-label', label);
        return h('div.field', h('span', label), key === 'PROJECTS_ROOT' ? h('div.input-row', input, browseRoot(item, input)) : input);
      };
      const layout = tabs('machine', 'project');
      layout.add('project', '项目与网络',
        field('PROJECTS_ROOT', '新项目的默认父目录'),
        h('p.hint', '新建和克隆时在此目录下创建项目文件夹。修改后已有项目保留原位置。'),
        h('div.machine-grid', field('PROXY_HOST'), field('PROXY_HTTP_PORT')),
        h('p.hint', '容器通过 Relay 访问的代理。项目重启后生效。Docker 下载镜像使用执行机自己的网络设置。'));
      const run = (label, route) => button(label, async () => {
        sheet.error('');
        if (backend !== CF.state.backendId) return sheet.close();
        if (Object.keys(changes(fields, settings)).length) return sheet.error('请先保存修改，再执行操作。');
        try {
          const result = await CF.api('POST', route + suffix);
          if (backend !== CF.state.backendId) return;
          if (result.id) CF.operationLog({ ...result, hostId: item.id, hostName: item.name }, label);
          else drawHelper(result);
        } catch (error) { sheet.error(error); }
        finally { CF.activity.refresh(); }
      });
      layout.add('image', '容器镜像',
        field('IMAGE_SOURCE', '镜像下载来源'),
        h('p.hint', '只填仓库名会匹配当前版本，也可指定 :标签 或 @sha256 摘要。'),
        h('div.machine-grid', field('IMAGE_NAME', '保存到这台执行机的镜像名'), field('IMAGE_TAG', '本地标签')),
        field('BUILD_PLATFORM', '构建平台'),
        h('p.hint', '下载会自动匹配执行机的 Docker 架构，并更新构建平台。'),
        h('div.set-actions', run('下载镜像', 'image/pull'), run('构建镜像', 'image/build'), run('下载 Relay', 'relay/image/pull')));
      const helper = h('div.card', row('机器助手', '正在读取…'));
      const drawHelper = value => {
        helper.replaceChildren(row('机器助手', [!value.installed ? '未安装' : value.running ? '运行中' : '已停止', value.version].filter(Boolean).join(' · '),
          !value.installed ? run('安装并启动', 'helper/install') : value.running ? run('停止助手', 'helper/stop') : run('启动助手', 'helper/start'),
          value.installed && value.upgrade ? run('升级助手', 'helper/upgrade') : null));
      };
      layout.add('helper', '机器助手', helper);
      const sheet = CF.sheet({ title: item.name, wide: true,
        subtitle: [item.platform, item.arch, item.docker ? 'Docker ' + item.docker : 'Docker 未就绪'].filter(Boolean).join(' · ') },
        () => h('div.machine-settings', layout.nav, layout.panels));
      void CF.get('helper' + suffix).then(drawHelper).catch(error => helper.replaceChildren(row('机器助手', CF.errorText(error))));
      sheet.foot(button('查看后台任务', () => CF.activitySheet(item.id)), button('关闭', sheet.close),
        h('button.btn.primary', { on: { click: event => CF.busy(event.currentTarget, async () => {
          if (backend !== CF.state.backendId) return sheet.close();
          try {
            const delta = changes(fields, settings);
            if (Object.keys(delta).length) Object.assign(settings, await CF.api('PUT', 'settings' + suffix, delta));
            sheet.error('');
            CF.toast(item.name + ' 的设置已保存');
          } catch (error) { sheet.error(error); }
        }) } }, '保存设置'));
    };
    const refresh = async () => {
      const hosts = await CF.get('hosts');
      if (CF.state.backendId !== backend) return;
      CF.state.overview.hosts = hosts;
      card.replaceChildren(...hosts.filter(item => !item.revoked).map(item => {
        const docker = item.docker ?? (item.id === 'local' ? CF.state.overview.docker : '');
        const image = item.id === 'local' ? CF.state.overview.image : item.image;
        const state = !docker ? 'Docker 未就绪' : !image ? 'Docker 正常' : image.exists ? '镜像就绪' : '缺少镜像';
        const platform = ({ darwin: 'macOS', linux: 'Linux' })[item.platform] || item.platform;
        return row([item.name, h('span.badge' + (item.reason ? '' : '.green'), { title: item.reason }, item.reason ? '离线' : '在线'),
          !item.reason && h('span.badge' + (docker && image?.exists !== false ? '' : '.amber'), { title: image?.name }, state)],
        [platform, item.arch, item.reason || (docker && 'Docker ' + docker),
          item.projectCount + ' 个项目', item.accountCount + ' 个账号'].filter(Boolean).join(' · '),
        button('后台任务', () => CF.activitySheet(item.id)),
        ...(item.id === 'local' ? [button('管理', () => document.getElementById('settings-workspace-tab').click())] : [
          item.reason ? null : button('管理', () => manage(item)), button('改名', () => edit(item)),
          button('撤销', async () => {
            if (!await CF.confirm('撤销 ' + item.name + '？', '保留本机历史和远端目录。撤销后无法再控制该机的容器。', { danger: true, label: '撤销' })) return;
            await CF.api('DELETE', 'hosts/' + item.id);
            await refresh();
          }),
        ]));
      }));
    };
    void refresh().catch(error => { card.textContent = error.message; });
    return section('执行机', '项目和容器在所选执行机上运行。各台机器共用当前后端的对话、领航和定时。', [button('刷新', refresh),
      CF.transport.addSsh ? button('SSH 安装', async () => {
        const result = await CF.addSshBackend(true);
        if (result?.manual) CF.toast('需要手动启动执行机，详见安装日志');
        if (result?.installed) await refresh();
      }) : null, button('邀请执行机', () => edit())], card);
  }

  async function notificationSettings(button) {
    const backend = CF.state.backendId;
    const current = await CF.busy(button, () => CF.get('lead-notifications'));
    if (!current || backend !== CF.state.backendId) return;
    let enabled = current.enabled;
    const toggle = h('button.switch' + (enabled ? '.on' : ''), {
      role: 'switch', 'aria-label': '通过 ntfy 接收锁屏提醒', 'aria-checked': String(enabled),
      on: { click: () => {
        enabled = !enabled;
        toggle.classList.toggle('on', enabled);
        toggle.setAttribute('aria-checked', String(enabled));
      } },
    }, h('span.knob'));
    const status = [current.configured ? '地址已保存' : '尚未配置',
      current.configured && (current.hasToken ? '已设令牌' : '未设令牌'), current.last].filter(Boolean).join(' · ');
    const secret = placeholder => h('input', { type: 'password', autocomplete: 'off', spellcheck: false, placeholder });
    const url = secret(current.configured ? '留空保留原地址' : 'HTTPS 地址，含主题名');
    const token = secret(current.hasToken ? '留空保留原令牌' : '只填令牌本身');
    const sheet = CF.sheet({
      title: '领航通知',
      subtitle: '在手机的 ntfy 应用订阅同一主题。待审批、验收、任务卡住或失败时发送简短提醒，审批仍在 CoderFleet 里处理。',
    }, () => [
      h('div.card', { style: 'margin-bottom:18px' }, row('通过 ntfy 接收锁屏提醒', status, toggle)),
      h('label.field', h('span', '主题地址'), url),
      h('label.field', h('span', '访问令牌（可选）'), token),
      h('p.sheet-note', '请使用私有或随机主题。地址和令牌只保存在后端，更换地址时需重填令牌。'),
    ]);
    const save = h('button.btn.primary', { on: { click: async () => {
      if (backend !== CF.state.backendId) return sheet.error('后端已切换，请重新打开设置');
      save.disabled = true;
      try {
        const input = { enabled };
        if (url.value.trim()) input.url = url.value.trim();
        if (token.value.trim()) input.token = token.value.trim();
        const saved = await CF.api('PUT', 'lead-notifications', input);
        sheet.close();
        CF.toast(saved.enabled ? '已启用领航通知' : '已关闭领航通知');
      } catch (error) { sheet.error(error); }
      finally { save.disabled = false; }
    } } }, '保存');
    sheet.foot(h('button.btn', { on: { click: sheet.close } }, '取消'), save);
  }

  function localeRow(locales, chosen) {
    const labels = new Map([['', '镜像默认'], ...Object.entries(locales)]);
    const button = h('button.btn.small.zone-button', { 'aria-label': '容器语言', on: { click: () => {
      const items = Array.from(labels, ([id, label]) => ({ id, label, hint: id, selected: id === chosen }));
      CF.picker(button, { items, placeholder: '搜索语言或地区代码', onPick: item => {
        if (item.id === chosen) return;
        void CF.busy(button, async () => {
          const saved = await CF.api('PUT', 'settings', { CONTAINER_LOCALE: item.id });
          chosen = saved.CONTAINER_LOCALE;
          button.textContent = labels.get(chosen);
          CF.toast('已保存容器语言，运行中的项目重启容器后生效');
        });
      } });
    } } }, labels.get(chosen) ?? '不支持，请重新选择');
    return row('容器语言', '影响项目终端和容器浏览器。重启容器后生效，旧镜像可能需要更新。', button);
  }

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
  const USE_HINTS = { lead: '处理领航请求', translate: '把回复翻译成中文', titles: '给新对话起标题' };
  const MODEL_FIELDS = [
    ['name', '名称', '在列表里认它用'], ['provider', '接口类型', 'OpenAI 兼容接口也选 openai'], ['model', '模型', '例如 claude-haiku-4-5'],
    ['apiKey', 'API Key', '只存在工作区的 models.conf'], ['baseUrl', 'Base URL（可选）', '私有网关或兼容接口的地址'], ['proxy', '出站代理（可选）', '例如 http://127.0.0.1:10808'],
  ];

  /** The models card: a list, one form for adding or changing one, and which model each use takes. */
  function modelsCard() {
    const body = h('div.set-stack');
    const add = h('button.btn.small', { on: { click: () => edit(null) } }, CF.icon('plus', 13), '添加模型');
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
        return row(label, missing ? '选的模型已删除，换一个' : USE_HINTS[use], select);
      });
      body.replaceChildren(
        h('div.card', models.length ? h('ul.list', models.map(model => h('li.row',
          h('div.row-lead', h('span.row-avatar', CF.icon('spark', 16)), h('div.row-main',
            h('div.row-title', h('span.name', model.name)),
            h('div.row-sub', h('span.path', [model.provider, model.model, model.proxy ? '经代理' : ''].filter(Boolean).join(' · '))))),
          h('div.row-actions',
            h('button.btn.small', { on: { click: () => edit(model) } }, '编辑'),
            h('button.btn.ghost.small', { on: { click: event => remove(model, event.currentTarget) } }, '删除'))))) : h('div.set-empty', '还没有模型。')),
        ...(models.length ? [CF.setting.label('哪件事用哪个模型'), h('div.card', picks)] : []));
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
        // Model edits replace the full record, including the masked key and any cleared optional fields.
        const values = Object.fromEntries(MODEL_FIELDS.map(([key]) => [key, inputs[key].value.trim()]));
        const next = model ? await CF.api('PUT', 'models/' + encodeURIComponent(model.name), values) : await CF.api('POST', 'models', values);
        CF.chat.translationChanged();
        view = next;
        close();
        CF.toast(model ? '已保存' : '已添加 ' + values.name);
      }) } }, model ? '保存' : '添加');
      add.disabled = true;
      body.replaceChildren(h('div.card.set-form',
        h('h3', model ? '编辑 ' + model.name : '添加模型'),
        h('div.set-fields', MODEL_FIELDS.map(([key, label, hint]) =>
          h('label.field', h('span', label), inputs[key], h('small.hint', hint)))),
        h('div.btn-row', h('button.btn.ghost.small', { on: { click: close } }, '取消'), save)));
      inputs.name.focus();
    };
    void CF.get('models').then(draw).catch(CF.fail);
    return section('模型', '领航、翻译和对话标题调用的模型，不占项目账号的额度。', add, body);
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
    const imageValue = h('span.mono', '—');
    const stateValue = h('span', '…');
    const hostValue = h('span', where);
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
    const card = section('Relay', '走 relay 的容器经它出网。它的镜像在后端所在的机器上下载，不经过 relay。', actions,
      h('div.card', row('Goost 镜像', '', imageValue), row('状态', '', stateValue), row('所在机器', '', hostValue)));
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
      const view = CF.state.view;
      const layout = tabs('settings', view.tab || (!overview ? 'connections' : 'general'), key => {
        view.tab = key;
        page.parentElement.scrollTop = 0;
      });
      const page = h('div.page-inner.settings', h('div.page-head', h('h1', '设置')), layout.nav, layout.panels);
      container.replaceChildren(h('div.page', page));
      const general = layout.add('general', '通用');
      const notice = CF.pythonNotice(overview);
      if (notice) general.append(notice);

      // 检查新版本: a backend older than this has no such answer, and then the page says nothing of it.
      const versions = h('div');
      const drawUpdates = () => {
        const updates = CF.updateForApp(CF.state.updates);
        const took = next => { CF.state.updates = next; CF.app.renderRail(); drawUpdates(); };
        versions.replaceChildren(...(updates ? [section('版本', '有新版本时在这里和侧栏提示；下载后自己安装。', [], CF.updateCard(updates, {
          check: button => CF.busy(button, async () => took(await CF.api('POST', 'updates/check'))),
          // Its own setting (UPDATE_CHECK), saved at once: switching it on looks for a new version straight away.
          enable: (control, on) => CF.busy(control, async () => {
            await CF.api('PUT', 'settings', { UPDATE_CHECK: on ? 'on' : 'off' });
            took(await CF.api('POST', 'updates/check'));
          }),
        }))] : []));
      };
      drawUpdates();
      general.append(versions);
      void CF.app.refreshUpdates().then(drawUpdates);

      // Connections
      const current = profiles.find(item => item.id === backendId);
      let bundle = '';
      let appVersion = '';
      try { const info = await CF.transport.bundle?.(); bundle = info?.version || ''; appVersion = info?.app || ''; } catch { /* no bundle in development */ }
      // An SSH backend installed by an older App lacks what this App expects (background tasks, the machine helper…).
      const older = profile => profile.kind === 'ssh' && profile.version && appVersion && CF.newerVersion(appVersion, profile.version);
      const name = h('input', { placeholder: '名称', 'aria-label': '后端名称', maxLength: 100 });
      const url = h('input', { type: 'url', placeholder: 'https://coderfleet.example.com', 'aria-label': '服务地址' });
      const token = h('input', { type: 'password', placeholder: '服务令牌', 'aria-label': '服务令牌', autocomplete: 'off' });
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
        : profile.kind === 'ssh' ? 'SSH · ' + profile.host + (profile.version ? ' · 后端 ' + profile.version : '') : (profile.linked ? '另一台电脑 · ' : '服务地址 · ') + profile.url + (profile.urls?.length > 1 ? ' · 共 ' + profile.urls.length + ' 个地址' : '');
      const reinstall = async (profile, button) => {
        const jobId = await CF.busy(button, () => CF.transport.reinstallSsh(profile.id));
        if (!jobId) return;
        const result = await CF.followJob(jobId, (profile.version && bundle && profile.version !== bundle ? '升级' : '重新安装') + '远程后端', profile.host);
        if (result?.id) await CF.app.loadProfiles(result.id);
      };
      const connSec = section('后端连接', '这台电脑、通过 SSH 管理的远程 Linux 机器，或另一台电脑上的 CoderFleet。', [addLink, addSsh], h('div.card',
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
              // Turns run in containers, so they keep going; the new backend picks them up.
              await CF.transport.restartLocal(profile.id);
              await CF.app.loadProfiles(profile.id);
              CF.toast('后端已重启');
            }) } }, CF.icon('restart', 13), '重启') : null,
            (() => {
              const more = h('button.btn.ghost.icon.small', { title: '更多', 'aria-label': profile.name + ' 更多操作', on: { click: () => CF.menu(more, [
                CF.transport.rename ? { label: '修改名称…', icon: 'edit', run: async () => { if (await CF.editBackendName(profile)) await CF.app.refreshProfiles(); } } : null,
                profile.kind === 'ssh' ? { label: '重启 / 重新安装后端', icon: 'restart', run: () => reinstall(profile, more) } : null,
                profile.linked && CF.transport.setUrls ? { label: '连接地址…', icon: 'link', run: async () => { if (await CF.editBackendUrls(profile)) await CF.app.loadProfiles(backendId); } } : null,
                { label: '移除连接', icon: 'trash', danger: true, run: async () => {
                  if (!await CF.confirm('移除连接 ' + profile.name + '？', '只移除 App 里保存的连接；那台机器上的后端和数据都会保留。', { danger: true, label: '移除' })) return;
                  await CF.transport.remove(profile.id);
                  await CF.app.loadProfiles(profile.id === backendId ? '' : backendId);
                } },
              ].filter(Boolean)) } }, CF.icon('more', 15));
              return more;
            })())))),
        h('details.set-fold',
          h('summary', '用服务地址和令牌添加'),
          h('div.set-remote', name, url, token, addRemote),
          h('p', '用于已经自行部署、通过 HTTPS 提供的后端。令牌保存在系统钥匙串里。'))));
      const connections = layout.add('connections', '连接与配对', connSec);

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
      const zoneRow = row('时区', '整个工作区的：App、手机、命令行显示的时间，定时什么时候跑，容器里的时间，都按它。', zoneButton);
      const displaySec = section('显示', '', null, h('div.card', zoneRow,
        current && overview ? row('领航通知', '通过 ntfy 接收需要你处理的锁屏提醒。',
          h('button.btn.small', { on: { click: event => notificationSettings(event.currentTarget) } }, '配置领航通知')) : null,
        ...(CF.transport?.testNotification ? [
          row('通知', '发一条看看系统通知能不能弹出来。', h('button.btn.small', { on: { click: async () => {
            let result;
            try { result = await CF.transport.testNotification(); } catch (error) { CF.fail(error); return; }
            if (result.ok) CF.toast('已发出，没看到的话请到系统设置的「通知」里允许 CoderFleet');
            else CF.toast('通知没有发出：' + result.error, { error: true, timeout: 8000 });
          } } }, '发一条测试通知')),
        ] : [])));
      general.append(displaySec);

      if (!current || !overview) {
        connections.append(h('div.banner', { style: 'margin-top:20px' }, h('span.banner-icon', CF.icon('server', 16)),
          h('div.text', h('strong', '当前后端未连接'), h('span', '连接并切到可用后端后，才能管理手机配对、模型、机器助手与高级设置。'))));
        return;
      }

      connections.append(CF.mobileCard(current));
      if (overview.hosts) layout.add('fleet', '执行机', fleetSettings());
      layout.add('operations', '后台任务', section('后台任务', '按执行机查看近期操作。点击记录查看日志，关闭窗口后操作会继续。', [CF.activityButton()], CF.activityPanel()));

      // The settings file exists once the workspace is initialized.
      let values;
      if (overview.initialized) { try { values = await CF.get('settings'); } catch (error) { CF.fail(error); } }

      if (overview.containerLocales && values?.CONTAINER_LOCALE !== undefined) {
        zoneRow.after(localeRow(overview.containerLocales, values.CONTAINER_LOCALE));
      }

      if (overview.initialized) layout.add('models', '模型与派活', modelsCard(), CF.dispatchCard());
      layout.add('helper', '机器助手', CF.helperCard());
      const advanced = layout.add('workspace', '工作区与镜像');

      // Workspace & image
      let image = overview.image;
      // These parts follow background operations live; the rest of the page (and what is typed in it) stays.
      const startImage = (button, action) => {
        if (values && Object.keys(changes(inputs, values)).length) return CF.toast('请先保存修改，再执行操作。');
        return action(button);
      };
      const buildButton = overview.initialized && overview.docker ? h('button.btn.small', { on: { click: event => startImage(event.currentTarget, build) } }) : null;
      const pullButton = buildButton ? h('button.btn.small', { on: { click: event => startImage(event.currentTarget, pull) } }) : null;
      const imageValue = h('span');
      // The name and tag are edited in the card below; here only whether it is there (and the name, before there are settings).
      const drawImage = () => imageValue.replaceChildren(...(image ? [...(overview.initialized ? [] : [h('span.mono', image.name), ' · ']), image.exists ? '已就绪' : '还没有'] : ['—']));
      let lastBuild = '';
      // A download sets the image platform: the field below must not keep (and later save) the old one.
      let syncPlatform = () => undefined;
      const drawOperations = operations => {
        if (!page.isConnected && lastBuild) return false;
        operations = operations.filter(op => !op.hostId || op.hostId === 'local');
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
      advanced.append(section('工作区与镜像', '', [
        overview.initialized ? null : h('button.btn.small.primary', { on: { click: event => init(event.currentTarget) } }, '初始化工作区'),
        buildButton, pullButton],
      h('div.card',
        row('工作区', '', h('span.mono', overview.workspace)),
        row('Docker', '', overview.docker ? '已连接 · ' + overview.docker : '未连接'),
        row('镜像', '', imageValue))));
      advanced.append(relayCard(current));

      // Proxy & containers
      if (!values) return;
      const inputs = {};
      const fields = Object.entries(LABELS).map(([key, [label, hint]]) => {
        const value = values[key] ?? '';
        inputs[key] = h('input', { value, spellcheck: false, 'aria-label': label });
        return row(label, hint, inputs[key], key === 'PROJECTS_ROOT' ? browseRoot({ id: 'local', name: current.name }, inputs[key]) : null);
      });
      syncPlatform = () => void CF.get('settings').then(next => {
        if (inputs.BUILD_PLATFORM.value === values.BUILD_PLATFORM) inputs.BUILD_PLATFORM.value = values.BUILD_PLATFORM = next.BUILD_PLATFORM;
      }).catch(() => undefined);
      const saveProxy = button => CF.busy(button, async () => {
        await CF.api('PUT', 'settings', changes(inputs, values));
        CF.toast('已保存，重启项目后生效');
        await CF.app.refreshOverview();
      });
      const save = h('button.btn.primary.small', { on: { click: () => saveProxy(save) } }, '保存');
      const saveBottom = h('button.btn.primary.small', { on: { click: () => saveProxy(saveBottom) } }, '保存代理与容器设置');
      advanced.append(section('代理与容器', '改完点保存，重启项目后生效。', save,
        h('div.card.set-inputs', fields, h('div.set-block', { style: 'display:flex;justify-content:flex-end' }, saveBottom))));
    },
  };
})();
