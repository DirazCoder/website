'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const vm = require('node:vm');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

// ── Client logic in a DOM stub ───────────────────────────────────────────────

class FakeElement {
    constructor() { this.children = []; this.className = ''; this.listeners = {}; this.style = {}; this.attributes = {}; this.value = ''; }
    appendChild(c) { this.children.push(c); return c; }
    append(...n) { n.forEach(x => this.children.push(x)); return this; }
    replaceChildren(...n) { this.children = n; }
    addEventListener(e, h) { this.listeners[e] = h; }
    setAttribute(n, v) { this.attributes[n] = v; }
    querySelector() { return null; }
    classList = { add() {}, remove() {}, contains() { return false; } };
}

function loadClient() {
    const doc = { readyState: 'complete', body: new FakeElement(), createElement: () => new FakeElement(), addEventListener() {} };
    const win = { document: doc, PlusMenu: { register: () => true } };
    const ctx = { document: doc, window: win, setTimeout, clearTimeout, confirm: () => true, console };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'design.js'), 'utf8'), ctx);
    return ctx.window.Design;
}

test('normalizeSystem sanitizes every field of untrusted input', () => {
    const Design = loadClient();
    const system = Design.normalizeSystem({
        id: 'ds-1', name: '  <b>Warm</b>  ', primary: 'red', secondary: '#3B82F6',
        background: '#faf9f5', surface: 'not-a-color', text: '#1f2937',
        font: 'Comic Sans', spacing: 999, radius: -4, notes: 'x'.repeat(3000)
    });
    assert.equal(system.name, '<b>Warm</b>', 'name kept as text, trimmed');
    assert.equal(system.primary, '#d97757', 'bad hex falls back');
    assert.equal(system.secondary, '#3B82F6');
    assert.equal(system.surface, '#ffffff');
    assert.ok(system.id);
    assert.equal(system.spacing, 64, 'spacing clamps to 64');
    assert.equal(system.radius, 0, 'radius clamps to 0');
    assert.equal(system.font, 'system-ui, sans-serif', 'unknown font falls back');
    assert.equal(system.notes.length, 2000);
    assert.equal(Design.normalizeSystem(null).name, 'Untitled system');
});

test('normalizeSetting drops dangling defaults and keeps valid ones', () => {
    const Design = loadClient();
    const parsed = Design.normalizeSetting({
        systems: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
        defaultId: 'ghost'
    });
    assert.equal(parsed.systems.length, 2);
    assert.equal(parsed.defaultId, null, 'missing default id is cleared');
    const ok = Design.normalizeSetting({ systems: [{ id: 'a', name: 'A' }], defaultId: 'a' });
    assert.equal(ok.defaultId, 'a');
    assert.equal(Design.normalizeSetting(null).systems.length, 0);
});

test('previewStyles maps the system to CSS without touching the app', () => {
    const Design = loadClient();
    const system = Design.normalizeSystem({ name: 'Test', spacing: 12, radius: 10, font: 'Georgia, serif' });
    const styles = Design.previewStyles(system);
    assert.equal(styles.borderRadius, '10px');
    assert.equal(styles.padding, '12px');
    assert.equal(styles.fontFamily, 'Georgia, serif');
    assert.ok(styles.background.startsWith('#'));
});

// ── Settings round-trip through the real server ─────────────────────────────

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
        srv.on('error', reject);
    });
}

test('design systems persist through the saved data layer', async () => {
    const port = await findFreePort();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-design-'));
    const child = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
            GEMINI_API_KEY: 'design-test-dummy', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
        stdio: ['ignore', 'ignore', 'ignore']
    });
    const request = (method, urlPath, body) => new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method,
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} },
            res => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
            });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
    try {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            try { const probe = await request('GET', '/api/store/settings'); if (probe.status === 200) break; }
            catch { /* not up yet */ }
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        const payload = {
            systems: [{ id: 'ds-1', name: 'Warm', primary: '#d97757', secondary: '#3b82f6',
                background: '#faf9f5', surface: '#ffffff', text: '#1f2937',
                font: 'system-ui, sans-serif', spacing: 8, radius: 8, notes: 'Flat and warm.' }],
            defaultId: 'ds-1'
        };
        const put = await request('PUT', '/api/store/settings', { key: 'aether-design-systems', value: payload });
        assert.equal(put.status, 200);
        const badKey = await request('PUT', '/api/store/settings', { key: 'evil key', value: 1 });
        assert.equal(badKey.status, 400, 'settings keys stay namespaced');
        const get = await request('GET', '/api/store/settings');
        assert.deepEqual(get.json.settings['aether-design-systems'], payload,
            'the saved design system round-trips exactly — this is what the system prompt reads');
    } finally {
        child.kill('SIGTERM');
        await new Promise(resolve => {
            const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
            child.on('exit', () => { clearTimeout(timer); resolve(); });
        });
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});
