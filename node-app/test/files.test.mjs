import { inflateSync } from 'node:zlib';
import { twoPagePdf } from './pdf-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { environment } from './helpers.mjs';
import { previewFile } from '../dist/files.js';
import { downloadPath } from '../dist/backend-call.js';
import { DownloadCanceledError, streamToFile } from '../dist/file-download.js';
import { attachments } from '../dist/worker-kit.js';

test('the App browses and previews a project\'s files, never outside it', async () => {
  const env = await environment({ accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n` });
  try {
    mkdirSync(join(env.project, 'src'));
    mkdirSync(join(env.project, 'node_modules'));
    writeFileSync(join(env.project, 'README.md'), '# Hello\n');
    writeFileSync(join(env.project, 'src', 'main.ts'), 'export const port = 8080;\n');
    writeFileSync(join(env.project, 'logo.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    writeFileSync(join(env.project, 'blob.bin'), Buffer.from([1, 0, 2, 3]));
    writeFileSync(join(env.root, 'secret.txt'), 'outside');
    symlinkSync(join(env.root, 'secret.txt'), join(env.project, 'leak.txt'));
    symlinkSync(join(env.project, 'src', 'main.ts'), join(env.project, 'main-link.ts'));

    const root = (await env.get('projects/web/files')).body;
    assert.deepEqual(root.map(entry => [entry.name, entry.isDir]), [['src', true], ['blob.bin', false], ['logo.png', false], ['main-link.ts', false], ['README.md', false]]);
    assert.deepEqual((await env.get('projects/web/files?path=src')).body.map(entry => entry.path), ['src/main.ts']);

    const text = (await env.get('projects/web/files/preview?path=' + encodeURIComponent('src/main.ts'))).body;
    assert.deepEqual([text.kind, text.content, text.truncated], ['text', 'export const port = 8080;\n', false]);
    const image = (await env.get('projects/web/files/preview?path=logo.png')).body;
    assert.deepEqual([image.kind, image.mime, image.data], ['image', 'image/png', Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')]);
    assert.equal((await env.get('projects/web/files/preview?path=blob.bin')).body.kind, 'binary');
    assert.equal(Buffer.from((await env.get('projects/web/files/raw?path=blob.bin')).body.data, 'base64').length, 4);

    // Nothing outside the project: .., absolute paths and symlinks that leave it.
    assert.equal((await env.get('projects/web/files/preview?path=' + encodeURIComponent('../secret.txt'))).status, 403);
    assert.equal((await env.get('projects/web/files?path=' + encodeURIComponent('..'))).status, 403);
    assert.equal((await env.get('projects/web/files/raw?path=leak.txt')).status, 403);
    assert.equal((await env.get('projects/web/files/preview?path=missing.txt')).status, 404);
    assert.equal((await env.get('projects/web/files?path=README.md')).status, 400);
  } finally {
    await env.close();
  }
});

test('complete HTML up to 10 MiB, source only above it, other text still capped at 512 KiB', async () => {
  const env = await environment();
  try {
    const limit = 10 * 1024 * 1024;
    for (const [name, size, truncated] of [['page.HTM', limit, false], ['report.html', limit + 1, true], ['note.txt', 524289, true]]) {
      writeFileSync(join(env.project, name), Buffer.alloc(size, 65));
      const preview = previewFile(env.project, name);
      assert.equal(preview.truncated, truncated);
      assert.equal(preview.content.length, truncated ? 524288 : size);
    }
  } finally { await env.close(); }
});

test('an attachment is the request body, written to disk as it arrives, up to 500 MB', async () => {
  const env = await environment({ accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n` });
  try {
    // Larger than the 20 MB the JSON form allows.
    const data = Buffer.alloc(24 * 1024 * 1024, 7);
    const saved = await env.upload('web', '录屏 1.MOV', data);
    assert.equal(saved.status, 200);
    assert.match(saved.body.path, /^\/workspace\/\.coderfleet-uploads\/[a-f0-9]{16}-录屏_1\.mov$/);
    assert.deepEqual([saved.body.name, saved.body.size], ['录屏 1.MOV', data.length]);
    const directory = join(env.project, '.coderfleet-uploads');
    assert.ok(readFileSync(join(directory, saved.body.path.split('/').pop())).equals(data));

    const large = await env.upload('web', 'big.bin', Buffer.alloc(0), 500 * 1024 * 1024 + 1);
    assert.deepEqual([large.status, large.body.error], [413, '附件不能超过 500 MB']);
    assert.equal((await env.upload('web', 'empty.bin', Buffer.alloc(0))).status, 400);
    assert.equal((await env.post('projects/web/uploads', { name: 'old.txt', data: Buffer.from('old client').toString('base64') })).status, 200);
    // An image or PDF too large to go inside a message is passed by its path, like any other file.
    writeFileSync(join(directory, 'scan.pdf'), Buffer.alloc(20 * 1024 * 1024 + 1));
    writeFileSync(join(directory, 'small.pdf'), '%PDF-1.4');
    assert.deepEqual(attachments(env.project, ['/workspace/.coderfleet-uploads/scan.pdf', '/workspace/.coderfleet-uploads/small.pdf']).map(file => file.kind), ['file', 'pdf']);
    // Nothing is left of the refused ones.
    assert.deepEqual(readdirSync(directory).map(name => name.replace(/^[a-f0-9]{16}-/, '')).sort(), ['old.txt', 'scan.pdf', 'small.pdf', '录屏_1.mov']);
  } finally { await env.close(); }
});

test('a file given with a message is read back by its upload name, whatever its type: whole up to 50 MB, or as the file panel previews it', async () => {
  const env = await environment({ accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n` });
  try {
    const html = '<!doctype html><script>alert(1)</script><p>报告</p>';
    const page = (await env.upload('web', '报告.html', Buffer.from(html))).body;
    const name = encodeURIComponent(page.path.split('/').pop());
    const whole = (await env.get('projects/web/uploads/' + name)).body;
    assert.deepEqual([whole.name, whole.size, Buffer.from(whole.data, 'base64').toString(), whole.mime], [page.path.split('/').pop(), Buffer.byteLength(html), html, '']);
    // The preview is the file panel's: text as it is (nothing is rendered by the backend), a binary file only named.
    const shown = (await env.get('projects/web/uploads/' + name + '?preview=1')).body;
    assert.deepEqual([shown.kind, shown.content], ['text', html]);
    const pdf = (await env.upload('web', 'scan.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 1]))).body;
    const broken = (await env.get('projects/web/uploads/' + pdf.path.split('/').pop() + '?preview=1')).body;
    assert.equal(broken.kind, 'pdf');
    assert.match(broken.error, /损坏/);
    assert.equal(broken.data, undefined);
    // An image still comes with its type (the thumbnails' read).
    const png = (await env.upload('web', 'a.png', Buffer.from('89504e470d0a1a0a', 'hex'))).body;
    assert.equal((await env.get('projects/web/uploads/' + png.path.split('/').pop())).body.mime, 'image/png');

    // Over 50 MB it is refused with the reason; a missing one or a name that is not an upload's is refused too.
    const directory = join(env.project, '.coderfleet-uploads');
    writeFileSync(join(directory, '0123456789abcdef-big.bin'), Buffer.alloc(50 * 1024 * 1024 + 1));
    const big = await env.get('projects/web/uploads/0123456789abcdef-big.bin');
    assert.deepEqual([big.status, big.body.error], [413, '文件超过 50 MB，请在项目目录里直接打开']);
    assert.equal((await env.get('projects/web/uploads/0123456789abcdef-gone.txt')).status, 404);
    assert.equal((await env.get('projects/web/uploads/' + encodeURIComponent('0123456789abcdef-../../secret.txt'))).status, 400);
    assert.equal((await env.get('projects/web/uploads/README.md')).status, 404, 'not an upload name: no such route');
    // A link inside the uploads that leaves them is not followed.
    writeFileSync(join(env.root, 'secret.txt'), 'outside');
    symlinkSync(join(env.root, 'secret.txt'), join(directory, '0123456789abcdef-leak.txt'));
    assert.equal((await env.get('projects/web/uploads/0123456789abcdef-leak.txt')).status, 403);
    assert.equal((await env.get('projects/web/uploads/0123456789abcdef-leak.txt?preview=1')).status, 403);

    // 领航's own uploads read the same way.
    const notes = (await env.upload(null, 'notes.txt', Buffer.from('给领航的'))).body;
    const lead = (await env.get('lead/uploads/' + encodeURIComponent(notes.path.split('/').pop()) + '?preview=1')).body;
    assert.deepEqual([lead.kind, lead.content], ['text', '给领航的']);
  } finally { await env.close(); }
});

test('video previews offer metadata and authenticated byte ranges for project files and both kinds of upload', async () => {
  const env = await environment({ accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n` });
  try {
    const data = Buffer.from('0123456789');
    const video = async (route, range, token = 'synthetic-node-test-token-0000000') =>
      fetch('http://127.0.0.1:' + env.port + '/v1/' + route + (route.includes('?') ? '&' : '?') + 'preview=video', {
        headers: { Authorization: 'Bearer ' + token, ...(range ? { Range: range } : {}) },
      });
    writeFileSync(join(env.project, 'clip.MP4'), data);
    const project = 'projects/web/files/preview?path=clip.MP4';
    assert.deepEqual((await env.get(project)).body, { kind: 'video', name: 'clip.MP4', size: 10, mime: 'video/mp4' });
    const part = await video(project, 'bytes=2-5');
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-type'), 'video/mp4');
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(part.headers.get('content-length'), '4');
    assert.equal(part.headers.get('accept-ranges'), 'bytes');
    assert.equal(await part.text(), '2345');
    assert.equal(await (await video(project, 'bytes=7-')).text(), '789');
    assert.equal(await (await video(project, 'bytes=7-30')).text(), '789');
    assert.equal(await (await video(project, 'bytes=-4')).text(), '6789');
    assert.equal(await (await video(project)).text(), '0123456789');
    for (const range of ['bytes=10-', 'bytes=4-2', 'bytes=-0', 'bytes=1-3,5-7']) {
      const invalid = await video(project, range);
      assert.equal(invalid.status, 416);
      assert.equal(invalid.headers.get('content-range'), 'bytes */10');
    }
    for (const id of ['web', null]) {
      const file = (await env.upload(id, '录屏.webm', data)).body.path.split('/').pop();
      const path = (id ? 'projects/web' : 'lead') + '/uploads/' + encodeURIComponent(file);
      assert.equal((await env.get(path + '?preview=1')).body.mime, 'video/webm');
      assert.equal(await (await video(path, 'bytes=2-3')).text(), '23');
      assert.equal((await video(path, undefined, 'wrong')).status, 401);
    }
    truncateSync(join(env.project, 'clip.MP4'), 60 * 1024 * 1024);
    assert.equal((await env.get('projects/web/files/raw?path=clip.MP4')).status, 413);
    assert.equal((await video(project, 'bytes=-2')).headers.get('content-range'), 'bytes 62914558-62914559/62914560');
    writeFileSync(join(env.project, 'note.txt'), data);
    assert.equal((await video('projects/web/files/preview?path=note.txt')).status, 415);
    writeFileSync(join(env.root, 'secret.mp4'), data);
    symlinkSync(join(env.root, 'secret.mp4'), join(env.project, 'outside.mp4'));
    assert.equal((await video('projects/web/files/preview?path=outside.mp4')).status, 403);
  } finally { await env.close(); }
});

test('PDF previews are bounded PNG pages on the existing project, upload, lead and archive routes', async () => {
  const env = await environment({ accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n` });
  try {
    const pdf = twoPagePdf();
    const lead = join(env.root, 'state', 'lead');
    const archive = join(lead, 'archive', 't');
    for (const dir of [env.project, join(lead, 'home'), join(archive, 'j')]) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'report.PDF'), pdf);
    }
    writeFileSync(join(archive, 'manifest.json'), JSON.stringify([{ file: 't/j/report.PDF', source: 'report.PDF' }]));
    writeFileSync(join(env.project, 'no-extension'), pdf);
    assert.equal((await env.get('projects/web/files/preview?path=no-extension')).body.kind, 'pdf');
    const preview = 'projects/web/files/preview?path=report.PDF';
    const first = (await env.get(preview)).body;
    assert.deepEqual([first.kind, first.page, first.pages, first.size], ['pdf', 1, 2, pdf.length]);
    const pixels = page => {
      const png = Buffer.from(page.data, 'base64');
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(png.readUInt32BE(16), 1800);
      assert.equal(png.readUInt32BE(20), 900);
      const chunk = png.indexOf('IDAT');
      return [...inflateSync(png.subarray(chunk + 4, chunk + 4 + png.readUInt32BE(chunk - 4))).subarray(1, 5)];
    };
    assert.deepEqual(pixels(first), [255, 0, 0, 255]);
    const routes = [preview, 'lead/files?path=report.PDF&preview=1', 'lead/archive?path=t/j/report.PDF&preview=1'];
    for (const id of ['web', null]) {
      const upload = (await env.upload(id, 'report.pdf', pdf)).body.path.split('/').pop();
      routes.push((id ? 'projects/web' : 'lead') + '/uploads/' + upload + '?preview=1');
    }
    for (const route of routes) {
      const second = (await env.get(route + '&page=2')).body;
      assert.deepEqual([second.kind, second.page, second.pages], ['pdf', 2, 2], route);
      assert.deepEqual(pixels(second), [0, 0, 255, 255]);
    }
    assert.equal((await env.get('lead/archive?path=t/manifest.json&preview=1&page=2')).status, 404);
    assert.equal((await env.get('lead/files?path=report.PDF')).status, 415);
    assert.equal((await env.get(preview + '&preview=video')).status, 415);
    assert.equal((await env.as('wrong', 'GET', preview + '&page=2')).status, 401);
    for (const page of ['0', '1.2', '3']) assert.match((await env.get(preview + '&page=' + page)).body.error, /页码/);
    assert.deepEqual(Buffer.from((await env.get('projects/web/files/raw?path=report.PDF')).body.data, 'base64'), pdf);
    symlinkSync(join(lead, 'home', 'report.PDF'), join(env.project, 'outside.pdf'));
    assert.equal((await env.get('projects/web/files/preview?path=outside.pdf&page=2')).status, 403);
    truncateSync(join(env.project, 'report.PDF'), 20 * 1024 * 1024 + 1);
    const large = await env.get(preview);
    assert.equal(large.status, 413);
    assert.match(large.body.error, /20 MB/);
    truncateSync(join(env.project, 'report.PDF'), 50 * 1024 * 1024 + 1);
    assert.match((await env.get(preview)).body.error, /无法预览，可下载后查看/);
  } finally { await env.close(); }
});

test('streamed downloads (?download=1) bypass the 50 MB JSON cap across all file routes with Content-Length and safe headers', async () => {
  const env = await environment({ accounts: 'NAME=codex-a TYPE=codex\n', projects: project => `NAME=web ACCOUNT=codex-a PATH=${project}\n` });
  try {
    const token = 'synthetic-node-test-token-0000000';
    const rawFetch = (route, auth = token) => fetch('http://127.0.0.1:' + env.port + '/v1/' + route, {
      headers: { Authorization: 'Bearer ' + auth },
    });

    // Create a 60 MB file (larger than the 50 MB base64 JSON cap) in the project directory.
    const bigSize = 60 * 1024 * 1024;
    const bigPath = join(env.project, 'huge 报告.bin');
    writeFileSync(bigPath, Buffer.from('HEAD'));
    truncateSync(bigPath, bigSize);

    // Legacy JSON raw endpoint still enforces 50 MB cap.
    assert.equal((await env.get('projects/web/files/raw?path=' + encodeURIComponent('huge 报告.bin'))).status, 413);

    // Streamed download succeeds with exact Content-Length and attachment header.
    const bigRes = await rawFetch('projects/web/files/raw?path=' + encodeURIComponent('huge 报告.bin') + '&download=1');
    assert.equal(bigRes.status, 200);
    assert.equal(bigRes.headers.get('content-type'), 'application/octet-stream');
    assert.equal(bigRes.headers.get('content-length'), String(bigSize));
    assert.match(bigRes.headers.get('content-disposition') ?? '', /attachment;.*filename\*=UTF-8''huge%20/);
    const outBig = join(env.root, 'downloaded-huge.bin');
    const progress = [];
    const saved = await streamToFile({
      open: async () => bigRes,
      targetPath: outBig,
      reportIntervalMs: 0,
      onProgress: item => progress.push(item),
    });
    assert.equal(saved.size, bigSize);
    assert.equal(statSync(outBig).size, bigSize);
    assert.ok(progress.length >= 2);
    assert.equal(progress.at(-1).received, bigSize);
    assert.equal(progress.at(-1).total, bigSize);

    // Upload, lead upload, lead file, and archive routes all support ?download=1 without 50 MB limit.
    const uploadDir = join(env.project, '.coderfleet-uploads');
    mkdirSync(uploadDir, { recursive: true });
    writeFileSync(join(uploadDir, '0123456789abcdef-large.dat'), Buffer.from('UP'));
    truncateSync(join(uploadDir, '0123456789abcdef-large.dat'), 52 * 1024 * 1024);
    const upRes = await rawFetch('projects/web/uploads/0123456789abcdef-large.dat?download=1');
    assert.equal(upRes.status, 200);
    assert.equal(upRes.headers.get('content-length'), String(52 * 1024 * 1024));
    assert.match(upRes.headers.get('content-disposition') ?? '', /filename="large\.dat"/);
    await upRes.body?.cancel();

    const lead = join(env.root, 'state', 'lead');
    const leadHome = join(lead, 'home');
    const archiveDir = join(lead, 'archive', 't1');
    mkdirSync(leadHome, { recursive: true });
    mkdirSync(join(archiveDir, 'j1'), { recursive: true });
    writeFileSync(join(leadHome, 'deliver.bin'), Buffer.from('LEAD-DATA'));
    writeFileSync(join(archiveDir, 'j1', 'pack.bin'), Buffer.from('ARCH-DATA'));
    writeFileSync(join(archiveDir, 'manifest.json'), JSON.stringify([{ file: 't1/j1/pack.bin', source: 'pack.bin' }]));

    const leadRes = await rawFetch('lead/files?path=deliver.bin&download=1');
    assert.equal(leadRes.status, 200);
    assert.equal(await leadRes.text(), 'LEAD-DATA');

    const archRes = await rawFetch('lead/archive?path=t1/j1/pack.bin&download=1');
    assert.equal(archRes.status, 200);
    assert.equal(await archRes.text(), 'ARCH-DATA');

    // Security gates still apply on ?download=1.
    writeFileSync(join(env.root, 'outside.txt'), 'secret');
    symlinkSync(join(env.root, 'outside.txt'), join(env.project, 'escape.txt'));
    assert.equal((await rawFetch('projects/web/files/raw?path=escape.txt&download=1')).status, 403);
    assert.equal((await rawFetch('projects/web/files/raw?path=' + encodeURIComponent('../outside.txt') + '&download=1')).status, 403);
    assert.equal((await rawFetch('projects/web/files/raw?path=' + encodeURIComponent('huge 报告.bin') + '&download=1', 'wrong')).status, 401);
  } finally { await env.close(); }
});

test('downloadPath validates allowed download routes and appends download=1', () => {
  assert.equal(downloadPath('projects/web/files/raw?path=a%2Fb.bin'), '/v1/projects/web/files/raw?path=a%2Fb.bin&download=1');
  assert.equal(downloadPath('turns/t-1/files?path=out.zip'), '/v1/turns/t-1/files?path=out.zip&download=1');
  assert.equal(downloadPath('projects/web/uploads/0123456789abcdef-a.bin'), '/v1/projects/web/uploads/0123456789abcdef-a.bin?download=1');
  assert.equal(downloadPath('lead/uploads/0123456789abcdef-a.bin'), '/v1/lead/uploads/0123456789abcdef-a.bin?download=1');
  assert.equal(downloadPath('lead/files?path=deliverables%2Ft%2Fa.bin&raw=1'), '/v1/lead/files?path=deliverables%2Ft%2Fa.bin&raw=1&download=1');
  assert.equal(downloadPath('lead/archive?path=t%2Fj%2Fa.bin&raw=1'), '/v1/lead/archive?path=t%2Fj%2Fa.bin&raw=1&download=1');
  // Disallowed routes and traversal attempts are rejected.
  assert.equal(downloadPath('projects/web/env'), undefined);
  assert.equal(downloadPath('projects/web/files/raw?path=../secret'), undefined);
  assert.equal(downloadPath('conversations'), undefined);
});

test('streamToFile handles cancellation, legacy JSON fallback, and cleans up partial files', async () => {
  const env = await environment();
  try {
    // 1. Cancellation cleans up .cfpart file.
    const cancelTarget = join(env.root, 'canceled.bin');
    const controller = new AbortController();
    const slowStream = new ReadableStream({
      start(ctrl) {
        ctrl.enqueue(new Uint8Array(1024));
      },
    });
    const pending = streamToFile({
      targetPath: cancelTarget,
      signal: controller.signal,
      open: async () => new Response(slowStream, {
        status: 200,
        headers: { 'content-type': 'application/octet-stream', 'content-length': '10000' },
      }),
    });
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(pending, DownloadCanceledError);
    assert.equal(readdirSync(env.root).some(name => name.startsWith('canceled.bin')), false);

    // 2. Legacy backend returning JSON base64 works seamlessly.
    const legacyTarget = join(env.root, 'legacy.txt');
    const legacyContent = Buffer.from('hello from old backend');
    const legacyProgress = [];
    const legacy = await streamToFile({
      targetPath: legacyTarget,
      open: async () => new Response(JSON.stringify({ name: 'legacy.txt', size: legacyContent.length, data: legacyContent.toString('base64') }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
      onProgress: item => legacyProgress.push(item),
    });
    assert.equal(legacy.size, legacyContent.length);
    assert.equal(readFileSync(legacyTarget, 'utf8'), 'hello from old backend');
    assert.equal(legacyProgress.at(-1)?.received, legacyContent.length);

    // 3. HTTP error preserves backend message and leaves no temp file.
    const errTarget = join(env.root, 'failed.bin');
    await assert.rejects(
      streamToFile({
        targetPath: errTarget,
        open: async () => new Response(JSON.stringify({ error: '文件超过 50 MB，请在项目目录里直接打开' }), {
          status: 413,
          headers: { 'content-type': 'application/json' },
        }),
      }),
      /超过 50 MB/,
    );
    assert.equal(readdirSync(env.root).some(name => name.startsWith('failed.bin')), false);
  } finally { await env.close(); }
});
