// Design editor: GrapesJS core (BSD-3-Clause) — no Studio SDK. Vanilla JS.
//
// Sandboxed canvas (GrapesJS renders inside its own iframe), click-to-select,
// a property panel (traits + style manager), device widths, the saved design
// system applied as canvas CSS, HTML export, AI ops from files-core
// (set_text / set_style / add_block / delete_component / set_attribute).
//
// Contract: load at construction, getContent(), applyEdit(content) rebuilds
// the component tree, highlight selects AI-touched components.

import grapesjs from 'grapesjs';
import 'grapesjs/dist/css/grapes.min.css';

function el(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.text !== undefined) node.textContent = options.text;
    if (options.title) node.title = options.title;
    for (const child of children) node.appendChild(child);
    if (typeof options.onClick === 'function') {
        node.addEventListener('click', event => {
            event.preventDefault();
            options.onClick();
        });
    }
    return node;
}

const DEFAULT_SYSTEM = {
    name: 'AETHER (default)',
    primary: '#3b82f6',
    secondary: '#d97757',
    background: '#ffffff',
    surface: '#f5f5f5',
    text: '#1f2937',
    font: 'Inter, ui-sans-serif, system-ui, sans-serif',
    headingFont: 'Inter, ui-sans-serif, system-ui, sans-serif',
    radius: 10,
    spacing: 16
};

function safeCssColor(raw, fallback) {
    const val = String(raw || '').trim();
    if (/^#[0-9a-fA-F]{3,8}$/.test(val)) return val;
    if (/^rgba?\([^)]+\)$/.test(val)) return val;
    return fallback;
}

function safeCssFont(raw, fallback) {
    const val = String(raw || '').trim();
    if (!val || /[;{}<>]/.test(val)) return fallback;
    return val;
}

function safePx(raw, fallback) {
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 && n <= 200 ? n : fallback;
}

function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function systemCss(system) {
    const sp = safeCssColor(system.primary, DEFAULT_SYSTEM.primary);
    const ss = safeCssColor(system.secondary, DEFAULT_SYSTEM.secondary);
    const sb = safeCssColor(system.background, DEFAULT_SYSTEM.background);
    const ssr = safeCssColor(system.surface, DEFAULT_SYSTEM.surface);
    const st = safeCssColor(system.text, DEFAULT_SYSTEM.text);
    const sf = safeCssFont(system.font, DEFAULT_SYSTEM.font);
    const shf = safeCssFont(system.headingFont, DEFAULT_SYSTEM.headingFont);
    const sr = safePx(system.radius, DEFAULT_SYSTEM.radius);
    const sg = safePx(system.spacing, DEFAULT_SYSTEM.spacing);

    return `:root { --sp: ${sp}; --ss: ${ss}; --sb: ${sb};
        --ssr: ${ssr}; --st: ${st}; --sf: ${sf}; --shf: ${shf};
        --sr: ${sr}px; --sg: ${sg}px; }
        body { margin: 0; background: var(--sb); color: var(--st); font-family: var(--sf); line-height: 1.55; }
        h1, h2, h3 { font-family: var(--shf); color: var(--st); margin: 0 0 .5em; }
        h1 { font-size: 36px; } h2 { font-size: 28px; } h3 { font-size: 22px; }
        p { margin: 0 0 1em; }
        a { color: var(--sp); }`;
}

const EDITOR_CSS = `
.design-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--app-surface); }
.design-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-bottom: 1px solid var(--app-border-soft); }
.design-btn { display: inline-flex; align-items: center; padding: 7px 13px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius); color: var(--app-text-2); font: 500 13px/1.2 var(--app-font); cursor: pointer; }
.design-btn:hover { background: var(--app-surface-hover); }
.design-btn:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.design-btn.accent { color: var(--app-accent); }
.design-legend { margin-left: auto; color: var(--app-muted); font-size: 11.5px; }
.design-select { height: 30px; padding: 0 8px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius-md); color: var(--app-text-2); font: 400 12.5px/1 var(--app-font); }
.design-body { flex: 1; min-height: 0; display: flex; }
.design-editor { flex: 1; min-width: 0; }
.design-body .gjs-editor { height: 100%; background: var(--app-surface); }
.design-body .gjs-one-bg { background-color: var(--app-surface-2) !important; }
.design-body .gjs-two-color { color: var(--app-text-2) !important; }
.design-body .gjs-three-background { background-color: var(--app-surface-hover) !important; }
.design-body .gjs-four-color, .design-body .gjs-four-color-h:hover { color: var(--app-accent) !important; }
.design-body .gjs-sm-sector .gjs-sm-properties, .design-body .gjs-clm-tags { background: var(--app-surface-2); }
.design-body .gjs-field, .design-body input, .design-body select, .design-body textarea {
    background: var(--app-surface); border: 1px solid var(--app-border-input); color: var(--app-text-2); border-radius: 6px;
}
.design-body .gjs-pn-panels { border-color: var(--app-border-soft); }
.design-body .gjs-pn-panel { background: var(--app-surface-2); padding: 4px; }
.design-body .gjs-sm-sector-title, .design-body .gjs-clm-header, .design-body .gjs-layer-title { color: var(--app-text-2); }
.design-body .gjs-block { color: var(--app-text-2); border: 1px solid var(--app-border-soft); }
.design-body .gjs-block:hover { border-color: var(--app-accent); }
.design-body .gjs-block__media { color: var(--app-muted); }
@keyframes dz-flash { 0% { box-shadow: 0 0 0 3px var(--app-accent); } 100% { box-shadow: 0 0 0 0 transparent; } }
.design-flash { animation: dz-flash 1.8s ease-out 1; }
`;

function injectStyles() {
    if (document.getElementById('design-editor-styles')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'vendor/workspace/design.css';
    document.head.appendChild(link);
    const style = document.createElement('style');
    style.id = 'design-editor-styles';
    style.textContent = EDITOR_CSS;
    document.head.appendChild(style);
}

// files-core component tree -> GrapesJS components (children of the wrapper).
function treeToComponents(tree) {
    const root = tree?.pages?.[0]?.component || {};
    const children = Array.isArray(root.components) ? root.components : [];
    return children.map(node => ({
        ...node,
        components: Array.isArray(node.components) ? node.components : undefined
    }));
}

const BLOCK_DEFS = [
    { id: 'section', label: 'Section', attributes: { class: 'gjs-block-section' }, content: { type: 'default', tagName: 'section', style: { padding: 'var(--sg) 0' }, components: [{ type: 'textnode', content: 'New section' }] } },
    { id: 'heading', label: 'Heading', attributes: { class: 'gjs-block-section' }, content: { type: 'text', tagName: 'h2', components: [{ type: 'textnode', content: 'Heading' }] } },
    { id: 'paragraph', label: 'Text', attributes: { class: 'gjs-block-section' }, content: { type: 'text', tagName: 'p', components: [{ type: 'textnode', content: 'A paragraph of text.' }] } },
    { id: 'button', label: 'Button', attributes: { class: 'gjs-block-section' }, content: { type: 'text', tagName: 'button', style: { 'background-color': 'var(--sp)', color: '#ffffff', border: 'none', padding: '10px 18px', 'border-radius': 'var(--sr)', 'font-size': '15px' }, components: [{ type: 'textnode', content: 'Click me' }] } },
    { id: 'image', label: 'Image', attributes: { class: 'gjs-block-section' }, content: { type: 'image', tagName: 'img', attributes: { src: '' }, style: { 'max-width': '100%' } } },
    { id: 'divider', label: 'Divider', attributes: { class: 'gjs-block-section' }, content: { type: 'default', tagName: 'hr', style: { border: 'none', 'border-top': '1px solid #ddd', margin: 'var(--sg) 0' } } }
];

function createDesignEditor({ container, file, ctx }) {
    injectStyles();
    container.replaceChildren();
    const root = el('div', { className: 'design-root' });
    const tools = el('div', { className: 'design-tools' });
    const body = el('div', { className: 'design-body' });
    const editorHost = el('div', { className: 'design-editor' });
    body.appendChild(editorHost);
    root.append(tools, body);
    container.appendChild(root);

    let destroyed = false;
    let system = DEFAULT_SYSTEM;
    let systemsCache = [];
    let currentThemeName = file.content?.theme || null;
    let aiSnapshot = null;

    // ── Init GrapesJS ───────────────────────────────────────────────────────

    const editor = grapesjs.init({
        container: editorHost,
        height: '100%',
        fromElement: false,
        storageManager: false,
        showOffsets: true,
        noticeOnUnload: false,
        deviceManager: {
            devices: [
                { name: 'Desktop', width: '' },
                { name: 'Tablet', width: '820px', widthMedia: '992px' },
                { name: 'Mobile', width: '390px', widthMedia: '480px' }
            ]
        },
        blockManager: { blocks: BLOCK_DEFS },
        styleManager: {
            sectors: [
                { name: 'Dimension', buildProps: ['width', 'min-width', 'max-width', 'height', 'padding', 'margin'] },
                { name: 'Typography', buildProps: ['font-family', 'font-size', 'font-weight', 'color', 'text-align', 'text-decoration', 'line-height'] },
                { name: 'Decorations', buildProps: ['background-color', 'border-radius', 'border', 'box-shadow'] },
                { name: 'Extra', buildProps: ['opacity', 'transition', 'cursor'], properties: [
                    { property: 'transition', type: 'integer' }
                ] }
            ]
        },
        selectorManager: { componentFirst: true }
    });

    const initialChildren = treeToComponents(file.content);
    if (initialChildren.length) editor.setComponents(initialChildren);
    try { editor.runCommand('core:open-blocks'); } catch { /* cosmetic */ }

    // ── Toolbar ────────────────────────────────────────────────────────────

    const themeSelect = el('select', { className: 'design-select', attrs: { 'aria-label': 'Design system' } });

    const mkBtn = (label, title, onClick, cls = '') =>
        el('button', { className: `design-btn ${cls}`, title, text: label, onClick });

    tools.append(
        el('span', { className: 'design-legend', text: 'Click to select · edit properties on the right' }),
        el('span', { text: 'Design system', attrs: { style: 'color:var(--app-muted);font-size:12px' } }),
        themeSelect,
        mkBtn('Outline', 'Toggle component outline', () => editor.runCommand('core:component-outline')),
        mkBtn('Preview', 'Preview without editor chrome', () => {
            const active = editor.Canvas.getBody().classList.contains('preview');
            if (active) editor.stopCommand('core:preview');
            else editor.runCommand('core:preview');
        }),
        mkBtn('Export HTML', 'Download the page as a standalone HTML file', () => exportHTML()),
        mkBtn('Ask AI', 'Quote the selected component into the chat', () => askAI()),
        mkBtn('Undo AI edit', 'Revert the last AI edit', () => undoAiEdit(), 'accent')
    );

    const undoBtn = tools.querySelector('.design-btn.accent');
    function renderStatus() {
        undoBtn.style.display = aiSnapshot ? '' : 'none';
    }
    renderStatus();

    function exportHTML() {
        const css = editor.getCss();
        const html = editor.getHtml();
        const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(file.title || 'Design')}</title>
<style>${systemCss(system)}</style>
<style>${css}</style>
</head>
<body>
${html}
</body>
</html>`;
        const blob = new Blob([page], { type: 'text/html' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'design.html';
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        ctx.toast('Exported HTML');
    }

    function askAI() {
        const selected = editor.getSelected();
        if (!selected) { ctx.toast('Select a component first.'); return; }
        const tag = selected.get('tagName') || selected.get('type') || 'component';
        const text = (selected.toHTML ? selected.toHTML() : '').replace(/\s+/g, ' ').slice(0, 700);
        ctx.askAI(`<${tag}> ${text}`);
    }

    function treeFromEditor() {
        const wrapper = editor.DomComponents.getWrapper();
        const json = JSON.parse(JSON.stringify(wrapper.toJSON()));
        const children = Array.isArray(json.components) ? json.components : [];
        return {
            format: 'grapesjs',
            pages: [{ id: 'page-1', component: { type: 'wrapper', components: children }, styles: {} }],
            theme: currentThemeName
        };
    }

    function undoAiEdit() {
        if (!aiSnapshot) { ctx.toast('No AI edit to undo.'); return; }
        const prev = aiSnapshot;
        aiSnapshot = null;
        editor.setComponents(treeToComponents(prev));
        currentThemeName = prev.theme || null;
        themeSelect.value = currentThemeName || '';
        applyThemeByName(currentThemeName || '', { notify: false });
        renderStatus();
        ctx.onChanged();
    }

    // ── Design system application ──────────────────────────────────────────

    function applySystemToCanvas() {
        if (destroyed) return;
        try {
            const head = editor.Canvas.getDocument()?.head;
            if (!head) return;
            let style = head.querySelector('#design-system-style');
            if (!style) {
                style = editor.Canvas.getDocument().createElement('style');
                style.id = 'design-system-style';
                head.appendChild(style);
            }
            style.textContent = systemCss(system);
        } catch (error) {
            console.warn('[design-editor] canvas style failed:', error);
        }
    }

    function populateThemeSelect(systems) {
        themeSelect.replaceChildren();
        const defaultOption = el('option', { text: DEFAULT_SYSTEM.name });
        defaultOption.value = '';
        themeSelect.appendChild(defaultOption);
        for (const sys of systems) {
            const option = el('option', { text: sys.name });
            option.value = sys.name;
            themeSelect.appendChild(option);
        }
        const match = systems.find(s => s.name === currentThemeName);
        system = match ? { ...DEFAULT_SYSTEM, ...match } : DEFAULT_SYSTEM;
        themeSelect.value = match ? match.name : '';
    }

    async function fetchSystems() {
        const response = await fetch('/api/store/settings');
        const data = await response.json();
        const setting = data.settings?.['aether-design-systems'];
        return Array.isArray(setting?.systems) ? setting.systems : [];
    }

    async function loadSystems() {
        try {
            const systems = await fetchSystems();
            if (destroyed) return;
            systemsCache = systems;
            populateThemeSelect(systems);
            applySystemToCanvas();
        } catch {
            if (!destroyed) themeSelect.value = '';
        }
    }
    loadSystems();

    async function applyThemeByName(name, { notify = true } = {}) {
        if (!name) {
            system = DEFAULT_SYSTEM;
            currentThemeName = null;
        } else {
            let match = systemsCache.find(s => s.name === name);
            if (!match) {
                try {
                    const systems = await fetchSystems();
                    if (destroyed) return;
                    systemsCache = systems;
                    match = systems.find(s => s.name === name);
                } catch { /* keep current */ }
            }
            if (match) {
                system = { ...DEFAULT_SYSTEM, ...match };
                currentThemeName = name;
            }
        }
        applySystemToCanvas();
        if (notify) ctx.onChanged();
    }

    themeSelect.addEventListener('change', () => {
        applyThemeByName(themeSelect.value, { notify: true });
    });

    // ── Canvas ready: apply system CSS once the iframe exists ───────────────

    let pollStopTimer = null;
    const canvasPoll = setInterval(() => {
        if (destroyed) {
            clearInterval(canvasPoll);
            return;
        }
        try {
            if (editor.Canvas.getDocument()?.head) {
                applySystemToCanvas();
                clearInterval(canvasPoll);
                clearTimeout(pollStopTimer);
            }
        } catch { /* not ready */ }
    }, 300);
    pollStopTimer = setTimeout(() => clearInterval(canvasPoll), 10000);

    // ── Change tracking (autosave) ─────────────────────────────────────────

    editor.on('update', () => {
        if (!destroyed) ctx.onChanged();
    });

    function findComponentById(id) {
        let found = null;
        function walk(component) {
            if (found || !component) return;
            if (component.getId() === id) { found = component; return; }
            component.components().forEach(child => walk(child));
        }
        editor.DomComponents.getComponents().forEach(component => walk(component));
        return found;
    }

    return {
        getContent() {
            return treeFromEditor();
        },
        applyEdit(content) {
            try {
                aiSnapshot = treeFromEditor();
                editor.setComponents(treeToComponents(content));
                if (content.theme !== undefined) {
                    currentThemeName = content.theme || null;
                    themeSelect.value = currentThemeName || '';
                    applyThemeByName(currentThemeName || '', { notify: false });
                }
                renderStatus();
                ctx.onChanged();
                return true;
            } catch (error) {
                console.error('[design-editor] applyEdit failed:', error);
                return false;
            }
        },
        highlight(anchors) {
            const ids = (Array.isArray(anchors) ? anchors : [])
                .filter(a => a?.kind === 'component').map(a => a.id);
            if (!ids.length) return;
            for (const id of ids) {
                const component = findComponentById(id);
                const elNode = component?.getView?.()?.el;
                if (elNode) {
                    elNode.classList.add('design-flash');
                    setTimeout(() => elNode.classList.remove('design-flash'), 2000);
                    elNode.scrollIntoView({ block: 'center', behavior: 'smooth' });
                    editor.select(component);
                }
            }
        },
        focus() {
            editorHost.focus?.();
        },
        destroy() {
            destroyed = true;
            clearInterval(canvasPoll);
            clearTimeout(pollStopTimer);
            try { editor.destroy(); } catch { /* best effort */ }
        }
    };
}

if (typeof window !== 'undefined' && window.Workspace && window.Workspace.registerEditor) {
    window.Workspace.registerEditor('design', createDesignEditor);
}