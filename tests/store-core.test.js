'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../store-core');

function freshStore() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-store-'));
    store.initialize(dir);
    return dir;
}

function cleanup(dir) {
    store._close();
    fs.rmSync(dir, { recursive: true, force: true });
}

function chatEntry(overrides = {}) {
    return {
        id: 'conv-1',
        title: 'Q3 planning',
        timestamp: 1735000000000,
        workspaceId: 'workspace-abc',
        history: [
            { id: 'm1', role: 'user', content: 'We decided to use sqlite for the new store.' },
            { id: 'm2', role: 'assistant', content: 'Noted: sqlite it is.' }
        ],
        artifacts: [{
            id: 'art-1',
            title: 'Plan document',
            type: 'text/markdown',
            content: '# Plan\nUse sqlite.',
            createdAt: 1735000001000
        }],
        ...overrides
    };
}

test('chats round-trip without losing any field', () => {
    const dir = freshStore();
    try {
        const entry = chatEntry();
        store.upsertChat(entry);
        const listed = store.listChats();
        assert.equal(listed.length, 1);
        assert.deepEqual(listed[0], entry, 'the stored entry is byte-for-byte the same JSON');
        assert.deepEqual(store.getChat('conv-1'), entry);

        // Updating replaces the row but keeps the original created_at.
        store.upsertChat({ ...entry, title: 'Q3 planning (renamed)', updatedAt: 1735000099000 });
        const updated = store.getChat('conv-1');
        assert.equal(updated.title, 'Q3 planning (renamed)');
        assert.equal(store.listChats().length, 1);
    } finally { cleanup(dir); }
});

test('chat search finds words in message bodies with snippets', () => {
    const dir = freshStore();
    try {
        store.upsertChat(chatEntry());
        store.upsertChat(chatEntry({ id: 'conv-2', title: 'Lunch', history: [{ id: 'm1', role: 'user', content: 'Pasta again today.' }] }));
        const hits = store.searchChats('sqlite');
        assert.equal(hits.length, 1);
        assert.equal(hits[0].id, 'conv-1');
        assert.match(hits[0].snippet, /sqlite/);
        assert.equal(hits[0].title, 'Q3 planning');
        assert.equal(store.searchChats('nothingmatches').length, 0);
        assert.equal(store.searchChats('').length, 0);
        // Content-part messages are searchable too.
        store.upsertChat(chatEntry({
            id: 'conv-3', title: 'Image chat',
            history: [{ id: 'm1', role: 'user', content: [{ type: 'text', text: 'zebra crossing photo' }, { type: 'image_url' }] }]
        }));
        assert.equal(store.searchChats('zebra').length, 1);
    } finally { cleanup(dir); }
});

test('artifacts are indexed from chat entries', () => {
    const dir = freshStore();
    try {
        store.upsertChat(chatEntry());
        const artifacts = store.listArtifacts();
        assert.equal(artifacts.length, 1);
        assert.equal(artifacts[0].title, 'Plan document');
        // Removing the chat removes its artifacts.
        assert.equal(store.deleteChat('conv-1'), true);
        assert.equal(store.listArtifacts().length, 0);
        assert.equal(store.deleteChat('conv-1'), false);
    } finally { cleanup(dir); }
});

test('settings set, get and list; memories upsert and clear', () => {
    const dir = freshStore();
    try {
        store.setSetting('aether-model', 'glm5');
        store.setSetting('aether-model', 'minimax');
        assert.equal(store.getSetting('aether-model'), 'minimax');
        assert.equal(store.getSetting('aether-missing', 'fallback'), 'fallback');
        assert.deepEqual(store.allSettings(), { 'aether-model': 'minimax' });

        store.replaceSessionMemories('default', [
            { id: 'mem-1', content: 'User lives in Lisbon', tags: ['home'], timestamp: 1735000000000 },
            { id: 'mem-2', content: 'Likes tea over coffee', timestamp: 1735000001000 }
        ]);
        store.replaceSessionMemories('other', [{ id: 'mem-3', content: 'Second session' }]);
        const all = store.allMemorySessions();
        assert.equal(all.get('default').length, 2);
        assert.equal(all.get('other')[0].content, 'Second session');
        const listed = store.listMemories('default');
        assert.equal(listed.length, 2);
        assert.equal(listed[0].id, 'mem-1');
        assert.equal(store.clearMemories('default'), 2);
        assert.equal(store.listMemories('default').length, 0);
    } finally { cleanup(dir); }
});

test('mcp servers persist, list and delete', () => {
    const dir = freshStore();
    try {
        store.upsertMCPServer('srv-1', { id: 'srv-1', name: 'Weather', command: 'npx weather' });
        store.upsertMCPServer('srv-2', { id: 'srv-2', url: 'https://example.com/mcp', enabled: true });
        assert.equal(store.mcpServerCount(), 2);
        const servers = store.listMCPServers();
        assert.equal(servers.find(s => s.id === 'srv-1').command, 'npx weather');
        assert.equal(store.deleteMCPServer('srv-2'), true);
        assert.equal(store.mcpServerCount(), 1);
    } finally { cleanup(dir); }
});

test('legacy memories.json imports once with a backup, original untouched', () => {
    const dir = freshStore();
    try {
        const legacy = { 'default': [{ id: 'mem-old', content: 'legacy fact', timestamp: 1734000000000 }] };
        fs.writeFileSync(path.join(dir, 'memories.json'), JSON.stringify(legacy));
        const rows = store.importLegacyJson(path.join(dir, 'memories.json'), 'memories', parsed => {
            for (const [sessionId, memories] of Object.entries(parsed)) {
                store.replaceSessionMemories(sessionId, memories);
            }
            return Object.values(parsed).flat().length;
        });
        assert.equal(rows, 1);
        assert.equal(store.listMemories('default')[0].content, 'legacy fact');
        // Backup copy exists and the original is still there.
        const backups = fs.readdirSync(path.join(dir, 'backups')).filter(f => f.startsWith('legacy-memories'));
        assert.equal(backups.length, 1);
        assert.ok(fs.existsSync(path.join(dir, 'memories.json')));
        // A second run does not import again (table no longer empty).
        const again = store.importLegacyJson(path.join(dir, 'memories.json'), 'memories', () => 99);
        assert.equal(again, 0);
    } finally { cleanup(dir); }
});

test('projects persist through upsert, list and delete', () => {
    const dir = freshStore();
    try {
        store.upsertProject({ id: 'p-1', name: 'Website', instructions: 'Use plain UI.' });
        store.upsertProject({ id: 'p-2', name: 'Garden', createdAt: 1735000000000 });
        const projects = store.listProjects();
        assert.equal(projects.length, 2);
        const website = projects.find(p => p.id === 'p-1');
        assert.equal(website.name, 'Website');
        assert.equal(website.instructions, 'Use plain UI.');
        assert.equal(website.archived, false);
        assert.equal(store.deleteProject('p-2'), true);
        assert.equal(store.listProjects().length, 1);
    } finally { cleanup(dir); }
});
