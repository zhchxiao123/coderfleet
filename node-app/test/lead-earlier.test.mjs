// 看更早的记录: the page shows the thread's latest lines; GET lead/earlier brings the ones before, a page at a time, shown as the page's are.
import assert from 'node:assert/strict';
import test from 'node:test';
import { rig } from './lead-world.mjs';

test('the lines before the page come a page at a time, oldest last, until none are left', async () => {
  const r = await rig();
  try {
    const at = index => new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
    r.seed(Array.from({ length: 450 }, (_, index) => ({ type: 'lead', id: 'l' + index, at: at(index), text: '第 ' + index + ' 条' })));
    const lead = r.lead();
    const view = lead.view();
    assert.equal(view.items.length, 200);
    assert.equal(view.items[0].id, 'l250');
    assert.equal(view.earlier, 250);
    const page = lead.earlier('l250');
    assert.deepEqual([page.items[0].id, page.items.at(-1).id, page.items.length, page.earlier], ['l50', 'l249', 200, 50]);
    const last = lead.earlier('l50');
    assert.deepEqual([last.items[0].id, last.items.at(-1).id, last.earlier], ['l0', 'l49', 0]);
    assert.deepEqual(lead.earlier('l0'), { items: [], earlier: 0 });
    assert.throws(() => lead.earlier('nope'), /已经不在领航的记录里/);
  } finally { await r.close(); }
});
