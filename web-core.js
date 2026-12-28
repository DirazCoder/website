'use strict';

const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

function normalizeIp(ip) {
    if (typeof ip !== 'string') return ip;
    let value = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (value.startsWith('::ffff:')) value = value.slice(7);
    return value;
}

function isPrivateOrSpecialIp(rawIp) {
    const ip = normalizeIp(rawIp);
    if (!ip) return true;
    if (net.isIPv4(ip)) {
        const octets = ip.split('.').map(Number);
        if (octets.some(v => !Number.isInteger(v) || v < 0 || v > 255)) return true;
        const [a, b] = octets;
        return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
            || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
            || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }
    if (net.isIPv6(ip)) {
        if (ip === '::' || ip === '::1') return true;
        if (/^fe[89ab]/i.test(ip) || /^f[c-d]/i.test(ip)) return true;
        if (/^ff/i.test(ip)) return true;
        return false;
    }
    return true;
}

function decodeEntities(text) {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
    return String(text).replace(/&#(\d+);|&#x([0-9a-f]+);|&([a-z]+);/gi, (m, dec, hex, name) => {
        if (dec) return String.fromCodePoint(Number(dec));
        if (hex) return String.fromCodePoint(parseInt(hex, 16));
        return named[String(name).toLowerCase()] || m;
    });
}

function htmlToText(html) {
    let text = String(html || '');
    const titleMatch = text.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    text = text.replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|style|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<(p|div|section|article|header|footer|main|aside|nav|h[1-6]|li|tr|br|hr)\b[^>]*>/gi, '\n')
        .replace(/<\/(p|div|section|article|header|footer|main|aside|nav|h[1-6]|li|tr)>/gi, '\n')
        .replace(/<[^>]*>/g, ' ');
    text = decodeEntities(text).replace(/[ \t\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n').replace(/^\s+|\s+$/g, '');
    const title = titleMatch ? decodeEntities(titleMatch[1].replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
    return { title, content: text };
}

async function checkUrlForSsrf(urlValue) {
    let url;
    try { url = new URL(urlValue); } catch { throw new Error('Invalid URL'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http: and https: URLs are allowed');
    if (url.username || url.password) throw new Error('URLs with credentials are not allowed');
    const hostname = url.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')
        || (!hostname.includes('.') && net.isIP(hostname) === 0)) {
        throw new Error('Refusing to fetch a local or bare hostname');
    }
    const addresses = await dns.promises.lookup(hostname, { all: true, verbatim: true });
    if (!addresses.length) throw new Error('Hostname did not resolve');
    for (const address of addresses) {
        if (isPrivateOrSpecialIp(address.address)) throw new Error(`Refusing private or special-use address: ${address.address}`);
    }
    return { url, addresses };
}

function requestVetted(url, addresses) {
    const transport = url.protocol === 'https:' ? https : http;
    const first = addresses[0].address;
    return new Promise((resolve, reject) => {
        const req = transport.request({
            protocol: url.protocol,
            hostname: first,
            port: url.port || undefined,
            path: `${url.pathname}${url.search}`,
            method: 'GET',
            headers: { Host: url.host, 'User-Agent': 'AETHER-VOID/2.2', Accept: 'text/html,text/plain,application/json,text/markdown,*/*;q=0.5' },
            servername: url.protocol === 'https:' ? url.hostname : undefined,
            lookup: (host, options, callback) => callback(null, first, net.isIPv6(first) ? 6 : 4)
        }, res => resolve({ res, req }));
        req.setTimeout(15000, () => req.destroy(new Error('Web fetch timed out')));
        req.on('error', reject);
        req.end();
    });
}

async function webFetch(rawUrl, maxChars = 20000) {
    let finalUrl = String(rawUrl || '');
    let limit = Number.isInteger(maxChars) ? Math.min(60000, Math.max(1, maxChars)) : 20000;
    for (let redirect = 0; redirect <= 5; redirect++) {
        const checked = await checkUrlForSsrf(finalUrl);
        const { res } = await requestVetted(checked.url, checked.addresses);
        if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
            res.resume();
            const location = res.headers.location;
            if (!location) throw new Error('Redirect response did not include a Location header');
            if (redirect === 5) throw new Error('Too many redirects');
            finalUrl = new URL(location, finalUrl).toString();
            continue;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) throw new Error(`HTTP ${res.statusCode}`);
        const contentType = String(res.headers['content-type'] || '').split(';')[0].trim().toLower();
        if (!['text/html', 'text/plain', 'application/json', 'text/markdown'].includes(contentType)) {
            res.resume();
            throw new Error(`Unsupported content type: ${contentType || 'unknown'}`);
        }
        const chunks = [];
        let bytes = 0;
        await new Promise((resolve, reject) => {
            res.on('data', chunk => {
                bytes += chunk.length;
                if (bytes > 5 * 1024 * 1024) {
                    res.destroy(new Error('Response exceeded 5 MiB'));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', resolve);
            res.on('error', reject);
        });
        let title = '';
        let content = Buffer.concat(chunks).toString('utf8');
        if (contentType === 'text/html') {
            const converted = htmlToText(content);
            title = converted.title;
            content = converted.content;
        }
        const truncated = content.length > limit;
        return { url: finalUrl, title, content: truncated ? content.slice(0, limit) : content, truncated };
    }
    throw new Error('Too many redirects');
}

module.exports = { isPrivateOrSpecialIp, htmlToText, webFetch, checkUrlForSsrf };
