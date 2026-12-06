// mattpocock's skills as the way work goes (they ship with the App: template/skills/mattpocock). 领航 opens a conversation
// with one of them; this module says which ones there are, how each starts (its own branch or not), which need the
// project's issue tracker set up first, and what the first message is for the account type it runs on. One reading for
// 领航 and its tests; the skills themselves say how the work is done.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { SLASH_TYPES } from './slash.js';

export interface Flow {
  /** The skill's name (its directory under template/skills/mattpocock). */
  readonly skill: string;
  /** When 领航 picks it, in the words its prompt gives the model. */
  readonly when: string;
  /** `change`: it leaves changes to take in (its own branch, as new work does); `plain`: an ordinary turn in the project. */
  readonly work: 'change' | 'plain';
  /** It reads or writes the project's issue tracker, so the project must have said where that is. */
  readonly tracker: boolean;
  /** What 领航 has the same conversation do once this one is done: the skill, the words sent with it, what done looks like, what it goes on to. */
  readonly then?: { readonly skill: string; readonly words: string; readonly done: string; readonly what: string };
}

export const FLOWS: readonly Flow[] = [
  { skill: 'grilling', when: '用户的想法还模糊、要先问清楚（「我想做个……你帮我想想」）', work: 'plain', tracker: false },
  { skill: 'to-spec', when: '需求已经聊清楚，要写成需求（spec）发到项目的 issue 跟踪；这一轮结束后，再让那个对话用 to-tickets 拆成票', work: 'plain', tracker: true,
    then: { skill: 'to-tickets', words: '把刚写好的这份 spec 拆成票', done: 'spec 已经发到 issue 跟踪，回答里有它的编号、链接或文件路径', what: '拆票' } },
  { skill: 'to-tickets', when: '已有 spec（给出它的编号或路径），要拆成票', work: 'plain', tracker: true },
  { skill: 'implement', when: '做一张或几张票（给出编号），或一件说清楚了的活', work: 'change', tracker: true },
  { skill: 'implement-spec', when: '把一份 spec 和它的票整个做完（给出 spec 的编号或路径）', work: 'change', tracker: true },
  { skill: 'setup-matt-pocock-skills', when: '项目还没配 issue 跟踪，用户说了需求和票放哪（GitHub / GitLab / 本地 .scratch）之后', work: 'plain', tracker: false },
];
export const flowOf = (skill: string): Flow | undefined => FLOWS.find(item => item.skill === skill);

/** Where a project says its issue tracker is (written by setup-matt-pocock-skills). */
export const TRACKER_FILE = 'docs/agents/issue-tracker.md';
export const trackerSetUp = (projectPath: string): boolean => existsSync(join(projectPath, TRACKER_FILE));

/**
 * The first message of a conversation that runs `skill` on `words`. Claude Code runs `/skill` typed at the start of a
 * message without attachments (slash.ts); every other agent, a message with files, or branch work is told to use it by name.
 * Branch work running implement-spec builds the spec on the branch it is on: that branch is the work the user takes in.
 */
export function flowMessage(type: string, skill: string, words: string, options: { attachments?: boolean; branch?: boolean } = {}): string {
  const tail = skill === 'implement-spec' && options.branch ? '\n\n集成分支就用你现在所在的这个分支，不要另开集成分支或 PR：做完由用户收下合并。' : '';
  const said = words.trim();
  // Branch work puts the facts of its directory before the first message, so a command there would not be read as one.
  if (SLASH_TYPES.has(type) && !options.attachments && !options.branch) return '/' + skill + (said ? ' ' + said : '') + tail;
  return '用 skill「' + skill + '」（照它的 SKILL.md 做）：' + (said ? '\n\n' + said : '') + tail;
}
