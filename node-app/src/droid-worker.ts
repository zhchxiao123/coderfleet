// Factory's non-interactive exec defaults to read-only. Pass the entire brief through stdin,
// so that a prompt beginning with --auto can never change the CLI's autonomy level.
import { execFile } from 'node:child_process';
import { attachments, emit, errorMessage, object, openMailbox, pumpCommands, runMain, str, system, withPaths, writeState, type BaseSpec } from './worker-kit.js';

export async function runDroid(spec: BaseSpec): Promise<number> {
  const mailbox = openMailbox(spec);
  writeState(spec);
  let cancelled = false;
  let pump: ReturnType<typeof pumpCommands> | undefined;
  const abort = new AbortController();
  const stop = (): void => {
    if (cancelled) return;
    cancelled = true;
    system(spec, 'coderfleet_interrupted');
    abort.abort();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  try {
    if (!process.env.FACTORY_API_KEY?.trim()) throw new Error('请设置 FACTORY_API_KEY');
    const prompt = withPaths(spec.prompt, attachments(spec.cwd, spec.images));
    const args = ['exec', '--output-format', 'json', '--require-folder-trust'];
    if (spec.session_id) args.push('--session-id', spec.session_id);
    if (spec.model) args.push('--model', spec.model);
    const output = new Promise<{ stdout: string; failed: boolean }>((resolve, reject) => {
      const child = execFile('droid', args, { cwd: spec.cwd, signal: abort.signal, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        if (error?.code === 'ENOENT') reject(new Error('请更新项目镜像以安装 Factory Droid'));
        else resolve({ stdout, failed: Boolean(error) });
      });
      child.stdin?.on('error', () => { /* execFile reports a failed launch */ }).end(prompt);
    });
    mailbox.publish('accepting');
    system(spec, 'coderfleet_backend', { execution_backend: 'droid-exec' });
    system(spec, 'coderfleet_control_ready', { capabilities: ['interrupt'], permission_mode: 'default' });
    pump = pumpCommands(spec, mailbox, command => {
      if (command.kind === 'interrupt') { stop(); mailbox.acknowledge(command.id, { interrupted: true }); }
      else if (command.kind === 'ping') mailbox.acknowledge(command.id, { connected: true });
      else mailbox.acknowledge(command.id, undefined, 'Droid 只支持只读分析');
    });
    // A non-zero exit can still carry a structured result. Do not expose the CLI's raw diagnostic or argv.
    const { stdout, failed } = await output;
    if (cancelled) return 143;
    let result;
    try { result = object(JSON.parse(stdout)); }
    catch { throw new Error('Droid 没有返回有效的 JSON 结果，请检查项目镜像'); }
    if (result.error_code === 'auth_error') throw new Error('Droid 认证失败，请检查 FACTORY_API_KEY');
    const id = str(result.session_id);
    if (failed || result.type !== 'result' || result.is_error || result.subtype !== 'success' || !str(result.result).trim()) throw new Error('Droid 未返回有效的只读分析结果');
    if (!id || (spec.session_id && id !== spec.session_id)) throw new Error('Droid 未返回原会话，已停止续聊');
    system(spec, 'coderfleet_session', { session_id: id });
    emit('stream_event', { event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: result.result } } });
    return 0;
  } catch (error) {
    if (cancelled) return 143;
    emit('error', { message: errorMessage(error) });
    return 1;
  } finally {
    pump?.stop();
    await pump?.done.catch(() => undefined);
    mailbox.close();
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
}

await runMain(import.meta.url, runDroid);
