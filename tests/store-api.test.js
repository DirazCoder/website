'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

function request(port, method, urlPath, body, headers = {}) {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({
            host: '127.0.0.1', port, path: urlPath, method,
            headers: {
                ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
                ...headers
            }
        }, res => {
            let data = '';
            res.on('data', chunk => data += chunk);
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(data); } catch { /* not json */ }
                resolve({ status: res.statusCode, json, text: data });
            });
        });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

// Boots the real server on a free port with a temp app-data folder and a dummy
// key so startup passes; hands {port, dataDir} to the test body.
function withServer(testBody) {
    return async () => {
        const port = await findFreePort();
        const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-store-api-'));
        // Legacy data to migrate: one memory file with a known fact.
        fs.mkdirSync(dataDir, { recursive: true });
        const appDir = path.join(dataDir, 'AETHER');
        fs.mkdirSync(appDir, { recursive: true });
        fs.writeFileSync(path.join(appDir, 'memories.json'),
            JSON.stringify({ default: [{ id: 'mem-old', content: 'legacy memory fact', timestamp: 1734000000000 }] }));
        const child = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: {
                ...process.env,
                PORT: String(port),
                LOCALAPPDATA: dataDir,
                GEMINI_API_KEY: 'store-api-test-dummy',
                NVIDIA_API_KEY: '',
                TAVILY_API_KEY: ''
            },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        let output = '';
        child.stdout.on('data', c => output += c);
        child.stderr.on('data', c => output += c);
        try {
            const deadline = Date.now() + 20000;
            while (Date.now() < deadline) {
                if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode}):\n${output}`);
                try {
                    const probe = await request(port, 'GET', '/api/store/chats');
                    if (probe.status === 200) break;
                } catch { /* not up yet */ }
                await new Promise(resolve => setTimeout(resolve, 200));
            }
            await testBody({ port, dataDir: appDir, output });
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

test('saved data layer API: chats, settings, search, legacy memory migration', withServer(async ({ port, dataDir, output }) => {
    // Legacy memories.json was migrated into the store (with a backup).
    assert.match(output, /Migrated 1 row\(s\)/);
    const memories = await request(port, 'GET', '/api/memories', undefined, { 'x-session-id': 'default' });
    assert.equal(memories.status, 200);
    assert.ok(memories.json.memories.some(m => m.content === 'legacy memory fact'));
    const backups = fs.readdirSync(path.join(dataDir, 'backups')).filter(f => f.startsWith('legacy-memories'));
    assert.equal(backups.length, 1, 'timestamped backup of the legacy file exists');
    assert.ok(fs.existsSync(path.join(dataDir, 'memories.json')), 'the original file is untouched');

    // Save a chat.
    const chat = {
        id: 'conv-store-1', title: 'Storage decisions', timestamp: 1735000000000,
        history: [
            { id: 'm1', role: 'user', content: 'We will store everything in sqlite from now on.' },
            { id: 'm2', role: 'assistant', content: 'Agreed, sqlite with FTS5.' }
        ],
        artifacts: [{ id: 'art-1', title: 'Notes', type: 'text/markdown', content: 'sqlite notes', createdAt: 1735000001000 }]
    };
    const put = await request(port, 'PUT', '/api/store/chats', chat);
    assert.equal(put.status, 200);
    assert.deepEqual(put.json, { success: true, id: 'conv-store-1' });

    const badPut = await request(port, 'PUT', '/api/store/chats', { title: 'no id' });
    assert.equal(badPut.status, 400);

    // List and get it back without losing anything.
    const list = await request(port, 'GET', '/api/store/chats');
    assert.equal(list.status, 200);
    assert.equal(list.json.chats.length, 1);
    assert.deepEqual(list.json.chats[0], chat);
    const one = await request(port, 'GET', '/api/store/chats/conv-store-1');
    assert.deepEqual(one.json.chat, chat);
    const missing = await request(port, 'GET', '/api/store/chats/nope');
    assert.equal(missing.status, 404);

    // The database lives outside the project folder and is not reachable by URL.
    assert.ok(fs.existsSync(path.join(dataDir, 'aether.db')));
    for (const evil of ['/aether.db', '/%2e%2e/aether.db', '/../server.js']) {
        const leak = await request(port, 'GET', evil);
        assert.equal(leak.status, 404, `${evil} must not be downloadable`);
    }

    // Settings round-trip with key validation.
    const settingsPut = await request(port, 'PUT', '/api/store/settings',
        { settings: { 'aether-model': 'glm5', 'aether-internet': 'on' } });
    assert.equal(settingsPut.status, 200);
    const settingsGet = await request(port, 'GET', '/api/store/settings');
    assert.equal(settingsGet.json.settings['aether-model'], 'glm5');
    assert.equal(settingsGet.json.settings['aether-internet'], 'on');
    const badKey = await request(port, 'PUT', '/api/store/settings', { settings: { '../../evil': 1 } });
    assert.equal(badKey.status, 400);

    // Search finds the chat by a word from the message body, its artifact by
    // content, and always returns the projects and artifacts sections.
    const search = await request(port, 'GET', '/api/store/search?q=sqlite');
    assert.equal(search.status, 200);
    assert.equal(search.json.chats.length, 1);
    assert.equal(search.json.chats[0].id, 'conv-store-1');
    assert.match(search.json.chats[0].snippet, /sqlite/i);
    assert.equal(search.json.artifacts.length, 1, 'the chat artifact is indexed and searchable');
    assert.equal(search.json.artifacts[0].id, 'art-1');
    assert.equal(search.json.artifacts[0].chatId, 'conv-store-1');
    assert.deepEqual(search.json.projects, []);
    const noHit = await request(port, 'GET', '/api/store/search?q=zebra');
    assert.equal(noHit.json.chats.length, 0);
    assert.equal(noHit.json.artifacts.length, 0);

    // Delete removes it.
    const del = await request(port, 'DELETE', '/api/store/chats/conv-store-1');
    assert.equal(del.status, 200);
    assert.equal((await request(port, 'GET', '/api/store/chats')).json.chats.length, 0);
    assert.equal((await request(port, 'DELETE', '/api/store/chats/conv-store-1')).status, 404);
}));
