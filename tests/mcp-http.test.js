'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RemoteMCPConnection } = require('../mcp-http');

test('RemoteMCPConnection tracks state and closes safely', () => {
    const connection = new RemoteMCPConnection('https://example.com/mcp', { Authorization: 'Bearer test' }, 1000);
    assert.equal(connection.closed, false);
    assert.equal(connection.nextId, 0);
    connection.close();
    assert.equal(connection.closed, true);
});

test('RemoteMCPConnection keeps the session and accepts an empty 202 for notifications', async t => {
    const http = require('node:http');
    const webCore = require('../web-core');
    const seen = [];
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const message = JSON.parse(body);
            seen.push({ method: message.method, id: message.id, session: req.headers['mcp-session-id'] });
            if (message.id === undefined) { res.writeHead(202); res.end(); return; }
            res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'abc' });
            res.end(`data: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } })}\r\n\r\n`);
        });
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());

    // The SSRF guard rejects loopback, so stub it before loading a fresh copy of the module.
    t.mock.method(webCore, 'checkUrlForSsrf', async value => ({ url: new URL(value), addresses: [{ address: '127.0.0.1' }] }));
    delete require.cache[require.resolve('../mcp-http')];
    const { RemoteMCPConnection: Stubbed } = require('../mcp-http');

    const connection = new Stubbed(`http://127.0.0.1:${server.address().port}/mcp`);
    await connection.request('initialize');
    await connection.notify('notifications/initialized');
    assert.deepEqual(await connection.request('tools/list'), { ok: true });
    assert.equal(seen[1].id, undefined);
    assert.equal(seen[2].session, 'abc');
});
