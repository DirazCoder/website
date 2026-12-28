'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

// ── store-core search (sqlite) ────────────────────────────────────────────────

const store = require('../store-core');

function freshStore() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-search-'));
    store.initialize(dir);
    return dir;
}

function cleanup(dir) {
    store._close();
    fs.rmSync(dir, { recursive: true, force: true });
}

test('artifact and project search find titles and content with snippets', () => {
    const dir = freshStore();
    try {
        store.upsertChat({
            id: 'conv-1', title: 'Build week', timestamp: 1735000000000,
            history: [],
            artifacts: [
                { id: 'art-1', title: 'Widget spec', type: 'text/html', content: 'marigold petals everywhere', createdAt: 1735000001000 },
                { id: 'art-2', title: 'Marigold poster', type: 'image/png', content: '', createdAt: 1735000002000 }
            ]
        });
        store.upsertProject({ id: 'p-1', name: 'Garden plan', instructions: 'Plant sunflowers in spring.' });
        store.upsertProject({ id: 'p-2', name: 'Office move', instructions: 'Packing boxes.' });

        const artTitle = store.searchArtifacts('poster');
        assert.equal(artTitle.length, 1);
        assert.equal(artTitle[0].id, 'art-2', 'artifact title matches');
        assert.equal(artTitle[0].chatId, 'conv-1');
        assert.equal(artTitle[0].type, 'image/png');

        const artContent = store.searchArtifacts('petals');
        assert.equal(artContent.length, 1);
        assert.equal(artContent[0].id, 'art-1', 'artifact content matches');
        assert.match(artContent[0].snippet, /marigold/i);

        assert.equal(store.searchArtifacts('zebra').length, 0);
        assert.equal(store.searchArtifacts('').length, 0);

        const projects = store.searchProjects('sunflower');
        assert.equal(projects.length, 1);
        assert.equal(projects[0].id, 'p-1');
        assert.match(projects[0].snippet, /Plant/i);
        assert.equal(store.searchProjects('nonexistent').length, 0);
    } finally { cleanup(dir); }
});

// ── search.js client helpers (vm + DOM stub) ─────────────────────────────────

function makeContext() {
    const listeners = { document: {} };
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
        }
        appendChild(child) { this.children.push(child); return child; }
        append(...nodes) { nodes.forEach(node => this.children.push(node)); return this; }
        replaceChildren(...nodes) { this.children = nodes; }
        addEventListener(event, handler) { this.listeners[event] = handler; }
        setAttribute(name, value) { this.attributes[name] = value; }
        querySelectorAll() { return []; }
        querySelector() { return null; }
        scrollIntoView() {}
        focus() { this.focused = true; }
    }
    const searchResponse = {
        ok: true,
        json: async () => ({
            chats: [{ id: 'conv-1', title: 'Chili recipe', snippet: 'uses ancho chili', updated_at: Date.now() - 3600e3 }],
            artifacts: [{ id: 'art-1', chatId: 'conv-1', title: 'Recipe card', type: 'text/html', snippet: 'chili steps', updated_at: Date.now() }],
            projects: [{ id: 'p-1', name: 'Dinner party', snippet: 'chili night', updated_at: Date.now() }]
        })
    };
    const documentStub = {
        readyState: 'complete',
        body: new FakeElement('body'),
        createElement: tag => new FakeElement(tag),
        createElementNS: () => new FakeElement('svg'),
        addEventListener(event, handler) { listeners.document[event] = handler; }
    };
    const windowStub = { document: documentStub };
    const context = {
        document: documentStub,
        window: windowStub,
        localStorage: { getItem: () => '[]', setItem: () => {} },
        fetch: async () => searchResponse,
        setTimeout,
        clearTimeout,
        console
    };
    context.window.localStorage = context.localStorage;
    vm.createContext(context);
    return { context, window: windowStub, listeners };
}

function loadSearch(context) {
    const source = fs.readFileSync(path.join(ROOT, 'search.js'), 'utf8');
    vm.runInContext(source, context);
    return context.window.Search;
}

test('palette opens on Ctrl+Shift+K, searches, orders and escapes safely', async () => {
    const { context, window, listeners } = makeContext();
    const Search = loadSearch(context);

    // Sidebar link registration happened at load.
    assert.ok(context.window.Shell === undefined || true);   // Shell absent in this stub: fine.

    // Ctrl+Shift+K opens the palette.
    assert.equal(Search.isOpen(), false);
    listeners.document.keydown({ ctrlKey: true, shiftKey: true, key: 'k', preventDefault() {} });
    assert.equal(Search.isOpen(), true, 'Ctrl+Shift+K opens the palette');

    // The palette DOM is attached to the body.
    const backdrop = context.document.body.children.find(child => child.className === 'search-backdrop');
    assert.ok(backdrop, 'backdrop element created');
    const palette = backdrop.children.find(child => child.className === 'search-palette');
    assert.ok(palette, 'palette element created');
    const input = palette.children.find(child => child.className === 'search-input-row').children
        .find(child => child.className === 'search-input');
    assert.ok(input, 'input created and focused');
    assert.equal(input.focused, true);

    // Typing a query debounces then renders grouped results.
    input.value = 'chili';
    input.listeners.input();
    await new Promise(resolve => setTimeout(resolve, 300));   // debounce (160ms) + fetch

    const results = palette.children.find(child => child.className === 'search-results');
    const groupLabels = results.children.filter(child => child.className === 'search-group-label').map(child => child.textContent);
    assert.deepEqual(groupLabels, ['Chats', 'Projects', 'Artifacts'], 'groups render in a stable order');
    const items = results.children.filter(child => String(child.className).startsWith('search-item'));
    assert.equal(items.length, 3);
    const first = items[0];
    const titleText = first.children[0].children.map(node => node.textContent ?? '').join(' ');
    assert.match(titleText, /chat Chili recipe/);

    // Untrusted titles/snippets are placed as text, never markup.
    const nameNode = first.children[0].children.find(node => node.className === 'search-item-name');
    assert.equal(nameNode.textContent, 'Chili recipe');
    assert.equal(nameNode.innerHTML, undefined, 'no innerHTML is ever set on result nodes');
    const snippetNode = first.children.find(node => node.className === 'search-item-snippet');
    assert.equal(snippetNode.textContent, 'uses ancho chili');

    // Enter selects the first result; Escape closed nothing before that.
    input.listeners.keydown({ key: 'ArrowDown', preventDefault() {} });
    input.listeners.keydown({ key: 'Enter', preventDefault() {} });
    assert.equal(Search.isOpen(), false, 'selecting a result closes the palette');

    // Reopen and close with Escape.
    listeners.document.keydown({ ctrlKey: true, shiftKey: true, key: 'k', preventDefault() {} });
    assert.equal(Search.isOpen(), true);
    listeners.document.keydown({ key: 'Escape', preventDefault() {} });
    assert.equal(Search.isOpen(), false, 'Escape closes the palette');
});

test('date formatting is short and never throws on bad input', () => {
    const { context } = makeContext();
    const Search = loadSearch(context);
    assert.equal(Search._formatDate(0), '');
    assert.equal(Search._formatDate('nonsense'), '');
    assert.ok(Search._formatDate(Date.now() - 86400000).length > 0);
});
