// The PreToolUse hook Codex, Grok and Antigravity run before each tool call (guard.ts): it hands the call to the
// turn's worker and answers the CLI in its own words. Usage: node guard-hook.js <codex|grok|antigravity> [socket]
// (the socket defaults to CODERFLEET_GUARD_SOCKET). Node builtins only: it starts once per tool call.
import { connect } from 'node:net';

const agent = process.argv[2] ?? '';
const socket = process.argv[3] || process.env.CODERFLEET_GUARD_SOCKET || '';

/**
 * Prints the CLI's answer and ends. `pass`: the call goes on as it would have. Antigravity reads a reply without a
 * decision as a denial; its `ask` is its ordinary course (its own permission settings decide, reads go ahead).
 */
function reply(decision: 'pass' | 'allow' | 'deny', reason = ''): never {
  if (agent === 'antigravity') process.stdout.write(JSON.stringify(decision === 'pass' ? { decision: 'ask' } : { decision, reason }));
  // Codex and Grok read Claude's shape. Codex runs with approvals off, so an approved call is let through by saying
  // nothing; Grok is told `allow`, so it does not ask the person a second time.
  else if (decision === 'deny' || (decision === 'allow' && agent === 'grok')) {
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } }));
  }
  process.exit(0);
}

// A session the worker did not start (the account's own, in a terminal) has nothing to check against.
if (!socket) reply('pass');

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  let answered = '';
  const connection = connect(socket);
  connection.setEncoding('utf8');
  connection.on('connect', () => connection.write(input.replace(/\n/g, ' ') + '\n'));
  connection.on('data', chunk => { answered += chunk; });
  // Whatever goes wrong denies the call: a hook that fails would let it through.
  connection.on('error', error => reply('deny', '没能等到确认：' + error.message));
  connection.on('close', () => {
    try {
      const answer = JSON.parse(answered.trim()) as { decision?: string; reason?: string };
      if (answer.decision === 'pass' || answer.decision === 'allow' || answer.decision === 'deny') reply(answer.decision, answer.reason ?? '');
    } catch { /* below */ }
    reply('deny', '没能等到确认');
  });
});
