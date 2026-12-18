// One ordered RFB connection per browser window. Docker exec is the only transport out of
// the container. Keep the last chunk until acknowledged so a retried GET cannot lose bytes.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { WorkspaceError, type WorkspaceProject } from './conf.js';
import { assertContainer } from './docker.js';
import { message } from './state.js';

const START_FAILED = '容器浏览器启动失败。请检查 Chromium 和 Python Playwright，并在项目终端安装图形组件：sudo --preserve-env=http_proxy,https_proxy apt-get update && sudo --preserve-env=http_proxy,https_proxy apt-get install -y tigervnc-standalone-server openbox xauth';
const CLOSED = '容器浏览器已关闭';

class Browser {
  private offset = 0;
  private last = Buffer.alloc(0);
  private waiting?: () => void;
  private closed = false;
  private idle = setTimeout(() => this.close(), 60_000).unref();

  constructor(private child: ChildProcessWithoutNullStreams, private forget: () => void) {
    // Read only on demand. A slow link must apply backpressure all the way to the VNC server.
    child.stdout.on('readable', () => this.waiting?.());
    child.stdout.on('error', () => this.close());
    child.stderr.resume();
    child.stdin.on('error', () => this.close());
    child.once('error', () => this.close());
    child.once('close', () => this.close());
  }

  public async read(offset: number): Promise<{ data: string; offset: number }> {
    if (this.waiting) throw new WorkspaceError('浏览器连接正在读取');
    if (offset === this.offset) {
      const { stdout } = this.child;
      if (!stdout.readableLength && !this.closed) {
        await new Promise<void>(resolve => {
          const timer = setTimeout(resolve, 12_000);
          this.waiting = () => { clearTimeout(timer); resolve(); };
        });
        this.waiting = undefined;
      }
      if (this.closed) throw new WorkspaceError(CLOSED);
      this.last = stdout.read() ?? Buffer.alloc(0);
      this.offset += this.last.length;
    } else if (offset !== this.offset - this.last.length) throw new WorkspaceError('浏览器连接数据不同步');
    this.idle.refresh();
    return { data: this.last.toString('base64'), offset: this.offset };
  }

  public write(data: string): Promise<void> {
    const bytes = Buffer.from(data, 'base64');
    if (!bytes.length || bytes.toString('base64') !== data) throw new WorkspaceError('无效的浏览器输入');
    return new Promise((resolve, reject) => this.child.stdin.write(bytes, error =>
      error ? reject(new WorkspaceError(CLOSED)) : resolve()));
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.forget();
    clearTimeout(this.idle);
    this.waiting?.();
    this.child.stdin.end();
    this.child.stdout.removeAllListeners('readable');
    this.child.stdout.resume();
    if (this.child.exitCode === null) {
      const timer = setTimeout(() => this.child.kill('SIGKILL'), 8_000).unref();
      this.child.once('close', () => clearTimeout(timer));
    }
  }
}

export class ProjectBrowsers {
  private sessions = new Map<string, Browser>();
  constructor(private dockerPath: string) {}

  public async open(target: WorkspaceProject): Promise<{ id: string }> {
    if (!target.active || target.account.runtime !== 'container') throw new WorkspaceError('请先启用容器项目');
    try { await assertContainer(this.dockerPath, target); }
    catch (error) { throw new WorkspaceError(message(error)); }
    const worker = readFileSync(new URL('../template/scripts/project_browser.py', import.meta.url), 'utf8');
    const id = randomUUID();
    const child = spawn(this.dockerPath, ['exec', '-i', target.container, 'python3', '-I', '-u', '-c', worker, target.account.proxy]);
    const browser = new Browser(child, () => this.sessions.delete(id));
    this.sessions.set(id, browser);
    try {
      // The first GET at offset zero replays the greeting.
      const hello = await browser.read(0);
      if (!Buffer.from(hello.data, 'base64').toString('ascii').startsWith('RFB ')) throw new Error();
      return { id };
    } catch { browser.close(); throw new WorkspaceError(START_FAILED); }
  }

  public session(id: string): Browser {
    const browser = this.sessions.get(id);
    if (!browser) throw new WorkspaceError(CLOSED);
    return browser;
  }

  public close(id: string): void { this.sessions.get(id)?.close(); }
  public shutdown(): void { for (const browser of this.sessions.values()) browser.close(); }
}
