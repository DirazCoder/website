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
