'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { isPrivateOrSpecialIp, htmlToText } = require('../web-core');

test('private IP classifier rejects special and mapped addresses', () => {
    for (const ip of ['127.0.0.1', '10.0.0.1', '172.20.1.2', '192.168.1.1', '169.254.169.254',
        '100.64.0.1', '0.0.0.0', '::1', 'fc00::1', 'fe80::1', '::', '::ffff:127.0.0.1']) {
        assert.equal(isPrivateOrSpecialIp(ip), true, ip);
    }
    assert.equal(isPrivateOrSpecialIp('8.8.8.8'), false);
});

test('htmlToText strips scripts and converts blocks', () => {
    const result = htmlToText('<html><head><title>Example &amp; Title</title><script>x()</script></head><body><h1>Hello</h1><p>World</p><!-- c --></body></html>');
    assert.equal(result.title, 'Example & Title');
    assert.match(result.content, /Hello\s+World/);
    assert.doesNotMatch(result.content, /x\(\)/);
});
