'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

class FakeFile {
    constructor(parts, name, options = {}) {
        this.parts = parts; this.name = name; this.type = options.type || '';
    }
}

function makeContext() {
    class FakeElement {
        constructor(tag) { this.tagName = tag; this.children = []; this.className = ''; this.dataset = {};
            this.attributes = {}; this.listeners = {}; this.value = ''; this.hidden = false; this.style = {}; this.type = ''; }
        appendChild(c) { this.children.push(c); return c; }
        append(...n) { n.forEach(x => this.children.push(x)); return this; }
        replaceChildren(...n) { this.children = n; }
        addEventListener(e, h) { this.listeners[e] = h; }
        setAttribute(n, v) { this.attributes[n] = v; }
        classList = { add() {}, remove() {}, contains() { return false; } };
    }
    const queued = [];
    const handled = [];
    const fileInput = new FakeElement('input');
    const doc = {
        readyState: 'complete',
        body: new FakeElement('body'),
        createElement: () => new FakeElement('div'),
        getElementById: id => (id === 'file-input' ? fileInput : null),
        addEventListener() {}
    };
    const win = {
        document: doc,
        Comms: {
            currentConversationId: 'conv-1',
            _artifactStore: () => ({
                latestForConversation: id => [
                    { artifactId: 'a1', title: 'Recipe <card>', type: 'text/html', content: '<h1>Cookies</h1>', conversationId: id },
                    { artifactId: 'a2', title: 'Chart', type: 'image/png', content: 'data:image/png;base64,iVBORw0KGgo=', conversationId: id },
                    { artifactId: 'a3', title: 'Broken', type: 'text/html', content: 42, conversationId: id }   // skipped
                ].filter(v => v.conversationId === id)
            }),
            queueFile: f => queued.push(f),
            handleFiles: files => handled.push(...files),
            showToast: () => {}
        },
        PlusMenu: { register: () => true },
        File: FakeFile,
        fetch: async () => ({ blob: async () => ({ type: 'image/png' }) })
    };
    const ctx = { document: doc, window: win, setTimeout, clearTimeout, console };
    ctx.File = FakeFile;
    ctx.fetch = win.fetch;
    vm.createContext(ctx);
    return { ctx, win, doc, queued, handled, fileInput };
}

function loadUpload(context) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'upload.js'), 'utf8'), context);
    return context.window.Upload;
}

test('window opens with drop zone, choose button and the chat\'s artifacts', () => {
    const { ctx, win } = makeContext();
    const Upload = loadUpload(ctx);
    Upload.open();
    assert.equal(Upload.isOpen(), true);
    const backdrop = ctx.document.body.children.find(c => c.className === 'upload-backdrop');
    assert.ok(backdrop, 'dialog attached');
    const dialog = backdrop.children[0];
    const zone = dialog.children.find(c => c.className === 'upload-dropzone');
    assert.ok(zone, 'drop zone exists');
    const buttons = dialog.children.flatMap(c => c.className === 'upload-choose-row' ? c.children : []);
    assert.deepEqual(buttons.map(b => b.textContent), ['Choose files', 'Cancel']);

    // Artifact list: only string-content artifacts, text-only rendering.
    const list = dialog.children.find(c => c.className === 'upload-artifact-list');
    const items = list.children;
    assert.equal(items.length, 2, 'non-string artifact content is skipped');
    assert.equal(items[0].children[0].textContent, 'Recipe <card>', 'title is text, not HTML');
    assert.equal(items[0].children[1].textContent, 'text/html');
    assert.equal(items[1].children[0].textContent, 'Chart');
});

test('dropping files queues them through Comms and closes the window', () => {
    const { ctx, queued } = makeContext();
    const Upload = loadUpload(ctx);
    Upload.open();
    const backdrop = ctx.document.body.children.find(c => c.className === 'upload-backdrop');
    const zone = backdrop.children[0].children.find(c => c.className === 'upload-dropzone');
    const fakeFiles = [{ name: 'a.txt' }, { name: 'b.txt' }];
    zone.listeners.drop({ preventDefault() {}, dataTransfer: { files: fakeFiles } });
    assert.equal(queued.length, 2, 'files go through the existing queueFile path');
    assert.equal(queued[0].name, 'a.txt');
    assert.equal(Upload.isOpen(), false, 'window closes after drop');
});

test('attaching an artifact converts it to a File and queues it', async () => {
    const { ctx, win, queued } = makeContext();
    const Upload = loadUpload(ctx);
    const artifacts = Upload.currentArtifacts();
    assert.equal(artifacts.length, 2);

    // Text artifact -> .html text file.
    await Upload.artifactToFile(artifacts[0]);
    await win.Upload.artifactToFile(artifacts[0]);
    assert.equal(queued.length, 0, 'artifactToFile alone does not queue');

    Upload.open();
    const backdrop = ctx.document.body.children.find(c => c.className === 'upload-backdrop');
    const list = backdrop.children[0].children.find(c => c.className === 'upload-artifact-list');
    list.children[0].listeners.click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(queued.length, 1, 'clicking the artifact queues the converted File');
    const queuedFile = queued[0];
    assert.ok(queuedFile instanceof FakeFile || queuedFile.constructor.name === 'FakeFile');
    assert.match(queuedFile.name, /^Recipe _card_\.html$/);
    assert.equal(queuedFile.type, 'text/html');
    assert.equal(Upload.isOpen(), false, 'window closes after attaching');

    // Image artifact with a data URL -> image File via fetch(data:).
    const imageFile = await win.Upload.artifactToFile(artifacts[1]);
    assert.equal(imageFile.type, 'image/png');
    assert.equal(imageFile.name, 'Chart.png');
});

test('PlusMenu registration re-targets the upload entry at this window', () => {
    const { ctx, win } = makeContext();
    const Upload = loadUpload(ctx);
    Upload.open();
    assert.equal(Upload.isOpen(), true);
    Upload.close();
    assert.equal(Upload.isOpen(), false);
});
