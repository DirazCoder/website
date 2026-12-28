'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');
const DocumentsCore = require('../documents-core');

const ROOT = path.join(__dirname, '..');

// ── Pure markdown → docx parts ───────────────────────────────────────────────

test('markdown parses into styled paragraphs', () => {
    const paragraphs = DocumentsCore.markdownToParagraphs(
        '# Title\n\nSome **bold** and *italic* and `code`.\n\n- item one\n- item two\n\n1. first\n2. second\n\n> a quote');
    const styles = paragraphs.map(p => p.style);
    assert.equal(styles[0], 'Heading1');
    assert.ok(paragraphs[1].runs.some(r => r.bold && r.text === 'bold'));
    assert.ok(paragraphs[1].runs.some(r => r.italic && r.text === 'italic'));
    assert.ok(paragraphs[1].runs.some(r => r.code && r.text === 'code'));
    assert.ok(paragraphs[2].list && !paragraphs[2].ordered);
    assert.equal(paragraphs[2].runs[0].text, 'item one');
    assert.ok(paragraphs[4].ordered, 'numbered list detected');
    assert.ok(paragraphs[6].quote);
});

test('xml output escapes untrusted content', () => {
    const xml = DocumentsCore.paragraphXml({ runs: [{ text: '<script>alert("x")</script>' }] });
    assert.ok(!xml.includes('<script>'));
    assert.ok(xml.includes('&lt;script&gt;'));
});

// ── Export lifecycle over HTTP, .docx opened with python-docx ───────────────

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
        srv.on('error', reject);
    });
}

test('document CRUD, comments and exports over HTTP', async () => {
    const port = await findFreePort();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-docs-'));
    const child = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
            GEMINI_API_KEY: 'docs-test-dummy', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
        stdio: ['ignore', 'ignore', 'ignore']
    });
    const request = (method, urlPath, body, raw = false) => new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method,
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} },
            res => {
                const chunks = [];
                res.on('data', c => chunks.push(c));
                res.on('end', () => {
                    const buffer = Buffer.concat(chunks);
                    resolve(raw ? { status: res.statusCode, headers: res.headers, buffer }
                        : { status: res.statusCode, json: JSON.parse(buffer.toString()) });
                });
            });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
    try {
        const deadline = Date.now() + 20000;
        while (Date.now() < deadline) {
            try { const probe = await request('GET', '/api/documents'); if (probe.status === 200) break; }
            catch { /* not up yet */ }
            await new Promise(resolve => setTimeout(resolve, 200));
        }

        // Create.
        const content = '# Trip plan\n\nVisit **Kyoto** in spring.\n\n- temples\n- gardens\n\n> Book early.';
        const created = await request('POST', '/api/documents', { title: 'Trip plan <draft>', content });
        assert.equal(created.status, 200);
        const id = created.json.document.id;
        assert.match(id, /^doc-/);

        // Markdown export: same content, verbatim.
        const md = await request('GET', `/api/documents/${id}/export?format=md`, undefined, true);
        assert.equal(md.status, 200);
        assert.equal(md.buffer.toString(), content);
        assert.match(md.headers['content-disposition'], /\.md/);

        // docx export: opens in python-docx with the same content.
        const docx = await request('GET', `/api/documents/${id}/export?format=docx`, undefined, true);
        assert.equal(docx.status, 200);
        assert.match(docx.headers['content-type'], /wordprocessingml/);
        const docxPath = path.join(dataDir, 'export.docx');
        fs.writeFileSync(docxPath, docx.buffer);
        const { execFileSync } = require('node:child_process');
        const py = execFileSync('python3', ['-c', [
            'from docx import Document',
            'import os',
            "d = Document(os.environ['DOCX_PATH'])",
            'for p in d.paragraphs:',
            "    print((p.style.name if p.style else 'None') + '|' + p.text)"
        ].join('\n')], { env: { ...process.env, DOCX_PATH: docxPath } }).toString();
        assert.ok(py.includes('Heading 1|Trip plan'), 'heading survived: ' + py.split('\n')[2]);
        assert.ok(py.includes('Visit Kyoto in spring.'), 'bold text present');
        assert.ok(py.includes('• temples'), 'bullet list present');
        assert.ok(py.includes('Book early.'), 'quote paragraph present');

        // Comments: add, resolve, delete.
        const commented = await request('POST', `/api/documents/${id}/comments`, { text: 'Check sakura dates' });
        assert.equal(commented.status, 200);
        const commentId = commented.json.comments[0].id;
        const resolved = await request('PUT', `/api/documents/${id}/comments/${commentId}`, { resolved: true });
        assert.equal(resolved.status, 200);
        const afterResolve = await request('GET', `/api/documents/${id}`);
        assert.equal(afterResolve.json.document.comments[0].resolved, true);
        assert.equal((await request('DELETE', `/api/documents/${id}/comments/${commentId}`)).status, 200);
        assert.equal((await request('GET', `/api/documents/${id}`)).json.document.comments.length, 0);

        // Update + delete.
        assert.equal((await request('PUT', '/api/documents', { id, content: '# v2' })).status, 200);
        const list = await request('GET', '/api/documents');
        assert.equal(list.json.documents.length, 1);
        assert.equal((await request('DELETE', `/api/documents/${id}`)).status, 200);
        assert.equal((await request('GET', `/api/documents/${id}`)).status, 404);
        assert.equal((await request('POST', '/api/documents', { title: '  ' })).status, 400);
    } finally {
        child.kill('SIGTERM');
        await new Promise(resolve => {
            const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 5000);
            child.on('exit', () => { clearTimeout(timer); resolve(); });
        });
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
});
