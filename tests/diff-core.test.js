const test = require('node:test');
const assert = require('node:assert/strict');
const { createLineDiff } = require('../diff-core');

test('line diff reports only inserted and removed lines with line numbers', () => {
    assert.deepEqual(createLineDiff('first\nold\nlast\n', 'first\nnew\nlast\n'), {
        added: 1,
        removed: 1,
        changes: [
            { type: 'removed', line: 'old', lineNumber: 2 },
            { type: 'added', line: 'new', lineNumber: 2 }
        ],
        truncated: false
    });
});

test('line diff handles new, deleted, unchanged, and CRLF files', () => {
    assert.deepEqual(createLineDiff('', 'one\r\ntwo\r\n'), {
        added: 2,
        removed: 0,
        changes: [
            { type: 'added', line: 'one', lineNumber: 1 },
            { type: 'added', line: 'two', lineNumber: 2 }
        ],
        truncated: false
    });
    assert.deepEqual(createLineDiff('one\ntwo\n', ''), {
        added: 0,
        removed: 2,
        changes: [
            { type: 'removed', line: 'one', lineNumber: 1 },
            { type: 'removed', line: 'two', lineNumber: 2 }
        ],
        truncated: false
    });
    assert.deepEqual(createLineDiff('same\n', 'same\n'), {
        added: 0,
        removed: 0,
        changes: [],
        truncated: false
    });
});

test('line diff bounds preview output but keeps complete change counts', () => {
    const diff = createLineDiff('', Array.from({ length: 205 }, (_, i) => `line ${i}`).join('\n'));
    assert.equal(diff.added, 205);
    assert.equal(diff.removed, 0);
    assert.equal(diff.changes.length, 200);
    assert.equal(diff.truncated, true);
});
