'use strict';
// Settings → 手机和其他电脑: the addresses a phone or another computer can use
// (LAN switch, mesh, tunnels), pairing a phone by QR code, handing another
// computer's App a one-time link, and the paired devices.
(() => {
  const CF = window.CF;
  const { h } = CF;
  const KIND = { lan: '局域网', mesh: '组网', public: '公网' };

  /**
   * Where a phone last connected from. Through a tunnel or `tailscale serve` the backend only
   * sees this computer itself, which says nothing about the phone, so that is not shown.
   */
  const lastFrom = address => {
    const from = (address || '').replace(/^::ffff:/, '');
    return !from || from === '::1' || from.startsWith('127.') ? '' : ' · 来自 ' + from;
  };

  /** A QR code image for `text` (the vendored qrcode-generator draws a GIF data URL). */
  function qrImage(text) {
    const code = window.qrcode(0, 'M');
    code.addData(text, 'Byte');
    code.make();
    return h('img.qr', { src: code.createDataURL(6, 2), alt: '配对二维码' });
  }

  function pair(profile, refresh) {
    const name = h('input', { value: '我的手机', maxLength: 60, 'aria-label': '手机名称' });
    const sheet = CF.sheet({ title: '添加手机', subtitle: '手机拿到的令牌只能聊天，随时可以在这里吊销。', onClose: refresh }, () => h('div.pair',
      h('label.field', h('span', '手机名称'), name)));
    const create = h('button.btn.primary', { on: { click: () => CF.busy(create, async () => {
      const result = await CF.api('POST', 'devices', { name: name.value, backendName: profile?.name || 'CoderFleet' });
      const copyBtn = (label, text, cls = 'button.btn') => {
        const b = h(cls, { on: { click: async () => {
          try {
            await navigator.clipboard.writeText(text);
            b.textContent = '已复制';
            setTimeout(() => { if (b.isConnected) b.textContent = label; }, 2000);
          } catch (error) { CF.fail(error); }
        } } }, label);
        return b;
      };
      const copy = copyBtn('复制配对链接', result.link);
      const deviceToken = new URL(result.link).searchParams.get('token');
      const copyToken = copyBtn('复制', deviceToken, 'button.btn.small');
      sheet.dialog.querySelector('.sheet-body').replaceChildren(h('div.pair',
        qrImage(result.link),
        h('p.pair-hint', '用 CoderFleet 手机 App 扫码。二维码里有令牌，关掉后不会再显示。'),
        h('ol.pair-addresses', result.addresses.map(address => h('li', h('span.badge', KIND[address.kind] || address.kind), h('code', address.url), h('small', address.label)))),
        h('p.pair-hint', '手机会按这个顺序尝试，用第一个连得上的。'),
        // For the phone's 手动填写 form, which asks for one of the addresses above and this token.
        h('div.pair-token', h('span', '设备令牌'), h('code', deviceToken), copyToken),
        h('p.pair-hint', '扫不了码时，在手机上选「手动填写地址和令牌」，填上面的一个地址和这个令牌。')));
      sheet.foot(copy, h('button.btn.primary', { on: { click: () => sheet.close() } }, '完成'));
    }) } }, '生成二维码');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), create);
    name.select();
  }

  /** A link for another computer's App: good once, for a few minutes. The sheet says so when that computer has joined. */
  function invite(profile, refresh) {
    const name = h('input', { value: '管理设备', maxLength: 60, 'aria-label': '设备名称' });
    let open = true;
    const sheet = CF.sheet({ title: '邀请管理设备', subtitle: '仅邀请你信任的手机或电脑。受邀设备可以管理项目、账号和终端。手机需要 HTTPS 地址。', onClose: () => { open = false; void refresh(); } }, () => h('div.pair',
      h('label.field', h('span', '给它起个名字'), name),
      h('p.pair-hint', '只把链接发给你自己的设备：拿到链接的人在 10 分钟内可以完全控制这台电脑上的 CoderFleet。')));
    const create = h('button.btn.primary', { on: { click: () => CF.busy(create, async () => {
      const result = await CF.api('POST', 'devices', { name: name.value, access: 'full', backendName: profile?.name || 'CoderFleet' });
      const copy = h('button.btn.primary', { on: { click: async () => {
        try {
          await navigator.clipboard.writeText(result.link);
          copy.textContent = '已复制';
          setTimeout(() => { if (copy.isConnected) copy.textContent = '复制链接'; }, 2000);
        } catch (error) { CF.fail(error); }
      } } }, '复制链接');
      const status = h('p.pair-hint', { role: 'status', 'aria-live': 'polite' }, '等设备连上来…');
      sheet.dialog.querySelector('.sheet-body').replaceChildren(h('div.pair',
        h('textarea.pair-link', { readOnly: true, rows: 4, 'aria-label': '连接链接', on: { focus: event => event.currentTarget.select() } }, result.link),
        h('p.pair-hint', '在手机上点「粘贴配对链接」，或在电脑上选「连接另一台电脑」。链接只能用一次，10 分钟内有效。'),
        h('ol.pair-addresses', result.addresses.map(address => h('li', h('span.badge', KIND[address.kind] || address.kind), h('code', address.url), h('small', address.label)))),
        h('p.pair-hint', '请确保设备能连接以上地址。'),
        status));
      sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '关闭'), copy);
      const expires = Date.parse(result.expiresAt);
      while (open) {
        await new Promise(resolve => setTimeout(resolve, 2_000));
        if (!open) return;
        let joined = false;
        try { joined = (await CF.get('mobile')).devices.some(device => device.id === result.deviceId); } catch { /* asked again in a moment */ }
        if (joined) {
          status.replaceChildren(h('strong', '已连接。'), ' 在下面的列表里随时可以吊销它。');
          sheet.foot(h('button.btn.primary', { on: { click: () => sheet.close() } }, '完成'));
          return;
        }
        if (Date.now() > expires) { status.textContent = '链接过期了，没有设备用它连上来。需要的话重新生成。'; copy.disabled = true; return; }
      }
    }) } }, '生成链接');
    sheet.foot(h('button.btn', { on: { click: () => sheet.close() } }, '取消'), create);
    name.select();
  }

  /** The 手机和其他电脑 card. `profile` is the connected backend; the LAN switch exists only for the local one. */
  CF.mobileCard = profile => {
    // Joined by a link: this App is itself one of that computer's devices, and devices are managed there.
    const { head, row } = CF.setting;
    if (profile?.linked) {
      return h('section.set-section', head('手机和其他电脑', '这是另一台电脑上的 CoderFleet。添加和吊销手机、电脑，需要由「' + profile.name + '」的所有者操作。'));
    }
    const note = text => h('div.card', h('div.set-empty', text));
    const card = h('section.set-section', head('手机和其他电脑'), note('正在读取…'));
    const refresh = async () => {
      let info;
      try { info = await CF.get('mobile'); }
      catch (error) { card.replaceChildren(head('手机和其他电脑'), note('读取失败：' + CF.errorText(error))); return; }
      render(info);
    };
    const saveExtra = async list => {
      await CF.api('PUT', 'mobile', { addresses: list.map(item => ({ url: item.url, label: item.label })) });
      await refresh();
    };

    const render = info => {
      const local = profile?.kind === 'local' && CF.transport.setLan;
      const lan = info.listening.beyondLoopback;
      const toggle = local ? h('button.switch' + (lan ? '.on' : ''), {
        role: 'switch', 'aria-checked': String(lan), title: lan ? '关闭局域网访问' : '开放局域网访问',
        on: { click: () => CF.busy(toggle, async () => {
          if (!lan && !await CF.confirm('开放局域网访问？', '同一 Wi-Fi 或组网（ZeroTier、WireGuard）里的设备可以连到后端。传输不加密，只在可信网络里打开；另一台电脑走这条路时，终端里的内容也是明文。后端会重启，容器里的对话不受影响。', { label: '开放' })) return;
          await CF.transport.setLan(profile.id, !lan);
          await CF.app.loadProfiles(profile.id);
        }) },
      }, h('span.knob')) : null;

      const input = h('input', { type: 'url', placeholder: 'https://cf.example.com 或 http://10.147.17.5:8877' });
      const add = h('button.btn.small', { on: { click: () => CF.busy(add, async () => {
        if (!input.value.trim()) return;
        await saveExtra([...info.extra, { url: input.value.trim() }]);
      }) } }, '添加');
      input.addEventListener('keydown', event => { if (event.key === 'Enter') add.click(); });
      const tailscale = info.tailscale && !info.extra.some(item => item.url === 'https://' + info.tailscale)
        ? h('div.mobile-suggest', CF.icon('link', 13),
          h('span', '检测到 Tailscale。在这台电脑上运行 ', h('code', 'tailscale serve --bg ' + info.listening.port), ' 后，手机可以用 ', h('code', 'https://' + info.tailscale), '。'),
          h('button.btn.small', { on: { click: event => CF.busy(event.currentTarget, () => saveExtra([...info.extra, { url: 'https://' + info.tailscale, label: 'Tailscale' }])) } }, '加入地址'))
        : null;

      const ownAddresses = lan ? info.interfaces : [];
      const addressRows = [
        ...ownAddresses.map(address => h('li.address', h('span.badge', KIND[address.kind]), h('code', address.url), h('small', address.label))),
        ...info.extra.map((address, index) => h('li.address', h('span.badge', KIND[address.kind]), h('code', address.url), h('small', address.label),
          h('button.icon-btn', { title: '移除', on: { click: event => CF.busy(event.currentTarget, () => saveExtra(info.extra.filter((_, other) => other !== index))) } }, CF.icon('x', 12)))),
      ];

      const devices = info.devices.length ? h('ul.list', info.devices.map(device => h('li.row',
        h('div.row-lead', h('span.row-avatar', CF.icon(device.access === 'full' ? 'device' : 'user', 16)),
          h('div.row-main', h('div.row-title', h('span.name', device.name), h('span.badge' + (device.access === 'full' ? '.amber' : ''), device.access === 'full' ? '设备 · 完全控制' : '手机 · 只能聊天')),
            h('div.row-sub', h('span', '添加于 ' + CF.relative(device.createdAt)),
              h('span', device.lastUsedAt ? '最近使用 ' + CF.relative(device.lastUsedAt) + lastFrom(device.lastAddress) : '还没用过')))),
        h('div.row-actions', h('button.btn.small', { on: { click: async event => {
          if (!await CF.confirm('吊销「' + device.name + '」？', device.access === 'full' ? '这台设备会立即断开，需要重新生成链接才能再连。' : '这台手机会立即断开，需要重新扫码才能再用。', { danger: true, label: '吊销' })) return;
          await CF.busy(event.currentTarget, () => CF.api('DELETE', 'devices/' + device.id));
          await refresh();
        } } }, '吊销')))))
        : h('div.set-empty', '还没有手机或其他电脑。');

      const failures = info.failures.filter(item => item.count >= 3);
      const pairButton = h('button.btn.primary.small', { on: { click: () => pair(profile, refresh) } }, CF.icon('plus', 13), '添加手机');
      const inviteButton = h('button.btn.small', { on: { click: () => invite(profile, refresh) } }, CF.icon('device', 13), '邀请管理设备');
      card.replaceChildren(
        head('手机和其他电脑', '添加手机默认仅对话。邀请管理设备可让手机或电脑管理项目、账号和终端，随时可吊销。', inviteButton, pairButton),
        h('div.card', devices),
        failures.length ? h('div.mobile-warn', CF.icon('shield', 13), '最近有 ' + failures.length + ' 个来源连续认证失败：' + failures.map(item => item.address.replace(/^::ffff:/, '') + '（' + item.count + ' 次）').join('，')) : null,
        CF.setting.label('它们从哪里连过来'),
        h('div.card',
          local ? row('允许局域网访问', lan ? '后端在所有网卡上监听（端口 ' + info.listening.port + '）。同一 Wi-Fi 或组网里的手机可以直接连。' : '只在这台电脑上监听。打开后，同一 Wi-Fi 或 ZeroTier / WireGuard 组网里的手机可以连。', toggle) : null,
          h('div.set-block',
            h('div.mobile-label', '按这个顺序尝试的地址'),
            addressRows.length ? h('ul.addresses', addressRows) : h('div.mobile-none', '还没有地址。打开局域网访问，或在下面添加组网 / 内网穿透地址。'),
            tailscale,
            h('div.mobile-add', input, add),
            h('small.mobile-hint', '内网穿透（frp、Cloudflare Tunnel、ngrok）或反向代理的公网地址必须是 https://；明文 http:// 只允许局域网和组网地址。'))));
    };
    void refresh();
    return card;
  };
})();
