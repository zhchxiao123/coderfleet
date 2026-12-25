import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeTheme, Notification, protocol, safeStorage, shell, Tray, type IpcMainInvokeEvent } from 'electron';
import { answerOf, apiPathAllowed, downloadPath, readAnswer, videoPath } from './backend-call.js';
import { DownloadCanceledError, streamToFile } from './file-download.js';
import { findBundle, freePort, install, installHost, probe, Tunnel, validateTarget, type SshTarget } from './remote.js';
import { LinkedAddresses } from './linked-backend.js';
import { linkedUrls, parseConnectLink } from './mobile.js';
import { atomicJSON, LOCAL_HOSTS, localUrl, message, readConfig, record, text } from './state.js';
import { BUILD_ID, VERSION } from './version.js';
import { ensureLocal } from './local-backend.js';
import { notificationText, watchConversations, type ConversationEvent } from './notifications.js';
import { trayIcon, trayList, trayMenu, trayTitle, trayToolTip, TrayOwner, type TrayList } from './tray.js';

interface Profile {
  readonly id: string;
  readonly name: string;
  readonly kind: 'local' | 'remote' | 'ssh';
  readonly url: string;
  readonly configPath?: string;
  readonly encryptedToken?: string;
  /** Another computer's App, joined by its link: every address that computer gave, the one that last answered first. */
  readonly urls?: readonly string[];
  /** SSH backends: the machine, the forwarded local port and the remote service port. */
  readonly ssh?: SshTarget;
  readonly localPort?: number;
  readonly remotePort?: number;
  readonly version?: string;
}

interface Job { status: 'running' | 'succeeded' | 'failed'; log: string; result?: unknown; error?: string }

const uiPath = fileURLToPath(new URL('../ui/index.html', import.meta.url));
const previewUrl = new URL('../ui/html-preview.html', import.meta.url).href;
const appIcon = fileURLToPath(new URL('../ui/brand/app-icon.png', import.meta.url));
const cliPath = fileURLToPath(new URL('./cli.js', import.meta.url));
let mainWindow: BrowserWindow | undefined;
let profiles: Profile[] = [];
const requests = new Set<string>();
const tunnels = new Map<string, Tunnel>();
const jobs = new Map<string, Job>();
const activeDownloads = new Map<string, AbortController>();
const completedDownloads = new Set<string>();
const bundlesDirectory = fileURLToPath(new URL('../bundles/', import.meta.url));
const SSH = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
/** Linked backends: the address in use and the search for another when it stops answering (a laptop moves between the LAN and a tunnel). */
const linked = new LinkedAddresses();
let watching: { id: string; controller: AbortController } | undefined;
// Electron drops a notification's click handler once the object is garbage-collected.
const shown = new Set<Notification>();

function backendUrl(value: string): string {
  const url = new URL(value.trim());
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash) {
    throw new Error('Use HTTPS for a remote backend, or HTTP on loopback (including an SSH tunnel)');
  }
  return url.href.replace(/\/+$/, '');
}

/** Display name of a saved connection: trimmed, at most 100 characters. Not the machine's hostname. */
function backendName(value: unknown): string {
  const name = text(value).trim().slice(0, 100);
  if (!name) throw new Error('请填写机器名称');
  return name;
}

function publicProfiles(): Record<string, unknown>[] {
  return profiles.map(({ id, name, kind, url, ssh, version, urls }) => ({ id, name, kind, url: linked.current(id) ?? url, host: ssh?.host, version, linked: Boolean(urls), ...(urls ? { urls } : {}) }));
}

function persist(): void {
  atomicJSON(join(app.getPath('userData'), 'backends.json'), profiles);
}

function guard(event: IpcMainInvokeEvent): void {
  if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== pathToFileURL(uiPath).href) {
    throw new Error('Untrusted request');
  }
}

function findProfile(id: unknown): Profile {
  const profile = profiles.find(item => item.id === id);
  if (!profile) throw new Error('Backend not found');
  return profile;
}

function tunnelFor(profile: Profile): Tunnel {
  let tunnel = tunnels.get(profile.id);
  if (!tunnel && profile.ssh && profile.localPort && profile.remotePort) {
    tunnel = new Tunnel(SSH, profile.ssh, profile.localPort, profile.remotePort);
    tunnels.set(profile.id, tunnel);
  }
  if (!tunnel) throw new Error('This SSH backend is incomplete; reinstall it in Settings');
  return tunnel;
}

async function credentials(profile: Profile): Promise<{ url: string; token: string }> {
  if (profile.kind === 'ssh') {
    const tunnel = tunnelFor(profile);
    if (!tunnel.running) await tunnel.ready();
    if (!profile.encryptedToken || !safeStorage.isEncryptionAvailable()) throw new Error('Backend credentials are unavailable');
    return { url: 'http://127.0.0.1:' + tunnel.localPort, token: safeStorage.decryptString(Buffer.from(profile.encryptedToken, 'base64')) };
  }
  if (profile.kind === 'local' && profile.configPath) {
    const config = readConfig(profile.configPath);
    if (!LOCAL_HOSTS.includes(config.host)) throw new Error('A local backend must listen on loopback or 0.0.0.0');
    return { url: localUrl(config), token: config.token };
  }
  if (!profile.encryptedToken || !safeStorage.isEncryptionAvailable()) throw new Error('Backend credentials are unavailable');
  return { url: linked.current(profile.id) ?? profile.url, token: safeStorage.decryptString(Buffer.from(profile.encryptedToken, 'base64')) };
}

async function api(profile: Profile, method: string, path: string, data?: unknown): Promise<unknown> {
  const send = async (base?: string): Promise<unknown> => {
    const { url, token } = await credentials(profile);
    return readAnswer(await fetch((base ?? url) + path, {
      method, redirect: 'error', signal: AbortSignal.timeout(35_000),
      headers: { Authorization: 'Bearer ' + token, ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: data === undefined ? undefined : JSON.stringify(data),
    }), method);
  };
  // Another computer's address may stop answering while in use (the laptop left the LAN): linked-backend.ts.
  return profile.urls ? linked.call(profile.id, profile.urls, method, send) : send();
}

// The renderer gets a media URL, never a backend token. The player's Range requests follow the
// same tunnel/address selection as the metadata, without taking the video through JSON or IPC.
async function playVideo(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = videoPath(url.searchParams.get('preview') ?? '');
  if (!path || url.host !== 'preview' || request.method !== 'GET') return new Response(null, { status: 403 });
  const profile = findProfile(url.searchParams.get('id'));
  const range = request.headers.get('range');
  const send = async (base?: string) => {
    const { url, token } = await credentials(profile);
    return fetch((base ?? url) + path, {
      redirect: 'error', signal: request.signal,
      headers: { Authorization: 'Bearer ' + token, ...(range ? { Range: range } : {}) },
    });
  };
  const result = profile.urls ? await linked.call(profile.id, profile.urls, 'GET', send) : await send();
  if (result.ok && !result.headers.get('content-type')?.startsWith('video/')) {
    await result.body?.cancel();
    return new Response(null, { status: 415 });
  }
  const headers = new Headers();
  for (const key of ['content-type', 'accept-ranges', 'content-range', 'content-length', 'cache-control']) {
    const value = result.headers.get(key);
    if (value) headers.set(key, value);
  }
  return new Response(result.body, { status: result.status, headers });
}

/** The largest attachment (the backend's limit). */
const MAX_UPLOAD = 500 * 1024 * 1024;

/** Sends one attachment as the request body: from disk as a stream, or bytes the window read itself (pasted). `route`: `projects/<name>/uploads` or `lead/uploads`. */
async function upload(profile: Profile, route: string, name: string, source: string | ArrayBuffer): Promise<unknown> {
  const size = typeof source === 'string' ? statSync(source).size : source.byteLength;
  if (size > MAX_UPLOAD) throw new Error('附件不能超过 500 MB');
  const { url, token } = await credentials(profile);
  const response = await fetch(url + '/v1/' + route + '?name=' + encodeURIComponent(name), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60 * 60_000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) },
    body: typeof source === 'string' ? Readable.toWeb(createReadStream(source)) as ReadableStream : source,
    duplex: 'half',
  } as RequestInit);
  const result: unknown = await response.json();
  if (!response.ok) throw new Error(text(record(result).error) || 'Backend returned HTTP ' + response.status);
  return result;
}

/**
 * Notifies about the backend the window is connected to (one at a time): a conversation
 * waits for the user, finished, or failed. Nothing is shown while the window has focus.
 */
function watch(profile: Profile): void {
  if (watching?.id === profile.id) return;
  unwatch();
  const controller = new AbortController();
  watching = { id: profile.id, controller };
  void watchConversations({
    signal: controller.signal,
    changes: (since, wait) => api(profile, 'GET', '/v1/conversations/changes?since=' + encodeURIComponent(since) + '&wait=' + wait),
    onEvent: event => notify(profile.id, event),
    onList: list => drawTray(profile.id, list && trayList(list)),
  });
}

function unwatch(): void {
  watching?.controller.abort();
  watching = undefined;
  drawTray('', null);
}

function notify(backendId: string, event: ConversationEvent): void {
  if (mainWindow?.isFocused() || !Notification.isSupported()) return;
  const notification = new Notification(notificationText(event));
  shown.add(notification);
  notification.on('close', () => shown.delete(notification));
  notification.on('failed', (_event, error) => {
    shown.delete(notification);
    console.warn('System notification was not shown: ' + error);
  });
  notification.on('click', () => {
    shown.delete(notification);
    // A 定时 that did not start has no conversation: its page says why.
    void openConversation({ backendId, conversationId: event.conversation.id, projectId: event.conversation.projectId, ...(event.task ? { page:'lead', taskId:event.task.id } : event.lead ? { page: 'lead' } : event.schedule ? { page: 'schedules' } : {}) });
  });
  notification.show();
}

/** Brings the window to the front: restored when minimized, a new one when it was closed (macOS keeps the App running). */
async function showWindow(): Promise<BrowserWindow | undefined> {
  if (!mainWindow) await createWindow();
  const window = mainWindow;
  if (!window) return undefined;
  if (window.isMinimized()) window.restore();
  window.show();
  // macOS: a click in the menu bar or on a notification leaves another App active; bring this one forward.
  if (process.platform === 'darwin') app.focus({ steal: true });
  window.focus();
  return window;
}

async function openConversation(target: { backendId: string; conversationId: string; projectId: string; page?: 'schedules' | 'lead'; taskId?:string }): Promise<void> {
  (await showWindow())?.webContents.send('notifications:open', target);
}

/**
 * The App's icon in the macOS menu bar / Windows notification area (tray.ts), for the backend the notifications watch:
 * how many conversations wait for the user, a menu listing them and the ones at work (each opens its conversation),
 * open the App, quit. A click shows the menu on both systems; on Windows a double click opens the window.
 */
const trayOwner = new TrayOwner(icon => {
  const item = new Tray(icon);
  if (process.platform === 'win32') {
    item.on('click', () => item.popUpContextMenu());
    item.on('double-click', () => void showWindow());
  }
  return item;
});

/** Redrawn whenever the watched list changes (notifications.ts onList); `list` null: no backend answering. */
function drawTray(backendId: string, list: TrayList | null): void {
  const item = trayOwner.current;
  if (!item) return;
  item.setContextMenu(Menu.buildFromTemplate(trayMenu(list, {
    open: () => void showWindow(),
    openConversation: conversation => void openConversation({ backendId, conversationId: conversation.id, projectId: conversation.projectId }),
    quit: () => app.quit(),
  })));
  item.setToolTip(trayToolTip(list));
  // macOS: the number beside the icon. Windows has no text there: its icon carries a dot while something waits.
  if (process.platform === 'darwin') item.setTitle(trayTitle(list));
  const icon = trayIcon(process.platform, Boolean(list?.waiting.length));
  if (process.platform === 'win32' && icon) item.setImage(icon);
}

async function connect(profile: Profile, restart = false): Promise<unknown> {
  if (profile.kind === 'local' && profile.configPath) {
    if (requests.has(profile.id)) throw new Error('本机后端正在启动，请稍候');
    requests.add(profile.id);
    try {
      return await ensureLocal({
        configPath: profile.configPath, managed: profile.configPath === join(app.getPath('userData'), 'local-backend.json'),
        logPath: join(app.getPath('userData'), 'backend.log'), pidPath: join(app.getPath('userData'), 'backend.pid'),
        command: [process.execPath, cliPath], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, version: BUILD_ID, restart,
      });
    } finally { requests.delete(profile.id); }
  }
  try {
    if (profile.urls) await linked.find(profile.id, profile.urls);
    const health = await api(profile, 'GET', '/v1/health');
    if (record(health).service !== 'coderfleet-node' || record(health).version !== 1) throw new Error('这不是 CoderFleet 后端，或版本不兼容');
    return health;
  } catch (error) {
    if (profile.urls && message(error) === 'Invalid backend token') throw new Error('「' + profile.name + '」那台电脑已经吊销了这台电脑的访问。请在那里重新生成连接链接，再在「通用」里粘贴。');
    if (profile.urls && error instanceof TypeError) throw new Error('连不上「' + profile.name + '」：那台电脑没开 CoderFleet，或这里的网络到不了它（' + profile.urls.join('、') + '）。');
    if (profile.kind === 'ssh' && error instanceof TypeError) throw new Error('SSH 隧道已连通，但远端后端没有响应。可以在「通用」里重新安装。');
    if (message(error) === 'Invalid backend token') throw new Error('服务令牌不对。请在「通用」里移除这个连接后重新添加。');
    if (error instanceof TypeError) throw new Error('连不上 ' + profile.url + '：服务没有运行，或网络不通。');
    throw error;
  }
}

/**
 * Joins another computer's CoderFleet with the link made there (设置 → 添加电脑): the link's one-time code
 * becomes this computer's own token, kept in the system keychain. The first address that answers is used;
 * joining the same computer again keeps the addresses added by hand (通用 → 连接地址).
 */
async function addLink(value: string): Promise<string> {
  const link = parseConnectLink(value);
  encryptToken('check');
  let unreachable = 0;
  for (const url of link.urls) {
    let response: Response;
    try {
      response = await fetch(url + '/v1/pair', { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8_000), headers: { Authorization: 'Bearer ' + link.code } });
    } catch { unreachable += 1; continue; }
    const result = record(await response.json().catch(() => ({})));
    const token = text(result.token);
    if (!response.ok || !token) throw new Error(text(result.error) || '那台电脑没有接受这个链接（HTTP ' + response.status + '）');
    const existing = profiles.find(profile => profile.urls?.some(item => link.urls.includes(item)));
    const id = existing?.id ?? randomUUID();
    // A name this App already saved (including one the user changed) stays; the link's name is only for a new connection.
    profiles = [...profiles.filter(profile => profile.id !== id), { id, kind: 'remote', name: existing?.name || link.name, url, urls: linkedUrls([...link.urls, ...(existing?.urls ?? [])]), encryptedToken: encryptToken(token) }];
    linked.use(id, url);
    persist();
    return id;
  }
  throw new Error('链接里的 ' + unreachable + ' 个地址都连不上：确认那台电脑开着 CoderFleet，并且这台电脑和它在同一个网络（或它有公网地址）。链接没有被用掉，可以再试。');
}

/**
 * Creates (once) the App-managed local backend: a configuration in the App's
 * data directory with a random token, serving the default CoderFleet workspace.
 */
async function setupLocal(): Promise<string> {
  const configPath = join(app.getPath('userData'), 'local-backend.json');
  if (!existsSync(configPath)) {
    atomicJSON(configPath, {
      // A free port of its own: a fixed port collides with other backends (another build of the App, a manual one).
      port: await freePort(), token: randomBytes(32).toString('base64url'), workspace: debugProfile ? join(debugProfile,'workspace') : join(homedir(), '.coderfleet'),
      stateDirectory: join(app.getPath('userData'), 'node-state'), dockerPath: dockerExecutable(),
    });
  }
  const existing = profiles.find(profile => profile.configPath === configPath);
  if (existing) return existing.id;
  const config = readConfig(configPath);
  const id = randomUUID();
  profiles = [{ id, kind: 'local', name: '本机', url: localUrl(config), configPath }, ...profiles];
  persist();
  return id;
}

/** Apps started from Finder get a minimal PATH; look in the usual Docker locations. */
function dockerExecutable(): string {
  for (const path of ['/usr/local/bin/docker', '/opt/homebrew/bin/docker', join(homedir(), '.orbstack', 'bin', 'docker'), '/usr/bin/docker']) {
    if (existsSync(path)) return path;
  }
  return 'docker';
}

function encryptToken(token: string): string {
  if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('System-backed credential storage is unavailable');
  }
  return safeStorage.encryptString(token).toString('base64');
}

function startJob(work: (log: (text: string) => void) => Promise<unknown>): string {
  const id = randomUUID();
  const job: Job = { status: 'running', log: '' };
  jobs.set(id, job);
  const log = (value: string): void => { job.log = (job.log + value).slice(-200_000); };
  void work(log).then(
    result => { job.status = 'succeeded'; job.result = result; },
    error => { job.status = 'failed'; job.error = message(error); log('\n' + message(error) + '\n'); },
  );
  return id;
}

/**
 * Probes the machine, installs or upgrades the bundled backend over SSH,
 * stores the token in the system keychain and opens the tunnel.
 */
async function setupSsh(name: string, target: SshTarget, existing: Profile | undefined, log: (text: string) => void): Promise<{ id: string }> {
  log('连接 ' + target.host + '…\n');
  const machine = await probe(SSH, target);
  log('系统：Linux ' + machine.machine + (machine.docker ? '，Docker ' + machine.docker : '') + (machine.installed ? '，已安装后端 ' + machine.installed : '') + '\n');
  if (!machine.arch) throw new Error('不支持的处理器架构 ' + machine.machine);
  if (!machine.docker) throw new Error('这台机器上没有可用的 Docker（或当前用户没有权限使用 Docker）');
  const bundle = findBundle(bundlesDirectory, machine.arch);
  if (!bundle) throw new Error('App 里没有 linux-' + machine.arch + ' 的后端安装包');
  const result = await install(SSH, target, bundle.path, log);
  log('后端 ' + result.version + ' 已运行（' + result.mode + '），远端端口 ' + result.port + '\n');
  tunnels.get(existing?.id ?? '')?.stop();
  if (existing) tunnels.delete(existing.id);
  const id = existing?.id ?? randomUUID();
  const profile: Profile = {
    id, name: name || existing?.name || target.host, kind: 'ssh', url: 'ssh://' + target.host, ssh: target,
    localPort: existing?.localPort ?? await freePort(), remotePort: result.port, version: result.version,
    encryptedToken: encryptToken(result.token),
  };
  profiles = [...profiles.filter(item => item.id !== id), profile];
  persist();
  log('建立 SSH 隧道…\n');
  await tunnelFor(profile).ready();
  await connect(profile);
  log('完成。\n');
  return { id };
}

function register(): void {
  ipcMain.handle('backends:list', event => { guard(event); return publicProfiles(); });
  ipcMain.handle('backends:addLocal', async event => {
    guard(event);
    const current = mainWindow;
    if (!current) throw new Error('Window unavailable');
    const result = await dialog.showOpenDialog(current, {
      title: 'Open CoderFleet backend configuration', properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    const path = result.filePaths[0];
    if (result.canceled || !path) return null;
    const config = readConfig(path);
    if (!LOCAL_HOSTS.includes(config.host)) throw new Error('A local backend must listen on loopback or 0.0.0.0');
    const existing = profiles.find(profile => profile.configPath === path);
    if (existing) return existing.id;
    const id = randomUUID();
    profiles = [...profiles, { id, kind: 'local', name: 'This computer · ' + config.port, url: localUrl(config), configPath: path }];
    persist();
    return id;
  });
  ipcMain.handle('backends:addRemote', (event, input: unknown) => {
    guard(event);
    const raw = record(input);
    const url = backendUrl(text(raw.url));
    const token = text(raw.token).trim();
    const name = text(raw.name).trim().slice(0, 100);
    if (!name || token.length < 24) throw new Error('Enter a backend name and a valid token');
    if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
      throw new Error('System-backed credential storage is unavailable');
    }
    const existing = profiles.find(profile => profile.kind === 'remote' && profile.url === url);
    const id = existing?.id ?? randomUUID();
    const encryptedToken = safeStorage.encryptString(token).toString('base64');
    profiles = [...profiles.filter(profile => profile.id !== id), { id, kind: 'remote', name, url, encryptedToken }];
    persist();
    return id;
  });
  ipcMain.handle('backends:addLink', (event, link: unknown) => {
    guard(event);
    return addLink(text(link));
  });
  // The addresses of another computer's CoderFleet, in the order to try: a tunnel or mesh address added by hand, a stale one removed.
  ipcMain.handle('backends:setUrls', (event, id: unknown, values: unknown) => {
    guard(event);
    const profile = findProfile(id);
    if (!profile.urls) throw new Error('只有用连接链接加的另一台电脑可以改地址');
    const urls = linkedUrls(Array.isArray(values) ? values : []);
    // The order just saved decides at the next connect, not the address that answered last.
    linked.forget(profile.id);
    profiles = profiles.map(item => item.id === profile.id ? { ...item, urls, url: urls[0]! } : item);
    persist();
    return publicProfiles();
  });
  // The name this App shows for a saved connection. Addresses, tokens and the live connection stay as they are.
  ipcMain.handle('backends:rename', (event, id: unknown, value: unknown) => {
    guard(event);
    const profile = findProfile(id);
    const name = backendName(value);
    profiles = profiles.map(item => item.id === profile.id ? { ...item, name } : item);
    persist();
    return publicProfiles();
  });
  ipcMain.handle('backends:remove', (event, id: unknown) => {
    guard(event);
    linked.forget(text(id));
    if (watching?.id === text(id)) unwatch();
    tunnels.get(text(id))?.stop();
    tunnels.delete(text(id));
    profiles = profiles.filter(profile => profile.id !== id);
    persist();
    return publicProfiles();
  });
  ipcMain.handle('backends:connect', (event, id: unknown) => {
    guard(event);
    const profile = findProfile(id);
    // Watch the backend the window chose even if it is down now: the watcher retries.
    watch(profile);
    return connect(profile);
  });
  ipcMain.handle('backends:restartLocal', (event, id: unknown) => {
    guard(event);
    const profile = findProfile(id);
    if (profile.kind !== 'local' || !profile.configPath) throw new Error('只能重启本机后端');
    return connect(profile, true);
  });
  // Phones on the LAN: the local backend listens on every interface (or loopback again), then restarts.
  ipcMain.handle('backends:setLan', async (event, id: unknown, enabled: unknown) => {
    guard(event);
    const profile = findProfile(id);
    if (profile.kind !== 'local' || !profile.configPath) throw new Error('只有本机后端可以开放局域网访问');
    const raw = record(JSON.parse(readFileSync(profile.configPath, 'utf8')));
    atomicJSON(profile.configPath, { ...raw, host: enabled === true ? '0.0.0.0' : '127.0.0.1' });
    return connect(profile, true);
  });
  // The renderer may call any versioned API path; the backend authorizes and validates it.
  const apiCall = (input: unknown) => {
    const raw = record(input);
    const method = text(raw.method);
    const path = text(raw.path);
    if (!apiPathAllowed(method, path)) throw new Error('Unsupported request');
    return api(findProfile(raw.id), method, path, raw.body);
  };
  // While typing into the container, let Chromium receive shortcuts such as Cmd+C and Cmd+L.
  ipcMain.handle('browser:focus', (event, focused: unknown) => {
    guard(event);
    event.sender.setIgnoreMenuShortcuts(focused === true);
  });
  ipcMain.handle('backends:request', (event, input: unknown) => {
    guard(event);
    return apiCall(input);
  });
  // The same call with an HTTP failure as data, its status kept (backend-call.ts answerOf).
  ipcMain.handle('backends:call', (event, input: unknown) => {
    guard(event);
    return answerOf(() => apiCall(input));
  });
  // `path` comes from the preload script (the file the user chose), `data` from a pasted file.
  ipcMain.handle('backends:upload', (event, input: unknown) => {
    guard(event);
    const raw = record(input);
    const source = raw.data instanceof ArrayBuffer ? raw.data : text(raw.path);
    if (!source || (raw.lead !== true && !/^[\w.-]+$/.test(text(raw.projectId)))) throw new Error('Unsupported request');
    const route = raw.lead === true ? 'lead/uploads' : 'projects/' + encodeURIComponent(text(raw.projectId)) + '/uploads';
    return upload(findProfile(raw.id), route, text(raw.name), source);
  });
  // Streamed file download directly to disk with progress updates and cancellation.
  ipcMain.handle('backends:download', async (event, input: unknown) => {
    guard(event);
    const current = mainWindow;
    if (!current) throw new Error('Window unavailable');
    const raw = record(input);
    const profile = findProfile(raw.id);
    const route = downloadPath(text(raw.path));
    if (!route) throw new Error('Unsupported request');
    const safeName = basename(text(raw.name) || 'download').replace(/[\r\n\0/\\]/g, '_') || 'download';
    const picked = await dialog.showSaveDialog(current, {
      title: '保存文件',
      defaultPath: join(app.getPath('downloads'), safeName),
    });
    if (picked.canceled || !picked.filePath) return { canceled: true };
    const savePath = picked.filePath;
    const fileName = basename(savePath) || safeName;
    const downloadId = randomUUID();
    const controller = new AbortController();
    activeDownloads.set(downloadId, controller);

    const emit = (payload: Record<string, unknown>) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('downloads:progress', { downloadId, name: fileName, savePath, ...payload });
      }
    };

    void (async () => {
      try {
        const result = await streamToFile({
          targetPath: savePath,
          signal: controller.signal,
          open: async signal => {
            const send = async (base?: string) => {
              const { url, token } = await credentials(profile);
              return fetch((base ?? url) + route, {
                method: 'GET',
                redirect: 'error',
                signal,
                headers: { Authorization: 'Bearer ' + token },
              });
            };
            return profile.urls ? linked.call(profile.id, profile.urls, 'GET', send) : send();
          },
          onProgress: ({ received, total, speed }) => emit({ status: 'downloading', received, total, speed }),
        });
        completedDownloads.add(savePath);
        if (completedDownloads.size > 100) {
          const oldest = completedDownloads.values().next().value;
          if (oldest) completedDownloads.delete(oldest);
        }
        emit({ status: 'done', received: result.size, total: result.size, speed: 0 });
      } catch (error) {
        if (error instanceof DownloadCanceledError || controller.signal.aborted) {
          emit({ status: 'canceled' });
        } else {
          emit({ status: 'error', error: message(error) || '下载失败' });
        }
      } finally {
        activeDownloads.delete(downloadId);
      }
    })();

    return { canceled: false, downloadId, name: fileName, savePath };
  });
  ipcMain.handle('backends:downloadCancel', (event, downloadId: unknown) => {
    guard(event);
    const controller = activeDownloads.get(text(downloadId));
    if (controller) controller.abort();
    return { canceled: Boolean(controller) };
  });
  ipcMain.handle('downloads:reveal', (event, filePath: unknown) => {
    guard(event);
    const target = text(filePath);
    if (!target || !completedDownloads.has(target)) throw new Error('文件不可用');
    shell.showItemInFolder(target);
  });
  ipcMain.handle('remote:addSsh', (event, input: unknown) => {
    guard(event);
    const raw = record(input);
    const port = text(raw.port).trim() ? Number(raw.port) : undefined;
    const target = validateTarget({ host: text(raw.host), port, identityFile: text(raw.identityFile).trim() || undefined });
    if (raw.executionHost===true) {
      const profile=findProfile(raw.backendId);
      return startJob(async log=>{
        log('正在检查 '+target.host+' 的 Docker 和安装环境…\n');
        const output=await installHost(SSH,target,bundlesDirectory,text(raw.address).trim(),async()=>{
          const reply=record(await api(profile,'POST','/v1/hosts/invites',{name:text(raw.name).trim()||target.host}));
          const code=text(reply.code);
          if(!code) throw new Error('后端没有签发加入码');
          return code;
        });
        log(output);
        return {installed:true,manual:output.includes('CODERFLEET_HOST_RESULT manual')};
      });
    }
    encryptToken('check');
    const existing = profiles.find(profile => profile.kind === 'ssh' && profile.ssh?.host === target.host && profile.ssh?.port === target.port);
    return startJob(log => setupSsh(text(raw.name).trim().slice(0, 100), target, existing, log));
  });
  ipcMain.handle('remote:reinstall', (event, id: unknown) => {
    guard(event);
    const profile = findProfile(id);
    if (profile.kind !== 'ssh' || !profile.ssh) throw new Error('Only SSH backends can be reinstalled');
    return startJob(log => setupSsh(profile.name, profile.ssh as SshTarget, profile, log));
  });
  ipcMain.handle('jobs:get', (event, id: unknown) => {
    guard(event);
    const job = jobs.get(text(id));
    if (!job) throw new Error('Job not found');
    return job;
  });
  // Settings → 发一条测试通知: shown even while the window has focus, so the user can see whether the
  // system delivers the App's notifications at all (and gets the system's permission prompt).
  ipcMain.handle('notifications:test', event => {
    guard(event);
    if (!Notification.isSupported()) return { ok: false, error: '这个系统不支持通知' };
    return new Promise<{ ok: boolean; error?: string }>(resolve => {
      const notification = new Notification({ title: 'CoderFleet', body: '通知可以正常显示' });
      const done = (result: { ok: boolean; error?: string }): void => { clearTimeout(timer); shown.delete(notification); resolve(result); };
      // macOS reports neither event when the user has turned the App's notifications off.
      const timer = setTimeout(() => done({ ok: false, error: '系统没有回应' }), 5_000);
      shown.add(notification);
      notification.once('show', () => done({ ok: true }));
      notification.once('failed', (_event, error) => done({ ok: false, error }));
      notification.show();
    });
  });
  ipcMain.handle('remote:bundle', event => {
    guard(event);
    return { version: findBundle(bundlesDirectory, 'x64')?.version ?? findBundle(bundlesDirectory, 'arm64')?.version ?? '', app: VERSION };
  });
  ipcMain.handle('dialog:file', async event => {
    guard(event);
    const current = mainWindow;
    if (!current) throw new Error('Window unavailable');
    const result = await dialog.showOpenDialog(current, { title: '选择 SSH 密钥', defaultPath: join(homedir(), '.ssh'), properties: ['openFile', 'showHiddenFiles'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  ipcMain.handle('dialog:directory', async event => {
    guard(event);
    const current = mainWindow;
    if (!current) throw new Error('Window unavailable');
    const result = await dialog.showOpenDialog(current, { title: '选择项目目录', properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
  // An image of a message copied as an image (not as its address): the renderer sends it as a PNG data URL.
  ipcMain.handle('clipboard:image', async (event, url: unknown) => {
    guard(event);
    const png = typeof url === 'string' ? /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(url)?.[1] : undefined;
    if (!png) throw new Error('这张图片复制不了');
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([Buffer.from(png, 'base64')], { type: 'image/png' }) })]);
  });
  ipcMain.handle('backends:setupLocal', event => {
    guard(event);
    return setupLocal();
  });
}

async function createWindow(): Promise<void> {
  const isMac = process.platform === 'darwin';
  mainWindow = new BrowserWindow({
    width: 1280, height: 840, minWidth: 900, minHeight: 600, title: 'CoderFleet',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    ...(isMac
      ? {
          vibrancy: 'sidebar' as const,
          visualEffectState: 'followWindow' as const,
          backgroundColor: '#00000000',
          trafficLightPosition: { x: 16, y: 15 },
        }
      : {
          backgroundColor: nativeTheme.shouldUseDarkColors ? '#0f1115' : '#ffffff',
        }),
    icon: appIcon,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: fileURLToPath(new URL('../ui/preload.cjs', import.meta.url)),
    },
  });
  mainWindow.webContents.on('did-start-loading', () => mainWindow?.webContents.setIgnoreMenuShortcuts(false));
  // The window never leaves the app page: a web link opens in the system browser instead.
  const openInBrowser = (url: string): void => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url).catch(() => undefined);
  };
  mainWindow.webContents.setWindowOpenHandler(({ url }) => { openInBrowser(url); return { action: 'deny' }; });
  mainWindow.webContents.on('will-navigate', (event, url) => { event.preventDefault(); openInBrowser(url); });
  // Only the App can load the packaged preview host. Its sandboxed document stays in memory.
  const contents = mainWindow.webContents;
  contents.on('will-frame-navigate', event => {
    if (event.isMainFrame || /^about:(srcdoc|blank)(#.*)?$/.test(event.url)) return;
    if (event.url === previewUrl && event.frame?.parent === contents.mainFrame) return;
    event.preventDefault();
  });
  // Right-click: a conversation's messages have the App's own menu (core.js CF.contextMenu); a text box gets cut, copy and paste,
  // and selected text elsewhere gets copy.
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const items: Electron.MenuItemConstructorOptions[] = params.isEditable
      ? [{ role: 'cut', label: '剪切', enabled: params.editFlags.canCut }, { role: 'copy', label: '复制', enabled: params.editFlags.canCopy },
        { role: 'paste', label: '粘贴', enabled: params.editFlags.canPaste }, { type: 'separator' }, { role: 'selectAll', label: '全选' }]
      : params.selectionText.trim() ? [{ role: 'copy', label: '复制' }] : [];
    if (items.length && mainWindow) Menu.buildFromTemplate(items).popup({ window: mainWindow });
  });
  mainWindow.once('closed', () => { mainWindow = undefined; });
  await mainWindow.loadFile(uiPath);
}

async function startDesktop(): Promise<void> {
  // Windows shows toasts only for an app with an AppUserModelID.
  if (process.platform === 'win32') app.setAppUserModelId('dev.coderfleet.desktop');
  protocol.registerSchemesAsPrivileged([{ scheme: 'cf-video', privileges: { standard: true, secure: true, stream: true } }]);
  await app.whenReady();
  protocol.handle('cf-video', playVideo);
  try {
    profiles = JSON.parse(readFileSync(join(app.getPath('userData'), 'backends.json'), 'utf8'));
    if (!Array.isArray(profiles)) throw new Error('Invalid saved backends');
  } catch (error) {
    if (record(error).code !== 'ENOENT') {
      throw new Error('Could not read saved backends', { cause: error });
    }
  }
  register();
  // A packaged App gets its Dock icon from the bundle; `npm run desktop` would otherwise show Electron's.
  if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(appIcon);
  // Before the window: its first connect starts the watch that fills the icon's menu.
  trayOwner.ensure(process.platform);
  drawTray('', null);
  await createWindow();
  app.on('activate', () => { if (!mainWindow) void createWindow(); });
  app.on('second-instance', () => { mainWindow?.focus(); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('before-quit', () => {
    unwatch();
    for (const controller of activeDownloads.values()) controller.abort();
    activeDownloads.clear();
    for (const tunnel of tunnels.values()) tunnel.stop();
  });
  app.on('will-quit', () => trayOwner.destroy());
}

// Keep debug acceptance independent of a running developer workspace,
// including the single-instance lock and the default project directory.
const debugProfile = !app.isPackaged && process.env.CODERFLEET_DEBUG_PROFILE;
if (debugProfile) app.setPath('userData',debugProfile);
if (!app.requestSingleInstanceLock()) app.quit();
else void startDesktop().catch(error => {
  dialog.showErrorBox('CoderFleet could not start', message(error));
  app.quit();
});
