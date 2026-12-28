'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { replaceExact } = require('../edit-core');

test('replaceExact handles unique, no match, and multiple matches', () => {
    assert.equal(replaceExact('a b c', 'b', 'B').content, 'a B c');
    assert.equal(replaceExact('none', 'x', 'y').reason, 'no_match');
    assert.equal(replaceExact('a a', 'a', 'b').reason, 'multiple_matches');
});

test('replaceExact replace_all and dollar strings', () => {
    assert.deepEqual(replaceExact('a a', 'a', '$1', true), { ok: true, content: '$1 $1', count: 2 });
});

test('replaceExact preserves CRLF and differs from String.replace', () => {
    assert.equal(replaceExact('a\r\nb\r\n', 'b\r\n', 'c\r\n').content, 'a\r\nc\r\n');
});
