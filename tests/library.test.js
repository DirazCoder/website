'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

// Minimal DOM/localStorage stub; library.js renders with textContent only.
function makeContext(localStorageData = {}) {
    class FakeElement {
        constructor(tag) {
            this.tagName = tag;
            this.children = [];
            this.className = '';
            this.dataset = {};
            this.attributes = {};
            this.listeners = {};
            this.value = '';
            this.hidden = false;
            this.style = {};
            this.type = '';
            this.text = '';
        }
        appendChild(child) { this.children.push(child); return child; }
        append(...nodes) { nodes.forEach(node => this.children.push(node)); return this; }
        replaceChildren(...nodes) { this.children = nodes; }
        addEventListener(event, handler) { this.listeners[event] = handler; }
        setAttribute(name, value) { this.attributes[name] = value; }
        removeAttribute(name) { delete this.attributes[name]; }
        querySelectorAll() { return []; }
        querySelector() { return null; }
        scrollIntoView() {}
        focus() {}
    }
    const documentStub = {
        readyState: 'complete',
        body: new FakeElement('body'),
        createElement: tag => new FakeElement(tag),
        addEventListener() {}
    };
    const localStorageStub = {
        data: localStorageData,
        getItem(key) { return this.data[key] ?? null; },
        setItem(key, value) { this.data[key] = String(value); }
    };
    const windowStub = { document: documentStub, localStorage: localStorageStub };
    const context = {
        document: documentStub,
        window: windowStub,
        localStorage: localStorageStub,
        fetch: async () => ({ ok: true, json: async () => ({ artifacts: [] }) }),
        setTimeout,
        clearTimeout,
        confirm: () => true,
        console
    };
    context.window.confirm = context.confirm;
    context.window.Shell = { registerSidebarLink: () => true };
    vm.createContext(context);
    return { context, window: windowStub };
}

function loadLibrary(context) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'library.js'), 'utf8'), context);
    return context.window.Library;
}

const sampleChats = [
    { id: 'c1', title: 'Chili recipe', timestamp: 100, updatedAt: 500, history: [{ role: 'user', content: 'make a spicy chili' }] },
    { id: 'c2', title: 'Trip to Lisbon', timestamp: 50, updatedAt: 400, archived: true, history: [{ role: 'user', content: 'flights and hotels' }] },
    { id: 'c3', title: 'Website build', timestamp: 30, updatedAt: 300, history: [{ role: 'user', content: [{ type: 'text', text: 'build a landing page' }] }] },
    { id: 'bad', history: 'garbage' }
];

const sampleArtifacts = [
    { id: 'a1', chatId: 'c1', title: 'Recipe card', type: 'text/html', content: '<h1>Chili</h1>', updatedAt: 600 },
    { id: 'a2', chatId: 'c3', title: 'Landing page', type: 'react', content: 'export default () => <div/>', updatedAt: 700 },
    { id: 'a3', chatId: 'c3', title: 'Poster', type: 'image/png', content: '', updatedAt: 200 }
];

test('normalizeChats sorts, drops junk, extracts snippets and archive flags', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const chats = Library._normalizeChats(sampleChats);
    assert.deepEqual(chats.map(c => c.id), ['c1', 'c2', 'c3']);
    assert.equal(chats[0].title, 'Chili recipe');
    assert.equal(chats[0].snippet, 'make a spicy chili');
    assert.equal(chats[1].archived, true);
    assert.equal(chats[2].archived, false);
    assert.equal(chats[2].snippet, 'build a landing page', 'content-part messages are read');
});

test('normalizeArtifacts sorts and defaults the type', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const artifacts = Library._normalizeArtifacts(sampleArtifacts.concat([null, { id: '' }]));
    assert.deepEqual(artifacts.map(a => a.id), ['a2', 'a1', 'a3']);
    assert.equal(artifacts[2].type, 'image/png');
});

test('filterChats applies query and active/archived filters', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const chats = Library._normalizeChats(sampleChats);

    assert.deepEqual(Library._filterChats(chats, { query: '', archive: 'active' }).map(c => c.id), ['c1', 'c3']);
    assert.deepEqual(Library._filterChats(chats, { query: '', archive: 'archived' }).map(c => c.id), ['c2']);
    assert.deepEqual(Library._filterChats(chats, { query: '', archive: 'all' }).map(c => c.id), ['c1', 'c2', 'c3']);
    assert.deepEqual(Library._filterChats(chats, { query: 'chili', archive: 'all' }).map(c => c.id), ['c1']);
    // Snippet text is searchable too.
    assert.deepEqual(Library._filterChats(chats, { query: 'flights', archive: 'all' }).map(c => c.id), ['c2']);
});

test('filterArtifacts applies query and type filters', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const artifacts = Library._normalizeArtifacts(sampleArtifacts);

    assert.equal(Library._filterArtifacts(artifacts, { query: '', type: 'all' }).length, 3);
    assert.deepEqual(Library._filterArtifacts(artifacts, { query: '', type: 'html' }).map(a => a.id), ['a1']);
    assert.deepEqual(Library._filterArtifacts(artifacts, { query: '', type: 'code' }).map(a => a.id), ['a2']);
    assert.deepEqual(Library._filterArtifacts(artifacts, { query: '', type: 'image' }).map(a => a.id), ['a3']);
    assert.deepEqual(Library._filterArtifacts(artifacts, { query: 'poster', type: 'all' }).map(a => a.id), ['a3']);
});

test('recents merges active chats and artifacts newest first', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const chats = Library._normalizeChats(sampleChats);
    const artifacts = Library._normalizeArtifacts(sampleArtifacts);
    const recents = Library._recentsItems(chats, artifacts);
    const recentsIds = recents.map(entry => `${entry.kind}:${entry.item.id}`);
    const expectedIds = ['artifact:a2', 'artifact:a1', 'chat:c1', 'chat:c3', 'artifact:a3'];
    if (JSON.stringify(recentsIds) !== JSON.stringify(expectedIds)) {
        console.log('ACTUAL   :', JSON.stringify(recentsIds));
        console.log('EXPECTED :', JSON.stringify(expectedIds));
    }
    assert.equal(recentsIds.join('|'), expectedIds.join('|'),
        'archived chats never appear in recents');
    const limited = Library._recentsItems(chats, artifacts, [], 2);
    assert.equal(limited.length, 2);
});

test('setChatArchived updates the entry, timestamps it and mirrors to the server', () => {
    const { context, window } = makeContext({ 'aether-conversations': JSON.stringify(sampleChats) });
    let saved = null;
    window.ServerStore = { saveChat: chat => { saved = chat; } };
    const Library = loadLibrary(context);

    assert.equal(Library._setChatArchived('c1', true), true);
    assert.equal(saved.id, 'c1');
    assert.equal(saved.archived, true);
    assert.ok(saved.updatedAt > 500, 'updatedAt is bumped');
    const stored = JSON.parse(context.localStorage.getItem('aether-conversations'));
    assert.equal(stored.find(chat => chat.id === 'c1').archived, true);
    assert.equal(stored.find(chat => chat.id === 'c2').archived, true, 'other chats untouched');
    assert.equal(Library._setChatArchived('missing', true), false);
});

const sampleFiles = [
    { id: 'f1', type: 'doc', title: 'Onboarding guide', version: 3, updated_at: 900, preview: 'Step one: install' },
    { id: 'f2', type: 'sheet', title: 'Budget', version: 1, updated_at: 800, preview: '1 sheet · Item' },
    { id: 'f3', type: 'slides', title: 'Pitch', version: 2, updated_at: 700, preview: '5 slides · Why us' },
    { id: 'f4', type: 'doc', title: 'Deleted doc', version: 1, updated_at: 600, deleted_at: 123, preview: '' },
    { id: 'bad' }
];

test('normalizeFiles sorts newest first and drops deleted and junk rows', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const files = Library._normalizeFiles(sampleFiles);
    assert.equal(files.map(f => f.id).join('|'), 'f1|f2|f3');
    assert.equal(files[0].type, 'doc');
    assert.equal(files[0].version, 3);
    assert.equal(files[0].preview, 'Step one: install');
});

test('filterFiles applies query and type filters', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const files = Library._normalizeFiles(sampleFiles);
    const byType = Library._filterFiles(files, { query: '', type: 'doc' });
    assert.equal(byType.map(f => f.id).join('|'), 'f1');
    const byQuery = Library._filterFiles(files, { query: 'pitch', type: 'all' });
    assert.equal(byQuery.map(f => f.id).join('|'), 'f3');
    const byPreview = Library._filterFiles(files, { query: 'install', type: 'all' });
    assert.equal(byPreview.map(f => f.id).join('|'), 'f1');
    assert.equal(Library._filterFiles(files, { query: 'zzz', type: 'all' }).length, 0);
});

test('selectDocumentType selects a valid output mode and ignores unknown types', () => {
    const { context, window } = makeContext();
    const selected = [];
    window.Comms = {
        startNewConversation: () => selected.push('new-chat'),
        setDocumentMode: type => selected.push(type)
    };
    const Library = loadLibrary(context);

    assert.equal(Library._selectDocumentType('board'), true);
    assert.deepEqual(selected, ['new-chat', 'board']);
    assert.equal(Library._selectDocumentType('unknown'), false);
    assert.deepEqual(selected, ['new-chat', 'board']);
});

test('recents merges chats, artifacts and files newest first', () => {
    const { context } = makeContext();
    const Library = loadLibrary(context);
    const items = Library._recentsItems(
        Library._normalizeChats(sampleChats),
        Library._normalizeArtifacts(sampleArtifacts),
        Library._normalizeFiles(sampleFiles)
    );
    const kinds = items.map(item => `${item.kind}:${item.item.id}`).join('|');
    assert.equal(kinds, 'file:f1|file:f2|artifact:a2|file:f3|artifact:a1|chat:c1|chat:c3|artifact:a3');
    assert.equal(items[0].at, 900);
});
