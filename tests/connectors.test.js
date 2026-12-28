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

function request(port, method, urlPath) {
    return new Promise((resolve, reject) => {
        http.request({ host: '127.0.0.1', port, path: urlPath, method }, res => {
            let data = '';
            res.on('data', c => data += c);
            res.on('end', () => resolve({ status: res.statusCode, json: data ? safeJson(data) : {} }));
        }).on('error', reject).end();
    });
}

test('connector search requires a query', async () => {
    const port = await findFreePort();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-conn-'));
    const child = spawn(process.execPath, ['server.js'], {
        cwd: ROOT, env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
            GEMINI_API_KEY: 'conn-test-dummy', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
        stdio: ['ignore', 'ignore', 'ignore'] });
    try {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            try { const probe = await request(port, 'GET', '/api/hardware'); if (probe.status === 200) break; }
            catch { /* not up yet */ }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        const bad = await request(port, 'GET', '/api/connectors/search?q=');
        assert.equal(bad.status, 400);
        assert.match(bad.json.error, /needs a query/);
    } finally {
        child.kill('SIGTERM');
        await new Promise(resolve => {
            const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
            child.on('exit', () => { clearTimeout(timer); resolve(); });
        });
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});

test('live registry search returns sanitized suggestions', async () => {
    const port = await findFreePort();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-conn-live-'));
    const child = spawn(process.execPath, ['server.js'], {
        cwd: ROOT, env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
            GEMINI_API_KEY: 'conn-test-dummy', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
        stdio: ['ignore', 'ignore', 'ignore'] });
    try {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            try { const probe = await request(port, 'GET', '/api/hardware'); if (probe.status === 200) break; }
            catch { /* not up yet */ }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        const result = await request(port, 'GET', '/api/connectors/search?q=' + encodeURIComponent('github'));
        assert.equal(result.status, 200);
        assert.ok(Array.isArray(result.json.results), 'results array');
        assert.ok(result.json.results.length > 0, 'real registry answers');
        assert.match(result.json.attribution, /MCP Community Registry/);
        for (const item of result.json.results) {
            assert.ok(!/[<>]/.test(item.title + item.description), 'HTML stripped from registry text');
            for (const url of item.remotes) assert.match(url, /^https:\/\//, 'remote urls are https');
            for (const pkg of item.packages) {
                assert.match(pkg.run, /^(npx|uvx) \S+@\d/);
                assert.ok(pkg.identifier.length <= 160);
            }
            if (item.websiteUrl) assert.match(item.websiteUrl, /^https:\/\//);
        }
    } finally {
        child.kill('SIGTERM');
        await new Promise(resolve => {
            const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
            child.on('exit', () => { clearTimeout(timer); resolve(); });
        });
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});
