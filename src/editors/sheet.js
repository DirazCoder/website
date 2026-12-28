// Sheet editor: FortuneSheet (MIT) + @corbe30/fortune-excel (MIT) bundle.
// React is bundled here (and in the whiteboard bundle) only — everywhere else
// stays vanilla.
//
// Contract: load at construction, getContent() returns the file JSON,
// applyEdit(content) swaps sheet data atomically with a one-click undo
// (FortuneSheet's programmatic updateSheet is not in its internal undo stack,
// so an AI edit keeps a snapshot and the toolbar exposes one-step Undo),
// highlight scrolls to and selects AI-touched cells.

import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Workbook } from '@fortune-sheet/react';
import { transformExcelToFortune, transformFortuneToExcel } from '@corbe30/fortune-excel';
import '@fortune-sheet/react/dist/index.css';

const FORMULA_TINT = 'rgba(59, 130, 246, 0.14)';

function el(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) node.className = options.className;
    if (options.text !== undefined) node.textContent = options.text;
    if (options.title) node.title = options.title;
    for (const child of children) node.appendChild(child);
    if (typeof options.onClick === 'function') node.addEventListener('click', event => { event.preventDefault(); options.onClick(); });
    return node;
}

// Storage model ⇄ FortuneSheet live model. Storage keeps sparse celldata.
function toStorageSheets(liveSheets, api) {
    return (Array.isArray(liveSheets) ? liveSheets : []).map(sheet => {
        let celldata = Array.isArray(sheet.celldata) ? sheet.celldata : [];
        if (api && api.dataToCelldata && Array.isArray(sheet.data) && sheet.data.length) {
            try {
                const converted = api.dataToCelldata(sheet.data, sheet.row || 100, sheet.column || 26);
                if (Array.isArray(converted) && converted.length >= celldata.length) celldata = converted;
            } catch { /* fall back to celldata */ }
        }
        const out = {
            name: sheet.name,
            celldata: celldata.filter(cell => cell && cell.v !== undefined && cell.v !== null),
            config: sheet.config && typeof sheet.config === 'object' ? sheet.config : {},
            order: Number(sheet.order) || 0,
            status: Number(sheet.status) || 1
        };
        if (sheet.frozen) out.frozen = sheet.frozen;
        if (sheet.zoomRatio !== undefined) out.zoomRatio = sheet.zoomRatio;
        return out;
    });
}

function storageToLive(sheets, activeName) {
    return (Array.isArray(sheets) ? sheets : []).map((sheet, index) => ({
        name: sheet.name,
        celldata: Array.isArray(sheet.celldata) ? sheet.celldata : [],
        config: sheet.config || {},
        order: Number(sheet.order ?? index),
        status: sheet.name === activeName || (!activeName && index === 0) ? 1 : 0,
        frozen: sheet.frozen,
        zoomRatio: sheet.zoomRatio
    }));
}

// Light tint on formula cells that have no explicit background: input cells
// look different from calculated ones.
function tintFormulas(sheets) {
    for (const sheet of sheets) {
        for (const cell of Array.isArray(sheet.celldata) ? sheet.celldata : []) {
            const v = cell?.v;
            if (v && typeof v === 'object' && v.f && !v.bg) v.bg = FORMULA_TINT;
        }
    }
    return sheets;
}

// ── React app ───────────────────────────────────────────────────────────────

function SheetApp({ initial, initialActive, host, fileId, version }) {
    const [sheets, setSheets] = useState(() => tintFormulas(storageToLive(initial, initialActive)));
    const [remountKey, setRemountKey] = useState(0);
    const [aiUndoAvailable, setAiUndoAvailable] = useState(() => host.hasAiUndo());
    const ref = useRef(null);
    const latestRef = useRef(sheets);
    latestRef.current = sheets;
    const fileInput = useRef(null);

    const notifyChanged = () => {
        host.markDirty();
    };

    // Publish the live state so the wrapper can read it (getContent).
    // Carries this instance's version so the wrapper can ignore stale
    // registrations from an unmounting app during AI-edit remounts.
    useEffect(() => {
        host.registerLive(version, latestRef.current, ref.current);
    });

    // Stored celldata formulas are not auto-computed by the React package
    // (its forceCalculation setting is unused); run the calc engine once
    // mounted and again after imports / AI-edit remounts.
    useEffect(() => {
        const timer = setTimeout(() => {
            try { ref.current?.calculateFormula?.(); } catch { /* best effort */ }
        }, 120);
        return () => clearTimeout(timer);
    }, [remountKey, version]);

    const handleChange = (data) => {
        if (!Array.isArray(data)) return;
        setSheets(data);
        notifyChanged();
    };

    const importFile = (file) => {
        if (!file) return;
        transformExcelToFortune(file, setSheets, setRemountKey, ref)
            .then(() => {
                host.toast(`Imported ${file.name}`);
                // transformExcelToFortune replaces the sheets; notify + let onChange/save run
                setTimeout(notifyChanged, 50);
            })
            .catch(error => host.toast(`Could not import: ${error.message}`));
    };

    const exportAs = async (fileType) => {
        try {
            await transformFortuneToExcel(ref, fileType, true);
            host.toast(fileType === 'xlsx' ? 'Exported as .xlsx' : 'Exported as .csv');
        } catch (error) {
            console.error('[sheet-editor] export failed:', error);
            host.toast(`Export failed: ${error.message}`);
        }
    };

    const askAI = () => {
        const api = ref.current;
        const selection = api?.getSelection?.()?.[0];
        if (!selection || selection.row?.[0] === undefined) { host.toast('Select a cell first.'); return; }
        const sheetName = (api.getAllSheets?.().find(sh => sh.status === 1) || {}).name || 'Sheet1';
        const r = selection.row[0], c = selection.column?.[0] ?? 0;
        let col = '';
        let n = c;
        do { col = String.fromCharCode(65 + (n % 26)) + col; n = Math.floor(n / 26) - 1; } while (n >= 0);
        const value = api.getCellValue(r, c);
        host.askAI(`${sheetName}!${col}${r + 1} = ${JSON.stringify(value ?? null)}`);
    };

    const undoAiEdit = () => {
        host.undoAiEdit();
        setAiUndoAvailable(host.hasAiUndo());
    };

    return React.createElement(React.Fragment, null,
        fileInput.current,
        React.createElement('div', { className: 'sheet-tools' },
            React.createElement('label', { className: 'sheet-btn', title: 'Import .xlsx or .csv' },
                'Import',
                React.createElement('input', {
                    type: 'file', accept: '.xlsx,.csv',
                    style: { display: 'none' },
                    onChange: event => importFile(event.target.files?.[0])
                })
            ),
            React.createElement('button', { className: 'sheet-btn', onClick: () => exportAs('xlsx') }, 'Export .xlsx'),
            React.createElement('button', { className: 'sheet-btn', onClick: () => exportAs('csv') }, 'Export .csv'),
            aiUndoAvailable && React.createElement('button', { className: 'sheet-btn sheet-btn-accent', onClick: undoAiEdit }, 'Undo AI edit'),
            React.createElement('button', { className: 'sheet-btn', onClick: () => askAI() }, 'Ask AI'),
            React.createElement('span', { className: 'sheet-legend' },
                React.createElement('span', { className: 'sheet-legend-swatch' }), 'formula cells are tinted')
        ),
        React.createElement(Workbook, {
            key: remountKey,
            ref,
            data: sheets,
            version,
            onChange: handleChange,
            showToolbar: true,
            showFormulaBar: true,
            showSheetTabs: true,
            forceCalculation: true,
            row: 60,
            column: 26,
            hooks: {
                afterUpdateCell: (row, column) => {
                    // Keep the input/calculated distinction when a user writes a formula.
                    try {
                        const cell = ref.current?.getCellsByRange?.({ row: [row, row], column: [column, column] })?.[0]?.[0];
                        if (cell && cell.f && !cell.bg) {
                            ref.current?.setCellFormat(row, column, 'bg', FORMULA_TINT);
                        }
                    } catch { /* cosmetic only */ }
                }
            }
        })
    );
}

// ── Workspace contract wrapper ──────────────────────────────────────────────

const EDITOR_CSS = `
.sheet-root { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--app-surface); font: 400 13px/1.4 var(--app-font); }
.sheet-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-bottom: 1px solid var(--app-border-soft); background: var(--app-surface); }
.sheet-btn { display: inline-flex; align-items: center; padding: 7px 13px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius); color: var(--app-text-2); font: 500 13px/1.2 var(--app-font); cursor: pointer; }
.sheet-btn:hover { background: var(--app-surface-hover); }
.sheet-btn:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.sheet-btn-accent { color: var(--app-accent); }
.sheet-legend { display: inline-flex; align-items: center; gap: 6px; margin-left: auto; color: var(--app-muted); font-size: 11.5px; }
.sheet-legend-swatch { width: 14px; height: 14px; border-radius: 4px; background: ${FORMULA_TINT}; border: 1px solid var(--app-border-input); }
.sheet-mount { flex: 1; min-height: 0; overflow: hidden; }

/* Theme the FortuneSheet chrome to the app (the canvas grid stays a light
   paper surface — the library paints cells on <canvas>). */
.sheet-root .fortune-container { font-family: var(--app-font); }
.sheet-root .fortune-toolbar { background: var(--app-surface-2) !important; border-bottom: 1px solid var(--app-border-soft); }
.sheet-root .fortune-toolbar .fortune-toolbar-compressed, .sheet-root .fortune-toolbar-zoom { color: var(--app-text-2); }
.sheet-root .fortune-toolbar-button svg { color: var(--app-text-2); }
.sheet-root .fortune-toolbar-zoom-menu, .sheet-root .fortune-toolbar-menu, .sheet-root .fortune-border-select-menu,
.sheet-root .fortune-context-menu, .sheet-root .fortune-filter-menu, .sheet-root .fortune-dialog,
.sheet-root .fortune-dropdown, .fortune-color-picker, .fortune-border-style-picker-menu {
    background: #303030 !important; color: var(--app-text-2) !important; border: 1px solid var(--app-border-input) !important; box-shadow: 0 16px 40px rgba(0,0,0,.5) !important;
}
.sheet-root .fortune-context-menu-item:hover, .sheet-root .fortune-toolbar-menu-item:hover { background: #3d3d3d !important; }
.sheet-root .fortune-fx-editor { background: var(--app-surface-2) !important; color: var(--app-text-2) !important; border-color: var(--app-border-input) !important; }
.sheet-root .fortune-fx-icon { color: var(--app-muted); }
.sheet-root .fortune-sheet-tabs { background: var(--app-surface) !important; border-top: 1px solid var(--app-border-soft); }
.sheet-root .fortune-sheet-tabs .fortune-sheet-tab { color: var(--app-muted); border-color: var(--app-border-soft); }
.sheet-root .fortune-sheet-tabs .fortune-sheet-tab.active { color: var(--app-text); border-color: var(--app-accent); background: var(--app-surface-2); }
.sheet-root .fortune-sheet-menu, .sheet-root .fortune-sheet-tabs .fortune-sheet-list { background: #303030; border-color: var(--app-border-input); color: var(--app-text-2); }
.sheet-root .fortune-dialog input, .sheet-root .fortune-dialog select { background: var(--app-surface-2); color: var(--app-text-2); border: 1px solid var(--app-border-input); border-radius: 6px; padding: 6px 10px; }
.sheet-root .fortune-dialog-box-button-container button { background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius); color: var(--app-text-2); }
`;

function injectStyles() {
    if (document.getElementById('sheet-editor-styles')) return;
    // FortuneSheet's own stylesheet (emitted next to this bundle by esbuild).
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'vendor/workspace/sheet.css';
    document.head.appendChild(link);
    const style = document.createElement('style');
    style.id = 'sheet-editor-styles';
    style.textContent = EDITOR_CSS;
    document.head.appendChild(style);
}

function createSheetEditor({ container, file, ctx }) {
    injectStyles();
    container.replaceChildren();
    const root = el('div', { className: 'sheet-root' });
    const mount = el('div', { className: 'sheet-mount' });
    root.appendChild(mount);
    container.appendChild(root);

    let aiSnapshot = null;      // live content snapshot before the last AI edit
    let renderVersion = 0;      // bump forces a clean remount for AI edits
    let reactRoot = null;
    let destroyed = false;
    let live = { sheets: null, api: null };

    const host = {
        markDirty: () => ctx.onChanged(),
        toast: (message, tone) => ctx.toast(message, tone),
        askAI: (text) => ctx.askAI(text),
        registerLive: (instanceVersion, sheets, api) => {
            if (instanceVersion !== renderVersion) return;   // stale instance
            live = { sheets, api };
            // Also on the container for debugging / testing.
            container.__sheetApi = api;
            container.__sheetLiveSheets = sheets;
        },
        undoAiEdit: () => {
            if (!aiSnapshot || !reactRoot) return;
            applyContent(aiSnapshot, { skipSnapshot: true });
            aiSnapshot = null;
            ctx.onChanged();
        },
        hasAiUndo: () => !!aiSnapshot
    };

    function liveContent() {
        // Prefer reading the workbook directly: the registered snapshot can lag
        // the live state by one commit, which would lose a just-typed cell.
        try {
            const all = live.api?.getAllSheets?.();
            if (Array.isArray(all) && all.length) {
                const storage = toStorageSheets(all, live.api);
                const active = (all.find(sheet => sheet.status === 1) || all[0])?.name || null;
                return { format: 'fortune', sheets: storage, active };
            }
        } catch (error) { console.warn('[sheet-editor] getAllSheets failed:', error); }
        const sheets = Array.isArray(live.sheets) ? live.sheets : null;
        if (sheets) {
            const storage = toStorageSheets(sheets, live.api);
            const active = (sheets.find(sheet => sheet.status === 1) || sheets[0])?.name || null;
            return { format: 'fortune', sheets: storage, active };
        }
        return { format: 'fortune', sheets: file.content?.sheets || [], active: file.content?.active || null };
    }

    function applyContent(content, { skipSnapshot = false } = {}) {
        if (!skipSnapshot) aiSnapshot = liveContent();   // capture the real live state
        renderVersion += 1;
        // Root-level key changes are not honored by createRoot; a clean
        // unmount + fresh root guarantees the new initial state mounts.
        reactRoot.unmount();
        reactRoot = createRoot(mount);
        reactRoot.render(React.createElement(SheetApp, {
            key: `sheet-${renderVersion}`,
            initial: content.sheets || [],
            initialActive: content.active,
            host,
            fileId: file.id,
            version: renderVersion
        }));
    }

    // Mount the React app (normalize first: keeps formula f formats valid).
    let initialContent = file.content || {};
    try {
        if (window.FilesCore) initialContent = window.FilesCore.normalizeContent('sheet', initialContent);
    } catch (error) { console.warn('[sheet-editor] normalize failed, using raw content:', error); }
    reactRoot = createRoot(mount);
    reactRoot.render(React.createElement(SheetApp, {
        key: 'sheet-0',
        initial: initialContent.sheets || [],
        initialActive: initialContent.active,
        host,
        fileId: file.id,
        version: 0
    }));

    return {
        getContent() {
            return liveContent();
        },
        applyEdit(content) {
            try {
                applyContent(content);
                return true;
            } catch (error) {
                console.error('[sheet-editor] applyEdit failed:', error);
                return false;
            }
        },
        highlight(anchors) {
            const api = live.api;
            if (!api) return;
            for (const anchor of Array.isArray(anchors) ? anchors : []) {
                if (anchor?.kind !== 'cell' || !anchor.id) continue;
                const [sheetName, cellRef] = String(anchor.id).split('!');
                const match = /^([A-Za-z]+)([0-9]+)$/.exec(cellRef || '');
                if (!match) continue;
                let col = 0;
                for (const char of match[1].toUpperCase()) col = col * 26 + (char.charCodeAt(0) - 64);
                const row = Number(match[2]) - 1;
                try {
                    if (sheetName) {
                        const target = (api.getAllSheets?.() || []).find(s => s.name === sheetName);
                        if (target?.id) api.activateSheet?.({ id: target.id });
                    }
                    api.scroll({ targetRow: Math.max(0, row - 3), targetColumn: Math.max(0, col - 2) });
                    api.setSelection({ row: [row, row], column: [col - 1, col - 1] });
                } catch { /* highlight is best-effort */ }
            }
        },
        focus() { mount.querySelector('canvas')?.focus?.(); },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            setTimeout(() => reactRoot?.unmount?.(), 0);
        }
    };
}

if (typeof window !== 'undefined' && window.Workspace && window.Workspace.registerEditor) {
    window.Workspace.registerEditor('sheet', createSheetEditor);
}
if (typeof window !== 'undefined') {
    window.SheetEditor = { createSheetEditor };
}
