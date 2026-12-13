import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { retireBundledSkills } from '../dist/skills.js';

test('retire only previously bundled skills, keeping account skills and edits', t => {
  const root = mkdtempSync(join(tmpdir(), 'cf-skills-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ['tdd', 'mine', 'other']) {
    mkdirSync(join(root, 'skills', name), {recursive:true});
    writeFileSync(join(root,'skills',name,'SKILL.md'), 'edited');
    if (name !== 'mine') writeFileSync(join(root,'skills',name,'.coderfleet'), name==='tdd'?'mattpocock 1.3.2 fe3b143':'other 1');
  }
  retireBundledSkills(root,'codex');
  retireBundledSkills(root,'codex');
  assert.ok(!existsSync(join(root,'skills','tdd')));
  assert.equal(readFileSync(join(root,'retired-coderfleet-skills','tdd','SKILL.md'),'utf8'),'edited');
  for (const name of ['mine','other']) assert.ok(existsSync(join(root,'skills',name)));
});
