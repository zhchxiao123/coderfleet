import { fileURLToPath } from 'node:url';
import type { MenuItemConstructorOptions } from 'electron';

/**
 * The App's icon in the macOS menu bar and the Windows notification area. No Electron at runtime here
 * (only its types), so the menu and the icon choice are tested under plain Node; desktop.ts makes the Tray.
 */

export interface TrayActions {
  /** Brings the window back, or opens one when it was closed (macOS keeps the App running). */
  readonly open: () => void;
  /** The window's 后台任务 list (the one under 通用). */
  readonly activity: () => void;
  /** The App's own quit, the same as ⌘Q or the window's last close on Windows. */
  readonly quit: () => void;
}

/** The same three items on both systems. */
export function trayMenu(actions: TrayActions): MenuItemConstructorOptions[] {
  return [
    { label: '打开 CoderFleet', click: () => actions.open() },
    { label: '后台任务…', click: () => actions.activity() },
    { type: 'separator' },
    { label: '退出 CoderFleet', click: () => actions.quit() },
  ];
}

/**
 * The icon file for this system, or null where the App shows none (Linux). macOS: a black template image
 * the menu bar tints for light and dark (`…Template.png`, with `@2x` beside it); Windows: the App's .ico,
 * from which the system picks 16 or 32 px for its scale. Both under ui/, which the packaged App ships.
 */
export function trayIcon(platform: NodeJS.Platform): string | null {
  if (platform === 'darwin') return fileURLToPath(new URL('../ui/brand/trayTemplate.png', import.meta.url));
  if (platform === 'win32') return fileURLToPath(new URL('../ui/brand/tray.ico', import.meta.url));
  return null;
}

/** Holds the App's one icon: asking again keeps it, so no second icon appears. */
export class TrayOwner<T extends { destroy(): void }> {
  #tray: T | undefined;
  constructor(private readonly create: (icon: string) => T) {}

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
