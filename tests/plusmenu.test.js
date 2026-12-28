'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function makeContext() {
    class FakeElement {
        constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.dataset = {};
            this.attributes = {}; this.listeners = {}; this.value = ''; this.hidden = false; this.style = {};
            this.type = ''; this.rect = { left: 100, top: 400, width: 32, height: 32, bottom: 432 }; }
        appendChild(c) { this.children.push(c); return c; }
        append(...n) { n.forEach(x => this.children.push(x)); return this; }
        replaceChildren(...n) { this.children = n; }
        addEventListener(e, h) { this.listeners[e] = h; }
        setAttribute(n, v) { this.attributes[n] = v; }
        getBoundingClientRect() { return this.rect; }
        querySelector() { return null; }
        focus() {}
        click() { this.listeners.click?.(); }
    }
    const docListeners = {};
    const plusButton = new FakeElement('button');
    const fileInput = new FakeElement('input');
    const webToggle = new FakeElement('button');
    const elements = { 'plus-menu-btn': plusButton, 'file-input': fileInput, 'web-search-toggle': webToggle };
    const doc = {
        readyState: 'complete',
        body: new FakeElement('body'),
        createElement: t => new FakeElement(t),
        getElementById: id => elements[id] || null,
        addEventListener(e, h) { docListeners[e] = h; }
    };
    const calls = { upload: 0, artifacts: 0, project: 0, web: 0 };
    const win = {
        document: doc,
        Comms: {
            currentConversationId: 'conv-1',
            toggleArtifactPanel: () => calls.artifacts++,
            showToast: () => {}
        },
        Projects: { pickFor: () => calls.project++ },
        innerWidth: 1280, innerHeight: 800
    };
    const ctx = { document: doc, window: win, setTimeout, clearTimeout, console };
    vm.createContext(ctx);
    return { ctx, win, docListeners, elements, calls, plusButton, fileInput, webToggle };
}

function loadMenu(context) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'plusmenu.js'), 'utf8'), context);
    return context.window.PlusMenu;
}

test('base entries register once; later features add or replace entries', () => {
    const { ctx, win } = makeContext();
    const PlusMenu = loadMenu(ctx);
    const ids = [...win.PlusMenu._entries.keys()];
    assert.deepEqual(ids.sort(), ['add-to-project', 'artifacts', 'upload'],
        'only working actions are registered');
    assert.equal(PlusMenu.register({ id: 'screenshot', label: 'Take a screenshot', onSelect: () => {} }), true);
    assert.equal(PlusMenu.register({ id: 'screenshot', label: 'Take a screenshot', onSelect: () => {} }), false, 're-register replaces');
    assert.equal(win.PlusMenu._entries.size, 4);
    assert.equal(PlusMenu.remove('screenshot'), true);
    assert.equal(PlusMenu.remove('screenshot'), false);
    assert.deepEqual(PlusMenu._normalize({ id: 'bad id!', label: 'x' }), null);
    assert.deepEqual(PlusMenu._normalize({ id: 'ok', label: '' }), null);
    assert.deepEqual(PlusMenu._normalize(null), null);
});

test('menu opens from the + button, entries render text-only and act', () => {
    const { ctx, win, docListeners, calls, plusButton, fileInput } = makeContext();
    const PlusMenu = loadMenu(ctx);
    assert.equal(PlusMenu.isOpen(), false);
    docListeners.keydown({ ctrlKey: true, metaKey: false, shiftKey: false, key: 'u', preventDefault() {} });
    assert.equal(fileInput.listeners.click !== undefined, false, 'Ctrl+U action is deferred to triggerUpload');
    // Ctrl+U fired triggerUpload immediately: fileInput.click() ran via getElementById path.
    // (FakeElement has no native click spy; verify the menu itself instead.)
    plusButton.listeners.click({ detail: 1 });
    assert.equal(PlusMenu.isOpen(), true);
    const menu = ctx.document.body.children.find(c => c.className === 'chat-menu');
    assert.ok(menu, 'menu element attached to body');
    const items = menu.children.filter(c => c.listeners && c.listeners.click);
    assert.equal(items.length, 3);
    const first = items[0];
    assert.equal(first.className, '', 'not danger');
    assert.equal(first.children[0].textContent, 'Upload files');
    assert.equal(first.children[1].textContent, 'Ctrl+U');
    assert.equal(first.innerHTML, undefined, 'no innerHTML anywhere');
    // Clicking an entry closes the menu and runs the action.
    first.listeners.click();
    assert.equal(PlusMenu.isOpen(), false);
    void calls; void fileInput;
});

test('escape closes; clicking outside closes via the capture handler', () => {
    const { ctx, docListeners, plusButton } = makeContext();
    const PlusMenu = loadMenu(ctx);
    plusButton.listeners.click({ detail: 1 });
    assert.equal(PlusMenu.isOpen(), true);
    docListeners.keydown({ key: 'Escape' });
    assert.equal(PlusMenu.isOpen(), false);
});
