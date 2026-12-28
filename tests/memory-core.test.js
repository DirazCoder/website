'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { extractMemoryFromMessage } = require('../memory-core');

test('extracts explicit start-of-sentence memory requests', () => {
    assert.equal(extractMemoryFromMessage('Remember that I prefer dark mode.'), 'I prefer dark mode');
    assert.equal(extractMemoryFromMessage('Please remember my timezone is UTC.'), 'my timezone is UTC');
    assert.equal(extractMemoryFromMessage('Save this: project uses Node 24.'), 'project uses Node 24');
    assert.equal(extractMemoryFromMessage("Don't forget the release is Friday."), 'the release is Friday');
});

test('rejects mid-sentence and unrelated remember text', () => {
    assert.equal(extractMemoryFromMessage('The docs note that this function returns null.'), null);
    assert.equal(extractMemoryFromMessage("I don't remember how this works."), null);
    assert.equal(extractMemoryFromMessage('Keep this in mind: the build is expensive.'), null);
});
