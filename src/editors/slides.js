// Slides editor: our own HTML editor (thumbnails, reorder, layouts, notes,
// themes from the saved design system) with reveal.js for present mode and
// PDF export. Vanilla JS — no React here.
//
// Contract: load at construction, getContent(), applyEdit(content) re-renders
// and records ONE undo step, highlight(anchors) flashes slide thumbnails.

import Reveal from 'reveal.js';
import 'reveal.js/reveal.css';

const LAYOUTS = [
    ['title', 'Title'],
    ['title-bullets', 'Title + bullets'],
    ['two-column', 'Two columns'],
    ['quote', 'Quote'],
    ['section', 'Section heading'],
    ['blank', 'Blank']
];

const DEFAULT_THEME = {
    name: 'AETHER (default)',
    primary: '#3b82f6',
    secondary: '#d97757',
    background: '#191919',
    surface: '#222222',
    text: '#f2f2f2',
    headingFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
    font: 'Inter, ui-sans-serif, system-ui, sans-serif',
    radius: 12
};

function el(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.text !== undefined) node.textContent = options.text;
    if (options.title) node.title = options.title;
    if (options.attrs) {
        for (const [key, value] of Object.entries(options.attrs)) {
            node.setAttribute(key, value);
        }
    }
    for (const child of children) node.appendChild(child);
    if (typeof options.onClick === 'function') {
        node.addEventListener('click', event => {
            event.preventDefault();
            options.onClick();
        });
    }
    return node;
}

function svg(d, size = 15) {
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
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    node.appendChild(path);
    return node;
}

const GLYPHS = {
    add: 'M12 5v14M5 12h14',
    present: 'M3 5h18v11H3zM8 20h8M10 9l4 2-4 2z',
    pdf: 'M6 3h9l4 4v14H6zM15 3v4h4M9 13h6M9 17h4',
    undo: 'M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
    redo: 'M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
    trash: 'M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13M10 11v6M14 11v6'
};

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function safeImageUrl(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.href;
        if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(trimmed)) return trimmed;
        return '';
    } catch {
        return '';
    }
}

function safeCssColor(raw, fallback) {
    const val = String(raw || '').trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(val)) return val;
    if (/^rgba?\([^)]+\)$/.test(val)) return val;
    return fallback;
}

// ── Slide HTML renderer (used by canvas, thumbnails, present and PDF) ──────

function slideBodyHtml(slide) {
    const title = String(slide.title || '').trim();
    const subtitle = String(slide.subtitle || '').trim();
    const escTitle = escapeHtml(title);
    const escSubtitle = escapeHtml(subtitle);

    switch (slide.layout) {
        case 'title':
            return title || subtitle
                ? `<h1>${escTitle || 'Untitled slide'}</h1>${subtitle ? `<p class="s-sub">${escSubtitle}</p>` : ''}`
                : `<p class="s-empty">Empty title slide</p>`;
        case 'section':
            return `<h1 class="s-section">${escTitle || 'Section'}</h1>`;
        case 'quote': {
            const quoteText = String(slide.quote || title).trim();
            if (!quoteText && !slide.attribution) return `<p class="s-empty">Empty quote slide</p>`;
            return `<blockquote class="s-quote">&ldquo;${escapeHtml(quoteText)}&rdquo;</blockquote>`
                + (slide.attribution ? `<p class="s-attr">— ${escapeHtml(slide.attribution)}</p>` : '');
        }
        case 'two-column': {
            const left = Array.isArray(slide.left) ? slide.left : [];
            const right = Array.isArray(slide.right) ? slide.right : [];
            return `<h2>${escTitle || 'Two columns'}</h2><div class="s-cols"><ul class="s-list">${left.map(b => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`
                + `<ul class="s-list">${right.map(b => `<li>${escapeHtml(b)}</li>`).join('')}</ul></div>`;
        }
        case 'blank':
            return title ? `<h2>${escTitle}</h2>` : `<p class="s-empty">Blank slide</p>`;
        default: { // title-bullets
            const bullets = Array.isArray(slide.bullets) ? slide.bullets : [];
            if (!title && !subtitle && !bullets.length) return `<p class="s-empty">Empty slide</p>`;
            return `<h2>${escTitle || 'Untitled slide'}</h2>${subtitle ? `<p class="s-sub">${escSubtitle}</p>` : ''}`
                + `<ul class="s-list">${bullets.map(b => `<li>${escapeHtml(b)}</li>`).join('')}</ul>`;
        }
    }
}

function slideOuterHtml(slide, theme, extraClass = '') {
    const safeImg = safeImageUrl(slide.image);
    const image = safeImg
        ? `<div class="s-image" style="background-image:url('${escapeHtml(safeImg)}')"></div>`
        : '';
    const sp = safeCssColor(theme.primary, DEFAULT_THEME.primary);
    const ss = safeCssColor(theme.secondary, DEFAULT_THEME.secondary);
    const sb = safeCssColor(theme.background, DEFAULT_THEME.background);
    const ssr = safeCssColor(theme.surface, DEFAULT_THEME.surface);
    const st = safeCssColor(theme.text, DEFAULT_THEME.text);
    const radius = Number.isFinite(Number(theme.radius)) ? Number(theme.radius) : DEFAULT_THEME.radius;
    const layout = LAYOUTS.some(([k]) => k === slide.layout) ? slide.layout : 'title-bullets';

    return `<div class="s-slide s-${layout} ${extraClass}" style="
        --sp:${sp};--ss:${ss};--sb:${sb};--ssr:${ssr};
        --st:${st};--sf:${escapeHtml(theme.font || DEFAULT_THEME.font)};--shf:${escapeHtml(theme.headingFont || DEFAULT_THEME.headingFont)};--sr:${radius}px">
        <div class="s-accent"></div>${image}<div class="s-content">${slideBodyHtml(slide)}</div>
    </div>`;
}

const EDITOR_CSS = `
.slide-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--app-surface); font: 400 13px/1.4 var(--app-font); overflow: hidden; }
.slide-toolbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 7px 10px; border-bottom: 1px solid var(--app-border-soft); }
.slide-toolbar .sl-group { display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; flex-shrink: 0; }
.slide-toolbar .sl-group-label { color: var(--app-muted); font: 500 11px/1 var(--app-font); }
.slide-toolbar .sl-btn { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 10px; border: 1px solid var(--app-border-input); border-radius: var(--app-radius); background: var(--app-surface-2); color: var(--app-text-2); font: 500 12.5px/1 var(--app-font); cursor: pointer; white-space: nowrap; }
.slide-toolbar .sl-btn:hover { background: var(--app-surface-hover); }
.slide-toolbar .sl-btn:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.slide-toolbar .sl-btn.primary { color: var(--app-accent); }
.slide-toolbar .sl-btn.danger { color: var(--app-danger); }
.slide-toolbar .sl-select { height: 30px; padding: 0 8px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius-md); color: var(--app-text-2); font: 400 12.5px/1 var(--app-font); }
.slide-toolbar .sl-spacer { flex: 1 1 auto; min-width: 8px; }
.slide-main { display: flex; flex: 1; min-height: 0; overflow: hidden; }
.slide-thumbs { width: 204px; flex: none; overflow-y: auto; padding: 10px; border-right: 1px solid var(--app-border-soft); display: flex; flex-direction: column; gap: 8px; scrollbar-width: thin; scrollbar-color: var(--app-border-input) transparent; }
.slide-thumbs::-webkit-scrollbar, .slide-canvas-wrap::-webkit-scrollbar { width: 8px; height: 8px; }
.slide-thumbs::-webkit-scrollbar-track, .slide-canvas-wrap::-webkit-scrollbar-track { background: transparent; }
.slide-thumbs::-webkit-scrollbar-thumb, .slide-canvas-wrap::-webkit-scrollbar-thumb { background: rgba(255,255,255,.18); border-radius: 999px; }
.slide-thumbs::-webkit-scrollbar-thumb:hover, .slide-canvas-wrap::-webkit-scrollbar-thumb:hover { background: rgba(255,255,255,.3); }
.slide-thumb { position: relative; border: 1px solid var(--app-border-input); border-radius: var(--app-radius); background: var(--app-surface-2); padding: 4px; cursor: pointer; }
.slide-thumb.active { border-color: var(--app-accent); }
.slide-thumb.dragging { opacity: .45; }
.slide-thumb .drop-before { position: absolute; left: 2px; right: 2px; top: -5px; height: 3px; border-radius: 2px; background: var(--app-accent); display: none; }
.slide-thumb.drop-target .drop-before { display: block; }
.slide-thumb-frame { position: relative; width: 100%; aspect-ratio: 16/9; overflow: hidden; border-radius: 4px; background: var(--sb, #191919); }
.slide-thumb-frame .s-slide { position: absolute; left: 0; top: 0; width: 960px; height: 540px; transform-origin: top left; transform: scale(var(--thumb-scale, 0.18)); font-size: 16px; }
.slide-thumb .num { position: absolute; top: 9px; left: 20px; font: 600 10px/1 var(--app-font); color: #fff; background: rgba(25,25,25,.8); padding: 3px 6px; border-radius: 4px; z-index: 3; pointer-events: none; }
.slide-thumb .del { position: absolute; top: 8px; right: 8px; z-index: 3; width: 20px; height: 20px; display: none; align-items: center; justify-content: center; border: none; border-radius: 6px; background: rgba(25,25,25,.82); color: var(--app-danger); cursor: pointer; }
.slide-thumb:hover .del { display: inline-flex; }
.slide-canvas-wrap { flex: 1; min-width: 0; overflow: auto; display: flex; flex-direction: column; align-items: center; padding: 18px; gap: 12px; scrollbar-width: thin; scrollbar-color: var(--app-border-input) transparent; }
.slide-canvas { width: min(100%, 900px); }
.slide-canvas .s-slide { width: 100%; aspect-ratio: 16/9; box-shadow: 0 8px 30px rgba(0,0,0,.35); font-size: clamp(11px, 1.45vw, 16px); }
.slide-fields { width: min(100%, 900px); display: grid; grid-template-columns: 1fr 1fr; gap: 8px 10px; }
.slide-fields .full { grid-column: 1 / -1; }
.slide-fields label { font: 500 11px/1.4 var(--app-font); color: var(--app-muted); display: block; }
.slide-fields input, .slide-fields textarea, .slide-fields select { width: 100%; box-sizing: border-box; margin-top: 2px; padding: 7px 9px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius-md); color: var(--app-text-2); font: 400 12.5px/1.35 var(--app-font); }
.slide-fields textarea { resize: vertical; min-height: 58px; }
.slide-fields input:focus-visible, .slide-fields textarea:focus-visible, .slide-fields select:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 1px; }
/* The slide surface itself */
.s-slide { position: relative; overflow: hidden; display: flex; align-items: center; justify-content: center; background: var(--sb); color: var(--st); font-family: var(--sf); border-radius: 4px; }
.s-slide .s-accent { position: absolute; left: 0; top: 0; bottom: 0; width: 7px; background: linear-gradient(180deg, var(--sp), var(--ss)); }
.s-slide .s-image { position: absolute; inset: 0; background-size: cover; background-position: center; opacity: .35; }
.s-slide .s-content { position: relative; padding: 7% 8% 7% 9%; width: 100%; height: 100%; display: flex; flex-direction: column; justify-content: center; gap: 2%; box-sizing: border-box; }
.s-slide h1 { font-family: var(--shf); font-size: 3em; margin: 0 0 2%; color: var(--st); line-height: 1.12; }
.s-slide h1.s-section { font-size: 3.5em; }
.s-slide h2 { font-family: var(--shf); font-size: 2.1em; margin: 0 0 3%; color: var(--st); line-height: 1.2; }
.s-slide .s-sub { font-size: 1.3em; color: var(--st); opacity: .75; margin: 0; }
.s-slide .s-list { margin: 0; padding-left: 7%; font-size: 1.2em; line-height: 1.65; color: var(--st); }
.s-slide .s-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 6%; }
.s-slide .s-quote { font-size: 2.1em; margin: 0; font-style: italic; color: var(--st); line-height: 1.3; }
.s-slide .s-attr { margin-top: 4%; font-size: 1.2em; color: var(--sp); }
.s-slide .s-list li::marker { color: var(--sp); }
.s-slide .s-empty { margin: 0; font-size: 1.25em; color: var(--st); opacity: .45; }
.slide-thumb .s-slide .s-empty { font-size: 30px; }
@keyframes sl-flash { 0% { outline: 3px solid var(--app-accent); outline-offset: 2px; } 100% { outline: 3px solid transparent; } }
.slide-thumb.ws-flash .s-slide, .slide-canvas .s-slide.ws-flash { animation: sl-flash 1.8s ease-out 1; }
/* Present overlay */
.slide-present { position: fixed; inset: 0; z-index: 200; background: #000; display: flex; flex-direction: column; }
.slide-present .reveal-viewport { flex: 1; min-height: 0; }
.slide-present .present-bar { display: flex; align-items: center; gap: 12px; padding: 8px 14px; background: #101010; color: #eee; font: 400 12px/1.2 var(--app-font); }
.slide-present .present-bar button { padding: 6px 12px; background: #222; border: 1px solid #454545; border-radius: 8px; color: #eee; cursor: pointer; font: 400 12px/1 var(--app-font); }
.slide-present .present-bar .present-notes { flex: 1; text-align: center; color: #b6b6b6; }
.slide-present .reveal .s-slide { width: 100%; height: 100%; border-radius: 0; box-shadow: none; }
.slide-present .reveal .s-content { padding: 4% 6% 4% 7%; }
.slide-present .reveal { width: 100%; height: 100%; }
.slide-present .reveal .slides section { height: 100%; }
`;

function injectStyles() {
    if (document.getElementById('slides-editor-styles')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'vendor/workspace/slides.css';
    document.head.appendChild(link);
    const style = document.createElement('style');
    style.id = 'slides-editor-styles';
    style.textContent = EDITOR_CSS;
    document.head.appendChild(style);
}

// ── Editor ──────────────────────────────────────────────────────────────────

function createSlidesEditor({ container, file, ctx }) {
    injectStyles();
    container.replaceChildren();

    let destroyed = false;
    let content = {
        format: 'slides',
        theme: file.content?.theme ?? null,
        slides: (file.content?.slides || []).map(s => ({ ...s }))
    };
    let activeIndex = 0;
    let themes = [DEFAULT_THEME];
    let selectedTheme = DEFAULT_THEME;
    const undoStack = [];
    const redoStack = [];
    let presenting = null;

    const root = el('div', { className: 'slide-root' });
    const toolbar = el('div', { className: 'slide-toolbar' });
    const main = el('div', { className: 'slide-main' });
    const thumbs = el('div', { className: 'slide-thumbs' });
    const canvasWrap = el('div', { className: 'slide-canvas-wrap' });
    const canvas = el('div', { className: 'slide-canvas' });
    const fields = el('div', { className: 'slide-fields' });
    canvasWrap.append(canvas, fields);
    main.append(thumbs, canvasWrap);
    root.append(toolbar, main);
    container.appendChild(root);

    // ── Toolbar ─────────────────────────────────────────────────────────────

    const layoutSelect = el('select', { className: 'sl-select', attrs: { 'aria-label': 'Layout for new slide' } });
    for (const [value, label] of LAYOUTS) {
        const option = el('option', { text: label });
        option.value = value;
        layoutSelect.appendChild(option);
    }
    const themeSelect = el('select', { className: 'sl-select', attrs: { 'aria-label': 'Theme' } });

    const mkBtn = (label, title, glyph, onClick, cls = '') => {
        const button = el('button', { className: `sl-btn ${cls}`, title, onClick }, glyph ? [svg(GLYPHS[glyph])] : []);
        button.appendChild(document.createTextNode(label));
        return button;
    };

    const newSlideGroup = el('span', { className: 'sl-group' }, [
        el('span', { className: 'sl-group-label', text: 'New slide' }),
        layoutSelect,
        mkBtn('Add slide', 'Add a slide', 'add', () => addSlide(), 'primary')
    ]);
    const historyGroup = el('span', { className: 'sl-group' }, [
        mkBtn('Undo', 'Undo (Ctrl+Z)', 'undo', () => undo(), ''),
        mkBtn('Redo', 'Redo (Ctrl+Shift+Z)', 'redo', () => redo(), ''),
        mkBtn('Delete slide', 'Delete the current slide', 'trash', () => deleteSlide(), 'danger')
    ]);
    const themeGroup = el('span', { className: 'sl-group' }, [
        el('span', { className: 'sl-group-label', text: 'Theme' }),
        themeSelect
    ]);
    const exportGroup = el('span', { className: 'sl-group' }, [
        mkBtn('Present', 'Present with reveal.js', 'present', () => present()),
        mkBtn('PDF', 'Export PDF (print)', 'pdf', () => exportPDF())
    ]);

    toolbar.append(
        newSlideGroup,
        historyGroup,
        themeGroup,
        exportGroup
    );

    // ── State helpers ───────────────────────────────────────────────────────

    function snapshot() {
        undoStack.push(JSON.stringify(content));
        if (undoStack.length > 100) undoStack.shift();
        redoStack.length = 0;
    }

    function changed({ record = true } = {}) {
        if (record) snapshot();
        ctx.onChanged();
        render();
    }

    function addSlide() {
        const layout = layoutSelect.value || 'title-bullets';
        const slide = window.FilesCore.createSlide(layout, {});
        snapshot();
        content.slides.splice(activeIndex + 1, 0, slide);
        activeIndex = activeIndex + 1;
        changed({ record: false });
    }

    function deleteSlide() {
        if (content.slides.length <= 1) return ctx.toast('Cannot delete the only slide.');
        snapshot();
        content.slides.splice(activeIndex, 1);
        activeIndex = Math.min(activeIndex, content.slides.length - 1);
        changed({ record: false });
    }

    function undo() {
        if (!undoStack.length) return;
        redoStack.push(JSON.stringify(content));
        content = JSON.parse(undoStack.pop());
        activeIndex = Math.min(activeIndex, content.slides.length - 1);
        ctx.onChanged();
        render();
    }

    function redo() {
        if (!redoStack.length) return;
        undoStack.push(JSON.stringify(content));
        content = JSON.parse(redoStack.pop());
        activeIndex = Math.min(activeIndex, content.slides.length - 1);
        ctx.onChanged();
        render();
    }

    // ── Render ──────────────────────────────────────────────────────────────

    function updateThumbScales() {
        const frames = thumbs.querySelectorAll('.slide-thumb-frame');
        for (const frame of frames) {
            const w = frame.clientWidth;
            if (w > 0) frame.style.setProperty('--thumb-scale', String(w / 960));
        }
    }

    function render() {
        renderThumbs();
        renderCanvas();
        renderFields();
        requestAnimationFrame(updateThumbScales);
    }

    function renderThumbs() {
        thumbs.replaceChildren();
        content.slides.forEach((slide, index) => {
            const thumb = el('div', { className: 'slide-thumb' + (index === activeIndex ? ' active' : '') });
            thumb.dataset.slideId = slide.id;
            thumb.draggable = true;
            const num = el('span', { className: 'num', text: String(index + 1) });
            const frame = el('div', { className: 'slide-thumb-frame' });
            frame.innerHTML = slideOuterHtml(slide, selectedTheme);
            const del = el('button', {
                className: 'del',
                title: 'Delete slide',
                onClick: () => {
                    activeIndex = index;
                    deleteSlide();
                }
            });
            del.appendChild(svg(GLYPHS.trash, 10));
            const dropMarker = el('div', { className: 'drop-before' });
            thumb.append(dropMarker, num, del, frame);

            thumb.addEventListener('click', () => {
                activeIndex = index;
                render();
            });
            thumb.addEventListener('dragstart', event => {
                thumb.classList.add('dragging');
                event.dataTransfer.setData('text/plain', String(index));
                event.dataTransfer.effectAllowed = 'move';
            });
            thumb.addEventListener('dragend', () => thumb.classList.remove('dragging'));
            thumb.addEventListener('dragover', event => {
                event.preventDefault();
                thumb.classList.add('drop-target');
            });
            thumb.addEventListener('dragleave', () => thumb.classList.remove('drop-target'));
            thumb.addEventListener('drop', event => {
                event.preventDefault();
                thumb.classList.remove('drop-target');
                const from = Number(event.dataTransfer.getData('text/plain'));
                const to = index;
                if (!Number.isInteger(from) || from === to) return;
                snapshot();
                const [moved] = content.slides.splice(from, 1);
                content.slides.splice(to, 0, moved);
                activeIndex = to;
                changed({ record: false });
            });
            thumbs.appendChild(thumb);
        });
    }

    function renderCanvas() {
        const slide = content.slides[activeIndex];
        canvas.innerHTML = slide ? slideOuterHtml(slide, selectedTheme) : '';
    }

    function renderFields() {
        const slide = content.slides[activeIndex];
        fields.replaceChildren();
        if (!slide) return;

        const bindText = (label, key, { full = false, textarea = false } = {}) => {
            const wrap = el('div', { className: full ? 'full' : '' });
            const labelEl = el('label', { text: label });
            const input = el(textarea ? 'textarea' : 'input', {
                attrs: textarea ? {} : { type: 'text' }
            });
            input.value = Array.isArray(slide[key]) ? slide[key].join('\n') : (slide[key] || '');
            let fieldSnapshotted = false;
            input.addEventListener('focus', () => {
                fieldSnapshotted = false;
            });
            input.addEventListener('input', () => {
                if (!fieldSnapshotted) {
                    snapshot();
                    fieldSnapshotted = true;
                }
                const value = textarea || Array.isArray(slide[key])
                    ? input.value.split('\n').filter(line => line.trim().length)
                    : input.value;
                slide[key] = value;
                ctx.onChanged();
                renderCanvas();
                renderThumbs();
                requestAnimationFrame(updateThumbScales);
            });
            wrap.append(labelEl, input);
            fields.appendChild(wrap);
            return input;
        };

        const layoutWrap = el('div');
        layoutWrap.appendChild(el('label', { text: 'Current slide layout' }));
        const layoutSel = el('select');
        for (const [value, label] of LAYOUTS) {
            const option = el('option', { text: label });
            option.value = value;
            layoutSel.appendChild(option);
        }
        layoutSel.value = slide.layout || 'title-bullets';
        layoutSel.addEventListener('change', () => {
            snapshot();
            slide.layout = layoutSel.value;
            changed({ record: false });
        });
        layoutWrap.appendChild(layoutSel);
        fields.appendChild(layoutWrap);

        bindText('Title', 'title', { full: true });
        bindText('Subtitle', 'subtitle');
        const needs = (key) => ['title-bullets', 'blank'].includes(slide.layout) ? 'bullets' : key;
        bindText('Bullets (one per line)', needs('bullets'), { full: true, textarea: true });
        if (slide.layout === 'two-column') {
            bindText('Left column', 'left', { textarea: true });
            bindText('Right column', 'right', { textarea: true });
        }
        if (slide.layout === 'quote') {
            bindText('Quote', 'quote', { full: true, textarea: true });
            bindText('Attribution', 'attribution');
        }
        bindText('Image URL (background)', 'image');
        bindText('Speaker notes', 'notes', { full: true, textarea: true });
    }

    const resizeObserver = typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => updateThumbScales())
        : null;
    resizeObserver?.observe(thumbs);

    // ── Themes (from the saved design system) ───────────────────────────────

    async function loadThemes() {
        try {
            const response = await fetch('/api/store/settings');
            const data = await response.json();
            if (destroyed) return;
            const setting = data.settings?.['aether-design-systems'];
            const systems = Array.isArray(setting?.systems) ? setting.systems : [];
            themes = [DEFAULT_THEME, ...systems.map(system => ({
                name: system.name,
                primary: system.primary,
                secondary: system.secondary,
                background: system.background,
                surface: system.surface,
                text: system.text,
                headingFont: system.headingFont,
                font: system.font,
                radius: system.radius
            }))];
        } catch {
            if (destroyed) return;
            themes = [DEFAULT_THEME];
        }
        themeSelect.replaceChildren();
        themes.forEach((theme, index) => {
            const option = el('option', { text: theme.name });
            option.value = String(index);
            themeSelect.appendChild(option);
        });
        const savedIndex = themes.findIndex(t => t.name === content.theme);
        themeSelect.value = String(savedIndex >= 0 ? savedIndex : 0);
        selectedTheme = themes[savedIndex >= 0 ? savedIndex : 0] || DEFAULT_THEME;
        themeSelect.onchange = () => {
            const index = Number(themeSelect.value) || 0;
            selectedTheme = themes[index] || DEFAULT_THEME;
            content.theme = index === 0 ? null : selectedTheme.name;
            ctx.onChanged();
            render();
        };
        render();
    }
    loadThemes();

    // ── Present mode (reveal.js) ────────────────────────────────────────────

    function present() {
        const overlay = el('div', { className: 'slide-present' });
        const deckHost = el('div', { className: 'reveal' });
        const slidesRoot = el('div', { className: 'slides' });
        for (const slide of content.slides) {
            const section = el('section');
            section.innerHTML = slideOuterHtml(slide, selectedTheme);
            section.dataset.notes = slide.notes || '';
            slidesRoot.appendChild(section);
        }
        deckHost.appendChild(slidesRoot);
        const bar = el('div', { className: 'present-bar' });
        const noteEl = el('span', { className: 'present-notes', text: '' });
        const closeBtn = el('button', { text: 'Exit (Esc)', onClick: closePresent });
        const nextBtn = el('button', { text: 'Next →' });
        const prevBtn = el('button', { text: '← Previous' });
        bar.append(prevBtn, nextBtn, noteEl, closeBtn);
        overlay.append(deckHost, bar);
        document.body.appendChild(overlay);

        let deck = null;
        try {
            deck = new Reveal(deckHost, {
                embedded: false,
                hash: false,
                width: 960,
                height: 540,
                margin: 0,
                controls: true,
                progress: true,
                keyboard: { 27: () => closePresent() }
            });
            deck.initialize().then(() => {
                if (!destroyed) updateNotes();
            }).catch(error => ctx.toast(`Present mode failed: ${error.message}`));
        } catch (error) {
            ctx.toast(`Present mode failed: ${error.message}`);
            closePresent();
            return;
        }
        presenting = { deck, overlay, close: closePresent };

        function updateNotes() {
            const index = deck?.getState()?.indexh ?? 0;
            const slide = content.slides[index];
            noteEl.textContent = slide?.notes ? `Notes: ${slide.notes}` : 'No notes on this slide';
        }
        function closePresent() {
            if (presenting?.deck) {
                try { presenting.deck.destroy(); } catch { /* best effort */ }
            }
            presenting = null;
            overlay.remove();
        }
        nextBtn.addEventListener('click', () => deck?.next());
        prevBtn.addEventListener('click', () => deck?.prev());
        deckHost.addEventListener('slidechanged', updateNotes);
    }

    // ── PDF export (reveal print-pdf in an iframe) ──────────────────────────

    function exportPDF() {
        const iframe = document.createElement('iframe');
        iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            iframe.remove();
        };
        iframe.onload = () => {
            if (destroyed) return cleanup();
            setTimeout(() => {
                try {
                    iframe.contentWindow.focus();
                    iframe.contentWindow.print();
                } finally {
                    setTimeout(cleanup, 60000);
                }
            }, 400);
        };
        document.body.appendChild(iframe);
        const sections = content.slides.map(slide =>
            `<section data-notes="${escapeHtml(slide.notes || '')}">${slideOuterHtml(slide, selectedTheme)}</section>`
        ).join('\n');
        const doc = iframe.contentDocument;
        doc.open();
        doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(file.title || 'Slides')}</title>
<link rel="stylesheet" href="/vendor/workspace/slides.css">
<style>
    @media print { @page { size: A4 landscape; margin: 0; } html, body { background: #fff; } }
    .reveal, .reveal .slides, .reveal .slides section { width: 100% !important; height: 100% !important; position: absolute !important; }
    .reveal .slides section { page-break-after: always; break-after: page; display: block !important; }
    .reveal .s-slide { width: 100vw; height: 100vh; border-radius: 0; }
</style></head>
<body><div class="reveal"><div class="slides">${sections}</div></div></body></html>`);
        doc.close();
    }

    // ── Keyboard shortcuts ──────────────────────────────────────────────────

    function keydown(event) {
        if (presenting || event.defaultPrevented) return;
        const tag = event.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            undo();
        } else if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'z') {
            event.preventDefault();
            redo();
        }
    }
    container.addEventListener('keydown', keydown);

    render();

    // ── Contract ────────────────────────────────────────────────────────────

    return {
        getContent() {
            return { format: 'slides', theme: content.theme, slides: content.slides };
        },
        applyEdit(next) {
            if (!next || !Array.isArray(next.slides) || !next.slides.length) return false;
            snapshot();
            content = {
                format: 'slides',
                theme: next.theme ?? null,
                slides: next.slides.map(s => ({ ...s }))
            };
            activeIndex = Math.min(activeIndex, content.slides.length - 1);
            ctx.onChanged();
            render();
            return true;
        },
        highlight(anchors) {
            const ids = new Set((Array.isArray(anchors) ? anchors : [])
                .filter(a => a?.kind === 'slide').map(a => a.id));
            if (!ids.size) return;
            const first = [...thumbs.children].find(t => ids.has(t.dataset.slideId));
            if (first) {
                const nextIndex = content.slides.findIndex(s => s.id === first.dataset.slideId);
                if (nextIndex >= 0 && nextIndex !== activeIndex) {
                    activeIndex = nextIndex;
                    render();
                }
            }
            for (const thumb of thumbs.children) {
                if (ids.has(thumb.dataset.slideId)) {
                    thumb.classList.remove('ws-flash');
                    void thumb.offsetWidth;
                    thumb.classList.add('ws-flash');
                }
            }
            const target = [...thumbs.children].find(t => ids.has(t.dataset.slideId));
            target?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        },
        focus() {
            container.focus();
        },
        destroy() {
            destroyed = true;
            resizeObserver?.disconnect();
            presenting?.close?.();
            container.removeEventListener('keydown', keydown);
        }
    };
}

if (typeof window !== 'undefined' && window.Workspace && window.Workspace.registerEditor) {
    window.Workspace.registerEditor('slides', createSlidesEditor);
}