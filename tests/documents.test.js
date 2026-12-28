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
