// 领航's engine: one run of the system model with tools, on pi's agent loop (the
// @earendil-works/pi-coding-agent SDK, shipped whole in dist/vendor/pi). The loop, the streamed
// answer, the retries of a failed request and the compaction of a conversation that outgrows the
// model's context are pi's. What the model may do is not: pi's project files (AGENTS.md, skills,
// extensions, settings) are not read, and the only tools are the ones the caller passes. pi's own
// file and shell tools are among them only for a run given 领航's 工作间 (`workspace`), and then they
// are carried out there (lead-workspace.ts), never on this machine.
// A run is one of two kinds. With `session` it goes on with a conversation kept in a file there
// (领航's own thread with the user, and each task's): what was said before is the model's to read,
// also after a restart. Without it the run starts from nothing and leaves nothing (one event).
// What lead-engine-contract.test.mjs pins of pi is what this relies on.
import { chmodSync, mkdirSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';
import { message, record, text } from './state.js';
import { chatWindow, DECISION_REPLY, prepareHistory, READ_CONTEXT, type ContextPages, type SessionHistory } from './lead-context.js';
import { masked } from './fixed-rules.js';
import { WORKSPACE_HOME, WORKSPACE_WRITABLE, workspaceBackends, type GrepInput, type WorkspaceRun } from './lead-workspace.js';
import { configured, proxyFetch, type SystemLLMConfig } from './translate.js';
import { THINKING_HINT, thinkingRelated } from './lead-failure.js';

/** A tool the model may call: its name, what it is for, and the JSON Schema of its input. */
export interface ToolSpec { readonly name: string; readonly description: string; readonly parameters: Record<string, unknown> }
export interface ToolCall { readonly name: string; readonly input: Record<string, unknown> }
/** An image the prompt comes with: base64 data and its type. */
export interface Image { readonly data: string; readonly mimeType: string }
/** What a call in the 工作间 came to: what it printed or read, images it read, and whether it went wrong. */
export interface WorkOutput { readonly output: string; readonly failed?: boolean; readonly images?: readonly Image[] }

/** 思考量: how much the model reasons before it answers (pi's levels; the ones 领航 offers). */
export const THINKING = ['off', 'low', 'medium', 'high'] as const;
export type Thinking = typeof THINKING[number];
export const thinkingOf = (value: unknown): Thinking | undefined => THINKING.find(level => level === value);

/** How complete the token usage reported for a run or request is; never disguises unknown usage as 0. */
export type UsageCompleteness = 'complete' | 'partial' | 'missing';

/** What a run used: every request it made (compaction's too), in tokens, and what they cost. */
export interface Usage {
  readonly requests: number;
  /** Tokens put to the model that no cache held, written by it, read from its cache, and written to its cache. */
  readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number;
  /** In USD, by the price pi's catalog has for the model. null: the catalog has none, or usage was missing, and none is guessed. */
  readonly cost: number | null;
  /** Whether every counted request reported usable input/output tokens ('complete'), only some did ('partial'), or none did ('missing'). */
  readonly completeness: UsageCompleteness;
  /** Requests in this run whose usage was missing or partially missing. */
  readonly missingRequests: number;
  readonly partialRequests: number;
}

export class EngineError extends Error {}
/** The run was stopped from outside (`signal`): it ends there and is not carried on. */
export class StoppedError extends EngineError {}

export interface RunOptions {
  readonly llm: SystemLLMConfig;
  /** Where pi keeps its (empty) credential file; the key itself stays in memory. */
  readonly directory: string;
  readonly system: string;
  readonly prompt: string;
  /** Shown to the model with the prompt; it is then registered as taking images. */
  readonly images?: readonly Image[];
  readonly tools: readonly ToolSpec[];
  /** A tool may answer with images: shown to a model pi's catalog says takes them; to any other pi says in words that an image was left out. */
  readonly toolImages?: boolean;
  /**
   * 领航's 工作间: the model also gets pi's own read, ls, grep, find and bash, carried out there, and write, into its home only
   * (`WORKSPACE_TOOLS`). `cwd`: the directory in there that relative paths and commands start from.
   */
  readonly workspace?: WorkspaceRun;
  /**
   * Performs a call. `end`: the run is over with it, the model is not asked again. `images` go with the output.
   * `work`: the call is one of the 工作间's tools, and this carries it out there (it never throws: what went wrong is its output).
   */
  call(call: ToolCall, work?: () => Promise<WorkOutput>): Promise<{ output: string; end?: boolean; finish?: boolean; images?: readonly Image[] }>;
  readonly limitMs: number;
  /** Stops the run the way its time limit does. */
  readonly signal?: AbortSignal;
  /** How much the model thinks before it answers; 'off' sends no thinking setting at all. */
  readonly thinking?: Thinking;
  /** A directory: the conversation kept there is gone on with (made on the first run). */
  readonly session?: string;
  readonly pages?: ContextPages;
  /** What the model has written so far in the message it is on. */
  onText?(text: string): void;
  /** What the model wrote in a message it finished (between tool calls, or its last words); messages with no text are left out. */
  onMessage?(text: string): void;
  onTool?(call: ToolCall): void;
  /**
   * Called once the run can take what is said while it goes on. `add(text)` puts words before the model's next step, or, said
   * while it writes its last words, has it go on with them; false once the run is past taking any (they are then for a run of
   * their own). `takeBack(text)` takes words given to `add` back while the model has not read them yet: true when it had not
   * (they are then the caller's again), false when it had, or they were never given.
   */
  onOpen?(add: (text: string) => boolean, takeBack: (text: string) => Promise<boolean>): void;
  /** Words given to `add` were put to the model. Any that never are (the run ended first) are the caller's to take up again. */
  onTaken?(text: string): void;
  /** What the run used, once, when it is over, however it ended (answered, failed, stopped, out of time). */
  onUsage?(usage: Usage): void;
  /** A hint for local review. The only evidence is the original user line. */
  onDecision?(replaces:string): void;
}

// The part of pi's SDK used here.
interface PiCost { readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number }
interface PiModel { readonly id: string; readonly provider?: string; readonly contextWindow: number; readonly maxTokens: number; readonly input?: readonly string[]; readonly reasoning?: boolean; readonly compat?: unknown; readonly thinkingLevelMap?: unknown; readonly cost?: PiCost }
/** What a request used, as pi says it on the assistant's message (and on a compaction's result): tokens, and their cost by the model's registered price. */
export interface PiUsage { readonly input?: number; readonly output?: number; readonly cacheRead?: number; readonly cacheWrite?: number; readonly totalTokens?: number; readonly cost?: { readonly total?: number } }
type PiStream = (model: unknown, context: unknown, options?: Record<string, unknown>) => unknown;
interface PiRuntime {
  getModels(): readonly PiModel[];
  getModel(provider: string, id: string): PiModel | undefined;
  registerProvider(id: string, config: Record<string, unknown>): void;
  setRuntimeApiKey(provider: string, key: string): Promise<void>;
  streamSimple: PiStream;
  completeSimple: PiStream;
}
interface PiMessage { readonly role: string; readonly toolName?: string; readonly content?: unknown; readonly stopReason?: string; readonly errorMessage?: string; readonly usage?: PiUsage }
interface PiEvent {
  readonly type: string; readonly message?: PiMessage; readonly toolName?: string; readonly args?: unknown;
  /** (`compaction_end`.) */
  readonly result?: { readonly usage?: PiUsage };
  readonly aborted?: boolean;
  readonly assistantMessageEvent?: { readonly type: string; readonly delta?: string };
}
interface PiSession {
  readonly messages: readonly PiMessage[];
  subscribe(listener: (event: PiEvent) => void): () => void;
  prompt(text: string, options?: { images?: readonly { type: 'image'; data: string; mimeType: string }[] }): Promise<void>;
  steer(text: string): Promise<unknown>;
  readonly pendingMessageCount: number;
  clearQueue(): { steering: string[]; followUp: string[] };
  abort(): Promise<void>;
  dispose(): void;
}
/** One of pi's own tools, as its `create…ToolDefinition` makes it. */
interface PiTool {
  readonly name: string; readonly description: string; readonly parameters: Record<string, unknown>;
  execute(id: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<{ readonly content: readonly { readonly type: string; readonly text?: string; readonly data?: string; readonly mimeType?: string }[]; readonly isError?: boolean }>;
}
type PiToolMaker = (cwd: string, options?: Record<string, unknown>) => PiTool;
interface Pi {
  buildSessionProjection(path: unknown[]): unknown;
  createReadToolDefinition: PiToolMaker; createLsToolDefinition: PiToolMaker; createGrepToolDefinition: PiToolMaker;
  createFindToolDefinition: PiToolMaker; createBashToolDefinition: PiToolMaker; createWriteToolDefinition: PiToolMaker;
  createAgentSession(options: Record<string, unknown>): Promise<{ session: PiSession }>;
  ModelRuntime: { create(options: Record<string, unknown>): Promise<PiRuntime> };
  SessionManager: { inMemory(cwd: string): unknown; create(cwd: string, directory: string): SessionHistory; open(file: string, directory: string): SessionHistory };
  SettingsManager: { inMemory(settings: Record<string, unknown>): unknown };
  createExtensionRuntime(): unknown;
}

let loaded: Promise<Pi> | undefined;
const pi = (): Promise<Pi> => loaded ??= import(new URL('./vendor/pi/index.js', import.meta.url).href) as Promise<Pi>;

const PROVIDER = 'coderfleet-system';
const APIS: Record<string, { api: string; baseUrl: string }> = {
  anthropic: { api: 'anthropic-messages', baseUrl: 'https://api.anthropic.com' },
  openai: { api: 'openai-completions', baseUrl: 'https://api.openai.com/v1' },
};
/**
 * The pi API an OpenAI model is called through. OpenAI's own endpoint takes the Responses API: its newer models
 * refuse function tools on Chat Completions (they reason, and will not be told not to). Other services that speak
 * OpenAI's protocol mostly have Chat Completions only.
 */
export function openaiApi(baseUrl: string): string {
  let host = 'api.openai.com';
  try { if (baseUrl) host = new URL(baseUrl).hostname; } catch { /* not a URL: as given, Chat Completions */ host = ''; }
  return host === 'api.openai.com' ? 'openai-responses' : 'openai-completions';
}
/** For a model pi's catalog does not know: small enough for any current model, so a long run is compacted in time. */
const CONTEXT_WINDOW = 100_000;
/** The most a model is asked to write in one answer: room for its thinking and a page of findings, whatever more it could. */
const MAX_OUTPUT = 32_000;
/** For a model pi's catalog does not know: what every current model's own limit allows (some stop at 8192). */
const UNKNOWN_OUTPUT = 8192;

const NO_PRICE: PiCost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
/**
 * The price pi's catalog has for a model id, per million tokens (with its tiers, when it has some): the one of the service the
 * interface is (Anthropic's, OpenAI's) when it lists the model; else the one every service that prices it agrees on. None when
 * no service prices it, or they disagree: a price is never guessed.
 */
export function catalogPrice(models: readonly PiModel[], provider: string, id: string): PiCost | undefined {
  const priced = models.filter(item => item.id === id && item.cost && (item.cost.input > 0 || item.cost.output > 0));
  const own = priced.find(item => item.provider === provider);
  if (own) return own.cost;
  const prices = new Set(priced.map(item => JSON.stringify(item.cost)));
  return prices.size === 1 ? (priced[0] as PiModel).cost : undefined;
}

let catalog: Promise<readonly PiModel[]> | undefined;
/** Whether pi's catalog has a price for the model (`catalogPrice`): what a run on it costs is then known. `directory`: as `RunOptions.directory`. */
export async function priced(llm: Pick<SystemLLMConfig, 'provider' | 'model'>, directory: string): Promise<boolean> {
  catalog ??= (async () => {
    mkdirSync(directory, { recursive: true });
    return (await (await pi()).ModelRuntime.create({ authPath: join(directory, 'auth.json'), modelsPath: null })).getModels();
  })();
  let models: readonly PiModel[];
  try { models = await catalog; } catch (error) { catalog = undefined; throw error; }
  return Boolean(catalogPrice(models, llm.provider, llm.model));
}

/** The file of the conversation kept in `directory`, or none yet: one pi wrote there (`<time>_<id>.jsonl`), the newest of them. */
export function sessionFile(directory: string): string | undefined {
  try { return readdirSync(directory).filter(name => /^\d{4}-\d\d-\d\dT[\d-]+Z_[\w-]+\.jsonl$/.test(name)).sort().map(name => join(directory, name)).at(-1); }
  catch { return undefined; }
}

/** The text of a message, without its tool calls. */
const written = (message: PiMessage): string => (Array.isArray(message.content) ? message.content : []).map(block => record(block)).filter(block => block.type === 'text').map(block => text(block.text)).join('').trim();

const hasOutput = (message: PiMessage): boolean =>
  Array.isArray(message.content) && message.content.some(block => {
    const item = record(block);
    if (item.type === 'text') return text(item.text).trim().length > 0;
    if (item.type === 'thinking') return text(item.thinking).trim().length > 0;
    return item.type === 'toolCall' || item.type === 'tool_use';
  });

const tokenCount = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Classifies one provider request's reported usage so missing or partial upstream metrics are tagged explicitly
 * instead of silently recorded as zero.
 */
export function classifyRequestUsage(
  usage: PiUsage | undefined,
  options: { readonly producedOutput: boolean; readonly failedWithoutOutput?: boolean },
): { readonly status: 'ignored' | UsageCompleteness; readonly input: number; readonly output: number; readonly cacheRead: number; readonly cacheWrite: number; readonly cost: number } {
  const input = tokenCount(usage?.input);
  const output = tokenCount(usage?.output);
  const cacheRead = tokenCount(usage?.cacheRead);
  const cacheWrite = tokenCount(usage?.cacheWrite);
  const reportedTotal = tokenCount(usage?.totalTokens);
  const cost = tokenCount(usage?.cost?.total);
  const promptTotal = input + cacheRead + cacheWrite;
  const sumTokens = promptTotal + output;
  if (options.failedWithoutOutput && sumTokens === 0 && reportedTotal === 0) {
    return { status: 'ignored', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  }
  if (!usage || sumTokens === 0) {
    return { status: 'missing', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  }
  const missingPrompt = promptTotal === 0;
  const missingOutput = output === 0 && options.producedOutput;
  const unattributed = reportedTotal > sumTokens;
  if (missingPrompt || missingOutput || unattributed) {
    return { status: 'partial', input, output, cacheRead, cacheWrite, cost };
  }
  return { status: 'complete', input, output, cacheRead, cacheWrite, cost };
}

/**
 * pi's own read, ls, grep, find, bash and write, with their backends in 领航's 工作间: what a call reads, lists, searches,
 * runs or writes is there, at that container's paths (`cwd` is one of them), never on this machine. Their inputs and the
 * way a long file or output is cut are pi's; what they say they do is said in 领航's words, for where they run.
 * (pi's grep always runs ripgrep on this machine, so only its input is kept and the search is done there. Of this machine pi
 * asks one thing only: whether a path of that name is here too, when it settles how a path to read or write is spelled;
 * nothing is opened.)
 */
function workspaceTools(sdk: Pi, { box, cwd, fileBase = cwd, state }: WorkspaceRun, signal?: AbortSignal): PiTool[] {
  const on = workspaceBackends(box, signal, state, fileBase);
  const where = '项目在 /projects/<项目名>（只读）。相对路径从 ' + fileBase + ' 算起。';
  const grep = sdk.createGrepToolDefinition(fileBase);
  const tools: PiTool[] = [
    { ...sdk.createReadToolDefinition(fileBase, { operations: on.read }), description: '读工作间里当前磁盘上的文件。文本给你内容（最多 2000 行或 50KB，更长的用 offset、limit 接着读），图片给你看。' + where + '密钥和登录信息的文件不读。' },
    { ...sdk.createLsToolDefinition(fileBase, { operations: on.ls }), description: '列出工作间里一个目录的内容（目录名后带 /，含隐藏文件）。' + where },
    { ...grep, description: '在工作间的一个目录或文件里按内容搜索，给出匹配的行（文件:行号: 内容）。默认最多 100 处，按 .gitignore 跳过不相干的文件。' + where,
      execute: async (_id, input) => ({ content: [{ type: 'text', text: await on.grep({ ...input, path: posix.resolve(fileBase, text(input.path) || '.') } as GrepInput) }] }) },
    { ...sdk.createFindToolDefinition(fileBase, { operations: on.find }), description: '在工作间的一个目录里按文件名的 glob 找文件（如 *.ts、src/**/*.test.ts），给出相对路径。' + where },
    { ...sdk.createBashToolDefinition(cwd, { operations: on.bash, exposeSessionEnvironment: false }), description: '在 ' + fileBase + ' 里跑一条 bash 命令，可查看 git 记录和改动、做统计或对比。工作间里的项目只读，没有网络。一次查看一个项目，测试和构建交给项目对话。输出太长只留最后一段。可以给 timeout（秒）。' },
    { ...sdk.createWriteToolDefinition(cwd, { operations: on.write }), description: '把内容写成一个文件（没有就新建，有就整个换掉，上级目录自动建）。只能写在 ' + WORKSPACE_WRITABLE.map(name => WORKSPACE_HOME + '/' + name + '/').join(' 和 ') + ' 下面：总结、对比、报告这类你自己的东西；项目里的文件改不了，要改就让项目对话去改。' },
  ];
  if (state?.inspection) return tools.filter(tool => ['ls', 'read', 'grep', 'find'].includes(tool.name));
  return state?.localError ? tools.filter(tool => tool.name !== 'write') : tools;
}

export async function inspectWorkspace({ box, cwd, state }: WorkspaceRun, kind: 'ls' | 'read', path: string, signal?: AbortSignal): Promise<string> {
  const sdk = await pi();
  const on = workspaceBackends(box, signal, state);
  const tool = kind === 'ls' ? sdk.createLsToolDefinition(cwd, { operations: on.ls })
    : sdk.createReadToolDefinition(cwd, { operations: on.read });
  const result = await tool.execute(kind, { path }, signal);
  if (result.content.some(block => block.type === 'image')) throw new Error('图片请在项目的文件面板查看');
  const output = result.content.map(block => block.text).join('\n');
  if (result.isError) throw new Error(output);
  return output;
}

/** Runs the model until it stops calling tools (its last words are the answer) or a call ends the run. */
export async function run(options: RunOptions): Promise<{ text: string; ended: boolean; usage: Usage }> {
  const { llm } = options;
  if (!configured(llm)) throw new EngineError(llm.problem || '领航的模型没有配好');
  const provider = APIS[llm.provider];
  if (!provider) throw new EngineError('未知的接口类型: ' + llm.provider);
  const sdk = await pi();
  mkdirSync(options.directory, { recursive: true });
  const kept = options.session;
  if (kept) mkdirSync(kept, { recursive: true, mode: 0o700 });
  const runtime = await sdk.ModelRuntime.create({ authPath: join(options.directory, 'auth.json'), modelsPath: null });
  const known = runtime.getModels().find(item => item.id === llm.model);
  // What the run costs is pi's to work out, by the price the model is registered with: the catalog's, or none.
  const price = catalogPrice(runtime.getModels(), llm.provider, llm.model);
  const thinking = options.thinking ?? 'off';
  // What pi's catalog knows of the model stays as it is: one that does not reason is sent no thinking, whatever 思考量 says;
  // one pi does not know is taken to reason.
  const reasons = thinking !== 'off' && known?.reasoning !== false;
  runtime.registerProvider(PROVIDER, {
    name: 'CoderFleet system model', baseUrl: llm.baseUrl || provider.baseUrl, apiKey: PROVIDER, api: llm.provider === 'openai' ? openaiApi(llm.baseUrl) : provider.api,
    // (How its thinking is asked for is the catalog's to say too: `compat`, `thinkingLevelMap`.)
    models: [{ ...(known?.compat ? { compat: known.compat } : {}), ...(known?.thinkingLevelMap ? { thinkingLevelMap: known.thinkingLevelMap } : {}),
      type: 'chat', id: llm.model, name: llm.model, reasoning: reasons, input: options.images?.length || (options.toolImages || options.workspace) && known?.input?.includes('image') ? ['text', 'image'] : ['text'], cost: price ?? NO_PRICE,
      contextWindow: known?.contextWindow ?? CONTEXT_WINDOW, maxTokens: known ? Math.min(known.maxTokens, MAX_OUTPUT) : UNKNOWN_OUTPUT }],
  });
  // Set as a value, not as configuration: pi reads `$NAME` and `!command` in a configured key.
  await runtime.setRuntimeApiKey(PROVIDER, llm.apiKey);
  if (llm.proxy) {
    // Every request of this run (compaction's too) goes through the model's proxy, and only these.
    const fetch = proxyFetch(llm.proxy);
    for (const name of ['streamSimple', 'completeSimple'] as const) {
      const original = runtime[name].bind(runtime);
      runtime[name] = (model, context, request) => original(model, context, { ...request, fetch });
    }
  }
  const model = runtime.getModel(PROVIDER, llm.model);
  if (!model) throw new EngineError('系统模型没有注册上：' + llm.model);

  let session: PiSession | undefined;
  let ended = false;
  // pi only terminates a tool batch if *every* call returned terminate. Unlike end,
  // finish never aborts a sibling call or hides the result of a failed tool.
  let finishing = false;
  // A 工作间 tool is carried out by pi's own definition of it; what it throws (no such file, a path refused) is its output.
  const work = (tool: PiTool, id: string, input: Record<string, unknown>) => async (): Promise<WorkOutput> => {
    try {
      const done = await tool.execute(id, input, options.signal);
      return { output: masked(done.content.filter(block => block.type === 'text').map(block => text(block.text)).join('\n')), failed: done.isError === true,
        images: done.content.flatMap(block => block.type === 'image' && block.data && block.mimeType ? [{ data: block.data, mimeType: block.mimeType }] : []) };
    } catch (error) { return { output: masked(message(error)), failed: true }; }
  };
  const file = kept && sessionFile(kept);
  const pool = options.pages?.chat ? options.pages.sessions : undefined;
  const history = kept ? (file ? pool?.take(file) ?? sdk.SessionManager.open(file, kept) : sdk.SessionManager.create(options.directory, kept)) : undefined;
  const recall = history && options.pages ? prepareHistory(history, options.pages, options.prompt) : '';
  const system = options.system + recall;
  // pi 1.6.1 persists changes to the loader's system sections. Its before_agent_start
  // override is request-only. Keep changing snapshots out of both JSONL and summaries.
  const promptExtension = {
    path: 'lead', resolvedPath: 'lead', sourceInfo: { source: 'lead', scope: 'temporary', origin: 'direct' },
    handlers: new Map<string, unknown[]>([
      ['before_agent_start', [() => ({ systemPrompt: system })]],
      ['context', [({ messages }: { messages: Parameters<ContextPages['project']>[0] }) => options.pages?.project(messages)]],
    ]),
    tools: new Map(), commands: new Map(), flags: new Map(), shortcuts: new Map(), messageRenderers: new Map(),
  };
  const given: readonly (ToolSpec & { native?: PiTool })[] = [...(options.workspace
    ? workspaceTools(sdk, options.workspace, options.signal).map(native => ({ name: native.name, description: native.description, parameters: native.parameters, native })) : []), ...options.tools,
    ...(history && options.pages?.chat && options.prompt.startsWith('## 用户刚对你说\n') ? [DECISION_REPLY] : []),
    ...(options.pages?.available ? [READ_CONTEXT] : [])];
  const tools = given.map(tool => ({
    name: tool.name, label: tool.name, description: tool.description, parameters: tool.parameters, executionMode: 'sequential',
    execute: async (id: string, input: unknown) => {
      // A call after the one that ended the run is not carried out.
      if (ended) return { content: [{ type: 'text', text: '已经结束' }], details: undefined, terminate: true };
      if (tool === DECISION_REPLY) {
        const {reply, replaces} = record(input);
        options.onDecision?.(text(replaces));
        finishing = true;
        return { content: [{ type: 'text', text: masked(text(reply)) }], details: { replaces: text(replaces) }, terminate: true };
      }
      const result = await options.call({ name: tool.name, input: record(input) }, tool.native && work(tool.native, id, record(input)));
      finishing = result.finish === true;
      if (result.end) { ended = true; void session?.abort(); }
      const images = (result.images ?? []).map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }));
      // What looks like a secret never reaches the model or the kept session, whatever tool brought it (`masked`).
      return { content: [{ type: 'text', text: masked(result.output) }, ...images], details: undefined, terminate: result.end === true || finishing };
    },
  }));
  const nothing = { diagnostics: [] };
  ({ session } = await sdk.createAgentSession({
    cwd: options.directory, agentDir: options.directory, modelRuntime: runtime, model, thinkingLevel: reasons ? thinking : 'off', noTools: 'builtin', customTools: tools,
    resourceLoader: {
      getExtensions: () => ({ extensions: [promptExtension], errors: [], runtime: sdk.createExtensionRuntime() }),
      getSkills: () => ({ skills: [], ...nothing }), getPrompts: () => ({ prompts: [], ...nothing }), getThemes: () => ({ themes: [], ...nothing }),
      getAgentsFiles: () => ({ agentsFiles: [] }), getSystemPrompt: () => 'CoderFleet 领航。以本轮系统提示为准。', getSystemPromptSource: () => undefined,
      getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources: () => {}, reload: async () => {},
    },
    sessionManager: history && options.pages?.chat ? chatWindow(history, sdk.buildSessionProjection) : history ?? sdk.SessionManager.inMemory(options.directory),
    // Chat already projects a bounded window and indexes the original entries.
    // pi's automatic summary reads the entire branch BEFORE the context hook,
    // including on resume with stale usage. Keep it for unwindowed runs only.
    settingsManager: sdk.SettingsManager.inMemory({ compaction: { enabled: !options.pages?.chat,
      // Bound replay even on very large models without misreporting their actual context window.
      reserveTokens: Math.max(model.contextWindow - 64_000, Math.min(16_384, Math.floor(model.contextWindow / 2))),
      keepRecentTokens: Math.min(10_000, Math.floor(model.contextWindow / 4)),
    }, retry: { enabled: true, maxRetries: 2, baseDelayMs: 1000 } }),
  }));
  let draft = '';
  const used = { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, missingRequests: 0, partialRequests: 0 };
  const count = (piUsage: PiUsage | undefined, opts: { readonly producedOutput: boolean; readonly failedWithoutOutput?: boolean }): void => {
    const item = classifyRequestUsage(piUsage, opts);
    if (item.status === 'ignored') return;
    used.requests += 1;
    used.input += item.input; used.output += item.output; used.cacheRead += item.cacheRead; used.cacheWrite += item.cacheWrite;
    used.cost += item.cost;
    if (item.status === 'missing') used.missingRequests += 1;
    else if (item.status === 'partial') used.partialRequests += 1;
  };
  const usage = (): Usage => {
    const total = used.input + used.output + used.cacheRead + used.cacheWrite;
    const completeness: UsageCompleteness =
      used.missingRequests === 0 && used.partialRequests === 0 ? 'complete'
      : total === 0 ? 'missing'
      : 'partial';
    return { ...used, cost: price && completeness !== 'missing' ? used.cost : null, completeness };
  };
  session.subscribe(event => {
    // Every request ends in an assistant's message (one that failed or was cut off too), but a compaction's: that says its own.
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const producedOutput = hasOutput(event.message);
      count(event.message.usage, { producedOutput, failedWithoutOutput: event.message.stopReason === 'error' && !producedOutput });
    }
    else if (event.type === 'compaction_end' && !event.aborted && event.result) count(event.result.usage, { producedOutput: true });
    if (event.type === 'message_start' && event.message?.role === 'assistant') { draft = ''; options.onText?.(''); }
    else if (event.type === 'message_update' && event.assistantMessageEvent?.type === 'text_delta') { draft += event.assistantMessageEvent.delta ?? ''; options.onText?.(draft); }
    else if (event.type === 'message_end' && event.message?.role === 'assistant') {
      if (event.message.stopReason !== 'aborted' && event.message.stopReason !== 'error') for (const words of shown.splice(0)) options.onTaken?.(words);
      const said = written(event.message);
      if (said) options.onMessage?.(said);
    }
    else if (event.type === 'tool_execution_start') options.onTool?.({ name: text(event.toolName), input: record(event.args) });
    else if (event.type === 'message_start' && event.message?.role === 'user') taken(written(event.message));
  });
  let late = false;
  // Whether words said meanwhile can still be taken (`onOpen`), and those of them the model was not shown yet.
  let open = true;
  const flying: string[] = [];
  // (Taken once the model has answered with them before it: put into the conversation by a step that then ended the run, they were not.)
  const shown: string[] = [];
  const taken = (said: string): void => {
    const at = flying.findIndex(words => words.trim() === said);
    if (at >= 0) shown.push(...flying.splice(at, 1));
  };
  const timer = setTimeout(() => { late = true; void session?.abort(); }, options.limitMs);
  const stop = (): void => { void session?.abort(); };
  options.signal?.addEventListener('abort', stop, { once: true });
  try {
    if (options.signal?.aborted) throw new StoppedError('停下了');
    const images = (options.images ?? []).map(image => ({ type: 'image' as const, data: image.data, mimeType: image.mimeType }));
    const live = session;
    const adding: Promise<unknown>[] = [];
    options.onOpen?.(words => {
      if (!open || ended || late || options.signal?.aborted) return false;
      flying.push(words);
      adding.push(live.steer(words).catch(() => { /* not queued: it stays in `flying`, for one more round */ }));
      return true;
    }, async words => {
      // (Words given a moment ago may not be in pi's queue yet: their steer is let finish first.)
      await Promise.allSettled([...adding]);
      if (!flying.includes(words) || !open || ended) return false;
      // pi keeps what waits for the next step as one queue: emptied, and the others put back in their order. Not in it any
      // more: the model's next step has them already, and they stay given.
      const { steering } = live.clearQueue();
      for (const other of steering) if (other !== words) adding.push(live.steer(other).catch(() => { /* stays in `flying` */ }));
      if (!steering.includes(words)) return false;
      flying.splice(flying.indexOf(words), 1);
      return true;
    });
    for (let next = options.prompt, first = true; ; first = false) {
      await session.prompt(next, first && images.length ? { images } : undefined);
      if (ended || late || options.signal?.aborted) break;
      // Words that came after the model's last step were not put to it: one more round, for them.
      while (adding.length) await Promise.allSettled(adding.splice(0));
      if (session.pendingMessageCount) session.clearQueue();
      if (!flying.length) break;
      next = flying.join('\n\n');
      shown.push(...flying.splice(0));
    }
    open = false;
    if (ended) return { text: '', ended: true, usage: usage() };
    if (options.signal?.aborted) throw new StoppedError('停下了');
    if (late) throw new EngineError('看了 ' + Math.round(options.limitMs / 60_000) + ' 分钟还没有定下来');
    const last = session.messages.at(-1);
    if (finishing && last?.role === 'toolResult') {
      if (last.toolName === DECISION_REPLY.name) return { text: written(last), ended: false, usage: usage() };
      return { text: '', ended: true, usage: usage() };
    }
    if (!last || last.role !== 'assistant') throw new EngineError('模型没有回答');
    if (last.stopReason === 'error' || last.stopReason === 'aborted') {
      const detail = last.errorMessage || last.stopReason;
      // (A model that takes no thinking setting refuses the request: said only when the refusal is about that, never on a timeout.)
      const hint = reasons && last.stopReason === 'error' && thinkingRelated(detail) ? '。' + THINKING_HINT : '';
      throw new EngineError('请求系统模型失败：' + detail + hint);
    }
    if (last.stopReason === 'length') throw new EngineError('模型输出未完成（达到长度上限）');
    return { text: written(last), ended: false, usage: usage() };
  } catch (error) {
    throw error instanceof EngineError ? error : new EngineError(message(error));
  } finally {
    open = false;
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', stop);
    session.dispose();
    options.onUsage?.(usage());
    // What was said holds rules, memories and what tools returned: the user's alone to read, as the thread and the state are.
    const file = kept && sessionFile(kept);
    if (file) try { chmodSync(file, 0o600); } catch { /* gone meanwhile */ }
    if (file && history && !options.signal?.aborted) pool?.release(file, history);
  }
}
