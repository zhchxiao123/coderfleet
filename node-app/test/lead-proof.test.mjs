import assert from 'node:assert/strict';
import { test } from 'node:test';
import { branchProof } from '../dist/lead-proof.js';

const landing = { added: 1, removed: 0, files: [{ path: 'units.mjs', status: 'added' }] };
const sample = { head: '1'.repeat(40), mergeBase: '2'.repeat(40), loose: [], pending: [], landing };
const header = 'diff --git a/units.mjs b/units.mjs\n';
const diff = header + '@@ -0,0 +1 @@\n+const password = "keep-this-out"\n';

test('prefetch runs only against bounded source changes and immutable Git revisions', async () => {
  let calls = 0;
  const box = { async exec(cmd, options) {
    calls++;
    assert.ok(cmd.includes('--no-ext-diff --no-textconv'));
    assert.ok(cmd.includes(sample.mergeBase + ' ' + sample.head + ' --'));
    assert.equal(options.cwd, '/projects/cart');
    options.onError(Buffer.from('private stderr'));
    options.onData(Buffer.from(diff));
    return { exitCode: 0 };
  }};
  for (const changes of [{head:'HEAD'}, {mergeBase:sample.mergeBase+';false'}, {pending:['extra']},
    {loose:['local']}, {landing:{...landing, added:101}}, {landing:{...landing, files:[{path:'x.ts',status:'deleted'}]}},
    ...['.env', 'src/auth.ts', 'secret.js', 'config.ts', 'ui.tsx', 'src/../x.ts'].map(path => ({landing:{...landing, files:[{path}]}}))]) {
    assert.equal(await branchProof(box, '/projects/cart', {...sample,...changes}), undefined);
  }
  assert.equal(calls,0);
  const proof = await branchProof(box, '/projects/cart', sample);
  assert.equal(calls,1);
  assert.match(proof.diff, /const password/);
  assert.doesNotMatch(proof.diff, /keep-this-out|private stderr/);
});

test('incomplete, unexpected or failed reads cannot supply evidence', async () => {
  for (const [content,code] of [[diff,1], [diff,null], [diff+'a'.repeat(12288)], [header+'Binary files differ'],
    [diff.replaceAll('units.mjs','other.js')], [diff.replace('@@','new file mode 120000\n@@')], [Buffer.from([255])], [null]]) {
    const proof = await branchProof({async exec(_, {onData}) {
      if (!content) throw Error('workspace offline');
      onData(Buffer.from(content));
      return {exitCode: code === undefined ? 0 : code};
    }}, '/projects/cart', sample);
    assert.equal(proof, undefined);
  }
});
