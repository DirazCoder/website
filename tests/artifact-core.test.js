const test = require('node:test');
const assert = require('node:assert/strict');
const { ArtifactStreamParser, ArtifactStore } = require('../artifact-core');

const stream = 'before<artifact id="demo" title="A demo" type="html"><h1>Hi</h1></artifact>after';

function parsePieces(pieces) {
    const parser = new ArtifactStreamParser();
    const output = { text: '', events: [], edits: [] };
    for (const piece of pieces) {
        const result = parser.feed(piece);
        output.text += result.text;
        output.events.push(...result.events);
        output.edits.push(...result.edits);
    }
    const end = parser.finish();
    output.text += end.text;
    output.events.push(...end.events);
    output.events = output.events.filter(event => event.type !== 'artifact-update');
    return { ...output, failed: end.failed };
}

test('parser output is identical at every possible token split', () => {
    const expected = parsePieces([stream]);
    for (let split = 0; split <= stream.length; split++) {
        assert.deepEqual(parsePieces([stream.slice(0, split), stream.slice(split)]), expected);
    }
    assert.deepEqual(parsePieces([...stream]), expected);
    assert.equal(expected.text, 'beforeafter');
    assert.equal(expected.events.find(event => event.type === 'artifact-complete').artifact.content, '<h1>Hi</h1>');
});

test('unclosed artifact is discarded without a version and reports failure', () => {
    const parser = new ArtifactStreamParser();
    parser.feed('hello<artifact id="lost" type="html">discard me');
    const end = parser.finish();
    assert.equal(end.failed, true);
    assert.equal(end.events[0].type, 'artifact-discarded');
    const store = new ArtifactStore();
    assert.equal(store.latest('c1', 'lost'), null);
});

test('failed edits report exact errors and preserve latest content', () => {
    const store = new ArtifactStore();
    store.add('c1', 'doc', 'code', 'Doc', 'one two two', 'model');
    assert.deepEqual(store.applyEdit('c1', { id: 'missing', operations: [{ old: 'x', replacement: 'y' }] }), { ok: false, reason: 'no_match' });
    assert.deepEqual(store.applyEdit('c1', { id: 'doc', operations: [{ old: 'absent', replacement: 'y' }] }), { ok: false, reason: 'no_match' });
    assert.deepEqual(store.applyEdit('c1', { id: 'doc', operations: [{ old: '', replacement: 'y' }] }), { ok: false, reason: 'no_match' });
    assert.deepEqual(store.applyEdit('c1', { id: 'doc', operations: [{ old: 'two', replacement: 'y' }] }), { ok: false, reason: 'multiple_matches' });
    assert.equal(store.versions.length, 1);
    assert.match(store.context('c1'), />one two two<\/artifact>/);
});

test('parser extracts versioned edit operations without trimming replacement text', () => {
    const parser = new ArtifactStreamParser();
    const result = parser.feed('<artifact-edit id="doc"><replace><old>old text</old><new> new\ntext </new></replace></artifact-edit>');
    assert.equal(result.edits[0].id, 'doc');
    assert.deepEqual(result.edits[0].operations, [{ old: 'old text', replacement: ' new\ntext ' }]);
});

test('parser accepts reordered and quoted attributes and keeps unknown types for code fallback', () => {
    const parser = new ArtifactStreamParser();
    const parsed = parser.feed("<artifact title='A &quot;title&quot;' language=javascript id=\"demo\" type=\"custom\">source</artifact>");
    const artifact = parsed.events.find(event => event.type === 'artifact-complete').artifact;
    assert.equal(artifact.id, 'demo');
    assert.equal(artifact.title, 'A "title"');
    assert.equal(artifact.language, 'javascript');
    assert.equal(artifact.type, 'custom');
});

test('multi-replace edits are atomic and apply in order', () => {
    const store = new ArtifactStore();
    store.add('c1', 'doc', 'code', 'Doc', 'first second', 'model');
    const failed = store.applyEdit('c1', {
        id: 'doc',
        operations: [{ old: 'first', replacement: 'changed' }, { old: 'missing', replacement: 'x' }]
    });
    assert.equal(failed.ok, false);
    assert.equal(store.versions.length, 1);
    assert.equal(store.latest('c1', 'doc').content, 'first second');
    const succeeded = store.applyEdit('c1', {
        id: 'doc',
        operations: [{ old: 'first', replacement: 'changed' }, { old: 'changed second', replacement: 'done' }]
    });
    assert.equal(succeeded.version.content, 'done');
    assert.equal(succeeded.version.version, 2);
});

test('versions preserve history and context exposes only each artifact latest', () => {
    const store = new ArtifactStore();
    store.add('c1', 'doc', 'code', 'Doc', 'v1', 'model', 'python');
    store.applyEdit('c1', { id: 'doc', operations: [{ old: 'v1', replacement: 'v2' }] });
    store.add('c1', 'doc', 'code', 'Doc', 'user edit', 'user', 'python');
    assert.equal(store.versions.length, 3);
    assert.equal(store.versions[0].content, 'v1');
    assert.equal(store.versions[1].language, 'python');
    assert.equal(store.versions[2].language, 'python');
    assert.equal(store.latest('c1', 'doc').source, 'user');
    assert.match(store.context('c1'), /version="3" type="code" title="Doc">user edit/);
    assert.doesNotMatch(store.context('c1'), />v1<\/artifact>/);
});

test('discarding a response removes its model versions but preserves earlier and user versions', () => {
    const store = new ArtifactStore();
    store.add('c1', 'doc', 'code', 'Doc', 'v1', 'model', '', 'ai-1');
    store.add('c1', 'doc', 'code', 'Doc', 'v2', 'model', '', 'ai-2');
    store.add('c1', 'user-doc', 'code', 'User doc', 'edited', 'user');
    store.add('c1', 'legacy-doc', 'code', 'Legacy doc', 'stale', 'model');
    store.add('c1', 'legacy-doc', 'code', 'Legacy doc', 'user version', 'user');
    store.add('c2', 'doc', 'code', 'Other conversation', 'keep', 'model', '', 'ai-2');

    store.removeResponses('c1', ['ai-2'], ['legacy-doc']);

    assert.equal(store.latest('c1', 'doc').content, 'v1');
    assert.equal(store.latest('c1', 'user-doc').content, 'edited');
    assert.equal(store.latest('c1', 'legacy-doc').content, 'user version');
    assert.equal(store.latest('c2', 'doc').content, 'keep');
});

test('context budget omits whole artifacts and never truncates content', () => {
    const store = new ArtifactStore();
    store.add('c1', 'old', 'code', 'Old', 'x'.repeat(100), 'model');
    store.add('c1', 'new', 'code', 'New', 'whole-content', 'model');
    const context = store.context('c1', 120);
    assert.match(context, /whole-content/);
    assert.match(context, /Omitted 1 artifact/);
    assert.doesNotMatch(context, /x{10}/);
});

test('artifact store rejects malformed constructor entries and edit payloads', () => {
    const store = new ArtifactStore([
        null,
        { conversationId: 'c1' },
        { conversationId: 'c1', artifactId: 'kept', version: 1, content: 'ok', title: 'Kept', type: 'code', source: 'model', createdAt: new Date().toISOString() }
    ]);
    assert.equal(store.versions.length, 1);
    assert.deepEqual(store.applyEdit('c1', null), { ok: false, reason: 'no_match' });
    assert.deepEqual(store.applyEdit('c1', { id: 'kept', operations: null }), { ok: false, reason: 'no_match' });
});
