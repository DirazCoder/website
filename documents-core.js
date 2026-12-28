'use strict';

// Documents: markdown in, .md and .docx out. The docx writer below is a
// minimal, dependency-free OOXML package (zip + word/document.xml + styles)
// that Word, LibreOffice and python-docx all open. Pure functions so the
// export is unit-testable against the real content.

const zlib = require('node:zlib');

// ── Markdown → paragraph model ───────────────────────────────────────────────

function xmlEscape(text) {
    return String(text)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function inlineRuns(text) {
    // Split on **bold**, *italic*, `code` and return run descriptors.
    const runs = [];
    const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|_[^_]+_)/g;
    let lastIndex = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
        if (match.index > lastIndex) runs.push({ text: text.slice(lastIndex, match.index) });
        const token = match[0];
        if (token.startsWith('**')) runs.push({ text: token.slice(2, -2), bold: true });
        else if (token.startsWith('`')) runs.push({ text: token.slice(1, -1), code: true });
        else runs.push({ text: token.slice(1, -1), italic: true });
        lastIndex = pattern.lastIndex;
    }
    if (lastIndex < text.length) runs.push({ text: text.slice(lastIndex) });
    return runs.filter(run => run.text.length);
}

function markdownToParagraphs(markdown) {
    const paragraphs = [];
    const lines = String(markdown || '').split(/\r?\n/);
    let buffer = [];
    const flush = () => {
        if (buffer.length) {
            paragraphs.push({ style: null, runs: inlineRuns(buffer.join(' ')) });
            buffer = [];
        }
    };
    for (const raw of lines) {
        const line = raw.replace(/\s+$/, '');
        const heading = line.match(/^(#{1,3})\s+(.*)$/);
        if (heading) {
            flush();
            paragraphs.push({ style: 'Heading' + heading[1].length, runs: inlineRuns(heading[2]) });
            continue;
        }
        const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
        if (bullet) {
            flush();
            paragraphs.push({ style: null, list: true, runs: inlineRuns(bullet[1]) });
            continue;
        }
        const ordered = line.match(/^\s*\d+[.)]\s+(.*)$/);
        if (ordered) {
            flush();
            paragraphs.push({ style: null, list: true, ordered: true,
                marker: (line.match(/^\s*(\d+)[.)]/) || [])[1], runs: inlineRuns(ordered[1]) });
            continue;
        }
        const quote = line.match(/^>\s?(.*)$/);
        if (quote) {
            flush();
            paragraphs.push({ style: null, quote: true, runs: inlineRuns(quote[1]) });
            continue;
        }
        if (!line.trim()) { flush(); continue; }
        buffer.push(line.trim());
    }
    flush();
    return paragraphs;
}

// ── Paragraph model → document.xml ────────────────────────────────────────────

function runXml(run) {
    const props = [];
    if (run.bold) props.push('<w:b/>');
    if (run.italic) props.push('<w:i/>');
    if (run.code) props.push('<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>');
    return `<w:r>${props.length ? `<w:rPr>${props.join('')}</w:rPr>` : ''}`
        + `<w:t xml:space="preserve">${xmlEscape(run.text)}</w:t></w:r>`;
}

function paragraphXml(paragraph) {
    const runs = paragraph.runs.map(runXml).join('');
    if (paragraph.style) {
        return `<w:p><w:pPr><w:pStyle w:val="${paragraph.style}"/></w:pPr>${runs}</w:p>`;
    }
    if (paragraph.list) {
        const marker = paragraph.ordered ? `${paragraph.marker}. ` : '• ';
        return `<w:p><w:pPr><w:ind w:left="360"/></w:pPr>${runXml({ text: marker })}${runs}</w:p>`;
    }
    if (paragraph.quote) {
        return `<w:p><w:pPr><w:ind w:left="480"/></w:pPr>`
            + paragraph.runs.map(run => runXml({ text: run.text, italic: true })).join('') + '</w:p>';
    }
    return `<w:p>${runs}</w:p>`;
}

function buildDocumentXml(paragraphs) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        + '<w:body>' + paragraphs.map(paragraphXml).join('')
        + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
        + '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>'
        + '</w:body></w:document>';
}

function buildStylesXml() {
    const style = (id, name, props) => `<w:style w:type="paragraph" w:styleId="${id}">`
        + `<w:name w:val="${name}"/>${props}</w:style>`;
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        + style('Heading1', 'heading 1', '<w:pPr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/></w:rPr>')
        + style('Heading2', 'heading 2', '<w:pPr><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/></w:rPr>')
        + style('Heading3', 'heading 3', '<w:pPr><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr>')
        + '</w:styles>';
}

function buildContentTypesXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        + '<Default Extension="xml" ContentType="application/xml"/>'
        + '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        + '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
        + '</Types>';
}

function buildRelsXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
        + '</Relationships>';
}

function buildDocRelsXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
        + '</Relationships>';
}

// ── Minimal zip writer (deflate, CRC32) ──────────────────────────────────────

const CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        table[i] = c;
    }
    return table;
})();

function crc32(buffer) {
    let crc = -1;
    for (let i = 0; i < buffer.length; i++) {
        crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buffer[i]) & 0xFF];
    }
    return (crc ^ -1) >>> 0;
}

function zipFiles(files) {
    const chunks = [];
    const central = [];
    let offset = 0;
    for (const file of files) {
        const nameBytes = Buffer.from(file.name, 'utf8');
        const data = Buffer.from(file.content, 'utf8');
        const crc = crc32(data);
        const compressed = zlib.deflateRawSync(data);
        const useDeflate = compressed.length < data.length;
        const stored = useDeflate ? compressed : data;
        const method = useDeflate ? 8 : 0;

        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);          // version needed
        local.writeUInt16LE(0, 6);           // flags
        local.writeUInt16LE(method, 8);
        local.writeUInt16LE(0, 10);          // time
        local.writeUInt16LE(0x21, 12);        // date (1980-01-01)
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(stored.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        local.writeUInt16LE(0, 28);
        chunks.push(local, nameBytes, stored);

        const dir = Buffer.alloc(46);
        dir.writeUInt32LE(0x02014b50, 0);
        dir.writeUInt16LE(20, 4);            // version made by
        dir.writeUInt16LE(20, 6);            // version needed
        dir.writeUInt16LE(0, 8);
        dir.writeUInt16LE(method, 10);
        dir.writeUInt16LE(0, 12);
        dir.writeUInt16LE(0x21, 14);
        dir.writeUInt32LE(crc, 16);
        dir.writeUInt32LE(stored.length, 20);
        dir.writeUInt32LE(data.length, 24);
        dir.writeUInt16LE(nameBytes.length, 28);
        dir.writeUInt16LE(0, 30);            // extra
        dir.writeUInt16LE(0, 32);            // comment
        dir.writeUInt16LE(0, 34);            // disk
        dir.writeUInt16LE(0, 36);            // internal attrs
        dir.writeUInt32LE(0, 38);            // external attrs
        dir.writeUInt32LE(offset, 42);
        central.push(dir, nameBytes);

        offset += local.length + nameBytes.length + stored.length;
    }
    const centralBuffer = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(centralBuffer.length, 12);
    end.writeUInt32LE(offset, 16);
    end.writeUInt16LE(0, 20);
    return Buffer.concat([...chunks, centralBuffer, end]);
}

// Markdown document → .docx buffer.
function buildDocx(markdown) {
    const paragraphs = markdownToParagraphs(markdown);
    return zipFiles([
        { name: '[Content_Types].xml', content: buildContentTypesXml() },
        { name: '_rels/.rels', content: buildRelsXml() },
        { name: 'word/document.xml', content: buildDocumentXml(paragraphs) },
        { name: 'word/_rels/document.xml.rels', content: buildDocRelsXml() },
        { name: 'word/styles.xml', content: buildStylesXml() }
    ]);
}

// Page size stays under the agent loop's 8000-char tool result cap.
const READ_PAGE_CHARS = 5000;
const MAX_CONTENT_CHARS = 512 * 1024;
const BACKUP_SUFFIX = '-backup';

function runDocumentTool(store, name, args) {
    if (name === 'list_documents') {
        const documents = store.listDocuments().slice(0, 40)
            .map(doc => ({ id: doc.id, title: doc.title }));
        return { documents };
    }
    if (name === 'create_document') {
        const title = String(args.title || '').trim().slice(0, 200);
        const content = String(args.content || '');
        if (!title) return { error: 'Document title must be non-empty.' };
        if (content.length > MAX_CONTENT_CHARS) return { error: 'Document too large (max 512KB).' };
        const id = `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        store.upsertDocument({ id, title, content });
        return { success: true, id, title };
    }

    const doc = store.getDocument(String(args.id || ''));
    if (!doc) return { error: 'Document not found. Use list_documents to get ids.' };

    if (name === 'read_document') {
        const offset = Math.max(0, Math.floor(Number(args.offset) || 0));
        const end = offset + READ_PAGE_CHARS;
        return {
            id: doc.id,
            title: doc.title,
            total_chars: doc.content.length,
            next_offset: end < doc.content.length ? end : null,
            content: doc.content.slice(offset, end)
        };
    }

    // update_document
    if (doc.id.endsWith(BACKUP_SUFFIX)) return { error: 'That is a backup copy and is read-only.' };
    const { content, old_string: oldText, new_string: newText, append } = args;
    const modes = [content, oldText, append].filter(value => typeof value === 'string');
    if (modes.length > 1) return { error: 'Use only one of content, old_string/new_string, or append.' };

    let next = doc.content;
    if (typeof content === 'string') {
        if (doc.content.length > READ_PAGE_CHARS) {
            return { error: 'Document is too long to replace whole. Use old_string/new_string or append.' };
        }
        next = content;
    } else if (typeof oldText === 'string') {
        const parts = doc.content.split(oldText);
        if (!oldText || parts.length !== 2) return { error: 'old_string must match exactly once.' };
        next = parts.join(String(newText ?? ''));
    } else if (typeof append === 'string') {
        next = doc.content + append;
    }
    const title = typeof args.title === 'string' ? args.title.trim().slice(0, 200) : doc.title;
    if (!title) return { error: 'Document title must be non-empty.' };
    if (next === doc.content && title === doc.title) return { error: 'Nothing to change.' };
    if (next.length > MAX_CONTENT_CHARS) return { error: 'Document too large (max 512KB).' };

    // One level of undo: the previous version shows up in the Documents screen.
    store.upsertDocument({
        id: doc.id + BACKUP_SUFFIX,
        title: `${doc.title.slice(0, 180)} (before AI edit)`,
        content: doc.content
    });
    store.upsertDocument({ ...doc, title, content: next });
    return { success: true, id: doc.id, title, backup_id: doc.id + BACKUP_SUFFIX };
}

module.exports = { runDocumentTool, markdownToParagraphs, buildDocx, buildDocumentXml, paragraphXml, inlineRuns, xmlEscape, zipFiles, crc32 };
