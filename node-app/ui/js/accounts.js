'use strict';
// Accounts page: add (type, auth, proxy, environment), login terminal, delete.
(() => {
  const CF = window.CF;
  const { h } = CF;

  /** Rows of KEY / value inputs. Values are write-only: existing ones are never shown. */
  function envEditor(existingKeys = []) {
    const rows = h('div.env-rows');
    const add = (key = '', placeholder = '值') => {
      const keyInput = h('input.mono', { value: key, readonly: Boolean(key), placeholder: 'ANTHROPIC_API_KEY', 'aria-label': '变量名', spellcheck: false });
      const valueInput = h('input.mono', { type: 'password', placeholder, 'aria-label': '变量值', autocomplete: 'off' });
      const removeBtn = h('button.icon-btn', { title: '移除', 'aria-label': '移除变量', type: 'button', on: { click: () => {
        if (key) {
          const undo = Boolean(row.dataset.removed);
          row.dataset.removed = undo ? '' : '1';
          row.classList.toggle('removed', !undo);
          valueInput.disabled = !undo;
          valueInput.placeholder = undo ? placeholder : '保存时将移除';
          removeBtn.title = undo ? '移除' : '撤销移除';
          removeBtn.setAttribute('aria-label', undo ? '移除变量' : '撤销移除');
          removeBtn.replaceChildren(CF.icon(undo ? 'x' : 'restart', 13));
        } else row.remove();
      } } }, CF.icon('x', 13));
      const row = h('div.env-row', keyInput, valueInput, removeBtn);
      rows.append(row);
    };
    for (const key of existingKeys) add(key, '已设置，留空保持不变');
    if (!existingKeys.length) add();
    return {
      node: h('div', rows, h('button.btn.ghost.small', { type: 'button', style: 'margin-top:6px', on: { click: () => add() } }, CF.icon('plus', 12), '添加变量')),
      values() {
        const values = Object.create(null);
        const keys = new Set();
        for (const row of rows.children) {
          const [keyInput, valueInput] = row.querySelectorAll('input');
          const key = keyInput.value.trim();
          if (!key && !valueInput.value) continue;
          if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) throw new Error('无效的变量名 ' + key);
          if (keys.has(key)) throw new Error('变量名重复：' + key);
          keys.add(key);
          if (row.dataset.removed) values[key] = '';
          else if (valueInput.value) values[key] = valueInput.value;
        }
        return values;
      },
    };
  }

  function apiKeyEditor(key, existing = false) {
    const input = h('input.mono', { type: 'password', autocomplete: 'off', placeholder: existing ? '已设置，留空保持不变' : key });
    const clear = h('input', { type: 'checkbox', on: { change: () => { input.disabled = clear.checked; } } });
    return {
      node: h('div', h('label.field', h('span', 'API Key'), input), existing ? h('label', clear, ' 清除密钥') : null),
      values() {
        if (clear.checked) return { [key]: '' };
        const value = input.value.trim();
        if (!existing && !value) throw new Error('请填写 API Key');
        return value ? { [key]: value } : {};
      },
    };
  }

  const protocols = {
    'openai-completions': 'OpenAI Chat Completions', 'openai-responses': 'OpenAI Responses',
    'anthropic-messages': 'Anthropic Messages', 'google-generative-ai': 'Gemini API',
  };
  function providerEditor(provider, first = false) {
    const field = (label, input) => h('label.field', h('span', label), input);
    const name = h('input', { value: provider?.name || '', placeholder: '公司网关' });
    const api = h('select', { disabled: !!provider }, Object.entries(protocols).map(([value, label]) => h('option', { value }, label)));
    api.value = provider?.api || 'openai-completions';
    const url = h('input.mono', { disabled: !!provider, value: provider?.baseURL || '', placeholder: 'https://gateway.example/v1', spellcheck: false });
    const insecure = h('input', { type: 'checkbox' });
    const warning = h('label.check', insecure, '允许 HTTP 明文传输密钥和对话');
    const hint = h('div.hint');
    const describe = () => {
      warning.hidden = !!provider || !/^http:\/\//i.test(url.value.trim());
      hint.textContent = provider ? '更换地址或协议请新增提供商，并新建对话。'
        : api.value === 'google-generative-ai' ? '包含版本路径，如 /v1beta。' : api.value === 'anthropic-messages'
          ? '不含 /v1/messages。' : '通常以 /v1 结尾，不含 /chat/completions 或 /responses。';
    };
    api.addEventListener('change', describe);
    url.addEventListener('input', describe);
    describe();
    const secret = h('input.mono', { type: 'password', autocomplete: 'off', placeholder: provider ? '留空保持原密钥' : 'API Key' });
    const models = h('textarea.mono', { rows: 3, placeholder: '每行一个，或用逗号分隔', spellcheck: false, value: provider?.models.join('\n') || '' });
    const modelIds = () => models.value.split(/[,，\n]/).map(item => item.trim()).filter(Boolean);
    const preferred = h('select');
    const update = () => {
      const last = preferred.value || provider?.defaultModel;
      preferred.replaceChildren(...modelIds().map(value => h('option', { value }, value)));
      if (last && modelIds().includes(last)) preferred.value = last;
    };
    models.addEventListener('input', update);
    update();
    const makeDefault = h('input', { type: 'checkbox' });
    return {
      node: h('div', field('提供商名称', name), field('API 协议', api), field('Base URL', url), hint, warning,
        field('API Key', secret), field('模型 ID', models), field('默认模型', preferred),
        first ? null : h('label.check', makeDefault, '设为新对话的默认提供商')),
      values: () => ({
        name: name.value.trim(), api: api.value, baseURL: url.value.trim(), allowHttp: insecure.checked,
        apiKey: secret.value.trim(), models: modelIds(), defaultModel: preferred.value, makeDefault: first || makeDefault.checked,
      }),
    };
  }

  function editProvider(account, provider) {
    const form = providerEditor(provider);
    const sheet = CF.sheet({ title: provider ? '编辑提供商' : '添加提供商' }, () => form.node);
    const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
      try {
        const path = 'accounts/' + account.name + '/providers';
        await CF.api(provider ? 'PUT' : 'POST', provider ? path + '/' + provider.id : path, form.values());
        sheet.close();
        await CF.app.refreshAccounts();
      } catch (error) { sheet.error(error); }
    }) } }, '保存');
    sheet.foot(h('button.btn', { on: { click: sheet.close } }, '取消'), save);
  }

  const resetText = iso => {
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) return '';
    const zone = { timeZone: CF.timeZone.current() };
    const time = new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, ...zone });
    const hours = (at - Date.now()) / 3600_000;
    if (hours >= 7 * 24 || hours < 0) {
      return new Date(at).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', ...zone }) + ' ' + time + ' 重置';
    }
    if (hours < 20) return time + ' 重置';
    return new Date(at).toLocaleDateString('zh-CN', { weekday: 'short', ...zone }) + ' ' + time + ' 重置';
  };
  const level = used => used >= 90 ? '.red' : used >= 75 ? '.amber' : '';
  const USAGE_ERRORS = {
    unauthorized: '登录已过期，重新登录后才能查额度', no_credentials: '还没有登录', rate_limited: '额度查询太频繁，稍后再试', network_error: '容器里连不上额度接口',
    no_running_container: '启动这个账号的一个项目后显示额度', probe_failed: '容器里的额度查询没有跑起来',
    token_stale: '下次对话时更新额度',
    usage_unavailable: '这个账号没有返回套餐额度',
  };
  /** Trying again cannot help these: the account has to be started or signed in first. */
  const USAGE_NEEDS_ACTION = new Set(['unauthorized', 'no_credentials', 'no_running_container', 'token_stale']);
  const usageProblem = error => USAGE_ERRORS[error] || '额度没查到（' + (/^http_\d+$/.test(error) ? '额度接口返回 ' + error.slice(5) : error) + '）';
  const poolWindows = pool => pool.sevenDay
    ? [[pool.label + ' 5 小时', pool], [pool.label + ' 本周', pool.sevenDay]]
    : [[pool.label, pool]];
  const poolMatches = (pool, model) => Boolean(model)
    && (pool.prefixes?.length ? pool.prefixes : [pool.id]).some(prefix => model.startsWith(prefix));
  const poolPeak = pool => Math.max(pool.used, pool.sevenDay?.used ?? -1);
  /** Labelled pools (Grok, Antigravity) or the fixed windows. */
  const windows = usage => usage?.pools ? usage.pools.flatMap(poolWindows)
    : [['5 小时', usage?.fiveHour], ['本周', usage?.sevenDay]].filter(([, value]) => value);

  /** The account's subscription usage as a line of meters; null for accounts that have none (API key and others). */
  function usageLine(account) {
    const usage = account.usage;
    if (!usage) return null;
    const shown = windows(usage);
    // The row already has a sign-in badge. Keep the explanation for stale numbers.
    if (!shown.length && account.auth === 'login' && usage.error === 'no_credentials') return null;
    const problem = usage.error ? usageProblem(usage.error) : '';
    const retry = usage.error && !USAGE_NEEDS_ACTION.has(usage.error)
      ? h('button.btn.ghost.small', { on: { click: event => { event.stopPropagation(); void CF.busy(event.currentTarget, () => refreshUsage(account)); } } }, '重试') : null;
    if (!shown.length) return h('div.usage-line', h('span', problem || (usage.fetchedAt ? '这个账号没有返回额度' : '启动这个账号的一个项目后显示额度')), retry);
    return h('div.usage-line',
      shown.map(([label, value]) => h('span.usage' + level(value.used), { title: resetText(value.resetsAt) },
        h('span', label), h('span.usage-bar', h('i', { style: 'width:' + Math.round(value.used) + '%' })),
        h('strong', Math.round(value.used) + '%'), h('span.usage-reset', resetText(value.resetsAt)))),
      h('span.usage-age', problem ? problem + '，这是' + (CF.relative(usage.fetchedAt) || '上次') + '的数字'
        : usage.fetchedAt ? CF.relative(usage.fetchedAt) + '更新' : ''), retry);
  }

  async function refreshUsage(account) {
    try {
      await CF.api('POST', 'accounts/' + account.name + '/usage');
      await CF.app.refreshAccounts();
    } catch (error) { CF.fail(error); }
  }

  const savedFilters = new Map();
  const available = account => account.auth === 'env' ? account.envKeys.length > 0 || !!account.providers?.length
    : account.hasLogin && !['unauthorized', 'no_credentials'].includes(account.usage?.error);
  CF.accounts = {
    available,
    /**
     * A small pill for the chat top bar: the account's two windows, or, for an account with
     * pools, the pool `model` draws on (its 5h and weekly windows; the fullest pool while the model is the CLI's default).
     */
    usagePill(name, model) {
      const usage = CF.state.accounts.find(item => item.name === name)?.usage;
      const all = windows(usage);
      if (!all.length) return null;
      let shown = all;
      if (usage.pools) {
        const picked = usage.pools.find(pool => poolMatches(pool, model))
          || usage.pools.reduce((best, pool) => poolPeak(pool) > poolPeak(best) ? pool : best, usage.pools[0]);
        shown = picked.sevenDay
          ? [[picked.label + ' 5 小时', picked], ['本周', picked.sevenDay]]
          : [[picked.label, picked]];
      }
      return h('span.usage-pill' + level(Math.max(...shown.map(([, value]) => value.used))), {
        title: name + ' 的套餐额度\n' + all.map(([label, value]) => [label + ' 已用 ' + Math.round(value.used) + '%', resetText(value.resetsAt)].filter(Boolean).join('，')).join('\n'),
        on: { click: () => CF.app.go({ name: 'accounts' }) },
      }, shown.map(([label, value]) => label + ' ' + Math.round(value.used) + '%').join(' · '));
    },

    create(host) {
      if (!host && CF.pickHost?.(CF.accounts.create)) return;
      const types = CF.state.overview?.accountTypes || [];
      let type = types.find(item => item.id === 'claude') || types[0];
      let auth = 'login';
      let proxy = 'relay';
      const name = h('input', { spellcheck: false, placeholder: 'claude-work' });
      let nameTouched = false;
      name.addEventListener('input', () => { nameTouched = true; });
      const env = envEditor();
      let keyEditor, custom;
      const envField = h('div.field', h('span', '环境变量'), h('div.hint'), env.node);
      const authField = h('div.field');
      const cards = h('div.type-grid');
      const segmented = (options, current, onChange) => {
        const group = h('div.segmented');
        for (const [value, label] of options) {
          group.append(h('button' + (value === current ? '.on' : ''), { type: 'button', on: { click: () => {
            for (const button of group.children) button.classList.remove('on');
            group.children[options.findIndex(([item]) => item === value)].classList.add('on');
            onChange(value);
          } } }, label));
        }
        return group;
      };
      const render = () => {
        cards.replaceChildren(...types.map(item => h('button.type-card' + (item.id === type.id ? '.on' : ''), { type: 'button', 'aria-pressed': String(item.id === type.id), on: { click: () => {
          if (type.apiKeyEnv || !item.envAuth) auth = 'login';
          type = item;
          if (!nameTouched) name.value = suggest();
          render();
        } } }, h('strong', item.label), h('small', item.id === 'dsh' ? 'API Key / 提供商' : item.apiKeyEnv ? '仅 API Key' : item.envAuth ? '登录或 API Key' : item.chat ? '登录账号' : '终端工具'))));
        custom = null;
        keyEditor = type.apiKeyEnv ? apiKeyEditor(type.apiKeyEnv) : null;
        if (keyEditor) {
          auth = 'env';
          envField.hidden = true;
          const fields = h('div', keyEditor.node, h('div.hint', type.envHint));
          if (type.id !== 'dsh') { authField.replaceChildren(fields); return; }
          authField.replaceChildren(segmented([['official', 'DeepSeek 官方'], ['custom', '自定义提供商']], 'official', mode => {
            custom = mode === 'custom' ? providerEditor(null, true) : null;
            if (custom) fields.replaceChildren(custom.node);
            else fields.replaceChildren(keyEditor.node, h('div.hint', type.envHint));
          }), fields);
          return;
        }
        authField.replaceChildren(h('span', '认证方式'), type.envAuth
          ? segmented([['login', '登录账号'], ['env', 'API Key 等环境变量']], auth, value => { auth = value; render(); })
          : h('div.hint', type.label + ' 只支持登录账号。'));
        envField.hidden = auth !== 'env';
        envField.querySelector('.hint').textContent = type.envHint || '';
      };
      const suggest = () => {
        const used = new Set(CF.state.accounts.map(item => item.name));
        for (let index = 1; ; index += 1) { const candidate = type.id + (index === 1 ? '' : '-' + index); if (!used.has(candidate)) return candidate; }
      };
      name.value = suggest();
      const sheet = CF.sheet({ title: '添加账号' + (host ? ' · ' + host.name : ''), subtitle: '每个账号的登录数据只挂载到它自己的容器里。' }, () => [
        h('div.field', h('span', '类型'), cards),
        h('label.field', h('span', '名称', h('span.hint', ' 字母、数字和连字符')), name),
        authField, envField,
        h('div.field', h('span', '网络'), segmented([['relay', '经 relay（推荐）'], ['off', '直连']], proxy, value => { proxy = value; })),
      ]);
      render();
      const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
        sheet.error('');
        try {
          await CF.api('POST', 'accounts', { hostId: host?.id, name: name.value.trim(), type: type.id, auth, proxy,
            ...(custom ? { provider: custom.values() } : { env: auth === 'env' ? (keyEditor ?? env).values() : undefined }) });
          sheet.close();
          savedFilters.set(CF.state.backendId, '全部');
          await CF.app.refreshAccounts();
          if (auth === 'login') CF.toast('账号已添加', { action: { label: '登录', run: () => CF.accounts.login(name.value.trim()) } });
        } catch (error) { sheet.error(error); }
      }) } }, '添加');
      sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), save);
    },

    login(name) {
      void CF.openTerminal(name + ' · 登录', '在浏览器里完成授权，需要时把授权码粘贴到这里。完成后关闭即可。', (cols, rows) =>
        CF.api('POST', 'accounts/' + name + '/login', { cols, rows })).then(() => CF.app.refreshAccounts());
    },

    providers(account) {
      const path = 'accounts/' + account.name + '/providers';
      const sheet = CF.sheet({ title: account.name + ' · 模型提供商', wide: true,
        subtitle: '新对话可选提供商和模型。已有对话只使用原提供商。' }, () => {
        const button = (label, action) => h('button.btn.small', { on: { click: event => CF.busy(event.currentTarget, async () => {
          try { await action(); } catch (error) { sheet.error(error); }
        }) } }, label);
        const row = provider => {
          const id = provider?.id || 'official';
          const configured = provider || account.envKeys.includes(account.apiKeyEnv);
          const active = configured && account.defaultProvider === id;
          return h('li.row', h('div.row-main',
            h('div.row-title', provider?.name || 'DeepSeek 官方', active ? h('span.badge', '默认') : null),
            h('div.row-sub', provider ? protocols[provider.api] + ' · ' + provider.defaultModel : configured ? '已配置密钥' : '未配置'),
            provider ? h('div.hint', { style: 'overflow-wrap:anywhere' }, provider.baseURL) : null),
          h('div.row-actions', configured && !active ? button('设为默认', async () => {
            await CF.api('PUT', path + '/default', { id });
            sheet.close();
            await CF.app.refreshAccounts();
          }) : null, button(provider ? '编辑' : 'API Key', () => {
            sheet.close();
            if (provider) editProvider(account, provider); else CF.accounts.editEnv(account);
          }), provider ? button('删除', async () => {
            if (!await CF.confirm('删除 ' + provider.name + '？', '将删除密钥。使用该提供商的旧对话将无法续聊。', { danger: true, label: '删除' })) return;
            await CF.api('DELETE', path + '/' + id);
            sheet.close();
            await CF.app.refreshAccounts();
          }) : null));
        };
        return h('ul.list', row(null), account.providers.map(row));
      });
      sheet.foot(h('button.btn.primary', { on: { click: () => { sheet.close(); editProvider(account); } } }, '添加提供商'));
    },

    editEnv(account) {
      const key = account.apiKeyEnv;
      const env = key ? apiKeyEditor(key, account.envKeys.includes(key)) : envEditor(account.envKeys);
      const sheet = CF.sheet({
        title: account.name + (key ? ' · 更新 API Key' : ' · 环境变量'),
        subtitle: key ? '已有密钥不会显示，修改后下一轮对话生效。' : '已有的值不会显示。修改后重启该账号的项目生效。',
      }, () => env.node);
      const save = h('button.btn.primary', { on: { click: () => CF.busy(save, async () => {
        try {
          await CF.api('PUT', 'accounts/' + account.name + '/env', { values: env.values() });
          sheet.close();
          await CF.app.refreshAccounts();
        } catch (error) { sheet.error(error); }
      }) } }, '保存');
      sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), save);
    },

    mount(container) {
      const { accounts } = CF.state;
      let filter = savedFilters.get(CF.state.backendId) || '全部';
      const list = h('ul.list');
      const filters = h('div.segmented');
      const rank = account => {
        if (!available(account)) return 102;
        const meters = windows(account.usage);
        return meters.length ? Math.max(...meters.map(([, item]) => item.used)) : 101;
      };
      const draw = value => {
        filter = value;
        savedFilters.set(CF.state.backendId, filter);
        const shown = filter === '异常' ? accounts.filter(a => !available(a)) : [...accounts];
        if (filter === '剩余额度') shown.sort((a, b) => rank(a) - rank(b));
        filters.replaceChildren(...['全部', '剩余额度', '异常'].map(name => h('button' + (filter === name ? '.on' : ''), { on: { click: () => draw(name) } }, name)));
        list.replaceChildren(...shown.map(row), shown.length ? null : h('li.empty-note', '没有异常账号'));
      };
      const row = account => {
        const menuButton = h('button.btn.ghost.icon.small', { title: '更多', 'aria-label': account.name + ' 更多操作', on: { click: () => CF.menu(menuButton, [
          account.usage ? { label: '刷新额度', icon: 'spark', run: () => refreshUsage(account) } : null,
          account.auth === 'env' ? { label: account.providers ? '模型提供商' : account.apiKeyEnv ? '更新 API Key' : '编辑环境变量', icon: 'key', run: () => account.providers ? CF.accounts.providers(account) : CF.accounts.editEnv(account) } : { label: '重新登录', icon: 'user', run: () => CF.accounts.login(account.name) },
          '-',
          { label: '删除账号', icon: 'trash', danger: true, run: async () => {
            if (account.projects.length) {
              CF.toast('先解除项目绑定：' + account.projects.join('、'), { error: true, action: { label: '去项目', run: () => CF.app.go({ name: 'projects' }) } });
              return;
            }
            if (!await CF.confirm('删除账号 ' + account.name + '？', '只从配置里移除，登录数据会保留在工作区的 accounts 目录。', { danger: true, label: '删除' })) return;
            await CF.busy(null, async () => { await CF.api('DELETE', 'accounts/' + account.name); await CF.app.refreshAccounts(); CF.toast('已删除账号'); });
          } },
        ].filter(Boolean)) } }, CF.icon('more', 15));
        const authText = account.providers?.length ? account.providers.map(p => p.name).join('、') : account.auth === 'env'
          ? (account.envKeys.length ? '环境变量 · ' + account.envKeys.join('、') : '环境变量 · 未设置')
          : '登录账号';
        const needsSetup = !available(account);
        return h('li.row',
          h('div.row-lead',
            h('span.row-avatar.' + account.type, account.typeLabel.slice(0, 1)),
            h('div.row-main',
              h('div.row-title', h('span.name', account.name), CF.hostBadge?.(account), CF.typeBadge(account.type, account.typeLabel),
                needsSetup ? h('span.badge.amber', account.auth === 'env' ? '未配置' : '未登录') : null),
              h('div.row-sub', h('span', authText), h('span.sep'), h('span', account.proxy === 'off' ? '直连' : '经 relay'),
                h('span.sep'), h('span', account.projects.length ? '项目：' + account.projects.join('、') : '没有项目')),
              usageLine(account))),
          h('div.row-actions',
            account.auth === 'login'
              ? h('button.btn.small' + (!needsSetup ? '' : '.soft'), { on: { click: () => CF.accounts.login(account.name) } }, CF.icon('user', 13), !needsSetup ? '重新登录' : '登录')
              : h('button.btn.small', { on: { click: () => account.providers ? CF.accounts.providers(account) : CF.accounts.editEnv(account) } }, CF.icon('key', 13), account.providers ? '提供商' : '变量'),
            menuButton));
      };
      draw(filter);
      container.replaceChildren(h('div.page', h('div.page-inner',
        h('div.page-head', h('div', h('div.eyebrow', accounts.length + ' 个账号'), h('h1', '账号'), h('p', '多个账号的额度一起用，凭据和网络互相隔离。')),
          h('button.btn.primary', { on: { click: () => CF.accounts.create() } }, CF.icon('plus', 14), '添加账号')),
        accounts.length
          ? h('div.card', h('div.card-head', h('h2', '全部账号'), filters), list)
          : h('div.card', h('div.empty', h('div.glyph', CF.icon('user', 22)), h('h3', '还没有账号'),
            h('p', '添加 Claude Code、Codex 或 Antigravity 账号，然后登录。'),
            h('button.btn.primary', { on: { click: () => CF.accounts.create() } }, CF.icon('plus', 14), '添加账号'))),
      )));
    },
  };
})();
