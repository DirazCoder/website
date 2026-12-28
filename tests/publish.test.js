'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

// Server errors can come back as plain text; never crash a probe on that.
function safeJson(text) {
    try { return JSON.parse(text); } catch { return { error: text.slice(0, 200) }; }
}

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
        srv.on('error', reject);
    });
}

function request(port, method, urlPath, body, rawResponse = false) {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method,
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} },
            res => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve(rawResponse
                    ? { status: res.statusCode, headers: res.headers, body: data }
                    : { status: res.statusCode, json: safeJson(data) }));
            });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

function withServer(testBody) {
    return async () => {
        const port = await findFreePort();
        const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-publish-'));
        const child = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
                GEMINI_API_KEY: 'publish-test-dummy', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
            stdio: ['ignore', 'ignore', 'ignore']
        });
        try {
            const deadline = Date.now() + 20000;
            while (Date.now() < deadline) {
                try { const probe = await request(port, 'GET', '/api/hardware'); if (probe.status === 200) break; }
                catch { /* not up yet */ }
                await new Promise(resolve => setTimeout(resolve, 200));
            }
            await testBody(port);
        } finally {
            child.kill('SIGTERM');
            await new Promise(resolve => {
                const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
                child.on('exit', () => { clearTimeout(timer); resolve(); });
            });
            fs.rmSync(dataDir, { recursive: true, force: true });
        }
    };
}

test('publish → open by link → update → delete lifecycle', withServer(async port => {
    // Publish.
    const created = await request(port, 'POST', '/api/pages',
        { content: '<h1>Private page</h1>' });
    assert.equal(created.status, 200);
    const { id, url } = created.json.page;
    assert.match(id, /^[a-f0-9]{32}$/, 'unguessable 32-hex id');
    assert.equal(url, `/pages/${id}`);

    // Open by link: content + strict sandbox CSP.
    const page = await request(port, 'GET', url, undefined, true);
    assert.equal(page.status, 200);
    assert.match(page.body, /Private page/);
    assert.match(page.headers['content-type'], /text\/html/);
    const csp = page.headers['content-security-policy'];
    assert.ok(csp.includes('sandbox'), 'sandboxed');
    assert.ok(csp.includes("default-src 'none'"), 'nothing loads by default');
    assert.ok(csp.includes("connect-src 'none'"), 'cannot call the app API (no fetch/XHR)');
    assert.ok(csp.includes("form-action 'none'"));
    assert.equal(page.headers['x-content-type-options'], 'nosniff');

    // Unguessable: made-up ids 404.
    assert.equal((await request(port, 'GET', '/pages/' + 'a'.repeat(32), undefined, true)).status, 404);
    assert.equal((await request(port, 'GET', '/pages/short-id', undefined, true)).status, 404);

    // Update: same link, new content.
    const updated = await request(port, 'PUT', `/api/pages/${id}`, { content: '<h1>Version 2</h1>' });
    assert.equal(updated.status, 200);
    const page2 = await request(port, 'GET', url, undefined, true);
    assert.match(page2.body, /Version 2/);
    assert.equal((await request(port, 'PUT', `/api/pages/${'b'.repeat(32)}`, { content: 'x' })).status, 400,
        'updating an unknown page fails');

    // Oversized and empty content rejected.
    assert.equal((await request(port, 'POST', '/api/pages', { content: '' })).status, 400);
    assert.equal((await request(port, 'POST', '/api/pages', { content: 'x'.repeat(513 * 1024) })).status, 400);

    // Delete: the link stops working immediately.
    assert.equal((await request(port, 'DELETE', `/api/pages/${id}`)).status, 200);
    assert.equal((await request(port, 'GET', url, undefined, true)).status, 404);
    assert.equal((await request(port, 'DELETE', `/api/pages/${id}`)).status, 404, 'second delete is a 404');
}));

test('store page functions round-trip', () => {
    const os2 = require('node:os');
    const store = require('../store-core');
    const dir = fs.mkdtempSync(path.join(os2.tmpdir(), 'aether-pages-store-'));
    store.initialize(dir);
    const page = store.upsertPage({ id: 'ab'.repeat(16), content: '<p>hi</p>', content_type: 'text/html' });
    assert.equal(page.id, 'ab'.repeat(16));
    assert.ok(page.created_at > 0);
    assert.equal(store.getPage(page.id).content, '<p>hi</p>');
    store.upsertPage({ id: page.id, content: '<p>hi 2</p>', content_type: 'text/html', created_at: page.created_at });
    assert.equal(store.getPage(page.id).content, '<p>hi 2</p>', 'upsert updates');
    assert.equal(store.getPage('missing'), null);
    assert.equal(store.deletePage(page.id), true);
    assert.equal(store.deletePage(page.id), false);
    assert.equal(store.getPage(page.id), null);
    fs.rmSync(dir, { recursive: true, force: true });
});
