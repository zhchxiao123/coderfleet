import { masked, secretPath } from './fixed-rules.js';
import { risky, type Candidate } from './jobs.js';
import { quoted } from './lead-text.js';
import type { LeadWorkspace } from './lead-workspace.js';

const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const limit = 12 * 1024;

// Only the committed delta of a small, clean source change. Never run a worker's
// suggested commands or pass user-supplied paths/branch names to the shell.
export async function branchProof(box: LeadWorkspace, cwd: string, candidate: Candidate, signal?: AbortSignal) {
  const { mergeBase, head, landing, loose, pending } = candidate;
  if (signal?.aborted || !commit.test(mergeBase) || !commit.test(head) || mergeBase === head ||
      loose.length || pending.length || !landing.files.length || risky(landing)) return;
  for (const { path } of landing.files) {
    if (secretPath(path) || !/^(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:[mc]?js|ts|py|go|rs|java|kt|rb|cpp|c|h)$/i.test(path) ||
        /credential|token|password|key|config|env|cert/i.test(path)) return;
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  const command = 'set -o pipefail; git -c safe.directory=\'*\' --no-pager diff --no-ext-diff --no-textconv --no-color --no-renames --unified=0 '
    + mergeBase + ' ' + head + ' -- | head -c ' + (limit + 1);
  try {
    const result = await box.exec(command, { cwd, signal, timeoutMs: 3000,
      onData(chunk) { bytes += chunk.length; if (bytes <= limit) chunks.push(chunk); },
      onError() {}, // stderr is not evidence
    });
    if (result.exitCode !== 0 || result.stopped || signal?.aborted || bytes > limit) return;
    const diff = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const paths = new Set(landing.files.map(f => 'diff --git a/' + f.path + ' b/' + f.path));
    const headers = diff.match(/^diff --git .+$/gm) ?? [];
    if (headers.length !== paths.size || headers.some(header => !paths.delete(header)) ||
        /^(?:Binary files |GIT binary patch|.*mode (?:120000|160000)$)/m.test(diff) || !/^@@ /m.test(diff)) return;
    return { mergeBase, head, diff: quoted(masked(diff)) };
  } catch { return; } // Optional. An unavailable workspace or incomplete diff leaves normal verification in charge.
}
