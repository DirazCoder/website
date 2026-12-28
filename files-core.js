'use strict';

// Files: the multi-editor workspace core. One module, two environments
// (require() on the server, window.FilesCore in the browser) so the exact
// same content transforms run when the AI edits a file server-side and
// when an open editor re-applies the same ops client-side.
//
// A file is { id, type, title, version, content }. `content` is a JSON
// object per type:
//   doc    { format:'tiptap', doc: ProseMirror JSON, comments:[...] }
//   sheet  { format:'fortune', sheets:[FortuneSheet sheet], active:name }
//   slides { format:'slides', theme, slides:[{id, layout, title, ...}] }
//   board  { format:'excalidraw', elements:[...], appState:{...} }
//   design { format:'grapesjs', pages:[GrapesJS page], theme? }
//
// Edits are small targeted ops applied atomically: applyOps either applies
// every op in the batch or leaves the content untouched.

(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.FilesCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {

    const FILE_TYPES = ['doc', 'sheet', 'slides', 'board', 'design'];
    const TYPE_LABELS = { doc: 'Document', sheet: 'Spreadsheet', slides: 'Slides', board: 'Whiteboard', design: 'Design' };
    const MAX_CONTENT_BYTES = 2 * 1024 * 1024;   // 2MB JSON per file
    const READ_PAGE_CHARS = 5000;                 // stays under the agent tool-result cap

    const TYPE_EXTENSIONS = { doc: 'doc', sheet: 'xlsx', slides: 'pdf', board: 'png', design: 'html' };

    function uid(prefix) {
        return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    }

    // ── Inline markdown → Tiptap marks/text and back ────────────────────────────
    // Supports the subset the old Documents screen wrote: **bold**, *italic*,
    // `code`, [text](href). Good enough for migration and AI-authored text.

    function inlineRunsFromMarkdown(text) {
        const runs = [];
        const pattern = /(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g;
        let lastIndex = 0;
        let match;
        const push = (str, marks) => runs.push(marks && marks.length ? { type: 'text', text: str, marks } : { type: 'text', text: str });
        while ((match = pattern.exec(text)) !== null) {
            if (match.index > lastIndex) push(text.slice(lastIndex, match.index));
            const token = match[0];
            if (token.startsWith('**')) push(token.slice(2, -2), [{ type: 'bold' }]);
            else if (token.startsWith('`')) push(token.slice(1, -1), [{ type: 'code' }]);
            else if (token.startsWith('[')) {
                const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
                if (link) push(link[1], [{ type: 'link', attrs: { href: link[2] } }]);
                else push(token);
            } else push(token.slice(1, -1), [{ type: 'italic' }]);
            lastIndex = pattern.lastIndex;
        }
        if (lastIndex < text.length) push(text.slice(lastIndex));
        return runs.filter(run => run.text.length);
    }

    function runsToMarkdown(node) {
        const parts = [];
        for (const child of node.content || []) {
            if (child.type !== 'text' || !child.text) continue;
            let text = child.text;
            for (const mark of child.marks || []) {
                if (mark.type === 'bold') text = `**${text}**`;
                else if (mark.type === 'italic') text = `*${text}*`;
                else if (mark.type === 'code') text = `\`${text}\``;
                else if (mark.type === 'link') text = `[${text}](${mark.attrs?.href || ''})`;
            }
            parts.push(text);
        }
        return parts.join('');
    }

    function textNode(text, marks) {
        const node = { type: 'text', text: String(text) };
        if (marks && marks.length) node.marks = marks;
        return node;
    }

    function blockNode(type, attrs, content) {
        const node = { type };
        if (attrs && Object.keys(attrs).length) node.attrs = attrs;
        if (content !== undefined) node.content = content;
        return node;
    }

    // ── Doc (Tiptap) model ──────────────────────────────────────────────────────

    function docBlockFromSpec(spec, id) {
        const blockId = id || spec.blockId || uid('blk');
        const type = String(spec.type || 'paragraph');
        const text = String(spec.text ?? '');
        const runs = text ? inlineRunsFromMarkdown(text) : [];
        const content = runs.length ? runs : undefined;
        switch (type) {
            case 'heading': {
                const level = Math.min(6, Math.max(1, Math.round(Number(spec.level) || 2)));
                return blockNode('heading', { level, blockId }, content);
            }
            case 'codeBlock': {
                const node = blockNode('codeBlock', { language: String(spec.language || 'plaintext'), blockId });
                if (text) node.content = [textNode(text)];
                return node;
            }
            case 'bulletList': {
                const items = (Array.isArray(spec.items) && spec.items.length ? spec.items : [text]).map(item =>
                    blockNode('listItem', {}, [blockNode('paragraph', { blockId: uid('blk') },
                        String(item) ? inlineRunsFromMarkdown(String(item)) : undefined)]));
                return blockNode('bulletList', { blockId }, items);
            }
            case 'orderedList': {
                const items = (Array.isArray(spec.items) && spec.items.length ? spec.items : [text]).map(item =>
                    blockNode('listItem', {}, [blockNode('paragraph', { blockId: uid('blk') },
                        String(item) ? inlineRunsFromMarkdown(String(item)) : undefined)]));
                return blockNode('orderedList', { blockId }, items);
            }
            case 'blockquote':
                return blockNode('blockquote', { blockId }, [blockNode('paragraph', { blockId: uid('blk') }, content)]);
            case 'table':
                return buildTableFromRows(spec.rows, blockId);
            case 'image':
                return blockNode('image', { src: String(spec.src || ''), alt: String(spec.alt || ''), title: String(spec.title || spec.alt || ''), blockId });
            case 'horizontalRule':
                return blockNode('horizontalRule', { blockId });
            default:
                return blockNode('paragraph', { blockId }, content);
        }
    }

    function buildTableFromRows(rows, blockId) {
        const source = Array.isArray(rows) ? rows : [];
        if (!source.length) {
            // 2x2 empty table
            const row = () => blockNode('tableRow', {}, [0, 1].map(() =>
                blockNode('tableCell', {}, [blockNode('paragraph', { blockId: uid('blk') })])));
            return blockNode('table', { blockId }, [row(), row()]);
        }
        const rowNodes = source.map(row => blockNode('tableRow', {},
            (Array.isArray(row) ? row : [row]).map(cell => blockNode('tableCell', {},
                [blockNode('paragraph', { blockId: uid('blk') },
                    String(cell ?? '') ? inlineRunsFromMarkdown(String(cell)) : undefined)]))));
        return blockNode('table', { blockId }, rowNodes);
    }

    // Top-level blocks of a Tiptap doc with their ids.
    function docBlocks(doc) {
        return Array.isArray(doc?.doc?.content) ? doc.doc.content : [];
    }

    function ensureBlockIds(doc) {
        for (const block of docBlocks(doc)) {
            if (block.type === 'text' || !block.attrs) block.attrs = block.attrs || {};
            if (!block.attrs.blockId) block.attrs.blockId = uid('blk');
        }
        return doc;
    }

    function docBlockText(block) {
        if (block.type === 'codeBlock') return (block.content || []).map(n => n.text || '').join('');
        if (block.type === 'image') return block.attrs?.alt || block.attrs?.src || '';
        if (block.type === 'horizontalRule') return '---';
        // Lists and tables: descend into paragraphs.
        const parts = [];
        const walk = node => {
            if (node.type === 'text') { parts.push(node.text); return; }
            for (const child of node.content || []) walk(child);
        };
        walk(block);
        return parts.join(' ').replace(/ {2,}/g, ' ');
    }

    function docToMarkdown(doc) {
        const lines = [];
        const cellOf = cell => docBlockText(cell).replace(/\|/g, '\\|');
        for (const block of docBlocks(doc)) {
            switch (block.type) {
                case 'heading':
                    lines.push(`${'#'.repeat(Math.min(6, Math.max(1, Number(block.attrs?.level) || 2)))} ${runsToMarkdown(block)}`);
                    break;
                case 'codeBlock':
                    lines.push('```' + String(block.attrs?.language || ''));
                    lines.push((block.content || []).map(n => n.text || '').join(''));
                    lines.push('```');
                    break;
                case 'bulletList':
                    for (const item of block.content || []) lines.push(`- ${runsToMarkdown(item.content?.[0] || {})}`);
                    break;
                case 'orderedList':
                    (block.content || []).forEach((item, i) => lines.push(`${i + 1}. ${runsToMarkdown(item.content?.[0] || {})}`));
                    break;
                case 'blockquote':
                    lines.push(`> ${runsToMarkdown(block.content?.[0] || {})}`);
                    break;
                case 'image':
                    lines.push(`![${block.attrs?.alt || ''}](${block.attrs?.src || ''})`);
                    break;
                case 'horizontalRule':
                    lines.push('---');
                    break;
                case 'table': {
                    const rows = (block.content || []).map(row => (row.content || []).map(cellOf));
                    if (rows.length) {
                        lines.push(`| ${rows[0].join(' | ')} |`);
                        lines.push(`| ${rows[0].map(() => '---').join(' | ')} |`);
                        for (const row of rows.slice(1)) lines.push(`| ${row.join(' | ')} |`);
                    }
                    break;
                }
                default:
                    lines.push(runsToMarkdown(block));
            }
        }
        return lines.join('\n');
    }

    // Markdown (the old Documents format) → Tiptap JSON, preserving text.
    function markdownToDoc(markdown, comments) {
        const blocks = [];
        const lines = String(markdown || '').split(/\r?\n/);
        const pushPara = buffer => {
            if (buffer.length) blocks.push(blockNode('paragraph', { blockId: uid('blk') }, inlineRunsFromMarkdown(buffer.join(' '))));
        };
        let buffer = [];
        let codeLines = null;
        for (const raw of lines) {
            const line = raw.replace(/\s+$/, '');
            if (line.trim().startsWith('```')) {
                if (codeLines === null) { pushPara(buffer); buffer = []; codeLines = [line.trim().slice(3)]; }
                else {
                    const language = String(codeLines[0] || 'plaintext') || 'plaintext';
                    codeLines.shift();
                    blocks.push(blockNode('codeBlock', { language, blockId: uid('blk') },
                        codeLines.length ? [textNode(codeLines.join('\n'))] : undefined));
                    codeLines = null;
                }
                continue;
            }
            if (codeLines !== null) { codeLines.push(line); continue; }
            const heading = line.match(/^(#{1,6})\s+(.*)$/);
            if (heading) { pushPara(buffer); buffer = []; blocks.push(blockNode('heading', { level: heading[1].length, blockId: uid('blk') }, inlineRunsFromMarkdown(heading[2]))); continue; }
            if (/^\s*[-*+]\s+/.test(line)) { pushPara(buffer); buffer = []; blocks.push(blockNode('bulletList', { blockId: uid('blk') }, [blockNode('listItem', {}, [blockNode('paragraph', { blockId: uid('blk') }, inlineRunsFromMarkdown(line.replace(/^\s*[-*+]\s+/, '')))])])); continue; }
            if (/^\s*\d+[.)]\s+/.test(line)) { pushPara(buffer); buffer = []; blocks.push(blockNode('orderedList', { blockId: uid('blk') }, [blockNode('listItem', {}, [blockNode('paragraph', { blockId: uid('blk') }, inlineRunsFromMarkdown(line.replace(/^\s*\d+[.)]\s+/, '')))])])); continue; }
            if (/^>\s?/.test(line)) { pushPara(buffer); buffer = []; blocks.push(blockNode('blockquote', { blockId: uid('blk') }, [blockNode('paragraph', { blockId: uid('blk') }, inlineRunsFromMarkdown(line.replace(/^>\s?/, '')))])); continue; }
            if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) { pushPara(buffer); buffer = []; blocks.push(blockNode('horizontalRule', { blockId: uid('blk') })); continue; }
            if (!line.trim()) { pushPara(buffer); continue; }
            buffer.push(line.trim());
        }
        if (codeLines !== null && codeLines.length) {
            const language = String(codeLines[0] || 'plaintext') || 'plaintext';
            codeLines.shift();
            blocks.push(blockNode('codeBlock', { language, blockId: uid('blk') }, codeLines.length ? [textNode(codeLines.join('\n'))] : undefined));
        }
        pushPara(buffer);
        return { format: 'tiptap', doc: { type: 'doc', content: blocks.length ? blocks : [blockNode('paragraph', { blockId: uid('blk') })] }, comments: Array.isArray(comments) ? comments : [] };
    }

    // ── Sheet (FortuneSheet) model ──────────────────────────────────────────────

    function cellRef(r, c) {
        let col = '';
        let n = c;
        do { col = String.fromCharCode(65 + (n % 26)) + col; n = Math.floor(n / 26) - 1; } while (n >= 0);
        return `${col}${r + 1}`;
    }

    function parseCellRef(ref) {
        const match = /^([A-Za-z]+)([0-9]+)$/.exec(String(ref || '').trim());
        if (!match) return null;
        let col = 0;
        for (const char of match[1].toUpperCase()) col = col * 26 + (char.charCodeAt(0) - 64);
        return { r: Number(match[2]) - 1, c: col - 1 };
    }

    function sheetCell(sheet, r, c) {
        return (sheet.celldata || []).find(cell => cell.r === r && cell.c === c);
    }

    function upsertSheetCell(sheet, r, c, v) {
        if (!Array.isArray(sheet.celldata)) sheet.celldata = [];
        const existing = sheetCell(sheet, r, c);
        if (existing) existing.v = v;
        else sheet.celldata.push({ r, c, v });
    }

    // A plain value becomes {v, m}; a formula string ('=SUM(A1:A2)')
    // becomes {f, v:null, m:null} (FortuneSheet keeps the '=' in f); an object
    // is sanitized into a cell value.
    function normalizeSheetCellValue(value, existing) {
        if (value === null || value === undefined) return { v: null, m: null };
        if (typeof value === 'object') {
            const v = { ...(existing || {}) };
            for (const key of ['v', 'm', 'f', 'ct', 'bg', 'fc', 'ff', 'fs', 'bl', 'it', 'cl', 'un', 'ht', 'vt', 'ps']) {
                if (value[key] !== undefined) v[key] = value[key];
            }
            if (typeof v.f === 'string' && v.f && !v.f.startsWith('=')) v.f = '=' + v.f;
            if (value.clear === true) for (const key of ['v', 'm', 'f']) delete v[key];
            return v;
        }
        if (typeof value === 'string' && value.startsWith('=')) {
            return { f: value, v: null, m: null };
        }
        const display = typeof value === 'number' ? String(value) : String(value);
        const out = { v: value, m: display };
        if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(display)) out.ct = { fa: 'General', t: 'n' };
        return out;
    }

    function findSheet(content, name) {
        const sheets = Array.isArray(content.sheets) ? content.sheets : [];
        if (!name) return sheets.find(s => s.name === content.active) || sheets[0];
        return sheets.find(s => s.name === name) || null;
    }

    // ── Content normalization ────────────────────────────────────────────────────

    function normalizeContent(type, raw) {
        const source = raw && typeof raw === 'object' ? raw : {};
        switch (type) {
            case 'doc': {
                const doc = source.doc && Array.isArray(source.doc.content)
                    ? source.doc
                    : { type: 'doc', content: [blockNode('paragraph', { blockId: uid('blk') })] };
                const content = { format: 'tiptap', doc, comments: [] };
                if (Array.isArray(source.comments)) {
                    content.comments = source.comments.map(normalizeComment).filter(Boolean);
                }
                ensureBlockIds(content);
                return content;
            }
            case 'sheet': {
                const sheets = Array.isArray(source.sheets) && source.sheets.length
                    ? source.sheets.map(normalizeSheet) : [normalizeSheet({ name: 'Sheet1' })];
                const active = sheets.some(s => s.name === source.active) ? source.active : sheets[0].name;
                return { format: 'fortune', sheets, active };
            }
            case 'slides': {
                const slides = Array.isArray(source.slides) && source.slides.length
                    ? source.slides.map(normalizeSlide) : [createSlide('title')];
                return { format: 'slides', theme: typeof source.theme === 'string' ? source.theme : null, slides };
            }
            case 'board': {
                return {
                    format: 'excalidraw',
                    elements: Array.isArray(source.elements) ? source.elements.filter(el => el && el.id) : [],
                    appState: { viewBackgroundColor: typeof source.appState?.viewBackgroundColor === 'string' ? source.appState.viewBackgroundColor : '#ffffff' }
                };
            }
            case 'design': {
                const pages = Array.isArray(source.pages) && source.pages.length
                    ? source.pages : [{ id: 'page-1', component: { type: 'wrapper' }, styles: {} }];
                return { format: 'grapesjs', pages, theme: typeof source.theme === 'string' ? source.theme : null };
            }
            default:
                throw new Error(`Unknown file type: ${type}`);
        }
    }

    function normalizeComment(comment) {
        if (!comment || typeof comment !== 'object') return null;
        const text = String(comment.text || '').trim().slice(0, 4000);
        if (!text) return null;
        return {
            id: typeof comment.id === 'string' && comment.id ? comment.id.slice(0, 60) : uid('c'),
            blockId: typeof comment.blockId === 'string' ? comment.blockId.slice(0, 60) : null,
            author: String(comment.author || 'You').slice(0, 60),
            text,
            resolved: comment.resolved === true,
            created_at: Number(comment.created_at) || Date.now()
        };
    }

    function normalizeSheet(sheet) {
        const out = {
            name: String(sheet.name || 'Sheet').slice(0, 40),
            celldata: Array.isArray(sheet.celldata)
                ? sheet.celldata.filter(cell => cell && Number.isInteger(cell.r) && Number.isInteger(cell.c) && cell.v)
                    .map(cell => {
                        if (typeof cell.v?.f === 'string' && cell.v.f && !cell.v.f.startsWith('=')) {
                            cell.v.f = '=' + cell.v.f;
                        }
                        return cell;
                    })
                : [],
            config: sheet.config && typeof sheet.config === 'object' ? sheet.config : {},
            order: Number(sheet.order) || 0,
            status: Number(sheet.status) || 1,
            frozen: Array.isArray(sheet.frozen) ? sheet.frozen : (sheet.frozen ? [sheet.frozen] : undefined)
        };
        if (sheet.zoomRatio !== undefined) out.zoomRatio = sheet.zoomRatio;
        return out;
    }

    const SLIDE_LAYOUTS = ['title', 'title-bullets', 'two-column', 'quote', 'section', 'blank'];

    function createSlide(layout, data = {}) {
        return {
            id: uid('slide'),
            layout: SLIDE_LAYOUTS.includes(layout) ? layout : 'title-bullets',
            title: String(data.title ?? '').slice(0, 300),
            subtitle: String(data.subtitle ?? '').slice(0, 300),
            bullets: (Array.isArray(data.bullets) ? data.bullets : []).map(b => String(b ?? '').slice(0, 500)),
            left: (Array.isArray(data.left) ? data.left : []).map(b => String(b ?? '').slice(0, 500)),
            right: (Array.isArray(data.right) ? data.right : []).map(b => String(b ?? '').slice(0, 500)),
            quote: String(data.quote ?? '').slice(0, 1000),
            attribution: String(data.attribution ?? '').slice(0, 200),
            notes: String(data.notes ?? '').slice(0, 4000),
            image: typeof data.image === 'string' ? data.image : ''
        };
    }

    function normalizeSlide(slide) {
        if (!slide || typeof slide !== 'object') return createSlide('title-bullets');
        const base = createSlide(slide.layout, slide);
        base.id = typeof slide.id === 'string' && slide.id ? slide.id.slice(0, 60) : base.id;
        return base;
    }

    function createContent(type, title) {
        switch (type) {
            case 'doc': {
                const heading = title
                    ? blockNode('heading', { level: 1, blockId: uid('blk') }, title ? [textNode(title)] : undefined)
                    : null;
                return {
                    format: 'tiptap',
                    doc: { type: 'doc', content: heading ? [heading] : [blockNode('paragraph', { blockId: uid('blk') })] },
                    comments: []
                };
            }
            case 'sheet':
                return { format: 'fortune', sheets: [normalizeSheet({ name: 'Sheet1' })], active: 'Sheet1' };
            case 'slides':
                return { format: 'slides', theme: null, slides: [createSlide('title', { title: String(title || '') })] };
            case 'board':
                return { format: 'excalidraw', elements: [], appState: { viewBackgroundColor: '#ffffff' } };
            case 'design':
                return { format: 'grapesjs', pages: [{ id: 'page-1', component: { type: 'wrapper', components: [] }, styles: {} }], theme: null };
            default:
                throw new Error(`Unknown file type: ${type}`);
        }
    }

    // ── AI ops. applyOps(type, content, ops) applies a whole batch atomically ──
    // and returns { ok, content, applied } or { ok:false, error, index }.

    function applyOps(type, content, ops) {
        if (!Array.isArray(ops) || !ops.length) return { ok: false, error: 'ops must be a non-empty array.' };
        const list = Array.isArray(ops) ? ops : [ops];
        // Deep-clone so a failure leaves the original untouched.
        let next;
        try {
            next = JSON.parse(JSON.stringify(content));
        } catch {
            return { ok: false, error: 'Content is not serializable.' };
        }
        const applied = [];
        for (let i = 0; i < list.length; i++) {
            const result = applyOne(type, next, list[i]);
            if (!result.ok) return { ok: false, error: `Op ${i} (${list[i]?.op || 'unknown'}) failed: ${result.error}`, index: i };
            next = result.content;
            applied.push(list[i]);
        }
        return { ok: true, content: next, applied };
    }

    function applyOne(type, content, op) {
        if (!op || typeof op !== 'object' || typeof op.op !== 'string') {
            return { ok: false, error: 'Each op needs an op name.' };
        }
        const handler = OPS[type] && OPS[type][op.op];
        if (!handler) return { ok: false, error: `Unknown op "${op.op}" for ${type} files.` };
        try {
            const content2 = JSON.parse(JSON.stringify(content));
            const out = handler(content2, op);
            return out === null ? { ok: false, error: `Op "${op.op}" matched nothing. Read the file again for current ids.` } : { ok: true, content: content2 };
        } catch (error) {
            return { ok: false, error: error.message };
        }
    }

    function setByPath(obj, path, value) {
        const parts = String(path).split('.');
        let cursor = obj;
        for (let i = 0; i < parts.length - 1; i++) cursor = cursor[parts[i]] ?? (cursor[parts[i]] = {});
        cursor[parts[parts.length - 1]] = value;
    }

    const OPS = {
        doc: {
            set_title(content, op) {
                if (typeof op.title !== 'string' || !op.title.trim()) throw new Error('title must be non-empty');
                if (!op.id) return null;
                const block = docBlocks(content).find(b => b.attrs?.blockId === op.id);
                if (!block) return null;
                block.content = inlineRunsFromMarkdown(op.title);
                return true;
            },
            set_text(content, op) {
                const block = docBlocks(content).find(b => b.attrs?.blockId === op.id);
                if (!block) return null;
                if (block.type === 'codeBlock') {
                    block.content = String(op.text ?? '') ? [textNode(String(op.text))] : undefined;
                } else if (block.type === 'heading' || block.type === 'paragraph') {
                    block.content = String(op.text ?? '') ? inlineRunsFromMarkdown(String(op.text)) : undefined;
                } else if (block.type === 'bulletList' || block.type === 'orderedList') {
                    const items = Array.isArray(op.items) && op.items.length ? op.items : [String(op.text ?? '')];
                    block.content = items.map(item => blockNode('listItem', {}, [blockNode('paragraph', { blockId: uid('blk') },
                        String(item) ? inlineRunsFromMarkdown(String(item)) : undefined)]));
                } else {
                    throw new Error(`set_text only works on paragraph, heading, codeBlock and list blocks; "${block.type}" needs replace_block.`);
                }
                return true;
            },
            insert_blocks(content, op) {
                const blocks = Array.isArray(op.blocks) ? op.blocks : [];
                if (!blocks.length) throw new Error('blocks must be a non-empty array');
                const nodes = blocks.map(spec => docBlockFromSpec(spec));
                const list = docBlocks(content);
                let index = list.length;
                if (op.after) {
                    const at = list.findIndex(b => b.attrs?.blockId === op.after);
                    if (at < 0) return null;
                    index = at + 1;
                } else if (op.before) {
                    const at = list.findIndex(b => b.attrs?.blockId === op.before);
                    if (at < 0) return null;
                    index = at;
                } else if (op.at === 'start') {
                    index = 0;
                }
                list.splice(index, 0, ...nodes);
                return true;
            },
            replace_block(content, op) {
                const list = docBlocks(content);
                const at = list.findIndex(b => b.attrs?.blockId === op.id);
                if (at < 0) return null;
                const replacement = docBlockFromSpec(op.block || { type: 'paragraph', text: op.text });
                replacement.attrs.blockId = op.id;
                list[at] = replacement;
                return true;
            },
            delete_block(content, op) {
                const list = docBlocks(content);
                const at = list.findIndex(b => b.attrs?.blockId === op.id);
                if (at < 0) return null;
                list.splice(at, 1);
                if (!list.length) list.push(blockNode('paragraph', { blockId: uid('blk') }));
                return true;
            },
            add_comment(content, op) {
                const comment = normalizeComment({ text: op.text, blockId: op.id || null, author: op.author });
                if (!comment) throw new Error('comment text must be non-empty');
                content.comments.push(comment);
                return true;
            },
            resolve_comment(content, op) {
                const comment = content.comments.find(c => c.id === op.id);
                if (!comment) return null;
                comment.resolved = op.resolved !== false;
                return true;
            }
        },

        sheet: {
            set_cells(content, op) {
                const sheet = findSheet(content, op.sheet);
                if (!sheet) return null;
                const cells = Array.isArray(op.cells) ? op.cells : [];
                if (!cells.length) throw new Error('cells must be a non-empty array');
                for (const cell of cells) {
                    if (cell && typeof cell.ref === 'string' && cell.value !== undefined) {
                        const pos = parseCellRef(cell.ref);
                        if (!pos) throw new Error(`Bad cell ref "${cell.ref}"`);
                        upsertSheetCell(sheet, pos.r, pos.c, normalizeSheetCellValue(cell.value, sheetCell(sheet, pos.r, pos.c)?.v));
                    } else if (cell && typeof cell.range === 'string' && Array.isArray(cell.values)) {
                        const start = parseCellRef(cell.range.split(':')[0]);
                        if (!start) throw new Error(`Bad range "${cell.range}"`);
                        cell.values.forEach((row, dr) => (Array.isArray(row) ? row : [row]).forEach((value, dc) =>
                            upsertSheetCell(sheet, start.r + dr, start.c + dc,
                                normalizeSheetCellValue(value, sheetCell(sheet, start.r + dr, start.c + dc)?.v))));
                    } else if (cell && Number.isInteger(cell.r) && Number.isInteger(cell.c)) {
                        upsertSheetCell(sheet, cell.r, cell.c, normalizeSheetCellValue(cell.value, sheetCell(sheet, cell.r, cell.c)?.v));
                    } else {
                        throw new Error('Each cell needs {ref, value}, {r, c, value} or {range, values}');
                    }
                }
                return true;
            },
            add_sheet(content, op) {
                const name = String(op.name || 'Sheet').slice(0, 40);
                if (findSheet(content, name)) throw new Error(`Sheet "${name}" already exists`);
                const order = (content.sheets || []).length;
                content.sheets.push(normalizeSheet({ name, order }));
                if (op.activate !== false) content.active = name;
                return true;
            },
            rename_sheet(content, op) {
                const sheet = findSheet(content, op.name);
                if (!sheet) return null;
                const newName = String(op.new_name || '').slice(0, 40);
                if (!newName) throw new Error('new_name must be non-empty');
                if (findSheet(content, newName)) throw new Error(`Sheet "${newName}" already exists`);
                if (content.active === sheet.name) content.active = newName;
                sheet.name = newName;
                return true;
            },
            freeze(content, op) {
                const sheet = findSheet(content, op.sheet);
                if (!sheet) return null;
                const rows = Math.max(0, Math.round(Number(op.rows) || 0));
                const cols = Math.max(0, Math.round(Number(op.cols) || 0));
                sheet.frozen = [{ x: cols, y: rows }];
                return true;
            }
        },

        slides: {
            add_slide(content, op) {
                const slide = createSlide(op.layout, op);
                if (op.duplicate_of) {
                    const source = content.slides.find(s => s.id === op.duplicate_of);
                    if (!source) return null;
                    Object.assign(slide, JSON.parse(JSON.stringify(source)), { id: slide.id });
                }
                let index = content.slides.length;
                if (op.after) {
                    const at = content.slides.findIndex(s => s.id === op.after);
                    if (at < 0) return null;
                    index = at + 1;
                }
                content.slides.splice(index, 0, slide);
                return true;
            },
            update_slide(content, op) {
                const slide = content.slides.find(s => s.id === op.id);
                if (!slide) return null;
                for (const key of ['title', 'subtitle', 'quote', 'attribution', 'notes', 'image', 'layout']) {
                    if (op[key] !== undefined) slide[key] = String(op[key]).slice(0, 4000);
                }
                if (op.layout && !SLIDE_LAYOUTS.includes(op.layout)) throw new Error(`Layout must be one of: ${SLIDE_LAYOUTS.join(', ')}`);
                for (const key of ['bullets', 'left', 'right']) {
                    if (op[key] !== undefined) {
                        if (!Array.isArray(op[key])) throw new Error(`${key} must be an array of strings`);
                        slide[key] = op[key].map(b => String(b ?? '').slice(0, 500));
                    }
                }
                return true;
            },
            delete_slide(content, op) {
                const at = content.slides.findIndex(s => s.id === op.id);
                if (at < 0) return null;
                if (content.slides.length <= 1) throw new Error('Cannot delete the only slide');
                content.slides.splice(at, 1);
                return true;
            },
            reorder_slides(content, op) {
                if (!Array.isArray(op.order) || op.order.length !== content.slides.length) {
                    throw new Error('order must list every slide id exactly once');
                }
                const byId = new Map(content.slides.map(s => [s.id, s]));
                const next = op.order.map(id => byId.get(String(id)));
                if (next.some(s => !s)) throw new Error('order contains an unknown slide id');
                content.slides = next;
                return true;
            },
            set_theme(content, op) {
                content.theme = op.theme === null ? null : String(op.theme || '').slice(0, 100);
                return true;
            }
        },

        board: {
            add_element(content, op) {
                const kind = String(op.kind || op.type);
                const isSticky = kind === 'sticky';
                const shape = buildBoardElement(isSticky ? { ...op, kind: 'rectangle' } : op);
                if (isSticky) {
                    // Excalidraw 0.18 has no native sticky: a tinted rounded
                    // rectangle with bound text reads the same on the board.
                    shape.width = Math.max(100, shape.width);
                    shape.height = Math.max(70, shape.height);
                    shape.backgroundColor = STICKY_COLORS.includes(op.color) ? op.color : STICKY_COLORS[0];
                    shape.fillStyle = 'solid';
                    shape.roundness = { type: 3 };
                }
                const hasLabel = isSticky || ['rectangle', 'ellipse', 'diamond'].includes(shape.type)
                    && String(op.text ?? '').trim().length > 0;
                if (!hasLabel) {
                    content.elements.push(shape);
                    return true;
                }
                const inset = 12;
                const text = buildBoardElement({
                    ...op,
                    kind: 'text',
                    x: shape.x + inset,
                    y: shape.y + inset,
                    w: Math.max(20, shape.width - inset * 2),
                    h: Math.max(20, shape.height - inset * 2),
                    fontSize: Number(op.fontSize) || (isSticky ? 16 : 18)
                });
                text.containerId = shape.id;
                text.width = Math.max(20, shape.width - inset * 2);
                text.height = Math.max(20, shape.height - inset * 2);
                text.textAlign = 'center';
                text.verticalAlign = 'middle';
                text.autoResize = false;
                shape.boundElements = [{ id: text.id, type: 'text' }];
                content.elements.push(shape, text);
                return true;
            },
            update_element(content, op) {
                const element = content.elements.find(el => el.id === op.id);
                if (!element) return null;
                const label = content.elements.find(el => el.type === 'text' && el.containerId === element.id);
                for (const key of ['x', 'y', 'width', 'height', 'strokeColor', 'backgroundColor', 'fontSize']) {
                    if (op[key] !== undefined) element[key] = typeof element[key] === 'number' ? Number(op[key]) : String(op[key]).slice(0, 4000);
                }
                if (op.text !== undefined) {
                    const text = String(op.text).slice(0, 4000);
                    if (label) {
                        label.text = text;
                        label.originalText = text;
                    } else {
                        element.text = text;
                    }
                }
                if (label) {
                    const inset = 12;
                    label.x = element.x + inset;
                    label.y = element.y + inset;
                    label.width = Math.max(20, element.width - inset * 2);
                    label.height = Math.max(20, element.height - inset * 2);
                    label.baseline = label.y + Math.round(label.fontSize || 18);
                    if (op.fontSize !== undefined) label.fontSize = Number(op.fontSize) || label.fontSize;
                }
                if (Array.isArray(op.points)) element.points = op.points;
                return true;
            },
            delete_element(content, op) {
                const element = content.elements.find(el => el.id === op.id);
                if (!element) return null;
                const removeIds = new Set([element.id]);
                for (const bound of element.boundElements || []) {
                    if (bound.type === 'text') removeIds.add(bound.id);
                }
                if (element.containerId) {
                    const container = content.elements.find(el => el.id === element.containerId);
                    if (container?.boundElements) {
                        container.boundElements = container.boundElements.filter(bound => bound.id !== element.id);
                    }
                }
                content.elements = content.elements.filter(el => !removeIds.has(el.id));
                return true;
            },
            clear(content) {
                content.elements = [];
                return true;
            }
        },

        design: {
            set_text(content, op) {
                const node = findComponent(content, op.component);
                if (!node) return null;
                const text = String(op.text ?? '');
                let replaced = false;
                const walk = n => {
                    if (replaced) return;
                    if (n.components && n.components.length) { for (const c of n.components) walk(c); return; }
                    if (typeof n.text === 'string') { n.text = text; replaced = true; }
                };
                walk(node);
                if (!replaced) node.components = [{ type: 'textnode', content: text }];
                return true;
            },
            set_style(content, op) {
                const node = findComponent(content, op.component);
                if (!node) return null;
                const css = op.css && typeof op.css === 'object' ? op.css : {};
                if (!Object.keys(css).length) throw new Error('css must be an object');
                const style = { ...(node.style || {}) };
                for (const [prop, value] of Object.entries(css)) style[String(prop).slice(0, 60)] = String(value).slice(0, 500);
                node.style = style;
                return true;
            },
            add_block(content, op) {
                const page = content.pages[0];
                const parent = op.parent ? findComponent(content, op.parent) : (page.component || {});
                if (!parent) return null;
                parent.components = Array.isArray(parent.components) ? parent.components : [];
                const block = buildDesignBlock(op);
                if (op.after) {
                    const at = parent.components.findIndex(c => c.id === op.after);
                    if (at < 0) return null;
                    parent.components.splice(at + 1, 0, block);
                } else parent.components.push(block);
                return true;
            },
            delete_component(content, op) {
                const removed = removeComponent(content.pages, op.component);
                if (!removed) return null;
                return true;
            },
            set_attribute(content, op) {
                const node = findComponent(content, op.component);
                if (!node) return null;
                if (!node.attributes) node.attributes = {};
                node.attributes[String(op.name || '').slice(0, 60)] = String(op.value ?? '').slice(0, 500);
                return true;
            }
        }
    };

    function findComponent(content, id) {
        let found = null;
        const walk = node => {
            if (found || !node || typeof node !== 'object') return;
            if (node.id === id) { found = node; return; }
            for (const child of node.components || []) walk(child);
        };
        for (const page of content.pages || []) walk(page.component);
        return found;
    }

    function removeComponent(pages, id) {
        const walk = node => {
            if (!node || !Array.isArray(node.components)) return false;
            const at = node.components.findIndex(c => c.id === id);
            if (at >= 0) { node.components.splice(at, 1); return true; }
            return node.components.some(walk);
        };
        for (const page of pages || []) if (walk(page.component)) return true;
        return false;
    }

    // GrapesJS-native shapes: 'text' + 'image' are the builtin types; any
    // other tag uses the default component with a tagName.
    function buildDesignBlock(op) {
        const kind = String(op.block || op.kind || 'text').toLowerCase();
        const id = uid('cmp');
        const text = String(op.text ?? 'New text');
        const style = op.css && typeof op.css === 'object'
            ? Object.fromEntries(Object.entries(op.css).map(([k, v]) => [String(k).slice(0, 60), String(v).slice(0, 500)])) : {};
        const textNode = t => ({ type: 'textnode', content: String(t) });
        switch (kind) {
            case 'heading': return { id, type: 'text', tagName: 'h2', style, components: [textNode(text)] };
            case 'paragraph': case 'text': return { id, type: 'text', tagName: 'p', style, components: [textNode(text)] };
            case 'button': return { id, type: 'text', tagName: 'button', style, components: [textNode(text)] };
            case 'image': return { id, type: 'image', tagName: 'img', attributes: { src: String(op.src || '') }, style };
            case 'section': return { id, type: 'default', tagName: 'section', style, components: [textNode(text)] };
            case 'divider': return { id, type: 'default', tagName: 'hr', style };
            default: return { id, type: 'text', tagName: 'p', style, components: [textNode(text)] };
        }
    }

    const BOARD_COLORS = ['#1e1e1e', '#e03131', '#2f9e44', '#1971c2', '#f08c00', '#9c36b5'];
    const STICKY_COLORS = ['#fff3bf', '#ffe8cc', '#d3f9d8', '#d0ebff', '#f3d9fa', '#ffd0d6'];

    function buildBoardElement(op) {
        const kind = String(op.kind || op.type || 'rectangle');
        const id = uid('el');
        const x = Math.max(0, Math.round(Number(op.x) || 0));
        const y = Math.max(0, Math.round(Number(op.y) || 0));
        const width = Math.max(10, Math.round(Number(op.w) || Number(op.width) || 160));
        const height = Math.max(10, Math.round(Number(op.h) || Number(op.height) || (kind === 'sticky' || kind === 'text' ? 80 : 90)));
        const stroke = BOARD_COLORS.includes(op.color) ? op.color : '#1e1e1e';
        const now = Date.now();
        const base = {
            id, type: 'rectangle', x, y, width, height,
            angle: 0, strokeColor: stroke, backgroundColor: 'transparent', fillStyle: 'solid',
            strokeWidth: 2, strokeStyle: 'solid', roughness: 1, opacity: 100,
            groupIds: [], frameId: null, roundness: { type: 3 }, seed: Math.floor(Math.random() * 100000),
            version: 1, versionNonce: Math.floor(Math.random() * 100000), isDeleted: false,
            boundElements: null, updated: now, link: null, locked: false
        };
        switch (kind) {
            case 'ellipse': return { ...base, type: 'ellipse', roundness: { type: 2 } };
            case 'diamond': return { ...base, type: 'diamond' };
            case 'text':
                return { ...base, type: 'text', text: String(op.text ?? ''), fontSize: Number(op.fontSize) || 20,
                    fontFamily: 1, textAlign: 'left', verticalAlign: 'top', baseline: y + 20, containerId: null,
                    originalText: String(op.text ?? ''), lineHeight: 1.25, autoResize: true };
            case 'sticky':
                return { ...base, type: 'sticky', backgroundColor: STICKY_COLORS.includes(op.color) ? op.color : STICKY_COLORS[0],
                    fillStyle: 'solid', width: Math.max(40, width), height: Math.max(40, height),
                    text: String(op.text ?? ''), originalText: String(op.text ?? ''), fontSize: 16,
                    fontFamily: 3, textAlign: 'center', verticalAlign: 'middle', containerId: null };
            case 'rectangle':
                return base;
            case 'arrow': case 'line': {
                const to = { x: Math.round(Number(op.toX) || x + width), y: Math.round(Number(op.toY) || y + height) };
                return { ...base, type: kind, width: to.x - x, height: to.y - y,
                    points: [[0, 0], [to.x - x, to.y - y]], lastCommittedPoint: null, startBinding: null, endBinding: null,
                    startArrowhead: null, endArrowhead: kind === 'arrow' ? 'triangle' : null };
            }
            default: return base;
        }
    }

    // ── Text projections for lib_read_file (addressable + paginated) ────────────

    function projectFile(type, content) {
        switch (type) {
            case 'doc': {
                const lines = ['FORMAT: tiptap-blocks'];
                for (const block of docBlocks(content)) {
                    const id = block.attrs?.blockId || 'no-id';
                    const text = docBlockText(block);
                    lines.push(`${id} | ${block.type} | ${text.slice(0, 400)}`);
                }
                for (const comment of content.comments || []) {
                    lines.push(`comment ${comment.id} | ${comment.resolved ? 'resolved' : 'open'} | block=${comment.blockId || 'none'} | ${JSON.stringify(comment.text)}`);
                }
                return { text: lines.join('\n'), unit: 'lines' };
            }
            case 'sheet': {
                const lines = ['FORMAT: sheet cells (ref = value, formula shown when set)'];
                for (const sheet of content.sheets || []) {
                    const mark = sheet.name === content.active ? ' (active)' : '';
                    lines.push(`# ${sheet.name}${mark}`);
                    const cells = (sheet.celldata || []).slice().sort((a, b) => a.r - b.r || a.c - b.c);
                    if (!cells.length) lines.push('(empty)');
                    for (const cell of cells) {
                        const v = cell.v || {};
                        const formula = v.f ? ` =${String(v.f).replace(/^=/, '')}` : '';
                        lines.push(`${sheet.name}!${cellRef(cell.r, cell.c)} = ${JSON.stringify(v.v)}${formula}`);
                    }
                }
                return { text: lines.join('\n'), unit: 'lines' };
            }
            case 'slides': {
                const lines = ['FORMAT: slides (id, layout, title, bullets, notes)'];
                content.slides.forEach((slide, i) => {
                    lines.push(`slide ${i + 1}: ${slide.id} | ${slide.layout} | title=${slide.title}`);
                    if (slide.subtitle) lines.push(`  subtitle: ${slide.subtitle}`);
                    for (const b of slide.bullets || []) lines.push(`  - ${b}`);
                    if (slide.quote) lines.push(`  quote: ${slide.quote}${slide.attribution ? ` — ${slide.attribution}` : ''}`);
                    if (slide.notes) lines.push(`  notes: ${slide.notes}`);
                });
                return { text: lines.join('\n'), unit: 'lines' };
            }
            case 'board': {
                const lines = ['FORMAT: whiteboard elements (id, type, x, y, w, h, text)'];
                for (const el of content.elements || []) {
                    lines.push(`${el.id} | ${el.type} | x=${el.x} y=${el.y} w=${el.width} h=${el.height}${el.text ? ` text="${String(el.text).slice(0, 200)}"` : ''}`);
                }
                return { text: lines.join('\n'), unit: 'lines' };
            }
            case 'design': {
                const lines = ['FORMAT: design components (id, tag, text, key styles)'];
                const walk = (node, depth) => {
                    if (!node || typeof node !== 'object') return;
                    const pad = '  '.repeat(depth);
                    const text = typeof node.text === 'string' ? ` text="${node.text.slice(0, 120)}"` : '';
                    const style = node.style && Object.keys(node.style).length ? ` style=${JSON.stringify(node.style).slice(0, 200)}` : '';
                    lines.push(`${pad}${node.id || 'no-id'} <${node.tagName || node.type}>${text}${style}`);
                    for (const child of node.components || []) walk(child, depth + 1);
                };
                for (const page of content.pages || []) walk(page.component, 0);
                return { text: lines.join('\n'), unit: 'lines' };
            }
            default: return { text: '', unit: 'lines' };
        }
    }

    // Page by whole lines so ids never split across pages.
    function readPage(type, content, offset = 0) {
        const { text } = projectFile(type, content);
        const lines = text.split('\n');
        const start = Math.max(0, Math.floor(Number(offset) || 0));
        if (start >= lines.length) return { lines: [], next_offset: null, total_lines: lines.length };
        let page = [];
        let size = 0;
        let i = start;
        for (; i < lines.length; i++) {
            const line = lines[i];
            if (page.length && size + line.length > READ_PAGE_CHARS) break;
            page.push(line);
            size += line.length + 1;
        }
        return {
            lines: page,
            next_offset: i < lines.length ? i : null,
            total_lines: lines.length
        };
    }

    // What an op batch will touch, so editors can highlight the right anchors.
    function opAnchors(type, ops) {
        const anchors = [];
        for (const op of Array.isArray(ops) ? ops : [ops]) {
            if (!op || typeof op !== 'object') continue;
            switch (op.op) {
                case 'set_text': case 'replace_block': case 'delete_block': case 'set_title':
                case 'add_comment': case 'resolve_comment':
                    if (op.id) anchors.push({ kind: 'block', id: op.id });
                    break;
                case 'insert_blocks':
                    if (op.after) anchors.push({ kind: 'block', id: op.after });
                    if (op.before) anchors.push({ kind: 'block', id: op.before });
                    break;
                case 'set_cells': for (const cell of op.cells || []) {
                    if (cell?.ref) anchors.push({ kind: 'cell', id: `${op.sheet || ''}!${cell.ref}` });
                    else if (Number.isInteger(cell?.r)) anchors.push({ kind: 'cell', id: `${op.sheet || ''}!${cellRef(cell.r, cell.c)}` });
                }
                    break;
                case 'add_sheet': case 'rename_sheet': anchors.push({ kind: 'sheet', id: String(op.new_name || op.name || '') }); break;
                case 'freeze': anchors.push({ kind: 'sheet', id: String(op.sheet || '') }); break;
                case 'add_slide': if (op.after) anchors.push({ kind: 'slide', id: op.after }); break;
                case 'update_slide': case 'delete_slide': if (op.id) anchors.push({ kind: 'slide', id: op.id }); break;
                case 'reorder_slides': for (const id of op.order || []) anchors.push({ kind: 'slide', id: String(id) }); break;
                case 'update_element': case 'delete_element': if (op.id) anchors.push({ kind: 'element', id: op.id }); break;
            }
            if (type === 'design' && op.component) anchors.push({ kind: 'component', id: op.component });
            if (type === 'design' && (op.parent || op.after)) anchors.push({ kind: 'component', id: op.parent || op.after });
        }
        return anchors;
    }

    function contentSize(content) {
        try { return JSON.stringify(content).length; } catch { return 0; }
    }

    // One-line preview for library cards. Cheap on purpose: no rendering.
    function previewFile(type, content) {
        if (!content || typeof content !== 'object') return '';
        try {
            switch (type) {
                case 'doc': {
                    for (const block of docBlocks(content)) {
                        const text = docBlockText(block).trim();
                        if (text) return text.slice(0, 120);
                    }
                    return 'Empty document';
                }
                case 'sheet': {
                    const sheets = content.sheets || [];
                    if (!sheets.length) return 'Empty spreadsheet';
                    const first = sheets[0];
                    const firstCell = (first.celldata || [])[0];
                    const text = firstCell && firstCell.v && firstCell.v.v !== null ? String(firstCell.v.v) : '';
                    return `${sheets.length} sheet${sheets.length === 1 ? '' : 's'}${text ? ` · ${text.slice(0, 60)}` : ' · empty'}`;
                }
                case 'slides': {
                    const slides = content.slides || [];
                    if (!slides.length) return 'Empty deck';
                    return `${slides.length} slide${slides.length === 1 ? '' : 's'} · ${String(slides[0].title || 'Untitled').slice(0, 60)}`;
                }
                case 'board': {
                    const count = (content.elements || []).length;
                    return count ? `${count} element${count === 1 ? '' : 's'}` : 'Empty whiteboard';
                }
                case 'design': {
                    let count = 0;
                    const walk = node => {
                        if (!node || typeof node !== 'object') return;
                        count++;
                        for (const child of node.components || []) walk(child);
                    };
                    walk((content.pages || [])[0]?.component);
                    return count > 1 ? `${count - 1} component${count === 2 ? '' : 's'}` : 'Empty design';
                }
                default: return '';
            }
        } catch { return ''; }
    }

    return {
        FILE_TYPES, TYPE_LABELS, TYPE_EXTENSIONS,
        MAX_CONTENT_BYTES, READ_PAGE_CHARS, SLIDE_LAYOUTS,
        createContent, normalizeContent, normalizeComment, createSlide,
        applyOps, opAnchors, projectFile, readPage, previewFile,
        docToMarkdown, markdownToDoc, docBlockText,
        cellRef, parseCellRef, uid,
        _OPS: OPS, _findSheet: findSheet, _buildBoardElement: buildBoardElement
    };
});
