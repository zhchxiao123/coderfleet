// What the desktop window may send to a backend (desktop.ts backends:request): every query the App builds, nothing that climbs out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiPathAllowed, videoPath } from '../dist/backend-call.js';

test('searches with spaces, symbols and dots reach the backend', () => {
  for (const q of ['antigravity 测试', 'a*b', 'C++', '100%', 'a..b', "it's (x)!", '~/x', 'a&b=c', '#1?']) {
    const path = '/v1/search?' + new URLSearchParams({ q, project: 'my.app-1', archived: 'all' });
    assert.ok(apiPathAllowed('GET', path), path);
    assert.ok(apiPathAllowed('GET', '/v1/search?q=' + encodeURIComponent(q)), q);
  }
});

test('what was allowed before stays allowed; climbing out and other methods do not', () => {
  for (const path of ['/v1/conversations', '/v1/turns/t9/files?preview=1&path=out/page.html', '/v1/conversations/c1/turns?before=t2&around=t1&limit=20', '/v1/projects/a.b-c/uploads?name=x.png'])
    assert.ok(apiPathAllowed('GET', path), path);
  for (const path of ['/v1/../x', '/v2/x', '/v1/a/../../b', '/v1/turns/t/files?path=../etc/passwd', '/v1/f?path=a/../../b', '/v1/f?path=..', '/v1/x y', '/v1/x?q=a b', '/v1/x?q=<script>'])
    assert.ok(!apiPathAllowed('GET', path), path);
  assert.ok(!apiPathAllowed('PATCH', '/v1/x'));
});

test('the video player can only stream project previews or named uploads', () => {
  for (const path of ['projects/a/files/preview?path=out%2Fdemo%201.mp4', 'lead/uploads/0123456789abcdef-a.mov?preview=1',
    'projects/web/uploads/0123456789abcdef-%E6%96%87.webm?preview=1']) {
    assert.equal(videoPath(path), '/v1/' + path.replace(/\?preview=1$/, '') + (path.includes('?path=') ? '&' : '?') + 'preview=video');
  }
  for (const path of ['https://example.org', 'accounts', 'projects/a/files/raw?path=a.mp4', 'lead/uploads/../accounts', 'projects/a/files/preview?path=a&preview=1'])
    assert.equal(videoPath(path), undefined);
});
