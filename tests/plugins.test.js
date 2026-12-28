'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const PluginsCore = require('../plugins-core');

const ROOT = path.join(__dirname, '..');

// ── Pure policy ──────────────────────────────────────────────────────────────

test('normalizePlugin sanitizes and drops invalid entries', () => {
    const plugin = PluginsCore.normalizePlugin({
        id: 'p1', name: '  Office suite  ', description: 'x'.repeat(600),
        skills: ['docx', 'pdf', 'bad skill name!', 'pdf'], connectors: ['srv-1', 'srv 2'],
        enabled: false
    });
    assert.equal(plugin.name, 'Office suite');
    assert.equal(plugin.description.length, 500);
    assert.deepEqual(plugin.skills, ['docx', 'pdf', 'badskillname']);
    assert.deepEqual(plugin.connectors, ['srv-1', 'srv2']);
    assert.equal(plugin.enabled, false);
    assert.equal(PluginsCore.normalizePlugin({ name: 'no id' }), null);
    assert.equal(PluginsCore.normalizePlugin(null), null);
    const dupes = PluginsCore.normalizePlugins({ plugins: [
        { id: 'a', name: 'A' }, { id: 'a', name: 'A copy' }, { id: 'b', name: 'B' }] });
    assert.equal(dupes.length, 2, 'duplicate ids collapse');
    assert.equal(dupes[0].name, 'A');
});

test('disabledBlocklist only blocks members of OFF plugins', () => {
    const blocklist = PluginsCore.disabledBlocklist([
        { id: 'on', name: 'On', skills: ['docx'], connectors: ['srv-on'], enabled: true },
        { id: 'off', name: 'Off', skills: ['pdf'], connectors: ['srv-off'], enabled: false }
    ]);
    assert.equal(PluginsCore.skillBlocked('pdf', blocklist), true);
    assert.equal(PluginsCore.skillBlocked('docx', blocklist), false);
    assert.equal(PluginsCore.serverBlocked('srv-off', blocklist), true);
    assert.equal(PluginsCore.serverBlocked('srv-on', blocklist), false);
    // Enabled-by-default plugins never contribute.
    const none = PluginsCore.disabledBlocklist([{ id: 'x', name: 'X', skills: ['docx'] }]);
    assert.equal(none.skills.size, 0);
});

test('filterToolsForPlugins drops blocked servers tools, keeps built-ins', () => {
    const blocklist = PluginsCore.disabledBlocklist([
        { id: 'off', name: 'Off', skills: [], connectors: ['srv-off'], enabled: false }
    ]);
    const tools = [
        { type: 'function', function: { name: 'run_command' } },
        { type: 'function', function: { name: 'mcp_off_tool' }, _pluginServerId: 'srv-off' },
        { type: 'function', function: { name: 'mcp_on_tool' }, _pluginServerId: 'srv-on' }
    ];
    const filtered = PluginsCore.filterToolsForPlugins(tools, blocklist);
    assert.equal(filtered.length, 2);
    assert.deepEqual(filtered.map(t => t.function.name), ['run_command', 'mcp_on_tool']);
});

// ── HTTP surface ──────────────────────────────────────────────────────────────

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
                res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(data) }));
            });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
}

test('plugin CRUD and catalog over HTTP', async () => {
    const port = await findFreePort();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-plugins-'));
    const child = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
            GEMINI_API_KEY: 'plugins-test-dummy', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
        stdio: ['ignore', 'ignore', 'ignore']
    });
    try {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            try { const probe = await request(port, 'GET', '/api/plugins'); if (probe.status === 200) break; }
            catch { /* not up yet */ }
            await new Promise(resolve => setTimeout(resolve, 200));
        }

        // Catalog lists the real skills shipped with the app.
        const catalog = await request(port, 'GET', '/api/plugins/catalog');
        assert.equal(catalog.status, 200);
        const skillNames = catalog.json.skills.map(skill => skill.name);
        assert.ok(skillNames.includes('docx') || skillNames.includes('pdf'),
            'bundled skills appear in the catalog: ' + skillNames.join(','));
        assert.ok(Array.isArray(catalog.json.servers));

        // Save a plugin bundling a real skill.
        const put = await request(port, 'PUT', '/api/plugins', { plugins: [
            { id: 'p1', name: 'Office', description: 'Documents', skills: [skillNames[0]], connectors: [], enabled: false }
        ]});
        assert.equal(put.status, 200);
        assert.equal(put.json.plugins[0].enabled, false);

        const bad = await request(port, 'PUT', '/api/plugins', { plugins: 'nope' });
        assert.equal(bad.status, 400);

        const list = await request(port, 'GET', '/api/plugins');
        assert.equal(list.json.plugins.length, 1);
        assert.equal(list.json.plugins[0].name, 'Office');
        assert.equal(list.json.plugins[0].skills[0], skillNames[0]);

        // Toggle on via PUT round-trips.
        const on = await request(port, 'PUT', '/api/plugins', { plugins: [
            { ...list.json.plugins[0], enabled: true }
        ]});
        assert.equal(on.json.plugins[0].enabled, true);
    } finally {
        child.kill('SIGTERM');
        await new Promise(resolve => {
            const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
            child.on('exit', () => { clearTimeout(timer); resolve(); });
        });
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});
