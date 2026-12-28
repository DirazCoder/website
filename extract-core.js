'use strict';

// PDF and Word upload extraction. The real file type is sniffed from magic
// bytes (never the extension alone), size is capped, and the AI receives the
// extracted text so it can actually read the document. PDFs go through
// pdf-parse; .docx files are read with a minimal zip reader plus <w:t> runs.

const zlib = require('node:zlib');

const MAX_BYTES = 10 * 1024 * 1024;   // 10 MB upload cap
const MAX_TEXT_CHARS = 400 * 1024;    // extracted text cap

function sniffType(buffer) {
    const head = Buffer.isBuffer(buffer) ? buffer : Buffer.from([]);
    if (head.length >= 5 && head.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
    if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b) {
        // zip container: only docx if it carries a word/document.xml entry
        try {
            const names = zipEntryNames(head);
            if (names.includes('word/document.xml')) return 'docx';
        } catch { /* not a readable zip */ }
    }
    return null;
}

// Minimal zip central-less reader: walk local file headers.
function zipEntryNames(buffer) {
    const names = [];
    let offset = 0;
    while (offset + 30 <= buffer.length) {
        if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
        const nameLength = buffer.readUInt16LE(offset + 26);
        const extraLength = buffer.readUInt16LE(offset + 28);
        const compressedSize = buffer.readUInt32LE(offset + 18);
        names.push(buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8'));
        if (compressedSize === 0) {
            // streamed zips use data descriptors; follow the name and extras only
            offset = offset + 30 + nameLength + extraLength;
        } else {
            offset = offset + 30 + nameLength + extraLength + compressedSize;
        }
    }
    return names;
}

function readZipEntry(buffer, wanted) {
    let offset = 0;
    while (offset + 30 <= buffer.length) {
        if (buffer.readUInt32LE(offset) !== 0x04034b50) break;
        const method = buffer.readUInt16LE(offset + 8);
        const compressedSize = buffer.readUInt32LE(offset + 18);
        const nameLength = buffer.readUInt16LE(offset + 26);
        const extraLength = buffer.readUInt16LE(offset + 28);
        const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString('utf8');
        const dataStart = offset + 30 + nameLength + extraLength;
        if (compressedSize > 0) {
            if (name === wanted) {
                const raw = buffer.subarray(dataStart, dataStart + compressedSize);
                return method === 8 ? zlib.inflateRawSync(raw) : Buffer.from(raw);
            }
            offset = dataStart + compressedSize;
        } else {
            offset = dataStart;
        }
    }
    return null;
}

function xmlUnescape(text) {
    return text
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function extractDocx(buffer) {
    const documentXml = readZipEntry(buffer, 'word/document.xml');
    if (!documentXml) return { error: 'The .docx file has no word/document.xml entry — it may be corrupted.' };
    const xml = documentXml.toString('utf8');
    if (!/<w:(p|t)[\s>]/.test(xml)) return { error: 'The .docx file contains no readable text runs.' };
    const paragraphs = xml.split(/<\/w:p>/).map(paragraph => {
        let text = '';
        const runPattern = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
        let match;
        while ((match = runPattern.exec(paragraph)) !== null) {
            text += xmlUnescape(match[1]);
        }
        return text.replace(/\s+/g, ' ').trim();
    }).filter(Boolean);
    const text = paragraphs.join('\n').slice(0, MAX_TEXT_CHARS);
    if (!text) return { error: 'No text could be extracted from the .docx file.' };
    return { text, lines: text.split('\n').length };
}

async function extractPdf(buffer) {
    // pdf-parse is loaded lazily so the server still boots without it.
    // v2 exposes a class: new PDFParse({data}).getText() -> {text, pages:[...]}.
    const { PDFParse } = require('pdf-parse');
    // Pooled fs buffers can have a non-zero byteOffset; pdf.js wraps the
    // whole ArrayBuffer, so hand it a copy that starts exactly at the PDF.
    const input = Uint8Array.from(buffer);
    const parser = new PDFParse({ data: input });
    try {
        const data = await parser.getText();
        const text = String(data?.text || '').replace(/\u0000/g, '').slice(0, MAX_TEXT_CHARS);
        if (!text.trim()) return { error: 'No text could be extracted from the PDF (it may be a scan).' };
        return { text, pages: Number(data?.pages?.length) || null, lines: text.split('\n').length };
    } finally {
        try { await parser.destroy(); } catch { /* best effort teardown */ }
    }
}

// Real type check: the extension and the magic bytes must agree.
async function extract(buffer, filename) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) return { error: 'Empty file.' };
    if (buffer.length > MAX_BYTES) {
        return { error: `File too large (max 10 MB, got ${(buffer.length / (1024 * 1024)).toFixed(1)} MB).` };
    }
    const type = sniffType(buffer);
    if (!type) return { error: 'Not a PDF or Word file (checked the actual bytes, not just the name).' };
    const name = String(filename || '').toLowerCase();
    if (type === 'pdf' && name.endsWith('.docx')) {
        return { error: 'This file is named .docx but its contents are a PDF.' };
    }
    if (type === 'docx' && name.endsWith('.pdf')) {
        return { error: 'This file is named .pdf but its contents are a Word document.' };
    }
    try {
        return type === 'pdf' ? await extractPdf(buffer) : extractDocx(buffer);
    } catch (error) {
        return { error: `Extraction failed: ${error.message}` };
    }
}

module.exports = { extract, sniffType, extractDocx, readZipEntry, zipEntryNames, MAX_BYTES, MAX_TEXT_CHARS };
