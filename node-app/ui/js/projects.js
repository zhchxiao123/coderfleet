'use strict';
// Projects page: container state and lifecycle, shells, new project sheet.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const filters = new Map();
  const pending = new Map(); // project → operation label while it runs

  // The overview is a snapshot. Also hear about starts/stops issued on another device.
  const inFlight = ops => (ops || []).filter(op => op.status === 'running' && ['start', 'stop', 'restart', 'create', 'remove'].includes(op.kind));
  CF.activity.subscribe(ops => {
    const { overview, view } = CF.state;
    if (!overview) return;
    const ids = list => inFlight(list).map(op => op.id).join(',');
    const changed = ids(overview.operations) !== ids(ops);
    overview.operations = ops;
    if (changed && view.name === 'projects') void CF.app.refreshProjects();
  });

  const track = async (id, label, operation) => {
    pending.set(id, label);
    CF.app.renderCurrent();
    await CF.trackOperation(operation, id + ' · ' + label, () => void CF.app.refreshProjects());
    pending.delete(id);
    await CF.app.refreshProjects();
  };

  /** Start, stop or restart every container; rows show it as their own operation while it runs. */
  const ALL = {
    start: { label: '启动', title: '启动全部容器？', text: () => '会启动所有已启用项目的容器和 relay，已经在运行的不受影响。' },
    stop: { label: '停止', title: '停止全部容器？', danger: true,
      text: active => (active ? '有 ' + active + ' 个对话正在进行，会被中断。' : '') + '所有项目容器和 relay 都会停下，容器保留，里面装过的软件还在。' },
    restart: { label: '重启', title: '重启全部容器？', danger: true,
      text: active => (active ? '有 ' + active + ' 个对话正在进行，会被中断。' : '') + '所有容器先停下再启动，环境变量和挂载目录的修改随之生效。' },
  };
  const site = item => item.hostId || 'local';
  const applies = (op, project) => site(op) === site(project) && (op.target === project.id || op.target === '全部容器');
  const all = async (action, button, host, prefix) => {
    const { label, title, text, danger = false } = ALL[action];
    const active = CF.state.conversations.filter(item => site(item) === host.id && ['starting', 'running'].includes(item.status)).length;
    if (!await CF.confirm(prefix + title, text(active), { danger, label: '全部' + label })) return;
    const operation = await CF.busy(button, () => CF.api('POST', 'containers/' + action + (host.id === 'local' ? '' : '?hostId=' + encodeURIComponent(host.id))));
    if (!operation) return;
    const affected = { start: item => item.active && item.state !== 'running', stop: item => item.state === 'running', restart: item => item.active || item.state === 'running' }[action];
    const ids = CF.state.projects.filter(item => site(item) === host.id && item.runtime === 'container' && affected(item)).map(item => item.id);
    for (const id of ids) pending.set(id, label);
    CF.app.renderCurrent();
    await CF.trackOperation(operation, prefix + '全部容器 · ' + label, () => void CF.app.refreshProjects());
    for (const id of ids) pending.delete(id);
    await CF.app.refreshProjects();
  };

  // The remote picker uses the same bounded server API as the phone. No host dialog.
  function pickRemote(onChoose, host) {
    const list = h('div');
    const sheet = CF.sheet({ title: '选择服务器目录' }, () => list);
    const stack = [];
    const show = async path => {
      sheet.error('');
      sheet.foot();
      list.replaceChildren(h('div.hint', '正在读取…'));
      try {
        const current = await CF.get('project-directories?path=' + encodeURIComponent(path) + (host ? '&hostId=' + host.id : ''));
        sheet.foot(h('button.btn', { on: { click: sheet.close } }, '取消'),
          h('button.btn.primary', { on: { click: () => { onChoose(current.path); sheet.close(); } } }, '选择'));
        const entry = (label, run) => h('button.btn.ghost', { on: { click: run } }, CF.icon('folder', 14), label);
        list.replaceChildren(h('p.mono', current.path), stack.length ? entry('上一级', () => show(stack.pop())) : null,
          ...current.directories.map(child => h('div', entry(child, () => { stack.push(current.path); show(child); }))));
      } catch (error) { list.replaceChildren(); sheet.error(error); }
    };
    void show('');
  }

  /** The 需要处理 card: one row per thing to fix, nothing at all when there is none. */
  const attentionCard = items => {
    if (!items.length) return null;
    const avatar = (letter, type, status) => h('span.row-avatar' + (type ? '.' + type : ''), letter.slice(0, 1).toUpperCase(), h('span.status.' + status));
    const row = item => {
      if (item.kind === 'account') {
        const { account, uses } = item;
        const env = account.auth === 'env';
        return h('li.row',
          h('div.row-lead', avatar(account.name, account.type, 'waiting'),
            h('div.row-main', h('div.row-title', h('span.name', account.name), CF.typeBadge(account.type, account.typeLabel)),
              h('div.row-sub', h('span', env ? '还没配置' : '还没登录'), h('span.sep'), h('span', uses ? uses + ' 个项目要用它' : '没有项目在用')))),
          h('div.row-actions', h('button.btn.small', { on: { click: () => env ? CF.accounts.editEnv(account) : CF.accounts.login(account.name) } },
            CF.icon(env ? 'key' : 'user', 13), env ? '配置' : '登录')));
      }
      const { project, operation } = item;
      const failed = item.kind === 'failed';
      const reason = failed ? (operation.error || operation.lastLine || '').split('\n')[0] : '';
      const retry = h('button.btn.small', { on: { click: async event => {
        const path = failed ? 'start' : 'restart';
        const next = await CF.busy(event.currentTarget, () => CF.api('POST', 'projects/' + project.id + '/' + path));
        if (next) void track(project.id, failed ? '启动' : '重启', next);
      } } }, CF.icon(failed ? 'play' : 'restart', 12), failed ? '重试' : '重启');
      return h('li.row',
        h('div.row-lead', avatar(project.name, project.type, 'failed'),
          h('div.row-main', h('div.row-title', h('span.name', project.name)),
            h('div.row-sub', h('span', failed ? CF.operationLabel(operation).split(' ')[0] + '失败' : project.state === 'dead' ? '容器出错停下了' : '容器一直在重启'),
              reason ? h('span.sep') : null, reason ? h('span.reason', { title: operation.error || reason }, reason) : null))),
        h('div.row-actions',
          failed ? h('button.btn.small.ghost', { on: { click: () => CF.operationLog(operation, CF.operationLabel(operation)) } }, '日志') : null, retry));
    };
    return h('div.card.needs-fix', h('div.card-head', h('h2', '需要处理', h('span.badge.amber', String(items.length)))), h('ul.list', ...items.map(row)));
  };

  CF.projects = {
    canBrowse(project) {
      return project?.runtime === 'container' && !project.reason && project.active && project.state === 'running' && !pending.has(project.id)
        && !inFlight(CF.state.overview?.operations).some(op => applies(op, project));
    },
    /**
     * What the projects page asks the owner to fix: projects whose last create/start/restart failed or whose
     * container Docker gave up on, then accounts nobody can use yet (most used first). A container that is
     * only stopped is not on it: the list below says so and starts it. `operations`: newest first;
     * `containers`: whether the container states are known; `busy(id)`: an operation of the page runs on it.
     */
    attention({ projects, accounts, operations, containers = true, busy = () => '' }) {
      const latest = new Map();
      for (const op of operations || []) if (['create', 'start', 'restart'].includes(op.kind) && !latest.has(op.target)) latest.set(op.target, op);
      const broken = projects.filter(item => (containers || site(item) !== 'local') && !item.reason && item.active && item.state !== 'running' && !busy(item.id) && latest.get(item.id)?.status !== 'running').flatMap(project => {
        const operation = latest.get(project.id);
        if (operation?.status === 'failed') return [{ kind: 'failed', project, operation }];
        return ['dead', 'restarting'].includes(project.state) ? [{ kind: 'broken', project }] : [];
      });
      const blocked = accounts.filter(account => !account.reason && !CF.accounts.available(account)).map(account => ({ kind: 'account', account,
        uses: projects.filter(item => item.active && (item.accounts || [{ name: item.account }]).some(entry => entry.name === account.name)).length }));
      return [...broken, ...blocked.sort((left, right) => right.uses - left.uses)];
    },

    async start(id, button) {
      const operation = await CF.busy(button, () => CF.api('POST', 'projects/' + id + '/start'));
      if (operation) await track(id, '启动', operation);
    },

    /** The project's shell, in the panel under the page (terminal.js). */
    terminal(id) { CF.dock.show(id, { start: true }); },

    /** A line for binding Antigravity next to another account: the project's image may not carry its CLI. */
    agyNote(names, added) {
      const fresh = names.slice(1).filter(name => added.includes(name));
      return fresh.some(name => CF.state.accounts.find(item => item.name === name)?.type === 'antigravity')
        ? 'Antigravity 要项目镜像里装有 agy，没装的话它的对话会直接失败。' : '';
    },

    /** Keep selection order. Any checked account can be removed, including the first. */
    accountChoice(accounts, chosen) {
      const list = h('div.account-choice');
      const render = () => {
        const picked = chosen.map(name => accounts.find(item => item.name === name)).filter(Boolean);
        list.replaceChildren(...accounts.map(item => {
          const on = chosen.includes(item.name);
          const why = on ? ''
            : picked.some(other => other.type === item.type) ? '每种账号只能选一个'
              : picked.some(other => other.proxy !== item.proxy) ? '代理设置和已选的账号不一样' : '';
          const box = h('input', { type: 'checkbox', checked: on, disabled: Boolean(why), on: { change: () => {
            if (box.checked) chosen.push(item.name); else chosen.splice(chosen.indexOf(item.name), 1);
            render();
          } } });
          return h('label.check' + (why ? '.off' : ''), { title: why }, box, CF.typeBadge(item.type, item.typeLabel), h('span.name', item.name),
            why ? h('span.hint', why) : null);
        }));
      };
      render();
      return list;
    },

    create(host) {
      if (!host && CF.pickHost?.(CF.projects.create)) return;
      const accounts = CF.state.accounts.filter(item => item.runtime === 'container' && (item.hostId || 'local') === (host?.id || 'local'));
      if (!accounts.length) {
        CF.toast('先添加一个账号', { action: { label: '去添加', run: () => { CF.app.go({ name: 'accounts' }); CF.accounts.create(host); } } });
        return;
      }
      // Three ways, one request (project-create.ts on the backend checks them all before anything changes):
      // a directory already there, a public HTTPS repository cloned, or an empty Git repository from scratch.
      let mode = 'existing';
      const local = CF.app.isLocal() && (!host || host.id === "local");
      const backend = host?.name || CF.state.profiles.find(item => item.id === CF.state.backendId)?.name || '后端';
      const slug = text => text.replace(/[?#].*$/, '').replace(/\.git\/?$/i, '').split(/[\\/]/).filter(Boolean).pop()?.replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() ?? '';
      const name = h('input', { placeholder: '例如 my-app', autofocus: true, spellcheck: false });
      let named = false;
      name.addEventListener('input', () => { named = Boolean(name.value); });
      const chosen = [(accounts.find(CF.accounts.available) || accounts[0]).name];
      const path = h('input', { spellcheck: false });
      const url = h('input', { placeholder: 'https://github.com/owner/repo.git', spellcheck: false });
      url.addEventListener('input', () => { if (!named) { name.value = slug(url.value.trim()); render(); } });
      const start = h('input', { type: 'checkbox', checked: true });
      const commit = h('input', { type: 'checkbox' });
      // Where a cloned or new project goes unless a directory is given: 新项目放在哪 in 设置.
      let root = '~/coderfleet-projects';
      void CF.get(host ? 'settings?hostId=' + host.id : 'settings').then(settings => { if (settings.PROJECTS_ROOT) { root = settings.PROJECTS_ROOT; render(); } }).catch(() => undefined);
      const setPath = chosen => {
        if (!chosen) return;
        path.value = chosen;
        if (!named && mode !== 'clone') name.value = slug(chosen);
        render();
      };
      path.addEventListener('input', () => { if (!named && mode !== 'clone') name.value = slug(path.value); });
      const pick = h('button.btn', { type: 'button', on: { click: async () => {
        if (local && CF.transport.pickDirectory) setPath(await CF.transport.pickDirectory());
        else pickRemote(setPath, host);
      } } }, '选择…');
      const modes = [['existing', '已有目录'], ['clone', '克隆仓库'], ['init', '新建空仓库']];
      const tabs = h('div.segmented', modes.map(([value, label]) => h('button' + (value === mode ? '.on' : ''), { type: 'button', on: { click: () => { mode = value; if (!named) name.value = slug(mode === 'clone' ? url.value : path.value); render(); } } }, label)));
      const urlField = h('label.field', h('span', '仓库地址', h('span.hint', ' 只支持公开的 https:// 地址')), url);
      const pathHint = h('span.hint');
      const pathField = h('div.field', h('span', '项目目录', pathHint), h('div.input-row', path, pick));
      const where = h('div.hint');
      const startCheck = h('label.check', start, '创建后立即启动容器');
      const commitCheck = h('label.check', commit, '顺便建一个空的初始提交（这样马上能开独立分支）');
      const render = () => {
        for (const [index, button] of [...tabs.children].entries()) button.classList.toggle('on', modes[index][0] === mode);
        urlField.hidden = mode !== 'clone';
        startCheck.hidden = mode !== 'existing';
        commitCheck.hidden = mode !== 'init';
        pathHint.textContent = mode === 'existing' ? '' : ' 可不填：放在 ' + root + '/<项目名>';
        path.placeholder = mode === 'existing' ? (local ? '/Users/you/code/my-app' : '/home/you/code/my-app') : root + '/' + (name.value.trim() || '<项目名>');
        where.textContent = [local ? '' : '目录都在「' + backend + '」那台机器上，不是这台电脑。',
          mode === 'existing' ? '' : '只在那台机器上建仓库：不建远程仓库，不推送。'].filter(Boolean).join('');
        where.hidden = !where.textContent;
      };
      name.addEventListener('input', render);
      render();
      const sheet = CF.sheet({ title: '新建项目', subtitle: '项目目录会挂载到账号容器的 /workspace。' }, () => [
        h('div.field', h('span', '怎么建'), tabs),
        urlField,
        h('label.field', h('span', '项目名', h('span.hint', ' 字母、数字和连字符')), name),
        h('div.field', h('span', '账号', accounts.length > 1 ? h('span.hint', ' 可以选几个不同类型的，对话时再挑') : null), CF.projects.accountChoice(accounts, chosen)),
        pathField,
        startCheck, commitCheck, where,
      ]);
      const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
        sheet.error('');
        try {
          if (!chosen.length) { sheet.error('至少选择一个账号'); return; }
          const result = await CF.api('POST', 'projects', { hostId: host?.id, name: name.value.trim(), accounts: chosen, mode, path: path.value.trim(),
            ...(mode === 'clone' ? { url: url.value.trim() } : {}), ...(mode === 'init' ? { commit: commit.checked } : {}), start: mode !== 'existing' || start.checked });
          sheet.close();
          filters.delete(CF.state.backendId);
          const note = CF.projects.agyNote(chosen, chosen);
          if (note) CF.toast(note);
          await CF.app.refreshProjects();
          if (result.operation) void track(result.name, mode === 'existing' ? '启动' : '创建', result.operation);
        } catch (error) { sheet.error(error); }
      }) } }, '创建');
      sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), save);
    },

    /**
     * Edits the project's environment variables (projects/<name>/env, shared with the
     * old Web UI). They reach the container when it is recreated, so a running
     * project can be restarted straight from here.
     */
    async env(project) {
      let values, revision;
      try { ({ vars: values, revision } = await CF.get('projects/' + encodeURIComponent(project.id) + '/env')); } catch (error) { CF.fail(error); return; }
      const secret = key => /KEY|TOKEN|SECRET|PASSWORD/i.test(key);
      const rows = h('div.env-rows');
      const addRow = (key = '', value = '') => {
        const keyInput = h('input.mono', { value: key, placeholder: 'NAME', spellcheck: false, autocomplete: 'off' });
        const valueInput = h('input.mono', { value, placeholder: '值', spellcheck: false, autocomplete: 'off', type: secret(key) ? 'password' : 'text' });
        keyInput.addEventListener('input', () => { if (secret(keyInput.value)) valueInput.type = 'password'; });
        const reveal = h('button.icon-btn', { title: '显示/隐藏', on: { click: () => { valueInput.type = valueInput.type === 'password' ? 'text' : 'password'; } } }, CF.icon('eye', 13));
        const row = h('div.env-row', keyInput, valueInput, reveal,
          h('button.icon-btn', { title: '删除', on: { click: () => { row.remove(); if (!rows.children.length) addRow(); } } }, CF.icon('x', 13)));
        rows.append(row);
        return keyInput;
      };
      for (const [key, value] of Object.entries(values)) addRow(key, value);
      if (!Object.keys(values).length) addRow();
      const running = project.state === 'running';
      const sheet = CF.sheet({ title: project.name + ' · 环境变量', subtitle: '容器里的环境变量，优先于账号的同名变量。保存后重启项目才生效；和原 Web 界面共用同一份配置。', wide: true }, () => [
        h('div.env-head', h('span', '变量名'), h('span', '值')), rows,
        h('button.btn.ghost.small', { on: { click: () => addRow().focus() } }, CF.icon('plus', 13), '添加变量'),
      ]);
      const collect = () => {
        const vars = Object.create(null);
        for (const row of rows.querySelectorAll('.env-row')) {
          const [keyInput, valueInput] = row.querySelectorAll('input');
          const key = keyInput.value.trim();
          if (!key && !valueInput.value) continue;
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error('变量名只能用字母、数字和下划线，且不能以数字开头：' + (key || '（空）'));
          if (key in vars) throw new Error('变量名重复：' + key);
          vars[key] = valueInput.value;
        }
        return vars;
      };
      const save = async restart => {
        let vars;
        try { vars = collect(); } catch (error) { sheet.error(error.message); return; }
        try { await CF.api('PUT', 'projects/' + encodeURIComponent(project.id) + '/env', { vars, revision }); }
        catch (error) { sheet.error(error); return; }
        sheet.close();
        if (!restart) { CF.toast(running ? '已保存，重启项目后生效' : '已保存，启动项目时生效'); return; }
        const operation = await CF.api('POST', 'projects/' + project.id + '/restart');
        if (operation) void track(project.id, '重启', operation);
      };
      const saveOnly = h('button.btn', { on: { click: () => CF.busy(saveOnly, () => save(false)) } }, '保存');
      const saveRestart = running ? h('button.btn.primary', { on: { click: () => CF.busy(saveRestart, () => save(true)) } }, '保存并重启') : null;
      sheet.foot(h('button.btn.ghost', { on: { click: () => sheet.close() } }, '取消'), saveOnly, saveRestart);
      if (!running) saveOnly.classList.add('primary');
    },

    /**
     * Which accounts the project holds (ACCOUNT and SECONDARY_ACCOUNTS in projects.conf). An added account
     * is in the container once it is recreated; conversations of a removed one stay, to read.
     */
    accounts(project) {
      const chosen = project.accounts.map(item => item.name);
      const running = project.state === 'running';
      const sheet = CF.sheet({ title: project.name + ' · 账号', subtitle: '至少选择一个账号，每种类型最多一个。换账号后重启项目生效，原有对话记录会保留。' }, () => [
        CF.projects.accountChoice(CF.state.accounts.filter(item => item.runtime === 'container' && (item.hostId || 'local') === (project.hostId || 'local')), chosen),
      ]);
      const save = async restart => {
        sheet.error('');
        if (!chosen.length) { sheet.error('至少选择一个账号'); return; }
        try { await CF.api('PUT', 'projects/' + project.id + '/accounts', { accounts: chosen }); } catch (error) { sheet.error(error); return; }
        sheet.close();
        await Promise.all([CF.app.refreshProjects(), CF.app.refreshConversations()]);
        const note = CF.projects.agyNote(chosen, chosen.filter(name => !project.accounts.some(item => item.name === name)));
        if (!restart) { CF.toast((running ? '已保存，重启项目后生效' : '已保存，启动项目时生效') + (note ? '。' + note : '')); return; }
        if (note) CF.toast(note);
        const operation = await CF.api('POST', 'projects/' + project.id + '/restart');
        if (operation) void track(project.id, '重启', operation);
      };
      const saveOnly = h('button.btn', { on: { click: () => CF.busy(saveOnly, () => save(false)) } }, '保存');
      const saveRestart = running ? h('button.btn.primary', { on: { click: () => CF.busy(saveRestart, () => save(true)) } }, '保存并重启') : null;
      sheet.foot(h('button.btn.ghost', { on: { click: () => sheet.close() } }, '取消'), saveOnly, saveRestart);
      if (!running) saveOnly.classList.add('primary');
    },

    /**
     * Lets the project's tasks run the machine helper's listed commands on the
     * backend's machine, or takes that away (HELPER_ACCESS in projects.conf).
     */
    async helper(project) {
      const on = project.helper === 'command';
      if (!on && !await CF.confirm('允许 ' + project.name + ' 的任务操作这台机器？',
        '任务可以通过机器助手运行你在规则里列出的命令，目录限制在项目目录里；规则要求确认的命令会先问你。对之后开始的任务生效。' + CF.helperAgents(), { label: '允许' })) return;
      try { await CF.api('PUT', 'projects/' + project.id + '/helper', { access: on ? 'off' : 'command' }); }
      catch (error) { CF.fail(error); return; }
      await CF.app.refreshProjects();
      CF.toast(on ? '已关闭，正在运行的任务也用不了了' : '已允许。机器助手在「设置」里安装和启动');
    },

    /**
     * 统一交付: the project's default integration branch (MERGE_BRANCH), where 领航's branch work is merged when the user
     * names no target. Empty: its main line, and 领航 asks first when something else is checked out.
     */
    mergeBranch(project) {
      const input = h('input.mono', { value: project.mergeBranch || '', placeholder: '例如 main；空着就按主线', spellcheck: false, autocomplete: 'off' });
      const sheet = CF.sheet({ title: project.name + ' · 默认集成分支', subtitle: '领航派的独立分支任务，你没说合到哪时就合到这里。空着：项目检出的是主线就合到主线，检出别的分支时领航先问你。' }, () => [input]);
      const save = async () => {
        sheet.error('');
        try { await CF.api('PUT', 'projects/' + project.id + '/merge-branch', { branch: input.value.trim() }); } catch (error) { sheet.error(error); return; }
        sheet.close();
        await CF.app.refreshProjects();
        CF.toast(input.value.trim() ? '以后领航的分支任务默认合到 ' + input.value.trim() : '已清除，按主线；有歧义时先问你');
      };
      const button = h('button.btn.primary', { on: { click: () => CF.busy(button, save) } }, '保存');
      sheet.foot(h('button.btn.ghost', { on: { click: () => sheet.close() } }, '取消'), button);
      input.focus();
    },

    /**
     * Edits the extra host directories in the project's container (EXTRA_MOUNTS in
     * projects.conf, shared with the old Web UI). Like the environment, they reach the
     * container when it is recreated.
     */
    mounts(project) {
      const rows = h('div.env-rows');
      const addRow = (spec = '') => {
        const parts = spec.split(':');
        const host = h('input.mono', { value: parts[0] || '', placeholder: '这台机器上的目录', spellcheck: false, autocomplete: 'off' });
        const target = h('input.mono', { value: parts[1] || '', placeholder: '容器里的路径，例如 /data', spellcheck: false, autocomplete: 'off' });
        const readOnly = h('input', { type: 'checkbox', checked: parts[2] === 'ro' });
        const pick = CF.transport.pickDirectory && CF.app.isLocal() ? h('button.icon-btn', { title: '选择目录…', on: { click: async () => {
          const chosen = await CF.transport.pickDirectory();
          if (!chosen) return;
          host.value = chosen;
          if (!target.value) target.value = '/' + chosen.split(/[\\/]/).filter(Boolean).pop();
        } } }, CF.icon('folder', 13)) : h('span');
        const row = h('div.env-row.mount-row', host, target, h('label.check', { title: '容器里只能读，不能改' }, readOnly, '只读'), pick,
          h('button.icon-btn', { title: '删除', on: { click: () => { row.remove(); if (!rows.children.length) addRow(); } } }, CF.icon('x', 13)));
        rows.append(row);
        return host;
      };
      for (const spec of project.mounts || []) addRow(spec);
      if (!rows.children.length) addRow();
      const running = project.state === 'running';
      const sheet = CF.sheet({ title: project.name + ' · 挂载目录', subtitle: '把这台机器上的其他目录也放进项目容器。项目目录本身已经在 /workspace。保存后重启项目才生效。', wide: true }, () => [
        h('div.env-head.mount-head', h('span', '机器上的目录'), h('span', '容器里的路径')), rows,
        h('button.btn.ghost.small', { on: { click: () => addRow().focus() } }, CF.icon('plus', 13), '添加目录'),
      ]);
      const collect = () => [...rows.querySelectorAll('.env-row')].flatMap(row => {
        const [host, target, readOnly] = [...row.querySelectorAll('input')];
        const from = host.value.trim(); const to = target.value.trim();
        if (!from && !to) return [];
        if (!from || !to) throw new Error('每一行都要填机器上的目录和容器里的路径');
        return [from + ':' + to + (readOnly.checked ? ':ro' : '')];
      });
      const save = async restart => {
        sheet.error('');
        let mounts;
        try { mounts = collect(); } catch (error) { sheet.error(error.message); return; }
        try { await CF.api('PUT', 'projects/' + project.id + '/mounts', { mounts }); } catch (error) { sheet.error(error); return; }
        sheet.close();
        await CF.app.refreshProjects();
        if (!restart) { CF.toast(running ? '已保存，重启项目后生效' : '已保存，启动项目时生效'); return; }
        const operation = await CF.api('POST', 'projects/' + project.id + '/restart');
        if (operation) void track(project.id, '重启', operation);
      };
      const saveOnly = h('button.btn', { on: { click: () => CF.busy(saveOnly, () => save(false)) } }, '保存');
      const saveRestart = running ? h('button.btn.primary', { on: { click: () => CF.busy(saveRestart, () => save(true)) } }, '保存并重启') : null;
      sheet.foot(h('button.btn.ghost', { on: { click: () => sheet.close() } }, '取消'), saveOnly, saveRestart);
      if (!running) saveOnly.classList.add('primary');
    },

    /**
     * The project's own image: its name (IMAGE in projects.conf) and the Dockerfile it is
     * built from. Without a name the container runs the shared image.
     */
    async image(project) {
      let current;
      try { current = await CF.api('GET', 'projects/' + project.id + '/image'); } catch (error) { CF.fail(error); return; }
      const running = project.state === 'running';
      const name = h('input.mono', { value: current.image, placeholder: '留空：用共享镜像 ' + current.shared, spellcheck: false, autocomplete: 'off' });
      const dockerfile = h('textarea.mono', { rows: 12, spellcheck: false, placeholder: 'FROM ' + current.shared + '\nRUN apt-get update && apt-get install -y …', value: current.dockerfile });
      const sheet = CF.sheet({ title: project.name + ' · 镜像', subtitle: '这个项目的容器用哪个镜像。可以填一个本机已有的镜像，也可以在下面写 Dockerfile 构建一个；改了镜像要重启项目才生效。', wide: true }, () => [
        h('label.field', h('span', '镜像名', current.image && !current.exists ? h('span.hint', ' 本机还没有这个镜像') : null), name),
        h('label.field', h('span', 'Dockerfile', h('span.hint', ' 建议从共享镜像开始；不填镜像名时构建为 ' + current.suggested)), dockerfile),
      ]);
      const save = async after => {
        sheet.error('');
        try { await CF.api('PUT', 'projects/' + project.id + '/image', { image: name.value.trim(), dockerfile: dockerfile.value }); } catch (error) { sheet.error(error); return; }
        if (after === 'build') {
          let operation;
          try { operation = await CF.api('POST', 'projects/' + project.id + '/image/build'); } catch (error) { sheet.error(error); return; }
          sheet.close();
          CF.operationLog(operation, project.name + ' · 构建镜像');
          CF.activity.refresh();
          return;
        }
        sheet.close();
        await CF.app.refreshProjects();
        if (after !== 'restart') { CF.toast(running ? '已保存，重启项目后生效' : '已保存，启动项目时生效'); return; }
        const operation = await CF.api('POST', 'projects/' + project.id + '/restart');
        if (operation) void track(project.id, '重启', operation);
      };
      const saveOnly = h('button.btn', { on: { click: () => CF.busy(saveOnly, () => save('')) } }, '保存');
      const saveRestart = running ? h('button.btn', { on: { click: () => CF.busy(saveRestart, () => save('restart')) } }, '保存并重启') : null;
      const saveBuild = h('button.btn.primary', { on: { click: () => {
        if (!dockerfile.value.trim()) { sheet.error('先写 Dockerfile 再构建'); return; }
        void CF.busy(saveBuild, () => save('build'));
      } } }, '保存并构建');
      sheet.foot(h('button.btn.ghost', { on: { click: () => sheet.close() } }, '取消'), saveOnly, saveRestart, saveBuild);
    },

    mount(container) {
      const { projects, overview } = CF.state;
      const current = inFlight(overview?.operations);
      const byId = new Map(projects.map(item => [item.id, item]));
      const busyFor = id => {
        const op = current.find(item => applies(item, byId.get(id)));
        return pending.get(id) || (op ? CF.operationLabel(op) : '');
      };
      const banners = [];
      const fleet = overview?.hosts?.some(item => item.id !== 'local' && !item.revoked);
      const localProjects = projects.some(item => site(item) === 'local');
      if (overview && !overview.docker && fleet) {
        if (localProjects) banners.push(h('div.banner', h('div.text', h('strong', '本机 Docker 未连接'), h('span', '远端项目使用各自执行机上的 Docker。'))));
      } else if (overview && !overview.docker) banners.push(h('div.banner', h('span.banner-icon', CF.icon('box', 16)), h('div.text', h('strong', '连不上 Docker'), h('span', '请先启动 Docker Desktop 或 OrbStack。'))));
      else if (overview && !overview.initialized) banners.push(CF.settings.initBanner());
      else if (overview?.image && !overview.image.exists) banners.push(CF.settings.imageBanner());

      const row = project => {
        const busy = busyFor(project.id);
        const running = project.state === 'running';
        // A project on a local account (left from the Python version): no container, so nothing here starts or configures it.
        const managed = project.runtime === 'container';
        const stateText = managed ? CF.stateText(project.state) : '本机账号，不在容器里';
        const act = (path, label) => async event => {
          if (path === 'stop' || path === 'restart') {
            const active = CF.state.conversations.filter(c => c.projectId === project.id && ['starting', 'running'].includes(c.status)).length;
            if (!await CF.confirm(label + ' ' + project.name + '？', '这会中断运行中的任务。' + (active ? '有 ' + active + ' 个对话正在进行。' : ''), { danger: true, label })) return;
          }
          const operation = await CF.busy(event.currentTarget, () => CF.api('POST', 'projects/' + project.id + '/' + path));
          if (operation) void track(project.id, label, operation);
        };
        const menuButton = h('button.btn.ghost.icon.small', { title: '更多', 'aria-label': project.name + ' 更多操作', on: { click: () => CF.menu(menuButton, [
          project.chat ? { label: CF.pins.has(project.id) ? '取消置顶' : '置顶项目', icon: 'pin', run: () => CF.togglePin(project.id) } : null,
          running && !busy ? { label: '停止容器', icon: 'stop', run: () => act('stop', '停止')({ currentTarget: menuButton }) } : null,
          running && !busy ? { label: '重启容器', icon: 'restart', run: () => act('restart', '重启')({ currentTarget: menuButton }) } : null,
          ...(managed ? [
            '-',
            project.accounts ? { label: '账号…', icon: 'user', run: () => CF.projects.accounts(project) } : null,
            { label: '环境变量…', icon: 'key', run: () => CF.projects.env(project) },
            { label: '挂载目录…', icon: 'folder', run: () => CF.projects.mounts(project) },
            { label: '镜像…', icon: 'box', run: () => CF.projects.image(project) },
            { label: project.helper === 'command' ? '关闭机器操作' : '允许机器操作…', icon: 'terminal', run: () => CF.projects.helper(project) },
          ] : []),
          { label: '默认集成分支…' + (project.mergeBranch ? '（' + project.mergeBranch + '）' : ''), icon: 'fork', run: () => CF.projects.mergeBranch(project) },
          { label: project.active ? '停用项目' : '启用项目', run: () => CF.busy(null, async () => {
            await CF.api('POST', 'projects/' + project.id + '/' + (project.active ? 'disable' : 'enable'));
            await CF.app.refreshProjects();
          }) },
          '-',
          { label: '删除项目', icon: 'trash', danger: true, run: async () => {
            if (!await CF.confirm('删除项目 ' + project.name + '？', (managed ? '会删除它的容器并从配置里移除。' : '会从配置里移除。') + '项目目录和账号数据都会保留。', { danger: true, label: '删除' })) return;
            const operation = await CF.busy(null, () => CF.api('DELETE', 'projects/' + project.id));
            if (operation) void track(project.id, '删除', operation);
          } },
        ].filter(Boolean)) } }, CF.icon('more', 15));
        // One contextual action: talk when the container runs, otherwise start it.
        const primary = busy ? h('button.btn.small', { disabled: true }, h('span.spinner'), busy + '中')
          : running && project.active && project.chat ? h('button.btn.small', { on: { click: () => CF.app.go({ name: 'chat', projectId: project.id }) } }, CF.icon('chat', 13), '对话')
            : running || !managed ? null
              : h('button.btn.small.soft', { disabled: !project.active, title: project.active ? '' : '项目已停用，在「更多」里启用', on: { click: act('start', '启动') } }, CF.icon('play', 11), '启动');
        return h('li.row',
          h('div.row-lead',
            h('span.row-avatar.' + project.type, project.name.slice(0, 1).toUpperCase(),
              h('span.status' + (busy ? '.busy' : running ? '.running' : ''), { title: stateText })),
            h('div.row-main',
              h('div.row-title', h('span.name', project.name), CF.hostBadge?.(project), CF.pins.has(project.id) ? h('span.pin-mark', { title: '已置顶' }, CF.icon('pin', 12)) : null, ...(project.accounts || [project]).map(item => CF.typeBadge(item.type, item.typeLabel)), project.active ? null : h('span.badge', '已停用')),
              h('div.row-sub', h('span', busy ? busy + '中…' : stateText), h('span.sep'), h('span', { title: (project.accounts || []).map(item => item.name).join('、') }, project.accounts?.length > 1 ? project.accounts.length + ' 个账号' : project.account),
                h('span.sep'), h('span.path', { title: project.path }, CF.shortPath(project.path))))),
          project.reason ? h('div.hint', project.reason) : h('div.row-actions',
            running ? h('button.btn.small.icon', { title: '终端', 'aria-label': '终端', on: { click: () => CF.projects.terminal(project.id) } }, CF.icon('terminal', 14)) : null,
            primary, menuButton));
      };

      const running = projects.filter(item => item.state === 'running').length;
      const containers = projects.filter(item => item.runtime === 'container');
      // A bulk route always targets one machine. Never default a remote action to the controller.
      const actions = [];
      for (const host of overview?.hosts?.length ? overview.hosts : [{ id: 'local', name: '本机' }]) {
        const group = containers.filter(item => site(item) === host.id);
        if (!group.length || host.reason || host.revoked) continue;
        const prefix = fleet ? host.name + ' · ' : '';
        const disabled = current.some(op => site(op) === host.id) || group.some(item => pending.has(item.id)) ||
          !(host.id === 'local' ? overview?.docker : host.docker);
        const add = (action, icon) => actions.push({ label: prefix + '全部' + ALL[action].label, icon, disabled,
          danger: ALL[action].danger, run: () => all(action, allButton, host, prefix) });
        if (group.some(item => item.active && item.state !== 'running')) add('start', 'play');
        if (group.some(item => item.state === 'running')) { add('restart', 'restart'); add('stop', 'stop'); }
      }
      const allButton = containers.length ? h('button.btn.small', { disabled: actions.every(item => item.disabled),
        on: { click: () => CF.menu(allButton, actions) } }, CF.icon('box', 13), fleet ? '按执行机管理' : '全部容器') : null;
      const active = CF.state.conversations.filter(item => ['starting', 'running'].includes(item.status)).length;
      // 等你: the one reading every place uses (`turn`, as the sidebar and 领航 count it).
      const waiting = CF.state.conversations.filter(item => item.turn === 'you').length;
      const filter = filters.get(CF.state.backendId) || { text: '', state: '全部' };
      filters.set(CF.state.backendId, filter);
      const query = h('input', { type: 'search', value: filter.text, placeholder: '搜索项目', 'aria-label': '搜索项目', spellcheck: false });
      const tabs = h('div.segmented');
      const rows = h('ul.list');
      const draw = () => {
        const shown = CF.pins.sort(projects).filter(item => item.name.toLowerCase().includes(filter.text.trim().toLowerCase())
          && (filter.state === '全部' || (filter.state === '运行中') === (item.state === 'running')));
        rows.replaceChildren(...shown.map(row), shown.length ? null : h('li.empty-note', '没有匹配的项目'));
        tabs.replaceChildren(...['全部', '运行中', '未运行'].map(state => h('button' + (filter.state === state ? '.on' : ''), {
          on: { click: () => { filter.state = state; draw(); } },
        }, state)));
      };
      query.addEventListener('input', () => { filter.text = query.value; draw(); });
      draw();
      const stat = (icon, tone, label, value, total, sub, run) => h((run ? 'button' : 'div') + '.stat',
        run ? { type: 'button', on: { click: run } } : {},
        h('div.stat-head', h('span.stat-icon' + (tone ? '.' + tone : ''), CF.icon(icon, 13)), label),
        h('div.stat-value', String(value), total === undefined ? null : h('small', '/ ' + total)), h('div.stat-sub', sub));
      container.replaceChildren(h('div.page', h('div.page-inner',
        h('div.page-head', h('div', h('div.eyebrow', CF.today() + ' · ' + running + ' 个容器运行中'),
          h('h1', '项目')),
          h('button.btn.primary', { on: { click: () => CF.projects.create() } }, CF.icon('plus', 14), '新建项目')),
        CF.pythonNotice(CF.state.overview), banners,
        h('div.stats',
          stat('box', 'green', '运行中', running, containers.length, '点击筛选运行中', () => { filter.state = filter.state === '运行中' ? '全部' : '运行中'; draw(); }),
          stat('user', '', '账号', CF.state.accounts.length, undefined, CF.state.accounts.filter(CF.accounts.available).length + ' 个可用账号', () => CF.app.go({ name: 'accounts' })),
          stat('chat', 'neutral', '进行中', active, undefined, '个对话', () => {
            const live = CF.state.conversations.find(item => ['starting', 'running'].includes(item.status));
            CF.app.go(live ? { name: 'chat', conversationId: live.id, projectId: live.projectId } : { name: 'chat' });
          }),
          stat('shield', 'amber', '等你确认', waiting, undefined, waiting ? '点击去处理' : '没有待办', waiting ? () => {
            const next = CF.state.conversations.find(item => item.turn === 'you');
            if (next) CF.app.go({ name: 'chat', conversationId: next.id, projectId: next.projectId });
          } : null)),
        attentionCard(CF.projects.attention({ projects, accounts: CF.state.accounts, operations: overview?.operations,
          containers: Boolean(overview?.docker && overview.initialized), busy: busyFor })),
        projects.length
          ? h('div.card', h('div.card-head', h('div', h('h2', '全部项目'), h('p', '项目使用所选账号的网络出口，直连或经 relay。')), allButton), h('div.card-head', h('label.search.list-search', CF.icon('search', 14), query), tabs), rows)
          : h('div.card', h('div.empty', h('div.glyph', CF.icon('folder', 22)), h('h3', '还没有项目'),
            h('p', '选一个本地目录作为项目，用某个账号在容器里打开它。'),
            h('button.btn.primary', { on: { click: () => CF.projects.create() } }, CF.icon('plus', 14), '新建项目'))),
      )));
    },
  };
})();
