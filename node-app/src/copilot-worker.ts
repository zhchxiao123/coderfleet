// The image installs the Node SDK and its matching, platform-specific runtime together.
// A fresh client owns one turn. Only the account's COPILOT_HOME survives between clients.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { attachments, emit, errorMessage, fileDeliveryHint, object, openMailbox, pumpCommands, runMain, str, system, withPaths, writeState, type BaseSpec, type Json } from './worker-kit.js';

interface Session {
  sessionId: string;
  permissionModeResult?: { success: boolean; mode: string };
  on(callback: (event: { type: string; data: Json }) => void): void;
  send(input: Json): Promise<unknown>;
  sendAndWait(input: Json, timeout: number): Promise<unknown>;
  abort(): Promise<void>;
}
interface Client {
  start(): Promise<void>;
  stop(): Promise<void>;
  createSession(config: Json): Promise<Session>;
  resumeSession(id: string, config: Json): Promise<Session>;
}

interface Card {
  id: string; question: string; choices: string[]; free: boolean;
  request: Json; resolve(value: string): void;
}

// Parallel tool calls can ask concurrently. Give each its own ID and show one card at a time.
class Cards {
  private readonly queue: Card[] = [];
  private timer?: NodeJS.Timeout;
  private closed = false;
  constructor(private readonly spec: BaseSpec) {}
  get waiting(): boolean { return this.queue.length > 0; }

  private ask(request: Json, question = ''): Promise<string> {
    if (this.closed) return Promise.resolve('');
    const choices = Array.isArray(request.choices) ? request.choices.filter(item => typeof item === 'string') : [];
    return new Promise(resolve => {
      this.queue.push({ id: randomUUID(), question, choices, free: request.allowFreeform !== false, request, resolve });
      if (this.queue.length === 1) this.show();
    });
  }
  readonly permission = async (request: Json) => {
    const decision = await this.ask(request);
    return { kind: !this.closed && decision === 'allow' ? 'approve-once' : 'reject' };
  };
  readonly input = async (request: Json) => {
    const question = str(request.question);
    if (!question) throw new Error('Copilot 返回了空问题');
    const answer = await this.ask(request, question);
    if (!answer || this.closed) throw new Error('Copilot 提问已取消或超时');
    return { answer, wasFreeform: !Array.isArray(request.choices) || !request.choices.includes(answer) };
  };
  private show(): void {
    const card = this.queue[0];
    if (!card) return;
    const timeout = this.spec.permission_timeout * 1000;
    const fields = { tool_call_id: card.id, at: new Date().toISOString(), deadline: new Date(Date.now() + timeout).toISOString() };
    if (card.question) {
      system(this.spec, 'coderfleet_question_pending', { ...fields, questions: [{ question: card.question, header: '', multiSelect: false,
        options: card.choices.map(label => ({ label, description: '' })) }] });
    } else {
      system(this.spec, 'coderfleet_permission_pending', { ...fields, tool_use_id: str(card.request.toolCallId),
        tool_name: str(card.request.kind) || 'Copilot', tool_input: card.request, decision_only: true, can_allow: true });
    }
    this.timer = setTimeout(() => this.finish('timed_out'), timeout);
  }
  private finish(status: string, value = ''): void {
    clearTimeout(this.timer);
    const card = this.queue.shift();
    if (!card) return;
    system(this.spec, card.question ? 'coderfleet_question_closed' : 'coderfleet_permission_closed', { tool_call_id: card.id, status });
    card.resolve(value);
    if (!this.closed) this.show();
  }
  answer(kind: string, payload: Json): boolean {
    const card = this.queue[0];
    if (!card || card.id !== payload.tool_call_id) return false;
    if (card.question) {
      const answer = str(object(payload.answers)[card.question]);
      if (kind !== 'answer' || !answer.trim() || (!card.free && !card.choices.includes(answer))) return false;
      this.finish('answered', answer);
    } else {
      const decision = payload.decision;
      if (kind !== 'approval' || (decision !== 'allow' && decision !== 'deny') || 'updated_input' in payload || payload.message) return false;
      this.finish(decision === 'allow' ? 'approved' : 'denied', decision);
    }
    return true;
  }
  close(): void {
    this.closed = true;
    while (this.waiting) this.finish('cancelled');
  }
}

export async function runCopilot(spec: BaseSpec): Promise<number> {
  const mailbox = openMailbox(spec);
  writeState(spec);
  const cards = new Cards(spec);
  let client: Client | undefined, session: Session | undefined;
  let pump: ReturnType<typeof pumpCommands> | undefined;
  let stopped = false;
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    system(spec, 'coderfleet_interrupted');
    cards.close();
    void session?.abort().catch(() => undefined);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  const token = process.env.COPILOT_GITHUB_TOKEN;
  try {
    if (!token) throw new Error('请设置 COPILOT_GITHUB_TOKEN');
    system(spec, 'coderfleet_backend', { execution_backend: 'copilot-sdk' });
    const path = process.env.CODERFLEET_COPILOT_SDK || '/opt/coderfleet/node_modules/@microsoft/copilot-sdk/dist/index.js';
    const { CopilotClient, RuntimeConnection } = await import(pathToFileURL(path).href);
    const env = { ...process.env };
    delete env.GITHUB_TOKEN;
    delete env.GH_TOKEN;
    delete env.COPILOT_GITHUB_TOKEN;
    client = new CopilotClient({ mode: 'coding-agent', github: { token, useLoggedInUser: false },
      runtime: RuntimeConnection.forSpawnedStdio({ workingDirectory: spec.cwd, env }) }) as Client;
    await client.start();
    const config = { workingDirectory: spec.cwd, ...(spec.model ? { model: spec.model } : {}), events: { streaming: true },
      permissions: { mode: 'manual', onRequest: cards.permission }, interaction: { onUserInputRequest: cards.input } };
    session = spec.session_id ? await client.resumeSession(spec.session_id, config) : await client.createSession(config);
    if (!session.sessionId || (spec.session_id && session.sessionId !== spec.session_id)) throw new Error('Copilot 会话不匹配');
    if (!session.permissionModeResult?.success || session.permissionModeResult.mode !== 'manual') throw new Error('Copilot 未确认手动审批模式');
    if (stopped) return 143;
    system(spec, 'coderfleet_session', { session_id: session.sessionId });
    const streamed = new Set<string>();
    session.on(({ type, data }) => {
      if (stopped) return;
      const id = str(data.messageId);
      if (type === 'assistant.message_delta' || type === 'assistant.message') {
        const delta = type === 'assistant.message_delta' ? str(data.deltaContent) : streamed.has(id) ? '' : str(data.content);
        if (delta) {
          streamed.add(id);
          emit('stream_event', { event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: delta } } });
        }
      } else if (type === 'tool.execution_start') {
        emit('assistant', { message: { content: [{ type: 'tool_use', id: data.toolCallId, name: data.toolName, input: object(data.arguments) }] } });
      } else if (type === 'tool.execution_complete') {
        emit('user', { message: { content: [{ type: 'tool_result', tool_use_id: data.toolCallId, is_error: !data.success,
          content: str(object(data.result).content) || str(object(data.error).message) }] } });
      }
    });
    const hint = fileDeliveryHint(spec);
    const prompt = withPaths(spec.prompt, attachments(spec.cwd, spec.images)) + (hint ? '\n\n' + hint : '');
    const result = session.sendAndWait({ prompt }, 86_400_000);
    mailbox.publish('accepting');
    system(spec, 'coderfleet_control_ready', { capabilities: ['approval', 'answer', 'interrupt', 'message'], permission_mode: 'default' });
    pump = pumpCommands(spec, mailbox, async ({ id, kind, payload }) => {
      if (kind === 'interrupt') { stop(); mailbox.acknowledge(id, { interrupted: true }); }
      else if (kind === 'ping') mailbox.acknowledge(id, { connected: true });
      else if (kind === 'message' && session && !stopped && !cards.waiting && str(payload.text).trim() && (!Array.isArray(payload.images) || !payload.images.length)) {
        try {
          await session.send({ prompt: payload.text, mode: 'immediate' });
          system(spec, 'coderfleet_message_accepted', { request_id: id, text: payload.text, images: [], at: new Date().toISOString() });
          mailbox.acknowledge(id, { queued_in_sdk: true });
        } catch { mailbox.acknowledge(id, undefined, 'Copilot 未接受插话'); }
      } else if (cards.answer(kind, payload)) mailbox.acknowledge(id);
      else mailbox.acknowledge(id, undefined, 'Copilot 未接受该操作，请检查当前问题或审批');
    });
    await result;
    return stopped ? 143 : 0;
  } catch (error) {
    if (stopped) return 143;
    const message = (error as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND'
      ? '请更新项目镜像以安装 GitHub Copilot SDK' : errorMessage(error);
    emit('error', { message: token ? message.replaceAll(token, '[redacted]') : message });
    return 1;
  } finally {
    cards.close();
    pump?.stop();
    await pump?.done.catch(() => undefined);
    await client?.stop().catch(() => undefined);
    mailbox.close();
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
}

await runMain(import.meta.url, runCopilot);
