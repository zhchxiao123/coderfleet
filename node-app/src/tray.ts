import { fileURLToPath } from 'node:url';
import type { MenuItemConstructorOptions } from 'electron';
import { ACTIVE, type ConversationSummary } from './notifications.js';

/**
 * The App's icon in the macOS menu bar and the Windows notification area: how many conversations wait for the user,
 * and a menu that lists them and the ones at work, each opening its conversation. No Electron at runtime here (only
 * its types), so all of it is tested under plain Node; desktop.ts makes the Tray and feeds it the list the
 * notifications watch (notifications.ts).
 */

/** What the icon shows; null while the backend does not answer. */
export interface TrayList {
  /** The next move is the user's (`turn: 'you'`, the reading the sidebar and 项目 count too). */
  readonly waiting: readonly ConversationSummary[];
  /** A turn runs, starts or is queued, and it does not wait for the user. */
  readonly running: readonly ConversationSummary[];
}

export interface TrayActions {
  /** Brings the window back, or opens one when it was closed (macOS keeps the App running). */
  readonly open: () => void;
  /** The window, on this conversation (as a notification's click does). */
  readonly openConversation: (conversation: ConversationSummary) => void;
  /** The App's own quit, the same as ⌘Q or the window's last close on Windows. */
  readonly quit: () => void;
}

/** Items listed per group; the rest is one item that opens the App (its sidebar has them all). */
const SHOWN = 10;

export function trayList(conversations: readonly ConversationSummary[]): TrayList {
  return {
    waiting: conversations.filter(item => item.turn === 'you'),
    running: conversations.filter(item => item.turn !== 'you' && ACTIVE.has(item.status)),
  };
}

/** Beside the icon in the macOS menu bar: the number waiting, nothing when none. */
export function trayTitle(list: TrayList | null): string {
  const count = list?.waiting.length ?? 0;
  return count > 99 ? '99+' : count ? String(count) : '';
}

/** On hovering the icon (Windows shows no number beside it; its icon carries a dot instead). */
export function trayToolTip(list: TrayList | null): string {
  if (!list) return 'CoderFleet · 连不上后端';
  return ['CoderFleet', list.waiting.length ? list.waiting.length + ' 个等你回' : '', list.running.length ? list.running.length + ' 个在跑' : ''].filter(Boolean).join(' · ');
}

const clip = (value: string, length: number): string => value.length > length ? value.slice(0, length - 1) + '…' : value;

/** The same menu on both systems: who waits, what runs, then open the App and quit. */
export function trayMenu(list: TrayList | null, actions: TrayActions): MenuItemConstructorOptions[] {
  const group = (title: string, items: readonly ConversationSummary[], detail: (item: ConversationSummary) => string): MenuItemConstructorOptions[] => [
    { label: title + '（' + items.length + '）', enabled: false },
    ...items.slice(0, SHOWN).map(item => ({ label: clip(item.name || '未命名对话', 34) + ' · ' + clip(detail(item), 12), click: () => actions.openConversation(item) })),
    ...(items.length > SHOWN ? [{ label: '还有 ' + (items.length - SHOWN) + ' 个…', click: () => actions.open() }] : []),
    { type: 'separator' },
  ];
  const listed: MenuItemConstructorOptions[] = !list ? [{ label: '连不上后端', enabled: false }, { type: 'separator' }]
    : !list.waiting.length && !list.running.length ? [{ label: '没有等你回的对话', enabled: false }, { type: 'separator' }]
    : [
      ...(list.waiting.length ? group('等你回', list.waiting, item => item.says || '等你') : []),
      ...(list.running.length ? group('在跑', list.running, item => item.projectId) : []),
    ];
  return [
    ...listed,
    { label: '打开 CoderFleet', click: () => actions.open() },
    { label: '退出 CoderFleet', click: () => actions.quit() },
  ];
}

/**
 * The icon file for this system, or null where the App shows none (Linux). macOS: a black template image the menu
 * bar tints for light and dark (`…Template.png`, with `@2x` beside it), the number beside it (trayTitle); Windows:
 * the App's .ico, with a red dot while something waits (`waiting`). All under ui/, which the packaged App ships.
 */
export function trayIcon(platform: NodeJS.Platform, waiting = false): string | null {
  if (platform === 'darwin') return fileURLToPath(new URL('../ui/brand/trayTemplate.png', import.meta.url));
  if (platform === 'win32') return fileURLToPath(new URL('../ui/brand/' + (waiting ? 'tray-waiting.ico' : 'tray.ico'), import.meta.url));
  return null;
}

/** Holds the App's one icon: asking again keeps it, so no second icon appears. */
export class TrayOwner<T extends { destroy(): void }> {
  #tray: T | undefined;
  constructor(private readonly create: (icon: string) => T) {}

  get current(): T | undefined { return this.#tray; }

  ensure(platform: NodeJS.Platform): T | undefined {
    if (this.#tray) return this.#tray;
    const icon = trayIcon(platform);
    if (icon) this.#tray = this.create(icon);
    return this.#tray;
  }

  /** At quit: Windows otherwise leaves the icon in the notification area until the pointer passes over it. */
  destroy(): void {
    this.#tray?.destroy();
    this.#tray = undefined;
  }
}
