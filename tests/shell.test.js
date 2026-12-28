'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// A minimal DOM stub: just enough for shell.js (no dependencies, no browser).
function makeContext() {
    const createdButtons = [];
    class FakeButton {
        constructor() {
            this.children = [];
            this.className = '';
            this.dataset = {};
            this.listeners = {};
            this.type = '';
        }
        appendChild(child) { this.children.push(child); return child; }
        addEventListener(event, handler) { this.listeners[event] = handler; }
        click() { this.listeners.click?.(); }
    }
    const nav = {
        element: null,
        replaced: 0,
        replaceChildren() { this.replaced++; this.children = []; createdButtons.length = 0; },
        appendChild(node) { createdButtons.push(node); }
    };
    const documentStub = {
        readyState: 'complete',
        getElementById(id) { return id === 'sidebar-nav' ? nav : null; },
        createElement() { return new FakeButton(); },
        addEventListener() {}
    };
    const windowStub = {};
    const context = {
        document: documentStub,
        window: windowStub,
        console
    };
    context.window.document = documentStub;
    vm.createContext(context);
    return { context, nav, window: windowStub, buttons: createdButtons };
}

function loadShell(context) {
    const source = fs.readFileSync(path.join(__dirname, '..', 'shell.js'), 'utf8');
    vm.runInContext(source, context);
    return context.window.Shell;
}

test('sidebar links register once, re-register updates, remove works', () => {
    const { context, window } = makeContext();
    const Shell = loadShell(context);

    assert.equal(Shell.registerSidebarLink({ id: 'library', label: 'Your library', hint: '' }), true);
    assert.equal(Shell.registerSidebarLink({ id: 'library', label: 'Your library', hint: '' }), false, 'same id registers only once');
    assert.equal(Shell._links.size, 1);
    Shell.registerSidebarLink({ id: 'projects', label: 'Projects', hint: 'Ctrl+P' });
    assert.equal(Shell._links.size, 2);

    // Re-registering with a new handler replaces the entry (used to rewire).
    let calls = 0;
    Shell.registerSidebarLink({ id: 'library', label: 'Library v2', onSelect: () => calls++ });
    assert.equal(Shell._links.size, 2);
    assert.equal(Shell._links.get('library').label, 'Library v2');
    Shell._links.get('library').onSelect();
    assert.equal(calls, 1);

    assert.equal(Shell.removeSidebarLink('projects'), true);
    assert.equal(Shell.removeSidebarLink('projects'), false);
    assert.equal(Shell._links.size, 1);
});

test('invalid links are rejected', () => {
    const { context } = makeContext();
    const Shell = loadShell(context);
    assert.equal(Shell.registerSidebarLink(null), false);
    assert.equal(Shell.registerSidebarLink({ id: '', label: 'x' }), false);
    assert.equal(Shell.registerSidebarLink({ id: 'Bad Id!', label: 'x' }), false);
    assert.equal(Shell.registerSidebarLink({ id: 'ok', label: '' }), false);
    assert.equal(Shell._links.size, 0);
    // Long labels and hints are capped.
    Shell.registerSidebarLink({ id: 'ok', label: 'L'.repeat(200), hint: 'H'.repeat(100) });
    assert.equal(Shell._links.get('ok').label.length, 60);
    assert.equal(Shell._links.get('ok').hint.length, 24);
});

test('nav renders text-only labels; clicking a link selects it', () => {
    const { context, window, buttons } = makeContext();
    const Shell = loadShell(context);
    let selected = null;
    Shell.registerSidebarLink({ id: 'library', label: '<b>Your library</b>', hint: 'Ctrl+L', onSelect: () => { selected = 'library'; } });

    const button = buttons.at(-1);
    assert.ok(button, 'a nav button was rendered');
    assert.equal(button.className, 'sidebar-link');
    assert.equal(button.children[0].textContent, '<b>Your library</b>', 'labels are text, not HTML');
    assert.equal(button.children[1].textContent, 'Ctrl+L');

    button.click();
    assert.equal(selected, 'library', 'the registered onSelect runs');
    assert.equal(button.children.length, 2);
});
