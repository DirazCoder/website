'use strict';

const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const { checkUrlForSsrf } = require('./web-core');

class RemoteMCPConnection {
    constructor(url, headers = {}, timeoutMs = 15000) {
        this.url = String(url);
        this.headers = headers;
        this.timeoutMs = timeoutMs;
        this.nextId = 0;
        this.closed = false;
        this.sessionId = '';
        this.protocolVersion = '';
    }

    request(method, params = {}) {
        return this._send({ jsonrpc: '2.0', id: ++this.nextId, method, params });
    }

    // Notifications carry no id, and the server acknowledges them with an empty 202.
    async notify(method) {
        await this._send({ jsonrpc: '2.0', method });
    }

    async _send(message) {
        const checked = await checkUrlForSsrf(this.url);
        const body = JSON.stringify(message);
        const transport = checked.url.protocol === 'https:' ? https : http;
        return new Promise((resolve, reject) => {
            const req = transport.request({
                protocol: checked.url.protocol,
                hostname: checked.addresses[0].address,
                port: checked.url.port || undefined,
                path: `${checked.url.pathname}${checked.url.search}`,
                method: 'POST',
                headers: {
                    Host: checked.url.host,
                    'Content-Type': 'application/json',
                    Accept: 'application/json, text/event-stream',
                    'Content-Length': Buffer.byteLength(body),
                    ...(this.sessionId && { 'Mcp-Session-Id': this.sessionId }),
                    ...(this.protocolVersion && { 'MCP-Protocol-Version': this.protocolVersion }),
                    ...this.headers
                },
                lookup: (host, options, callback) => callback(null, checked.addresses[0].address,
                    net.isIPv6(checked.addresses[0].address) ? 6 : 4),
                servername: checked.url.protocol === 'https:' ? checked.url.hostname : undefined
            }, res => {
                let data = '';
                res.setEncoding('utf8');
                res.on('data', chunk => {
                    data += chunk;
                    if (data.length > 1024 * 1024) req.destroy(new Error('Remote MCP response exceeded 1 MiB'));
                });
                res.on('end', () => {
                    if (res.statusCode < 200 || res.statusCode >= 300) {
                        reject(new Error(`Remote MCP HTTP ${res.statusCode}`));
                        return;
                    }
                    if (res.headers['mcp-session-id']) this.sessionId = res.headers['mcp-session-id'];
                    if (message.id === undefined) {
                        resolve();
                        return;
                    }
                    try {
                        let parsed;
                        if (String(res.headers['content-type'] || '').includes('text/event-stream')) {
                            // The stream may carry server notifications ahead of our response.
                            parsed = data.split(/\r?\n/)
                                .filter(item => item.startsWith('data:') && item.slice(5).trim() !== '[DONE]' && item.slice(5).trim())
                                .map(item => JSON.parse(item.slice(5)))
                                .find(item => item.id === message.id);
                            if (!parsed) throw new Error('Remote MCP SSE response contained no data');
                        } else {
                            parsed = JSON.parse(data);
                        }
                        if (parsed.error) reject(new Error(parsed.error.message || 'Remote MCP request failed'));
                        else {
                            if (message.method === 'initialize') this.protocolVersion = parsed.result?.protocolVersion || '';
                            resolve(parsed.result);
                        }
                    } catch (error) { reject(error); }
                });
            });
            req.setTimeout(this.timeoutMs, () => req.destroy(new Error('Remote MCP request timed out')));
            req.on('error', reject);
            req.end(body);
        });
    }

    close() {
        this.closed = true;
    }
}

module.exports = { RemoteMCPConnection };
