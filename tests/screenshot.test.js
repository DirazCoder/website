'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');

function makeContext() {
    class FakeElement { constructor() { this.children = []; this.listeners = {}; } }
    const toasts = [];
    const attached = [];
    const win = {
        document: { readyState: 'complete', body: new FakeElement(), createElement: () => new FakeElement(), addEventListener() {} },
        Comms: { showToast: (m, k) => toasts.push({ m, k }), queueFile: f => attached.push(f) }
    };
    const ctx = { document: win.document, window: win, setTimeout, clearTimeout, console, navigator: { mediaDevices: {} } };
    ctx.window.Shell = { registerSidebarLink: () => true };
    vm.createContext(ctx);
    return { ctx, win, toasts, attached };
}

function load(ctx) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, 'screenshot.js'), 'utf8'), ctx);
    return ctx.window.Screenshot;
}

function fakeStream() {
    const stopped = [];
    const track = { stop: () => stopped.push(track) };
    return { tracks: [track], stopped,
        getVideoTracks: () => [track], getTracks: () => [track] };
}

test('successful capture grabs one frame, attaches a PNG and stops sharing at once', async () => {
    const { ctx, toasts, attached } = makeContext();
    const Screenshot = load(ctx);
    const stream = fakeStream();
    const grabbed = [];
    const result = await Screenshot.takeScreenshot({
        getStream: async () => stream,
        grabFrame: async s => { grabbed.push(s); return { size: 1234 }; },
        attach: blob => {
            assert.equal(blob.size, 1234);
            assert.equal(stream.stopped.length, 0, 'sharing must still be live while grabbing');
        }
    });
    assert.equal(result.attached, true);
    assert.equal(result.cancelled, undefined);
    assert.equal(grabbed.length, 1, 'exactly one frame');
    assert.equal(stream.stopped.length, 1, 'all tracks stopped immediately after');
    assert.equal(attached.length, 0, 'attach is injected in this test; no double attach');
    assert.ok(toasts.some(t => /Screenshot attached/.test(t.m)));
});

test('cancelling the picker is quiet and stops nothing', async () => {
    const { ctx, toasts } = makeContext();
    const Screenshot = load(ctx);
    const cancel = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    const result = await Screenshot.takeScreenshot({ getStream: async () => { throw cancel; } });
    assert.equal(result.cancelled, true);
    assert.equal(result.error, undefined);
    assert.ok(toasts.some(t => /Screenshot cancelled/.test(t.m)), 'one quiet notice');
    assert.ok(!toasts.some(t => t.k === 'error'), 'cancelling is not an error toast');
});

test('unsupported browser and frame failures stop the stream and report errors', async () => {
    const { ctx, toasts } = makeContext();
    const Screenshot = load(ctx);

    const unsupported = Object.assign(new Error('Screen capture needs localhost or HTTPS.'), { name: 'NotSupportedError' });
    const r1 = await Screenshot.takeScreenshot({ getStream: async () => { throw unsupported; } });
    assert.equal(r1.cancelled, true);
    assert.ok(toasts.some(t => t.k === 'error' && /localhost or HTTPS/.test(t.m)));

    toasts.length = 0;
    const stream = fakeStream();
    const r2 = await Screenshot.takeScreenshot({
        getStream: async () => stream,
        grabFrame: async () => { throw new Error('blank frame'); }
    });
    assert.equal(r2.cancelled, true);
    assert.equal(r2.error, 'blank frame');
    assert.equal(stream.stopped.length, 1, 'stream stopped even when the frame grab fails');
    assert.ok(toasts.some(t => t.k === 'error' && /blank frame/.test(t.m)));
});

test('defaultGetStream explains the localhost/HTTPS requirement', async () => {
    const { ctx } = makeContext();
    const Screenshot = load(ctx);
    await assert.rejects(Screenshot._defaultGetStream(), /localhost or HTTPS/);
});
