// 打法: how a piece of dispatched work is carried to its end. Plain files, not backend code: one SKILL.md every
// executor reads first (how to hold itself to the task's 验收标准, when to stop and ask, how to check itself before
// handing back) and one playbook per kind of work. A playbook's header says the two things the backend has to know:
// whether the work gets its own git branch (`branch`), and whether it has to check itself before it reaches the user
// (`review`: a review inside its own conversation, by agents that have not seen it, reported with `cf-task … reviewed`;
// it reads the branch's changes, so it only counts with `branch`).
//
// The files shipped with the App are in template/playbooks; a workspace that has its own `playbooks/SKILL.md`
// uses that directory whole instead. They are copied into the project beside the task channel at each dispatch,
// so every kind of account reads them the same way, whatever skill mechanism its CLI has.
import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export interface Playbook {
  /** The file's name without `.md`: what a dispatch keeps. */
  readonly id: string;
  readonly name: string;
  /** The kind of work it is for, in a few words. */
  readonly when: string;
  readonly branch: boolean;
  readonly review: boolean;
}

/** Inside the task channel of a project: where the files are put. */
export const SKILL_DIRECTORY = 'skill';

/** The directory the files are taken from: the workspace's own when it has one, else the App's. */
export function playbookSource(workspace: string, template: string): string {
  const own = join(workspace, 'playbooks');
  return existsSync(join(own, 'SKILL.md')) ? own : join(template, 'playbooks');
}

const yes = (value: string | undefined): boolean => /^(?:yes|true|是)$/i.test((value ?? '').trim());

/** A playbook file's header (`key: value` lines between two `---` lines); undefined when it has none or no name. */
export function playbookOf(id: string, content: string): Playbook | undefined {
  const header = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(content)?.[1];
  if (header === undefined) return undefined;
  const fields = new Map(header.split(/\r?\n/).flatMap((line): [string, string][] => {
    const found = /^([a-z]+)\s*[:：]\s*(.*)$/.exec(line.trim());
    return found ? [[found[1] as string, (found[2] as string).trim()]] : [];
  }));
  const name = fields.get('name');
  if (!name) return undefined;
  const branch = yes(fields.get('branch'));
  return { id, name, when: fields.get('when') ?? '', branch, review: branch && yes(fields.get('review')) };
}

/** The playbooks a dispatch can pick, by name of file: those with a header that names them (the reviewer's own file has none). */
export function playbooks(source: string): Playbook[] {
  let names: string[];
  try { names = readdirSync(join(source, 'playbooks')); } catch { return []; }
  return names.filter(name => /^[a-z0-9-]+\.md$/.test(name)).sort().flatMap(name => {
    try { return [playbookOf(name.slice(0, -3), readFileSync(join(source, 'playbooks', name), 'utf8'))].filter((item): item is Playbook => Boolean(item)); }
    catch { return []; }
  });
}

/** Copies the files into a project's task channel (host path), as they are now. */
export function installPlaybooks(source: string, channel: string): void {
  cpSync(source, join(channel, SKILL_DIRECTORY), { recursive: true });
}

/** What picking a playbook means for the work, in the user's words: both Apps show this line under the choice. */
export function playbookSays(playbook: Pick<Playbook, 'branch' | 'review'>): string {
  if (!playbook.branch) return '直接在项目目录里做，做完交回结果';
  return playbook.review ? '在独立分支上做，交回前自查一遍，你收下才合并' : '在独立分支上做，做完等你看，你收下才合并';
}
