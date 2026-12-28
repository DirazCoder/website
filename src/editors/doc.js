// Doc editor: Tiptap (MIT) bundle for the workspace panel.
// Registered on window.Workspace as the 'doc' type editor.
//
// Contract: load happens at construction (a throw means no editor, so no
// autosave can ever overwrite data), getContent() returns the file JSON,
// applyEdit(json) swaps the document in ONE history step (single undo),
// highlight(anchors) flashes AI-touched blocks.

import { Editor, Extension } from '@tiptap/core';
import { Plugin } from '@tiptap/pm/state';
import { StarterKit } from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import { Image } from '@tiptap/extension-image';
import { Link } from '@tiptap/extension-link';
import { Underline } from '@tiptap/extension-underline';
import { TextAlign } from '@tiptap/extension-text-align';
import { Placeholder } from '@tiptap/extension-placeholder';

const BLOCK_TYPES = ['paragraph', 'heading', 'bulletList', 'orderedList', 'codeBlock', 'blockquote', 'table', 'image', 'horizontalRule'];

function uid(prefix) {
    return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

// Stable ids on every top-level block, rendered as data-block-id.
const BlockId = Extension.create({
    name: 'blockId',
    addGlobalAttributes() {
        return [{
            types: BLOCK_TYPES,
            attributes: {
                blockId: {
                    default: null,
                    parseHTML: element => element.getAttribute('data-block-id'),
                    renderHTML: attributes => attributes.blockId ? { 'data-block-id': attributes.blockId } : {}
                }
            }
        }];
    }
});

// Assign an id to any new block the moment it exists (typing a new paragraph,
// splitting a block, pasting). appendTransaction merges into the same history
// step, so this never pollutes undo.
const EnsureBlockIds = Extension.create({
    name: 'ensureBlockIds',
    addProseMirrorPlugins() {
        return [new Plugin({
            appendTransaction: (transactions, oldState, newState) => {
                if (!transactions.some(tr => tr.docChanged)) return null;
                const tr = newState.tr;
                let changed = false;
                newState.doc.forEach((node, offset) => {
                    if (node.attrs.blockId !== undefined && !node.attrs.blockId) {
                        tr.setNodeMarkup(offset, null, { ...node.attrs, blockId: uid('blk') });
                        changed = true;
                    }
                });
                return changed ? tr : null;
            }
        })];
    }
});

function el(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.text !== undefined) node.textContent = options.text;
    if (options.title) node.title = options.title;
    if (options.attrs) for (const [key, value] of Object.entries(options.attrs)) node.setAttribute(key, value);
    for (const child of children) node.appendChild(child);
    if (typeof options.onClick === 'function') node.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); options.onClick(); });
    return node;
}

function svg(paths, size = 15) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('width', String(size));
    node.setAttribute('height', String(size));
    node.setAttribute('fill', 'none');
    node.setAttribute('stroke', 'currentColor');
    node.setAttribute('stroke-width', '1.8');
    node.setAttribute('stroke-linecap', 'round');
    node.setAttribute('stroke-linejoin', 'round');
    node.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', d);
        node.appendChild(path);
    }
    return node;
}

const GLYPHS = {
    bold: ['M7 5h6a3.5 3.5 0 0 1 0 7H7zm0 7h7a3.5 3.5 0 0 1 0 7H7z'],
    italic: ['M15 4h-6M13 20H7M15 4l-4 16'],
    underline: ['M6 4v6a6 6 0 0 0 12 0V4M4 20h16'],
    code: ['M8 6l-5 6 5 6M16 6l5 6-5 6'],
    bullet: ['M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01'],
    ordered: ['M10 6h10M10 12h10M10 18h10M4 6h1v4M4 10h2M4 14l2-2v6'],
    quote: ['M7 7h4v6H7zM15 7h4v6h-4zM5 17h14'],
    codeBlock: ['M9 4H5v16h4M15 4h4v16h-4M9 12h6'],
    link: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'],
    image: ['M3 5h18v14H3zM3 15l5-5 4 4 3-3 6 6M15.5 9.5h.01'],
    table: ['M3 5h18v14H3zM3 10h18M9 10v9M15 10v9'],
    hr: ['M3 12h18M7 7h10M7 17h10'],
    undo: ['M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3'],
    redo: ['M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3'],
    comment: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
    askai: ['M12 2a4 4 0 0 1 4 4v1h1a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3v-6a3 3 0 0 1 3-3h1V6a4 4 0 0 1 4-4zm0 2a2 2 0 0 0-2 2v1h4V6a2 2 0 0 0-2-2zm0 9a1.5 1.5 0 1 0 0-.01'],
    export: ['M12 3v12M7 10l5 5 5-5M4 21h16'],
    textLeft: ['M3 6h18M3 12h10M3 18h14']
};

const EDITOR_CSS = `
.doc-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--app-surface); font: 400 14px/1.5 var(--app-font); }
.doc-toolbar { display: flex; align-items: center; gap: 3px; flex-wrap: wrap; padding: 6px 10px; border-bottom: 1px solid var(--app-border-soft); background: var(--app-surface); position: sticky; top: 0; z-index: 4; }
.doc-toolbar-group { display: flex; align-items: center; gap: 2px; padding: 0 3px; }
.doc-toolbar-group + .doc-toolbar-group { border-left: 1px solid var(--app-border-soft); }
.doc-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; min-width: 28px; height: 28px; padding: 0 6px; border: 1px solid transparent; border-radius: var(--app-radius); background: transparent; color: var(--app-muted); cursor: pointer; font: 500 12px/1 var(--app-font); }
.doc-btn:hover { background: var(--app-surface-hover); color: var(--app-text-2); }
.doc-btn.active { background: #343434; color: #fff; }
.doc-btn:disabled { opacity: .4; cursor: default; }
.doc-btn:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.doc-btn-select { height: 28px; padding: 0 8px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius-md); color: var(--app-text-2); font: 400 12px/1 var(--app-font); }
.doc-main { display: flex; flex: 1; min-height: 0; }
.doc-scroll { flex: 1; min-width: 0; overflow-y: auto; }
.doc-page { max-width: 760px; margin: 0 auto; padding: 28px 26px 60px; background: var(--app-surface); color: var(--app-text-2); }
.doc-page .ProseMirror { outline: none; min-height: 320px; }
.doc-page .ProseMirror p { margin: 0 0 2px; }
.doc-page .ProseMirror > * + * { margin-top: 10px; }
.doc-page .ProseMirror h1 { font-size: 28px; line-height: 1.25; margin-top: 26px; color: var(--app-text); font-weight: 600; }
.doc-page .ProseMirror h2 { font-size: 22px; line-height: 1.3; margin-top: 22px; color: var(--app-text); font-weight: 600; }
.doc-page .ProseMirror h3 { font-size: 18px; line-height: 1.35; margin-top: 18px; color: var(--app-text); font-weight: 600; }
.doc-page .ProseMirror ul, .doc-page .ProseMirror ol { padding-left: 24px; margin: 8px 0; }
.doc-page .ProseMirror li { margin: 3px 0; }
.doc-page .ProseMirror li p { margin: 0; }
.doc-page .ProseMirror blockquote { border-left: 3px solid var(--app-accent); padding: 2px 0 2px 14px; color: var(--app-muted); margin: 12px 0; }
.doc-page .ProseMirror pre { background: #151515; border: 1px solid var(--app-border-soft); border-radius: var(--app-radius); padding: 12px 14px; font: 400 13px/1.55 ui-monospace, 'SF Mono', Menlo, Consolas, monospace; overflow-x: auto; margin: 12px 0; color: #e8e8e8; }
.doc-page .ProseMirror code { background: #151515; border-radius: 4px; padding: 1px 5px; font: 400 13px/1.4 ui-monospace, Menlo, Consolas, monospace; color: #e8e8e8; }
.doc-page .ProseMirror a { color: var(--app-accent); text-decoration: underline; }
.doc-page .ProseMirror img { max-width: 100%; border-radius: var(--app-radius); }
.doc-page .ProseMirror hr { border: none; border-top: 1px solid var(--app-border); margin: 18px 0; }
.doc-page .ProseMirror table { border-collapse: collapse; width: 100%; margin: 12px 0; table-layout: fixed; }
.doc-page .ProseMirror th, .doc-page .ProseMirror td { border: 1px solid var(--app-border-input); padding: 7px 10px; text-align: left; vertical-align: top; position: relative; }
.doc-page .ProseMirror th { background: var(--app-surface-2); font-weight: 600; color: var(--app-text); }
.doc-page .ProseMirror .selectedCell { background: rgba(59, 130, 246, .18); }
.doc-page .ProseMirror p.is-editor-empty:first-child::before { content: attr(data-placeholder); color: var(--app-muted); float: left; height: 0; pointer-events: none; }
.doc-comment-bar { width: 240px; flex: none; border-left: 1px solid var(--app-border-soft); overflow-y: auto; padding: 12px; background: var(--app-surface); }
.doc-comment-bar h4 { margin: 2px 0 10px; font: 600 12px/1.3 var(--app-font); color: var(--app-muted); text-transform: none; }
.doc-comment { padding: 9px 10px; background: var(--app-surface-2); border: 1px solid var(--app-border-soft); border-radius: var(--app-radius); margin-bottom: 8px; font: 400 12px/1.45 var(--app-font); }
.doc-comment.resolved { opacity: .6; }
.doc-comment-head { display: flex; justify-content: space-between; align-items: center; gap: 6px; color: var(--app-muted); font-size: 11px; margin-bottom: 4px; }
.doc-comment-text { color: var(--app-text-2); overflow-wrap: anywhere; }
.doc-comment-actions { display: flex; gap: 8px; margin-top: 6px; }
.doc-comment-actions button { background: none; border: none; padding: 0; color: var(--app-accent); font: 500 11px/1 var(--app-font); cursor: pointer; }
.doc-comment-actions button.danger { color: var(--app-danger); }
.doc-comment-add { display: flex; gap: 6px; margin-top: 10px; }
.doc-comment-add input { flex: 1; min-width: 0; padding: 7px 9px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius-md); color: var(--app-text-2); font: 400 12px/1.3 var(--app-font); }
.doc-comment-add button { padding: 7px 10px; background: var(--app-surface-hover); border: 1px solid var(--app-border-input); border-radius: var(--app-radius); color: var(--app-text-2); font: 500 12px/1 var(--app-font); cursor: pointer; }
.doc-export-menu { position: relative; }
.doc-export-menu > div { position: absolute; right: 0; top: calc(100% + 4px); background: #303030; border: 1px solid var(--app-border-input); border-radius: 12px; padding: 6px; display: none; z-index: 30; min-width: 150px; }
.doc-export-menu.open > div { display: block; }
.doc-export-menu button { display: block; width: 100%; text-align: left; padding: 8px 12px; background: none; border: none; border-radius: var(--app-radius); color: var(--app-text-2); font: 400 13px/1.2 var(--app-font); cursor: pointer; }
.doc-export-menu button:hover { background: #3d3d3d; }
.doc-askai-hint { position: absolute; left: 50%; transform: translateX(-50%); bottom: 14px; display: none; padding: 7px 12px; background: var(--app-surface-2); border: 1px solid var(--app-accent); border-radius: 999px; color: var(--app-text-2); font: 500 12px/1.2 var(--app-font); cursor: pointer; box-shadow: 0 8px 24px rgba(0,0,0,.4); }
.doc-askai-hint.show { display: block; }
@keyframes doc-flash { 0% { background-color: rgba(59,130,246,.35); } 100% { background-color: transparent; } }
.doc-page .ProseMirror [data-block-id].ws-flash { animation: doc-flash 1.8s ease-out 1; border-radius: 4px; }
@media (max-width: 720px) { .doc-comment-bar { position: absolute; right: 0; top: 0; bottom: 0; z-index: 10; box-shadow: -12px 0 30px rgba(0,0,0,.35); } .doc-root { position: relative; } }
`;

function injectStyles() {
    if (document.getElementById('doc-editor-styles')) return;
    const style = document.createElement('style');
    style.id = 'doc-editor-styles';
    style.textContent = EDITOR_CSS;
    document.head.appendChild(style);
}

function createDocEditor({ container, file, ctx }) {
    injectStyles();
    container.replaceChildren();

    let comments = Array.isArray(file.content?.comments)
        ? file.content.comments.map(c => ({ ...c })) : [];

    const root = el('div', { className: 'doc-root' });
    const toolbar = el('div', { className: 'doc-toolbar' });
    const main = el('div', { className: 'doc-main' });
    const scroll = el('div', { className: 'doc-scroll' });
    const page = el('div', { className: 'doc-page' });
    const commentBar = el('aside', { className: 'doc-comment-bar' });
    const askHint = el('button', { className: 'doc-askai-hint', text: 'Ask AI about the selection' });
    root.append(toolbar, main);
    main.append(scroll, commentBar);
    scroll.append(page);
    container.append(root, askHint);

    // ── Editor ─────────────────────────────────────────────────────────────
    const editor = new Editor({
        element: page,
        extensions: [
            StarterKit,
            BlockId,
            EnsureBlockIds,
            TableKit,
            Image,
            Underline,
            Link.configure({ openOnClick: false, autolink: true }),
            TextAlign.configure({ types: ['heading', 'paragraph'] }),
            Placeholder.configure({ placeholder: 'Write, or ask the AI to draft…' })
        ],
        content: file.content?.doc,
        onUpdate: () => ctx.onChanged()
    });

    // ── Toolbar ────────────────────────────────────────────────────────────
    const typeSelect = el('select', { className: 'doc-btn-select' });
    for (const [value, label] of [['paragraph', 'Text'], ['heading:1', 'Heading 1'], ['heading:2', 'Heading 2'], ['heading:3', 'Heading 3']]) {
        const option = el('option', { text: label });
        option.value = value;
        typeSelect.appendChild(option);
    }
    typeSelect.addEventListener('change', () => {
        const [kind, level] = typeSelect.value.split(':');
        if (kind === 'paragraph') editor.chain().focus().setParagraph().run();
        else editor.chain().focus().toggleHeading({ level: Number(level) }).run();
    });

    const buttons = {};
    const mkTool = (name, glyph, onClick, activeCheck) => {
        const button = el('button', { className: 'doc-btn', title: name, onClick: () => { onClick(); editor.commands.focus(); } },
            glyph ? [svg(GLYPHS[glyph] || [])] : []);
        buttons[name] = { button, activeCheck };
        return button;
    };
    const group = (children, label) => {
        const wrap = el('div', { className: 'doc-toolbar-group', attrs: label ? { role: 'group', 'aria-label': label } : {} });
        wrap.append(...children);
        toolbar.appendChild(wrap);
        return wrap;
    };

    group([typeSelect], 'Block type');
    group([
        mkTool('Bold', 'bold', () => editor.chain().focus().toggleBold().run(), () => editor.isActive('bold')),
        mkTool('Italic', 'italic', () => editor.chain().focus().toggleItalic().run(), () => editor.isActive('italic')),
        mkTool('Underline', 'underline', () => editor.chain().focus().toggleUnderline().run(), () => editor.isActive('underline')),
        mkTool('Code', 'code', () => editor.chain().focus().toggleCode().run(), () => editor.isActive('code'))
    ], 'Inline style');
    group([
        mkTool('Bullet list', 'bullet', () => editor.chain().focus().toggleBulletList().run(), () => editor.isActive('bulletList')),
        mkTool('Numbered list', 'ordered', () => editor.chain().focus().toggleOrderedList().run(), () => editor.isActive('orderedList')),
        mkTool('Quote', 'quote', () => editor.chain().focus().toggleBlockquote().run(), () => editor.isActive('blockquote')),
        mkTool('Code block', 'codeBlock', () => editor.chain().focus().toggleCodeBlock().run(), () => editor.isActive('codeBlock'))
    ], 'Blocks');
    group([
        mkTool('Link', 'link', () => {
            const previous = editor.getAttributes('link').href;
            const url = window.prompt('Link URL (https://…)', previous || 'https://');
            if (url === null) return;
            if (!url.trim()) { editor.chain().focus().unsetLink().run(); return; }
            editor.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run();
        }, () => editor.isActive('link')),
        mkTool('Image', 'image', () => {
            const url = window.prompt('Image URL (https://… or data:)', 'https://');
            if (url && url.trim()) editor.chain().focus().setImage({ src: url.trim() }).run();
        }),
        mkTool('Table', 'table', () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()),
        mkTool('Divider', 'hr', () => editor.chain().focus().setHorizontalRule().run())
    ], 'Insert');
    group([
        mkTool('Undo', 'undo', () => editor.chain().focus().undo().run()),
        mkTool('Redo', 'redo', () => editor.chain().focus().redo().run())
    ], 'History');
    group([
        mkTool('Comment', 'comment', () => addComment()),
        mkTool('Ask AI', 'askai', () => askAI())
    ], 'AI and comments');
    const exportWrap = el('div', { className: 'doc-export-menu' });
    const exportList = el('div');
    const exportBtn = mkTool('Export', 'export', () => exportWrap.classList.toggle('open'));
    exportWrap.append(exportBtn, exportList);
    for (const [label, onClick] of [
        ['Markdown (.md)', () => download('md')],
        ['Word (.docx)', () => download('docx')],
        ['PDF (print)', () => printPDF()]
    ]) {
        const item = el('button', { text: label, onClick: () => { exportWrap.classList.remove('open'); onClick(); } });
        exportList.appendChild(item);
    }
    group([exportWrap], 'Export');

    document.addEventListener('click', closeExportMenu, true);
    function closeExportMenu(event) {
        if (!exportWrap.contains(event.target)) exportWrap.classList.remove('open');
    }

    function download(format) {
        const anchor = document.createElement('a');
        anchor.href = `/api/files/${encodeURIComponent(file.id)}/export?format=${format}`;
        anchor.download = '';
        anchor.click();
    }

    function printPDF() {
        const iframe = document.createElement('iframe');
        iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
        document.body.appendChild(iframe);
        const doc = iframe.contentDocument;
        doc.open();
        doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(file.title || 'Document')}</title><style>
            body { font: 12pt/1.6 Georgia, 'Times New Roman', serif; color: #1a1a1a; max-width: 6.5in; margin: .75in auto; }
            h1 { font-size: 22pt; } h2 { font-size: 16pt; } h3 { font-size: 13pt; }
            blockquote { border-left: 3px solid #999; margin: 1em 0; padding-left: 14px; color: #444; }
            pre { background: #f4f4f4; padding: 10px 12px; border-radius: 6px; font: 10pt/1.5 ui-monospace, Menlo, monospace; white-space: pre-wrap; }
            code { background: #f4f4f4; padding: 1px 4px; border-radius: 3px; font-family: ui-monospace, Menlo, monospace; }
            table { border-collapse: collapse; width: 100%; } th, td { border: 1px solid #999; padding: 6px 9px; text-align: left; }
            th { background: #efefef; } img { max-width: 100%; } hr { border: none; border-top: 1px solid #bbb; }
            @page { margin: .75in; }
        </style></head><body>${editor.getHTML()}</body></html>`);
        doc.close();
        iframe.onload = () => {
            iframe.contentWindow.focus();
            iframe.contentWindow.print();
            setTimeout(() => iframe.remove(), 60000);
        };
    }

    function escapeHtml(text) {
        return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    // ── Comments ───────────────────────────────────────────────────────────

    function currentBlockId() {
        const { $from } = editor.state.selection;
        for (let depth = $from.depth; depth > 0; depth--) {
            const node = $from.node(depth);
            if (BLOCK_TYPES.includes(node.type.name) && node.attrs.blockId) return node.attrs.blockId;
        }
        // Top-level ancestor.
        const top = $from.node(1);
        return top?.attrs?.blockId || null;
    }

    function addComment() {
        const blockId = currentBlockId();
        const input = commentBar.querySelector('.doc-comment-add input');
        if (input) { input.focus(); return; }
        const text = window.prompt('Comment');
        if (text === null || !text.trim()) return;
        pushComment(blockId, text.trim());
        ctx.onChanged();
    }

    function pushComment(blockId, text, author = 'You') {
        comments.push({
            id: uid('c'), blockId, author, text,
            resolved: false, created_at: Date.now()
        });
        renderComments();
    }

    function renderComments() {
        commentBar.replaceChildren();
        const heading = el('h4', { text: `Comments (${comments.filter(c => !c.resolved).length} open)` });
        commentBar.appendChild(heading);
        if (!comments.length) {
            commentBar.appendChild(el('div', { className: 'doc-comment-text', text: 'No comments yet. Put the cursor in a paragraph and press Comment.' }));
        }
        for (const comment of comments) {
            const card = el('div', { className: 'doc-comment' + (comment.resolved ? ' resolved' : '') });
            const head = el('div', { className: 'doc-comment-head' });
            const who = el('span', { text: `${comment.author || 'You'} · ${new Date(comment.created_at || Date.now()).toLocaleDateString()}` });
            const actions = el('div', { className: 'doc-comment-actions' });
            const toggle = el('button', { text: comment.resolved ? 'Reopen' : 'Resolve', onClick: () => {
                comment.resolved = !comment.resolved;
                renderComments();
                ctx.onChanged();
            }});
            const del = el('button', { className: 'danger', text: 'Delete', onClick: () => {
                comments = comments.filter(c => c.id !== comment.id);
                renderComments();
                ctx.onChanged();
            }});
            if (comment.blockId) {
                const show = el('button', { text: 'Show', onClick: () => highlight([{ kind: 'block', id: comment.blockId }]) });
                actions.append(show);
            }
            actions.append(toggle, del);
            head.append(who, actions);
            card.append(head, el('div', { className: 'doc-comment-text', text: comment.text }), actions);
            commentBar.appendChild(card);
        }
        const add = el('div', { className: 'doc-comment-add' });
        const input = el('input', { attrs: { placeholder: 'Add a comment…', 'aria-label': 'Add a comment' } });
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter' && input.value.trim()) {
                pushComment(currentBlockId(), input.value.trim());
                input.value = '';
                ctx.onChanged();
            }
        });
        const button = el('button', { text: 'Add', onClick: () => {
            if (input.value.trim()) {
                pushComment(currentBlockId(), input.value.trim());
                input.value = '';
                ctx.onChanged();
            }
        }});
        add.append(input, button);
        commentBar.appendChild(add);
    }
    renderComments();

    // ── Ask AI on selection ────────────────────────────────────────────────

    function askAI() {
        const { from, to } = editor.state.selection;
        const text = from !== to ? editor.state.doc.textBetween(from, to, ' ') : '';
        if (text.trim()) ctx.askAI(text.trim());
        else ctx.toast('Select some text first.');
    }

    askHint.addEventListener('click', askAI);

    function syncToolbar() {
        for (const [name, { button, activeCheck }] of Object.entries(buttons)) {
            if (activeCheck) button.classList.toggle('active', !!activeCheck());
        }
        const { $from } = editor.state.selection;
        const node = $from.node($from.depth);
        let value = 'paragraph';
        if (editor.isActive('heading')) value = `heading:${editor.getAttributes('heading').level || 2}`;
        void node;
        if (typeSelect.value !== value) typeSelect.value = value;
        const { from, to } = editor.state.selection;
        askHint.classList.toggle('show', from !== to);
    }
    editor.on('selectionUpdate', syncToolbar);
    editor.on('transaction', syncToolbar);
    syncToolbar();

    // ── Contract implementation ────────────────────────────────────────────

    return {
        getContent() {
            return {
                format: 'tiptap',
                doc: editor.getJSON(),
                comments
            };
        },
        applyEdit(content) {
            // One ProseMirror transaction = one undo step.
            const nextDoc = content?.doc;
            if (!nextDoc || !Array.isArray(nextDoc.content)) return false;
            try {
                const node = editor.state.schema.nodeFromJSON(nextDoc);
                const tr = editor.state.tr.replaceWith(0, editor.state.doc.content.size, node.content);
                tr.setMeta('addToHistory', true);
                editor.view.dispatch(tr);
                if (Array.isArray(content.comments)) comments = content.comments.map(c => ({ ...c }));
                renderComments();
                return true;
            } catch (error) {
                console.error('[doc-editor] applyEdit failed:', error);
                return false;
            }
        },
        highlight(anchors) {
            for (const anchor of Array.isArray(anchors) ? anchors : []) {
                if (anchor?.kind !== 'block' || !anchor.id) continue;
                const node = page.querySelector(`[data-block-id="${CSS.escape(anchor.id)}"]`);
                if (!node) continue;
                node.classList.remove('ws-flash');
                void node.offsetWidth; // restart the animation
                node.classList.add('ws-flash');
                node.scrollIntoView({ block: 'center', behavior: 'smooth' });
            }
        },
        focus() {
            editor.commands.focus();
        },
        destroy() {
            document.removeEventListener('click', closeExportMenu, true);
            editor.destroy();
        }
    };
}

if (typeof window !== 'undefined' && window.Workspace && window.Workspace.registerEditor) {
    window.Workspace.registerEditor('doc', createDocEditor);
}
if (typeof window !== 'undefined') {
    window.DocEditor = { createDocEditor };
}
