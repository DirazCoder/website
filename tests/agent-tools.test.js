'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Requiring server.js must not start the listener (require.main guard), and its
// module-level interval must not keep the test process alive.
process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'agent-tools-test';
const realSetInterval = global.setInterval;
global.setInterval = (...args) => {
    const timer = realSetInterval(...args);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
};
const server = require('../server');
const { executeTool, store } = server._testInternals;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-tools-'));
store.initialize(dataDir);

const SESSION = 'tools-session';

async function run(name, args) {
    return executeTool(name, args, 'conv-tools', null, 'conv-tools', { tasks: [], nextId: 1 }, false, false, null, SESSION);
}

test('memory tools save, search, update and delete through the memory panel store', async () => {
    const saved = await run('memory_save', { content: 'User lives in Lisbon', tags: ['home'] });
    assert.equal(saved.success, true);
    const saved2 = await run('memory_save', { content: 'Prefers tea over coffee' });
    assert.equal(saved2.success, true);

    // Empty content is refused.
    assert.equal((await run('memory_save', { content: '   ' })).error !== undefined, true);

    const found = await run('memory_search', { query: 'lisbon' });
    assert.equal(found.total >= 1, true);
    const lisbon = found.matches.find(m => /lisbon/i.test(m.content));
    assert.ok(lisbon, 'saved memory is searchable');
    assert.equal(lisbon.tags[0], 'home');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(lisbon.saved), 'results carry dates');
    assert.equal((await run('memory_search', { query: 'zebra' })).total, 0);

    // Update then verify the new text is what search finds.
    const updated = await run('memory_update', { id: lisbon.id, content: 'User lives in Porto now' });
    assert.equal(updated.success, true);
    const after = await run('memory_search', { query: 'porto' });
    assert.equal(after.matches.some(m => m.id === lisbon.id), true);
    assert.equal((await run('memory_search', { query: 'lisbon' })).total, 0, 'old text is gone');

    const deleted = await run('memory_delete', { id: lisbon.id });
    assert.equal(deleted.success, true);
    assert.equal((await run('memory_delete', { id: lisbon.id })).error !== undefined, true);
    assert.equal((await run('memory_update', { id: 'nope', content: 'x' })).error !== undefined, true);

    // The memories are visible through the same store the panel reads.
    const panel = store.listMemories(SESSION);
    assert.ok(panel.some(m => /tea over coffee/.test(m.content)), 'the surviving memory is persisted for the panel');
});

test('search_past_chats finds old chats with dated snippets', async () => {
    store.upsertChat({
        id: 'conv-past-1', title: 'Storage decision', timestamp: 1735000000000,
        history: [
            { id: 'm1', role: 'user', content: 'We decided to use sqlite for the saved data layer.' },
            { id: 'm2', role: 'assistant', content: 'Noted.' }
        ]
    });
    const result = await run('search_past_chats', { query: 'sqlite' });
    assert.equal(result.total, 1);
    assert.equal(result.results[0].title, 'Storage decision');
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(result.results[0].updated), 'results carry dates');
    assert.match(result.results[0].snippet, /sqlite/i);
    assert.equal((await run('search_past_chats', { query: '' })).error !== undefined, true);
});

test('end_conversation asks to confirm, confirms only the second time, refuses risk', async () => {
    // First call: shows the in-app confirmation card.
    const first = await run('end_conversation', { reason: 'User asked to end it' });
    assert.equal(first.ask_user, true);
    assert.match(first.question, /End this conversation\?/);
    assert.deepEqual(first.options, ['End conversation', 'Keep chatting']);

    // Confirmed call: ends the conversation.
    const second = await run('end_conversation', { reason: 'User asked to end it', confirmed: true });
    assert.deepEqual(second, { end_conversation: true, reason: 'User asked to end it' });

    // Someone at risk: the tool refuses, even when "confirmed".
    const risky = await run('end_conversation', { reason: 'The user seems in crisis and at risk', confirmed: true });
    assert.match(risky.error, /risk of harm/);

    const noReason = await run('end_conversation', {});
    assert.match(String(noReason.error), /reason/i);
});

test('new tools obey both switches: memory tools always work, nothing crashes offline', async () => {
    const offlineResult = await executeTool('memory_save', { content: 'offline fact' }, 'conv-tools', null,
        'conv-tools', { tasks: [], nextId: 1 }, true, true, null, SESSION);
    assert.equal(offlineResult.success, true, 'memory_save is local: it works with both switches off');
    const pastChats = await executeTool('search_past_chats', { query: 'sqlite' }, 'conv-tools', null,
        'conv-tools', { tasks: [], nextId: 1 }, true, true, null, SESSION);
    assert.equal(pastChats.total, 1, 'search_past_chats reads the local store, not the network');
});
