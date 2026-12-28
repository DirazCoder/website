'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

class FakeElement {
    constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.listeners = {}; this.attributes = {}; this.style = {}; this.type = ''; }
    appendChild(c) { this.children.push(c); return c; }
    append(...n) { n.forEach(x => this.children.push(x)); return this; }
    replaceChildren(...n) { this.children = n; }
    addEventListener(e, h) { this.listeners[e] = h; }
    setAttribute(n, v) { this.attributes[n] = v; }
    querySelector() { return null; }
    classList = { add() {}, remove() {} };
}

function loadPanel() {
    const doc = { readyState: 'complete', body: new FakeElement('body'), createElement: t => new FakeElement(t), addEventListener() {}, getElementById: () => null };
    const win = { document: doc };
    const ctx = { document: doc, window: win, setTimeout, clearTimeout, console, Blob: class { constructor(parts) { this.size = parts.join('').length; } }, navigator: {} };
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'contentpanel.js'), 'utf8'), ctx);
    return ctx.window.ContentPanel;
}

test('countLines and formatBytes are honest', () => {
    const ContentPanel = loadPanel();
    assert.equal(ContentPanel.countLines('a\nb\nc'), 3);
    assert.equal(ContentPanel.countLines(''), 0);
    assert.equal(ContentPanel.countLines(null), 0);
    assert.equal(ContentPanel.formatBytes(50), '50 B');
    assert.equal(ContentPanel.formatBytes(2048), '2.0 KB');
    assert.equal(ContentPanel.formatBytes(3 * 1024 * 1024), '3.0 MB');
    assert.equal(ContentPanel.formatBytes(-5), '');
    assert.equal(ContentPanel.formatBytes('x'), '');
});

test('collectItems groups everything in the chat', () => {
    const ContentPanel = loadPanel();
    const comms = {
        history: [
            { role: 'assistant', content: 'hi' },
            { role: 'user', _files: [
                { type: 'image', name: 'photo.png', data: 'data:image/png;base64,AAA' },
                { type: 'text', name: 'notes.txt', data: 'one\ntwo\nthree' },
                { type: 'binary', name: 'app.bin', data: null }
            ] },
            { role: 'user', _files: [{ type: 'image', name: 'second.png', data: 'data:image/png;base64,BBB' }] }
        ],
        pendingFiles: [{ type: 'text', name: 'paste.txt', data: 'pasted' }],
        presentedFiles: [{ name: 'report.pdf', title: 'Report', size: 91234 }],
        _extractFilesFromMsg: message => message._files || [],
        _artifactStore: () => ({ latestForConversation: () => [
            { artifactId: 'a1', title: 'Card.html', type: 'html', content: '<h1>x</h1>\n<p>y</p>' },
            { artifactId: 'a2', title: 'Card v2.html', type: 'html', content: 'new\nversion' }
        ] }),
        _conversationArtifactId: () => 'conv-1'
    };
    const items = ContentPanel.collectItems(comms);
    assert.equal(items.images.length, 2, 'images from sent messages');
    assert.equal(items.images[0].name, 'photo.png');
    assert.equal(items.texts.length, 2, 'sent text + pending pasted text');
    assert.equal(items.texts[0].data, 'one\ntwo\nthree');
    assert.equal(items.files.length, 2, 'binary attachment + presented file');
    assert.equal(items.files[1].name, 'report.pdf');
    assert.equal(items.files[1].size, 91234);
    assert.equal(items.artifacts.length, 2);
    assert.equal(items.artifacts[0].lines, 2, 'line count computed from content');

    const empty = ContentPanel.collectItems(null);
    assert.equal(empty.images.length + empty.texts.length + empty.files.length + empty.artifacts.length, 0);
});
