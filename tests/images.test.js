'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { imageSearch, mapOpenverse, mapWikimedia, cleanText, safeHttpUrl } = require('../images-core');

const openverseFixture = {
    result_count: 2,
    results: [
        { title: 'Mountains [big] (photo)', url: 'https://img.example/a.jpg', thumbnail: 'https://img.example/a_t.jpg',
            foreign_landing_url: 'https://flickr.example/photo/1', creator: 'A. Photographer', license: 'by-sa', license_version: '4.0', provider: 'flickr' },
        { title: 'Bad one', url: 'javascript:alert(1)', thumbnail: 'https://img.example/b_t.jpg' },
        { title: 'No image url', url: 'ftp://nope', thumbnail: 'https://img.example/c_t.jpg' }
    ]
};

const wikimediaFixture = {
    query: { pages: {
        101: { title: 'File:Mountain lake.jpg', imageinfo: [{ url: 'https://upload.example/101.jpg', thumburl: 'https://upload.example/101_t.jpg',
            extmetadata: { Artist: { value: '<a href="x">Somebody</a>' }, LicenseShortName: { value: 'CC BY-SA 4.0' } } }] },
        102: { title: 'File:No url.svg', imageinfo: [{ url: 'http://insecure.example/102.svg' }] }
    } }
};

function fetchReturning(json) {
    return async () => ({ ok: true, json: async () => json });
}

test('mapOpenverse sanitizes titles and drops unsafe URLs', () => {
    const results = mapOpenverse(openverseFixture);
    assert.equal(results.length, 1, 'javascript: and ftp: URLs are dropped');
    const first = results[0];
    assert.ok(!/[\[\]()`]/.test(first.title), 'markdown-breaking chars stripped');
    assert.equal(first.url, 'https://img.example/a.jpg');
    assert.equal(first.source, 'https://flickr.example/photo/1');
    assert.equal(first.license, 'by-sa 4.0');
});

test('mapWikimedia extracts clean artist, license and a source page link', () => {
    const results = mapWikimedia(wikimediaFixture);
    assert.equal(results.length, 1, 'http (not https) URLs are dropped');
    const first = results[0];
    assert.equal(first.title, 'Mountain lake.jpg', 'File: prefix removed');
    assert.equal(first.creator, 'Somebody', 'HTML tags stripped from artist');
    assert.equal(first.license, 'CC BY-SA 4.0');
    assert.equal(first.source, 'https://commons.wikimedia.org/wiki/' + encodeURIComponent('File:Mountain lake.jpg'));
    assert.equal(first.provider, 'wikimedia-commons');
});

test('imageSearch prefers Openverse and builds embeddable markdown', async () => {
    const result = await imageSearch({ query: 'mountain lake', count: 8, fetchImpl: fetchReturning(openverseFixture) });
    assert.equal(result.provider, 'openverse');
    assert.equal(result.results.length, 1);
    assert.match(result.markdown, /!\[Mountains big photo\]\(https:\/\/img\.example\/a_t\.jpg\)/);
    assert.match(result.markdown, /\[Source: flickr — Mountains big photo by A\. Photographer \(by-sa 4\.0\)\]\(https:\/\/flickr\.example\/photo\/1\)/);
});

test('imageSearch falls back to Wikimedia when Openverse fails or is empty', async () => {
    const failing = async () => { throw new Error('network down'); };
    const viaFail = await imageSearch({ query: 'mountain', fetchImpl: failing, timeoutMs: 50 });
    assert.match(viaFail.error, /No images found/);
    assert.equal(viaFail.results, undefined, 'no partial data on total failure');

    // Fallback when Openverse throws but Wikimedia answers: sequential fetchers.
    const calls = [];
    const sequential = async url => {
        calls.push(String(url));
        if (url.includes('openverse')) throw new Error('503');
        return { ok: true, json: async () => wikimediaFixture };
    };
    const result = await imageSearch({ query: 'mountain', fetchImpl: sequential });
    assert.equal(result.provider, 'wikimedia-commons');
    assert.ok(calls[0].includes('openverse') && calls[1].includes('wikimedia'), 'Openverse tried first');
    assert.match(result.markdown, /upload\.example\/101_t\.jpg/);
});

test('empty and invalid queries are rejected safely', async () => {
    const empty = await imageSearch({ query: '   ', fetchImpl: fetchReturning(openverseFixture) });
    assert.match(empty.error, /needs a query/);
    const bad = cleanText('<script>x</script>]]', 200);
    assert.ok(!bad.includes('<'));
});

test('safeHttpUrl only accepts full https URLs', () => {
    assert.equal(safeHttpUrl('https://ok.example/a.png'), 'https://ok.example/a.png');
    assert.equal(safeHttpUrl('http://nope.example'), null);
    assert.equal(safeHttpUrl('javascript:alert(1)'), null);
    assert.equal(safeHttpUrl('https://ok.example/a.png"onerror=1'), null);
    assert.equal(safeHttpUrl(null), null);
});
