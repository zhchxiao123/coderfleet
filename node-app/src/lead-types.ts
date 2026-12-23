// The shapes 领航 keeps and reaches the rest of the backend through: the thread's lines (lead/thread.jsonl), lead/state.json,
// the cards it writes, and the host (the functions the App's and the phone's requests call). lead.ts is the code that acts on them.
import type { Binding, Candidate, Changes, Job, TargetFrom, WorkspaceChanges } from './jobs.js';
import type { Question, Turn } from './state.js';
import type { LeadWorkspace } from './lead-workspace.js';
import type { Thinking } from './lead-engine.js';
import type { LeadStep } from './lead-steps.js';
import type { CreateProjectInput, ProjectPlan } from './project-create.js';
import type { Scope } from './lead-board.js';
import type { SystemLLMConfig } from './translate.js';
import type { McpServer } from './lead-mcp.js';
import type { DispatchRules } from './conf.js';
import type { KnowledgeKind } from './lead-files.js';
import type { Alarm } from './lead-patrol.js';
import type { RichUiSpec } from './rich-ui.js';

export interface Rule { readonly id: string; readonly text: string; /** Also enforced in code: cannot be removed. */ readonly fixed?: boolean }

/** `recheck`: 领航 did not get to know whether something it set out to do happened (a restart, or no receipt); only the user closes it. */
/** `project`: 领航 proposes a new project; only the user, on the card, creates it. */
/** `schedule`: 领航 proposes to create, change or delete a 定时 (only the user, on the card, confirms), or a 定时's run did not start. */
/** `decide`: a task's session asks the user to settle something (a scope, a choice, what it is unsure of); their answer goes back to that session, which acts on it. */
/** `budget`: a task has used up its rounds of automatic advancing (lead-progress.ts) and is not finished; only the user, on the card, says whether it goes on. */
/** What words said while 领航 answers do: go into that run, or wait their turn. */
export type BusyEnter = 'steer' | 'queue';
export type AskKind = 'approval' | 'question' | 'finished' | 'job' | 'failed' | 'recheck' | 'project' | 'schedule' | 'tool' | 'budget' | 'decide' | 'projectChoice';
/** What a 定时 card proposes; `input` is what the user confirms, checked again then. */
export type ScheduleChange =
  | { readonly action: 'create'; readonly input: Readonly<Record<string, unknown>> }
  | { readonly action: 'change'; readonly id: string; readonly input: Readonly<Record<string, unknown>> }
  | { readonly action: 'remove'; readonly id: string };
/** A question on a card: a conversation's own (AskUserQuestion), or one of several things 领航 hands over at once, with its view (`lean`). */
/** Who answered a card in 领航's thread: the user on the card, or 领航 passing on what the user said to it. */
export type Answerer = 'user' | 'lead';
/** One push the user may grant on a card: which conversation's, of what, and the answer that grants it. */
export interface PushGrant { readonly conversationId: string; readonly remote: string; readonly branch: string; readonly commit: string; readonly question: string; readonly option: string }
/**
 * How a card closed without an answer on it (`resolved.by === 'elsewhere'`), as far as it is known:
 * `you`: the user dealt with it themselves (typed in the conversation or the task, or took the conversation back);
 * `lead`: 领航 sent the conversation its next message (the user's answer on another card passed on, or its own words);
 * `auto`: the job machinery moved on (a check, a review, a hand-over);
 * `approved`: the operation was let through, not on this card;
 * `denied`: somebody refused it, not on this card; `timeout`: nobody answered in time, so it was refused and did not run;
 * `task`: its task changed (done, paused, given more rounds); `paused`: 自动推进 was switched off;
 * `void`: it no longer holds (a new version, a tool taken back, the turn stopped).
 * Only `denied` and `timeout` are something the user has to know of: an operation they may have counted on did not happen.
 */
export type ClosedHow = 'you' | 'lead' | 'auto' | 'approved' | 'denied' | 'timeout' | 'task' | 'paused' | 'void';
export type LeadQuestion = Question & { readonly lean?: string };
/** `run`: the run of the model that wrote it (its steps name it too, lead-steps.ts); not on lines an older version wrote, nor on what no run wrote. */
export interface Base extends Scope { readonly id: string; readonly at: string; readonly run?: string }
/** One thing 领航 looked at itself to check something: a command it ran in its 工作间 (or what it read, listed, searched there) and what that showed; `screenshot`: a picture a conversation sent, opened with read_file. */
export interface Evidence { readonly failed?: boolean; readonly screenshot?: string; readonly command: string; readonly output: string }
export interface SendReceipt {
  turnId: string;
  toolId?: string;
  followUp?: { id: string; createdAt: string };
}
export interface Did extends Base, SendReceipt {
  readonly relayFor?: string;
  readonly type: 'did';
  /** `send`: words the user had 领航 pass on; the conversation shows them as the user's. */
  /** `skip`: only on lines an older version wrote (an offer of the conversation's it left alone); shown as history. */
  readonly action: 'approve' | 'answer' | 'reply' | 'accept' | 'stop' | 'start' | 'send' | 'skip';
  readonly conversationId: string; readonly conversation: string; readonly projectId: string;
  readonly turnId: string;
  /** The tool call an approval let through. */
  readonly toolId?: string;
  /** What the conversation asked, and what 领航 answered or did. */
  readonly asked: string; readonly said: string;
  /** A reply sent with something after its words (`REPLY_BOUNDARY`): the text as the conversation got it. */
  readonly sentAs?: string;
  readonly reason: string;
  readonly ruleId?: string;
  readonly evidence: readonly Evidence[];
  /** Files of the user's it handed over with what it said. */
  readonly attachments?: readonly string[];
  /** Whether it can still be taken back: `stop` ends the turn it started or let go on. */
  readonly undo: '' | 'stop';
  /** The intent it carries out (`Intent.key`); not on lines written before intents were kept. */
  readonly intent?: string;
}
/** What an intent is about, in the words its recheck card uses. */
export type IntentAction = 'approve' | 'answer' | 'reply' | 'accept' | 'send' | 'stop' | 'start' | 'card' | 'create' | 'tool';
/**
 * Written before 领航 does anything that reaches a conversation, so that after a restart nothing is done twice and nothing done goes
 * unrecorded: an intent without its `did` (or, for a card, a `resolved` of that card), `failed` or recheck card is handed to the user.
 * It carries what the card shows, so handing it over needs nothing from the host.
 */
export interface Intent extends Base {
  readonly type: 'intent';
  /** Only new, prepared user calls can be resumed before the outbound marker. */
  readonly retry?: { input: Record<string,unknown>; guard: string };
  /** Source, action and stable destination/content digest. Old sequence keys still replay. */
  readonly key: string;
  readonly action: IntentAction;
  /** The event or the user's line (`u:<id>`) it came from. */
  readonly origin: string;
  readonly conversationId: string; readonly conversation: string; readonly projectId: string;
  readonly turnId: string;
  /** The card answered (`card`). */
  readonly card?: string;
  /** What was to be said or decided. */
  readonly said: string;
}
export interface Ask extends Base {
  readonly type: 'ask';
  readonly kind: AskKind;
  /** The event it stands for; the same event is never asked twice. */
  readonly key: string;
  readonly conversationId: string; readonly conversation: string; readonly projectId: string;
  readonly turnId: string;
  readonly permissionId?: string;
  /** Written while the user was in its conversation themselves (a turn they typed there had just ended): until this moment it
   *  waits for nobody and shows nowhere; closed before it (they answered there), it never showed. lead.ts `OWN_TURN_MS`. */
  readonly heldUntil?: string;
  /**
   * (A `decide` card.) What picking `option` of `question` lets through once without asking again: the push of exactly
   * `commit`, the head of `branch` in that conversation's project when the card was written (read by 领航 itself there, not
   * taken from anybody's words), to `remote`. Said on the option itself, so the user decides knowing it. lead.ts `pushGranted`.
   */
  readonly grant?: PushGrant;
  /** What waits for the user, in a line or two. */
  readonly asked: string;
  /** The same in 领航's plain words (no command, no path), when it wrote them: what the card says first. */
  readonly title?: string;
  /**
   * The rule 领航 would go by from now on if the user says so with their answer (`answerAsk`'s `rule`): on an approval card, with the
   * approval; on a finished turn's card, when the user has settled this kind of thing the same way several times against its advice.
   */
  readonly rule?: string;
  /** The conversation's own words it comes from, when `asked` is 领航's reading of them. */
  readonly quote?: string;
  /** 领航's own finding (a task's 整体核对 that did not pass): `asked` is what it found, said open under the title, not what a conversation was going to do. */
  readonly own?: true;
  /** A job's card: what the independent reviewer wrote (its verdict line and reasons), what the user decides on. */
  readonly review?: string;
  /** Only a repair decision. The verdict the user saw must still belong to this exact version. */
  readonly repairReview?: string;
  /** A request for evidence only. Superseded when this exact version is successfully verified. */
  readonly proofVersion?: string;
  /**
   * A delivery job's one decision (统一交付): the target, candidate and range it is for (`binding`, what answering it
   * authorizes and nothing else), and what the card shows of them.
   */
  readonly delivery?: DeliveryCard;
  /** Why the user is asked: the fixed rule that applied, or what 领航 was unsure about. */
  readonly why: string;
  /** What 领航 would do, when it has a view. */
  readonly lean: string;
  readonly options: readonly string[];
  /** Pending start behind a projectChoice card. options holds the permitted project IDs in display order. */
  readonly pendingStart?: { readonly from: string; readonly words: string; readonly input: Record<string, unknown>; readonly attachments: readonly string[]; readonly saved?: string };
  readonly questions?: readonly LeadQuestion[];
  /** A 每次问 tool's card (lead-mcp.ts): the call the user approves, and the words of theirs it was for (what 领航 goes on with after). */
  readonly tool?: { readonly server: string; readonly serverName: string; readonly name: string; readonly args: Record<string, unknown>; readonly words: string; readonly from?: string };
  /** The answer may be any text (it goes to the conversation as a message). */
  readonly free: boolean;
  readonly evidence: readonly Evidence[];
  /** The files of the turn it is about (`turnFiles`), relative to the project. */
  readonly files?: readonly string[];
  /** A recheck card: the intent it hands over. */
  readonly intent?: string;
  /** A project card: what is created when the user says so (checked again then). */
  readonly project?: ProjectPlan;
  /** A 定时 card that proposes something: what is done when the user confirms (checked again then). A run that did not start has none. */
  readonly schedule?: ScheduleChange;
  /**
   * A job card held back only by its size: the limits this project would get if the user says so with 收下并合并
   * (`answerAsk`'s `rule`); from then on 领航 settles what fits them itself.
   */
  readonly limits?: MergeLimits;
}
/** What 领航 comes to the user with by itself. */
export type Proactive = 'brief' | 'patrol' | 'alarm';
/** `settles`: a note that ends an intent (a project created). */
export type LeadItem = (Base & { type: 'model_use'; requests: number }) | (Base & { type: 'relayEnd'; conversationId: string; queueId: string; reason: string }) | (Base & { readonly type: 'user' | 'lead' | 'note'; readonly inquiry?: boolean; readonly text: string;
    /** (`lead`.) For the task's record only: nothing to decide, no result to use, not stuck. Kept in the thread, shown in 完整来往 and on the task, never in the main thread. */
    readonly quiet?: true; readonly requestId?: string; readonly partial?: string; readonly lessonNotice?: true; readonly memoryRefs?: string[]; readonly memoryDecision?: boolean; readonly memoryReplaces?: string; readonly conversationId?: string; readonly conversation?: string; readonly attachments?: readonly string[]; readonly settles?: string;
    /** (`note`.) This line is a failure: both Apps show it as an alert, with the reason in `text`. */
    readonly failed?: true;
    /** (A user's line.) Said while the run on an earlier line of theirs (this id) was going on, and given to that run: it answers both. */
    readonly into?: string;
    /** (A user's line.) Taken back before anything read it (`routed`): its words are gone, and neither App shows it. */
    readonly withdrawn?: true;
    /** (领航's line.) Said unasked, and what brought it: the day's brief, what a patrol found, an alarm it had set (lead-patrol.ts). */
    readonly waitId?: string; readonly deliveryVersion?: string; readonly proactive?: Proactive;
    /** (领航's line.) Optional declarative Intelligent UI compiled on the backend (`rich-ui.ts`), rendered natively on both Apps. */
    readonly ui?: RichUiSpec })
  | Did | Ask | Intent
  | (Base & {readonly type: 'outbound'; readonly key: string})
  /**
   * A step of a run (lead-steps.ts), as it began or as it ended: never a line of the thread, only what is shown with one. `userId`:
   * the user's line the run was for; without it the steps are the run's own (`run`: an event's), shown with what it wrote.
   */
  | (Base & { readonly type: 'chat_step'; readonly userId?: string; readonly step: LeadStep })
  /** An intent that plainly did not happen (`failed`), or whose outcome is not known (`unsettled`: delivered, not confirmed). */
  | (Base & { readonly type: 'failed' | 'unsettled'; readonly key: string; readonly error: string })
  /** A finished turn 领航 read and found nothing in for the user. */
  | (Base & { readonly type: 'seen'; readonly conversationId: string; readonly conversation: string; readonly projectId: string; readonly turnId: string; readonly files?: readonly string[] })
  /**
   * `by`: who gave the answer the conversation got. `user`: the user, on the card itself; `lead`: 领航, passing on what the user
   * said to it (answer_card); `elsewhere`: answered in the conversation itself, or no longer waiting. Lines written before `lead`
   * was kept say `user` for both.
   */
  | (Base & { readonly type: 'resolved'; readonly receipt?: string; readonly ask: string; readonly answer: string; readonly by: Answerer | 'elsewhere';
    /** (`elsewhere`.) How the card came to need no answer: see `ClosedHow`. None on lines an older version wrote. */
    readonly how?: ClosedHow;
    /** (A `decide` card.) Files of the user's given with the answer: the task's session may hand them on with what it says. */
    readonly attachments?: readonly string[] })
  | (Base & { readonly type: 'undone'; readonly did: string })
  /**
   * The user picked the answer of a card that grants a push (`Ask.grant`): good once, until `until`, for that conversation
   * pushing exactly that commit. `used`: the turn it was spent on (written as a line of its own, the grant's `ask` again);
   * from then on it lets nothing through.
   */
  | (Base & { readonly type: 'granted'; readonly ask: string; readonly conversationId: string; readonly remote?: string; readonly branch?: string; readonly commit?: string; readonly until?: string; readonly used?: string })
  /**
   * What became of words the user said while a run went on, after they were said: put into that run (`into`, 插话), back to
   * waiting for a run of their own (no `into`, 排队), or taken back before anything read them (`withdrawn`). Replayed onto the
   * user's line; never a line of its own.
   */
  | (Base & { readonly type: 'routed'; readonly line: string; readonly into?: string; readonly withdrawn?: true })
  /** Only on lines an older version wrote (改口): the user took back what 领航 said for them (`did`) and said `text` there themselves. Shown with that line, as history. */
  | (Base & { readonly type: 'amended'; readonly did: string; readonly text: string })
  /**
   * 记住？: a line 领航 offers to add to 记忆 or 规矩 (`target`): the user answered against its advice, or it read in their words how
   * they want something done. Nothing is written until the user says so (`remembered`). `project`: the project it holds for (''
   * every one), which decides the heading it goes under in 记忆; `from`: the card or the user's line it comes from.
   * A row an older version wrote has no `target`: a judgment (`kind`) goes to 记忆, a playbook draft (`playbook`) is kept as a playbook.
   */
  // `target` 'playbook': a change of the playbook `slug`, made on its version `base` (`text`: the whole new text, `why`: what changes).
  | (Base & { readonly type: 'remember'; readonly target?: KnowledgeKind | 'playbook'; readonly project: string; readonly text: string; readonly why: string; readonly from?: string; readonly kind?: string; readonly playbook?: unknown; readonly slug?: string; readonly base?: string })
  /**
   * A call of an outside tool (lead-mcp.ts), as the record of it: which server and tool, with what (clipped), whether it answered,
   * and how much; `by`: 可查 (it called by itself) or the user's 批准 on a card.
   */
  | (Base & { readonly type: 'tool'; readonly intent?: string; readonly progressId?: string; readonly server: string; readonly serverName: string; readonly tool: string; readonly args: string; readonly ok: boolean; readonly error?: string; readonly size: number; readonly by: 'read' | 'approved' })
  /** The user kept or waved off a 记住？. */
  | (Base & { readonly type: 'remembered'; readonly remember: string; readonly done: 'saved' | 'skipped' });

export interface State {
  /** Off until the user starts it: nothing is approved on their behalf before that. */
  enabled: boolean;
  /** Only what stopped after this moment is 领航's to handle. */
  since: string;
  /**
   * The version of rules.md as the user last saved it, or as it was written with their say (lead-files.ts). 领航 goes by the rules
   * in the file only while it is that version: a file changed by anything else counts for nothing until the user saves it again.
   */
  rulesSeal: string;
  /** Conversations the user keeps to themselves (我自己来). */
  manual: string[];
  /** Keys of events already handled, oldest first. */
  handled: string[];
  /** 我知道了: per conversation, the reminder the user waved off (`reminder`); a newer one shows again. */
  dismissed: Record<string, string>;
  /**
   * The user's words or approved tool cards (their thread line IDs), oldest first; `started`: a run on them began. Kept so a
   * restart neither loses them nor carries out twice what a run had already done: waiting ones are taken up again,
   * a started one is said to be cut off.
   */
  pending: { id: string; started?: true }[];
  /**
   * The merge rule, per project (state.json `grants`): where the user lets 领航 merge a branch by itself (ticked 以后直接合 on a
   * merge card; nothing else grants it), the limits it may merge within (lead-work.ts `mergeRule`). A project not here: every
   * merge there is the user's. (An older version's `limits`, sizes raised for merges under 做完直接合, grant nothing: kept, unread.)
   */
  grants: Record<string, MergeLimits>;
  /** Outside tools (lead-mcp.ts): MCP servers and each tool's tier; their credentials are apart, in tool-secrets.json. */
  tools: McpServer[];
  /** 思考量: how much its model thinks before it answers (lead-engine.ts THINKING); high until the user says otherwise. */
  thinking: Thinking;
  /** What Enter does while 领航 answers (both Apps): 'steer' puts the words into the run going on (插话, the default), 'queue' has them wait for a run of their own. */
  busyEnter: BusyEnter;
  /** Since which of the user's words a conversation is kept (lead/sessions/<name>): what was said from then on is in it. */
  kept: Record<string, string>;
  /** What an older version kept here and `migrate` carried into the three texts: written back as it was, never read, so that version still finds it. */
  past: Record<string, unknown>;
  /** Why 领航's 工作间 was last found unusable ('' while it works): the user is told when that changes, not at every run or restart. */
  roomDown: string;
  /** The most its model may cost in a day, in USD (lead-spend.ts); 0: no cap. Reached, only the user's own words are answered until the day turns. */
  spendCap: number;
  /** 巡查: whether the tasks are looked over every few minutes (lead-patrol.ts); on until the user says otherwise. `patrolled`: the findings already told, oldest first. */
  patrol: boolean;
  patrolled: string[];
  /** 闹钟: what 领航 set to be woken for, each in the kept conversation it was set in. */
  alarms: Alarm[];
  /** 简报: the time of day it is written (`HH:MM` in the workspace's zone, '' = never), the day of the last one, and when that was. */
  briefAt: string;
  briefed: string;
  briefedAt: string;
}
export interface LeadConversation {
  readonly id: string; readonly projectId: string; readonly name: string; readonly status: string;
  readonly attention: boolean; readonly job: string; readonly account: string;
  /** Its newest turn. */
  readonly last?: { readonly id: string; readonly finishedAt: string };
  /** Started by a schedule (定时), not by the user typing there. */
  readonly scheduled?: boolean;
}
export interface LeadProject {
  readonly execution?: { hostId: string; hostName: string; reason: string };
  readonly id: string;
  /** Verifiable aliases for the project (configured alias, README heading, package/repo/dir name). */
  readonly aliases?: readonly string[];
  /**
   * Accounts that can hold a conversation here, with how full each one's fullest usage window is (null: unknown).
   * `paid`: signed in with keys from the environment, maybe billed by use: new work never moves to it on its own.
   */
  readonly accounts: readonly { readonly name: string; readonly type: string; readonly used: number | null; readonly paid?: boolean }[];
  readonly defaultAccount: string;
}
/** What 领航 reaches the rest of the backend through: the same functions the App's and the phone's requests call. */
export interface LeadHost {
  readPull?(url:string):Promise<import('./lead-watch.js').PullState>;
  llm(): SystemLLMConfig;
  /** The models one may pick for 领航, and the one picked ('' = the first). */
  models(): { names: string[]; chosen: string };
  /**
   * The user's time zone (the workspace's, the clock of 定时): a day of spending is a day there, and 简报时间 and an alarm's
   * time are read in it (`zone`). Not given: the backend machine's own.
   */
  readonly timeZone?: () => string;
  conversations(): LeadConversation[];
  /**
   * The archived conversations' ids. A card about one stays as it was (not answered, closed or dropped), but does not wait for
   * the user: 等你 neither lists nor counts it, until the conversation is restored (and only if it still waits then).
   */
  readonly archived?: () => ReadonlySet<string>;
  turns(conversationId: string): Turn[];
  liveTurns(): Turn[];
  job(conversationId: string): { job: Job } | undefined;
  changes(conversationId: string): Promise<Changes>;
  /** Read-only check. Never cache a delivery or close a branch just because its worker failed. */
  readonly untouchedBranch?: (id: string, jobId: string) => Promise<boolean>;
  /** Uncommitted changes in a project's main workspace directory (for non-branch tasks before confirmation). */
  readonly workspaceChanges?: (projectId: string) => Promise<WorkspaceChanges | undefined>;
  answer(turnId: string, input: { id: string; decision?: 'allow' | 'deny'; answers?: Record<string, string> }): Promise<void>;
  /** Sends a message as the user would, with files given to 领航 as its attachments; answers with the turn it started or went into ('' when it was queued). */
  send(conversationId: string, text: string, attachments?: readonly string[], source?: 'relay' | 'card' | 'lead'): Promise<SendReceipt>;
  /**
   * Accepts a job: its agent merges it. A delivery job (jobs.ts `delivers`) needs the decision it is accepted on (`binding`:
   * its target, candidate commit and range), checked against how it stands now: anything changed throws `StaleDelivery`.
   */
  accept(conversationId: string, automatic?: boolean, binding?: Binding): Promise<string>;
  /**
   * A delivery job's candidate as it stands now (read from git, and kept on the job): what lands in its target and what
   * does not. Not given: this backend has no delivery jobs.
   */
  readonly delivery?: (conversationId: string) => Promise<Candidate>;
  /**
   * 复审: opens a new conversation in the delivery job's project on `account` and starts its read-only reviewer turn (role
   * `review`, in the job's worktree, without CoderFleet's own tools), with `prompt` (lead-review.ts `reviewPrompt`). Answers with
   * the conversation and the turn. Not given: this backend has no delivery jobs.
   */
  readonly review?: (conversationId: string, account: string, prompt: string, model?: string) => Promise<{ conversationId: string; turnId: string }>;
  /**
   * 只交成果、不入库: a delivery job with nothing to merge is closed on the user's decision (`binding`, checked as for a
   * merge): what it sent is archived, then its worktree and branch are removed.
   */
  /** Only once archived. The user can keep working on the checkout as an ordinary manual branch. */
  readonly returnBranch?: (taskId: string, id: string, candidate: string) => void;
  readonly closeDelivered?: (conversationId: string, binding: Binding) => Promise<void>;
  /**
   * Where branch work in the project would deliver to (jobs.ts `resolveTarget`), checked before anything starts: `requested`
   * the target the user named. Throws `LeadError` with what to ask when the target is not clear (never guessed from the checkout);
   * undefined when the project cannot have a branch (starting says why).
   */
  readonly target?: (projectId: string, requested: string, account: string) => Promise<{ target: string; from: TargetFrom; checkout: string; main: string } | undefined>;
  stop(turnId: string): Promise<void>;
  /** Where a file of the conversation's project is (`path` relative to the project); throws when it is not there or leaves the project. */
  file(conversationId: string, path: string): string | Promise<string | {path:string;dispose:()=>void}>;
  projects(): LeadProject[];
  /** Branch work must start in an isolated checkout. A handoff reuses its task's checkout. */
  start(projectId: string, account: string, text: string, attachments: readonly string[], mode: Pick<WorkMode, 'job' | 'answer' | 'reviewPolicy'> & {taskId:string; reviewer?:string; target?: string; reuse?: {from:string; id:string; turn?:string}}, model?: string): Promise<{ conversationId: string; turnId: string; job: boolean; reason: string; delivery?: StartDelivery }>;
  // (`model`: the model its turn runs on; not given, the account's default.)
  /** 派活选模型 (config.conf): the order account types are tried in and each type's model per 难度; none set, as before. */
  readonly dispatchRules?: () => DispatchRules;
  /**
   * The models an account of the project can be told to use: their ids, or null when it takes any name but lists none.
   * Throws when it takes no model at all, or its list cannot be read.
   */
  readonly modelIds?: (projectId: string, account: string) => Promise<readonly string[] | null>;
  /** Every conversation whose next move is the user's (the same reading the sidebar shows), with what it waits for. */
  readonly waitingForUser?: () => { id: string; name: string; projectId: string; says: string }[];
  /**
   * Creating a project (project-create.ts), the same as the App's 新建项目: `accounts` a new one may be built on, `plan` checks
   * and changes nothing, `create` creates (what it made is taken back when a clone or init fails).
   */
  readonly projectCreation?: {
    accounts(): { name: string; type: string; proxy: string; remoteHost?: string }[];
    plan(input: CreateProjectInput): ProjectPlan|Promise<ProjectPlan>;
    /** Throws at once when it cannot start (nothing made); else the outcome: '' or a warning, or the reason it failed. */
    create(plan: ProjectPlan): Promise<string>;
  };
  /** 定时, the same functions the App's and the phone's 定时 pages call. */
  readonly schedules?: LeadSchedules;
  /**
   * How a stdio MCP server's command is run: in the 领航工具 container (started if it is not), never on the host. Answers with the
   * whole command line to spawn (`docker exec -i …`); none: this backend cannot run local tools.
   */
  readonly leadTools?: (command: readonly string[], env: readonly string[]) => Promise<readonly string[]>;
  /**
   * 领航's 工作间 (lead-workspace.ts): its own container, every project read-only in it, no network, no account. None: this
   * backend has none, and 领航 goes without the tools that run there.
   */
  readonly workspace?: LeadWorkspace;
  /** When a turn last put out anything (its log last grew), as an ISO time; '' when that is not known. What a patrol tells a hung turn by. */
  readonly activity?: (turnId: string) => string;
  /** The messages that wait to be sent to a conversation once it is free, oldest first. */
  readonly queued?: (conversationId: string) => { readonly id: string; readonly createdAt: string }[];
}

/** 定时 as 领航 reaches them. */
export interface LeadSchedules {
  /** Every 定时, one line each, for the model. */
  list(): string[];
  /** Checks a change and changes nothing: what the user would confirm (`summary`), what of its scope it changes, and whether that needs the user. */
  plan(change: ScheduleChange): { title: string; summary: string[]; changes: string[]; confirm: boolean };
  /** Does it (checked again); says what was done. */
  apply(change: ScheduleChange): string;
  /** 立即跑一次, with what the 定时 was confirmed for: the conversation it opened. */
  run(id: string): Promise<string>;
}
export interface MergeLimits { readonly files: number; readonly lines: number }
/**
 * How 领航 starts a piece of work: in its own branch (`job`), read-only for an answer (`answer`), or straight in the project's
 * directory; and whether its branch gets an independent review (`reviewPolicy`: by the size and risk of what it changed when
 * neither asked for nor waved off).
 */
export interface WorkMode { readonly reviewPolicy?: 'required' | 'skip'; readonly job: boolean; readonly answer: boolean; readonly why: string }


/**
 * Where a piece of work 领航 started in its own branch comes from and delivers to (统一交付), as its receipt and the task's
 * page say it: `start` the branch it was cut from at commit `base`, `checkout` what the project had checked out then, `target`
 * where it goes and why (`from`, jobs.ts `TargetFrom`).
 */
export interface StartDelivery { readonly branch: string; readonly start: string; readonly base: string; readonly checkout: string; readonly target: string; readonly from: TargetFrom }

/**
 * What a delivery job's decision card says and binds: the target and candidate (`binding`), where the branch came from, the
 * range that lands (入库差异, at most 40 files listed, the counts whole), what stays out of git (截图、脚本), the review and
 * the check it comes after. `only`: nothing lands; the decision is to close the branch with its results archived (只交成果).
 */
export interface DeliveryCard {
  readonly binding: Binding;
  readonly branch: string; readonly start: string; readonly base: string; readonly from: TargetFrom;
  readonly landing: Changes; readonly loose: readonly string[];
  readonly review: string; readonly only: boolean;
}

/**
 * Returned when the user confirms completion of a non-branch task while its project directory has uncommitted git changes,
 * so the user can choose whether to send the work back to the conversation to commit or finish without committing.
 */
export interface CommitPrompt {
  readonly project: string;
  readonly branch: string;
  readonly hasHead: boolean;
  readonly tracked: readonly string[];
  readonly untracked: readonly string[];
  readonly total: number;
  readonly conversation: string;
  readonly conversationName: string;
  readonly candidates: readonly { readonly id: string; readonly name: string; readonly project: string }[];
  readonly moreProjects?: readonly string[];
}

export class LeadError extends Error {}
/** A merge decision no longer holds: the job's target, candidate commit or range changed since it was made (re-check, new card). */
export class StaleDelivery extends LeadError {}
