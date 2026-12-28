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
        srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
        srv.on('error', reject);
    });
}

function request(port, method, urlPath, body) {
    return new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method,
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} },
            res => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => {
                    let json = null;
                    try { json = JSON.parse(data); } catch { /* not json */ }
                    resolve({ status: res.statusCode, json });
                });
            });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

function withServer(testBody) {
    return async () => {
        const port = await findFreePort();
        const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-projects-'));
        const child = spawn(process.execPath, ['server.js'], {
            cwd: ROOT,
            env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
                GEMINI_API_KEY: 'projects-test-dummy', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
            stdio: ['ignore', 'pipe', 'pipe']
        });
        try {
            const deadline = Date.now() + 20000;
            while (Date.now() < deadline) {
                if (child.exitCode !== null) throw new Error('server exited early');
                try {
                    const probe = await request(port, 'GET', '/api/store/projects');
                    if (probe.status === 200) break;
                } catch { /* not up yet */ }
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

test('project CRUD and chat linking over the saved data layer', withServer(async port => {
    // Create.
    const created = await request(port, 'POST', '/api/store/projects', { name: 'Website build' });
    assert.equal(created.status, 200);
    const project = created.json.project;
    assert.match(project.id, /^proj-/);
    assert.equal(project.name, 'Website build');
    assert.equal(project.instructions, '');

    const empty = await request(port, 'POST', '/api/store/projects', { name: '   ' });
    assert.equal(empty.status, 400);

    // List.
    const list = await request(port, 'GET', '/api/store/projects');
    assert.equal(list.json.projects.length, 1);
    assert.equal(list.json.projects[0].name, 'Website build');

    // Save a chat and link it to the project.
    const chatPut = await request(port, 'PUT', '/api/store/chats', {
        id: 'conv-proj-1', title: 'Landing page chat', timestamp: Date.now(), projectId: project.id,
        history: [{ id: 'm1', role: 'user', content: 'build the landing page' }],
        artifacts: [{ id: 'art-proj-1', title: 'Landing page', type: 'text/html', content: '<h1>Hi</h1>', createdAt: Date.now() }]
    });
    assert.equal(chatPut.status, 200);

    // Project detail includes the linked chat and its file.
    const detail = await request(port, 'GET', `/api/store/projects/${project.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.json.project.name, 'Website build');
    assert.equal(detail.json.chats.length, 1);
    assert.equal(detail.json.chats[0].id, 'conv-proj-1');
    assert.equal(detail.json.chats[0].artifacts.length, 1, 'project files are the chats\' artifacts');

    // Rename + instructions.
    const updated = await request(port, 'PUT', '/api/store/projects',
        { id: project.id, name: 'Website relaunch', instructions: 'Always use the flat design tokens.' });
    assert.equal(updated.status, 200);
    const detail2 = await request(port, 'GET', `/api/store/projects/${project.id}`);
    assert.equal(detail2.json.project.name, 'Website relaunch');
    assert.equal(detail2.json.project.instructions, 'Always use the flat design tokens.');

    const badUpdate = await request(port, 'PUT', '/api/store/projects', { id: 'missing', name: 'x' });
    assert.equal(badUpdate.status, 400);

    // Deleting the project keeps the chat, just unlinked.
    const del = await request(port, 'DELETE', `/api/store/projects/${project.id}`);
    assert.equal(del.status, 200);
    assert.equal((await request(port, 'GET', '/api/store/projects')).json.projects.length, 0);
    assert.equal((await request(port, 'GET', `/api/store/projects/${project.id}`)).status, 404);
    const chatsAfter = await request(port, 'GET', '/api/store/chats');
    assert.equal(chatsAfter.json.chats.length, 1, 'the chat survives project deletion');
    // Re-link and verify again to prove the link field round-trips.
    await request(port, 'PUT', '/api/store/chats', { ...chatsAfter.json.chats[0], projectId: null });
    const chatsUnlinked = await request(port, 'GET', '/api/store/chats');
    assert.ok(chatsUnlinked.json.chats[0].projectId == null, 'unlinked round-trips as null');
}));

// Client-side linking (localStorage + ServerStore mirror) runs in a DOM stub.
const vm = require('node:vm');
test('client linkChat writes the entry, mirrors it and reports missing chats', () => {
    class FakeElement {
        constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.dataset = {};
            this.attributes = {}; this.listeners = {}; this.value = ''; this.hidden = false; this.style = {}; this.type = ''; }
        appendChild(c) { this.children.push(c); return c; }
        append(...n) { n.forEach(x => this.children.push(x)); return this; }
        replaceChildren(...n) { this.children = n; }
        addEventListener(e, h) { this.listeners[e] = h; }
        setAttribute(n, v) { this.attributes[n] = v; }
        removeAttribute() {} querySelectorAll() { return []; } querySelector() { return null; }
        scrollIntoView() {} focus() {}
    }
    const doc = { readyState: 'complete', body: new FakeElement('body'), createElement: t => new FakeElement(t), addEventListener() {} };
    const localStorageStub = {
        data: { 'aether-conversations': JSON.stringify([{ id: 'conv-1', title: 't', timestamp: 1, history: [] }]) },
        getItem(k) { return this.data[k] ?? null; },
        setItem(k, v) { this.data[k] = String(v); }
    };
    const saved = [];
    const win = { document: doc, localStorage: localStorageStub, Shell: { registerSidebarLink: () => true }, ServerStore: { saveChat: c => saved.push(c) } };
    const ctx = { document: doc, window: win, localStorage: localStorageStub, setTimeout, clearTimeout,
        confirm: () => true, prompt: () => 'x', fetch: async () => ({ ok: true, json: async () => ({ projects: [] }) }), console };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'projects.js'), 'utf8'), ctx);
    const Projects = win.Projects;

    assert.equal(Projects._linkChat('conv-1', 'proj-9'), true);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].projectId, 'proj-9');
    assert.ok(saved[0].updatedAt > 1, 'updatedAt bumped');
    const stored = JSON.parse(localStorageStub.data['aether-conversations']);
    assert.equal(stored[0].projectId, 'proj-9');

    assert.equal(Projects._linkChat('missing', 'proj-9'), false, 'unknown chat reported');

    assert.equal(Projects._linkChat('conv-1', null), true);
    assert.equal(saved[1].projectId, null, 'null unlinks');
});
