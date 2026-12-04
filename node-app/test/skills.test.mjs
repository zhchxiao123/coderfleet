import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SKILL_DIRECTORIES, syncSkills } from '../dist/skills.js';

const shipped = fileURLToPath(new URL('../template/skills/', import.meta.url));

test('the skills shipped with the App: each set has its licence and version, each skill a SKILL.md that names it', () => {
  assert.deepEqual(readdirSync(shipped).sort(), ['coderfleet', 'mattpocock']);
  for (const set of readdirSync(shipped)) {
    // Someone else's skills come with their licence; `coderfleet` is our own (where the tickets live: the task board).
    if (set !== 'coderfleet') assert.match(readFileSync(join(shipped, set, 'LICENSE'), 'utf8'), /MIT License/);
    assert.match(readFileSync(join(shipped, set, 'VERSION'), 'utf8'), /^\S+ \S+\n$/);
    const names = readdirSync(join(shipped, set), { withFileTypes: true }).filter(item => item.isDirectory()).map(item => item.name);
    if (set === 'mattpocock') assert.ok(names.includes('tdd') && names.includes('code-review') && names.includes('diagnosing-bugs') && names.includes('to-tickets'), names.join());
    else assert.deepEqual(names, ['coderfleet-tracker']);
    for (const name of names) assert.match(readFileSync(join(shipped, set, name, 'SKILL.md'), 'utf8'), new RegExp('^---\\nname: ' + name + '\\n'));
  }
  assert.deepEqual(SKILL_DIRECTORIES, { claude: 'skills', codex: 'skills', grok: 'skills', antigravity: 'config/skills' });
});

test('skills go into an account\'s own directory once per version; what is not ours is left alone; off takes ours out', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cf-skills-'));
  try {
    const source = join(dir, 'source');
    const put = (set, name, text) => { mkdirSync(join(source, set, name), { recursive: true }); writeFileSync(join(source, set, name, 'SKILL.md'), text); };
    put('acme', 'tdd', 'one'); put('acme', 'review', 'two');
    mkdirSync(join(source, 'acme', 'notes'));   // no SKILL.md: not a skill
    writeFileSync(join(source, 'acme', 'VERSION'), '1.0 abc\n');
    const account = join(dir, 'account');
    // The account has a skill of its own under one of the names.
    mkdirSync(join(account, 'skills', 'review'), { recursive: true });
    writeFileSync(join(account, 'skills', 'review', 'SKILL.md'), 'mine');

    assert.deepEqual(syncSkills(source, account, true), { written: ['tdd'], removed: [], kept: ['review'] });
    assert.equal(readFileSync(join(account, 'skills', 'tdd', 'SKILL.md'), 'utf8'), 'one');
    assert.equal(readFileSync(join(account, 'skills', 'tdd', '.coderfleet'), 'utf8'), 'acme 1.0 abc\n');
    assert.equal(readFileSync(join(account, 'skills', 'review', 'SKILL.md'), 'utf8'), 'mine');
    assert.ok(!existsSync(join(account, 'skills', 'notes')));
    // The same version again: nothing is written (an edit made in place stays until the version changes).
    writeFileSync(join(account, 'skills', 'tdd', 'SKILL.md'), 'edited');
    assert.deepEqual(syncSkills(source, account, true), { written: [], removed: [], kept: ['review'] });
    assert.equal(readFileSync(join(account, 'skills', 'tdd', 'SKILL.md'), 'utf8'), 'edited');
    // A new version replaces ours; a skill dropped from the set goes.
    writeFileSync(join(source, 'acme', 'VERSION'), '1.1 def\n');
    put('acme', 'grilling', 'three');
    assert.deepEqual(syncSkills(source, account, true), { written: ['grilling', 'tdd'], removed: [], kept: ['review'] });
    assert.equal(readFileSync(join(account, 'skills', 'tdd', 'SKILL.md'), 'utf8'), 'one');
    rmSync(join(source, 'acme', 'grilling'), { recursive: true });
    assert.deepEqual(syncSkills(source, account, true), { written: [], removed: ['grilling'], kept: ['review'] });
    // The account installed the set as its own plugin: ours come out, so no skill is there twice.
    mkdirSync(join(account, 'plugins'));
    writeFileSync(join(account, 'plugins', 'installed_plugins.json'), JSON.stringify({ plugins: { 'acme-skills@official': [{}] } }));
    assert.deepEqual(syncSkills(source, account, true), { written: [], removed: ['tdd'], kept: [] });
    rmSync(join(account, 'plugins'), { recursive: true });
    assert.deepEqual(syncSkills(source, account, true).written, ['tdd']);
    // Off: ours are removed, the account's own stays.
    assert.deepEqual(syncSkills(source, account, false), { written: [], removed: ['tdd'], kept: [] });
    assert.deepEqual(readdirSync(join(account, 'skills')), ['review']);
    // An account with no directory yet and nothing to put: nothing is created.
    assert.deepEqual(syncSkills(source, join(dir, 'fresh'), false), { written: [], removed: [], kept: [] });
    assert.ok(!existsSync(join(dir, 'fresh')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
