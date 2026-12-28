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
    }

    async request(method, params = {}) {
        const checked = await checkUrlForSsrf(this.url);
        const body = JSON.stringify({ jsonrpc: '2.0', id: ++this.nextId, method, params });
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
                    try {
                        let parsed;
                        if (String(res.headers['content-type'] || '').includes('text/event-stream')) {
                            const line = data.split('\n').find(item => item.startsWith('data: ') && item !== 'data: [DONE]');
                            if (!line) throw new Error('Remote MCP SSE response contained no data');
                            parsed = JSON.parse(line.slice(6));
                        } else {
                            parsed = JSON.parse(data);
                        }
                        if (parsed.error) reject(new Error(parsed.error.message || 'Remote MCP request failed'));
                        else resolve(parsed.result);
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
