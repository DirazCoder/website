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
    if (typeof options.onClick === 'function') {
        node.addEventListener('click', event => {
            event.preventDefault();
            options.onClick();
        });
    }
    return node;
}

// Storage model ⇄ FortuneSheet live model. Storage keeps sparse celldata.
function toStorageSheets(liveSheets, api) {
    return (Array.isArray(liveSheets) ? liveSheets : []).map((sheet, index) => {
        let celldata = Array.isArray(sheet.celldata) ? sheet.celldata : [];
        if (api && api.dataToCelldata && Array.isArray(sheet.data) && sheet.data.length) {
            try {
                const converted = api.dataToCelldata(sheet.data, sheet.row || 60, sheet.column || 26);
                if (Array.isArray(converted)) celldata = converted;
            } catch { /* fall back to celldata */ }
        }
        const out = {
            name: sheet.name,
            celldata: celldata.filter(cell => cell && cell.v !== undefined && cell.v !== null),
            config: sheet.config && typeof sheet.config === 'object' ? sheet.config : {},
            order: Number.isFinite(Number(sheet.order)) ? Number(sheet.order) : index,
            status: Number(sheet.status) === 1 ? 1 : 0
        };
        if (sheet.frozen) out.frozen = sheet.frozen;
        if (sheet.zoomRatio !== undefined) out.zoomRatio = sheet.zoomRatio;
        return out;
    });
}

function storageToLive(sheets, activeName) {
    return (Array.isArray(sheets) ? sheets : []).map((sheet, index) => {
        const celldata = Array.isArray(sheet.celldata) ? sheet.celldata : [];
        const config = sheet.config && typeof sheet.config === 'object' ? { ...sheet.config } : {};
        const columnlen = config.columnlen && typeof config.columnlen === 'object'
            ? { ...config.columnlen }
            : {};
        const explicitlySizedColumns = new Set(Object.keys(columnlen));

        for (const cell of celldata) {
            const column = Number(cell?.c);
            const key = String(column);
            if (!Number.isInteger(column) || column < 0 || explicitlySizedColumns.has(key)) continue;
            const value = cell?.v && typeof cell.v === 'object'
                ? (cell.v.m ?? cell.v.v)
                : cell?.v;
            if ((typeof value !== 'string' && typeof value !== 'number') || value === '') continue;
            const width = Math.min(280, Math.max(88, Math.ceil(String(value).length * 7.2 + 28)));
            columnlen[key] = Math.max(columnlen[key] || 88, width);
        }
        if (Object.keys(columnlen).length) config.columnlen = columnlen;

        return {
            name: sheet.name,
            celldata: celldata.map(cell => ({
                ...cell,
                v: cell?.v && typeof cell.v === 'object' ? { ...cell.v } : cell?.v
            })),
            config,
            order: Number.isFinite(Number(sheet.order)) ? Number(sheet.order) : index,
            status: sheet.name === activeName || (!activeName && index === 0) ? 1 : 0,
            row: Number.isInteger(sheet.row) && sheet.row > 0 ? sheet.row : 60,
            column: Number.isInteger(sheet.column) && sheet.column > 0 ? sheet.column : 26,
            luckysheet_select_save: [{ row: [0, 0], column: [0, 0], row_focus: 0, column_focus: 0 }],
            luckysheet_selection_range: [{ row: [0, 0], column: [0, 0] }],
            frozen: sheet.frozen,
            zoomRatio: sheet.zoomRatio
        };
    });
}

// Formula cells are tinted to distinguish calculated values from inputs.
function tintFormulas(sheets) {
    for (const sheet of sheets) {
        for (const cell of Array.isArray(sheet.celldata) ? sheet.celldata : []) {
            const value = cell?.v;
            const isDarkModeTint = typeof value?.bg === 'string'
                && value.bg.replace(/\s/g, '').toLowerCase() === '#1e3a5f';
            if (value && typeof value === 'object' && value.f && (!value.bg || isDarkModeTint)) {
                value.bg = FORMULA_TINT;
            }
        }
    }
    return sheets;
}

// ── React app ───────────────────────────────────────────────────────────────

function SheetApp({ initial, initialActive, host, version }) {
    const [sheets, setSheets] = useState(() => tintFormulas(storageToLive(initial, initialActive)));
    const [remountKey, setRemountKey] = useState(0);
    const [aiUndoAvailable, setAiUndoAvailable] = useState(() => host.hasAiUndo());
    const ref = useRef(null);
    const latestRef = useRef(sheets);
    const readyForChanges = useRef(null);
    const pendingUserChange = useRef(false);
    latestRef.current = sheets;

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
        let cancelled = false;
        readyForChanges.current = null;
        const timer = setTimeout(() => {
            try { ref.current?.calculateFormula?.(); } catch { /* best effort */ }
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    if (!cancelled) {
                        readyForChanges.current = version;
                        if (pendingUserChange.current && host.hasUserInteracted()) {
                            pendingUserChange.current = false;
                            notifyChanged();
                        }
                    }
                });
            });
        }, 120);
        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [remountKey, version]);

    const handleChange = (data) => {
        if (!Array.isArray(data)) return;
        setSheets(data);
        if (!host.hasUserInteracted()) return;
        if (readyForChanges.current === version) notifyChanged();
        else pendingUserChange.current = true;
    };

    const importFile = (file) => {
        if (!file) return;
        pendingUserChange.current = false;
        host.resetUserInteraction();
        transformExcelToFortune(file, setSheets, setRemountKey, ref)
            .then(() => {
                host.toast(`Imported ${file.name}`);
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
        if (!selection || selection.row?.[0] === undefined) {
            host.toast('Select a cell first.');
            return;
        }
        const sheetName = (api.getAllSheets?.().find(sh => sh.status === 1) || {}).name || 'Sheet1';
        const r = selection.row[0];
        const c = selection.column?.[0] ?? 0;
        let col = '';
        let n = c;
        do {
            col = String.fromCharCode(65 + (n % 26)) + col;
            n = Math.floor(n / 26) - 1;
        } while (n >= 0);
        const value = api.getCellValue(r, c);
        host.askAI(`${sheetName}!${col}${r + 1} = ${JSON.stringify(value ?? null)}`);
    };

    const undoAiEdit = () => {
        // Defer unmount/remount out of React's active event dispatch cycle.
        queueMicrotask(() => {
            host.undoAiEdit();
        });
        setAiUndoAvailable(false);
    };

    return React.createElement(
        React.Fragment,
        null,
        React.createElement(
            'div',
            { className: 'sheet-tools' },
            React.createElement(
                'label',
                { className: 'sheet-btn', title: 'Import .xlsx or .csv' },
                'Import',
                React.createElement('input', {
                    type: 'file',
                    accept: '.xlsx,.csv',
                    style: { display: 'none' },
                    onChange: event => {
                        const file = event.target.files?.[0];
                        event.target.value = '';
                        importFile(file);
                    }
                })
            ),
            React.createElement('button', { className: 'sheet-btn', onClick: () => exportAs('xlsx') }, 'Export .xlsx'),
            React.createElement('button', { className: 'sheet-btn', onClick: () => exportAs('csv') }, 'Export .csv'),
            aiUndoAvailable && React.createElement('button', { className: 'sheet-btn sheet-btn-accent', onClick: undoAiEdit }, 'Undo AI edit'),
            React.createElement('button', { className: 'sheet-btn', onClick: askAI }, 'Ask AI'),
            React.createElement(
                'span',
                { className: 'sheet-legend' },
                React.createElement('span', { className: 'sheet-legend-swatch' }),
                'formula cells are tinted'
            )
        ),
        React.createElement(Workbook, {
            key: remountKey,
            ref,
            data: sheets,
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
.sheet-root { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--app-surface); color: var(--app-text); font: 400 13px/1.4 var(--app-font); }
.sheet-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-bottom: 1px solid var(--app-border-soft); background: var(--app-surface-2); }
.sheet-btn { display: inline-flex; align-items: center; padding: 7px 13px; background: var(--app-surface); border: 1px solid var(--app-border-input); border-radius: var(--app-radius); color: var(--app-text-2); font: 500 13px/1.2 var(--app-font); cursor: pointer; }
.sheet-btn:hover { background: var(--app-surface-hover); }
.sheet-btn:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.sheet-btn-accent { color: var(--app-accent); }
.sheet-legend { display: inline-flex; align-items: center; gap: 6px; margin-left: 4px; color: var(--app-text-2); font-size: 11.5px; }
.sheet-legend-swatch { width: 14px; height: 14px; border-radius: 4px; background: ${FORMULA_TINT}; border: 1px solid var(--app-border-input); }
.sheet-mount { display: flex; flex: 1; flex-direction: column; min-height: 0; overflow: hidden; background: var(--app-surface); }

.sheet-root .fortune-container { flex: 1; min-height: 0; height: auto !important; color: #141414; filter: invert(.9) hue-rotate(180deg); }
.sheet-root .fortune-container img,
.sheet-root .luckysheet-modal-dialog-image { filter: invert(1) hue-rotate(180deg); }
.sheet-root .fortune-workarea { position: relative; z-index: 20; }
.sheet-root .fortune-workarea > header { position: relative; z-index: 31; }
.sheet-root .fortune-toolbar { z-index: 30; }
.sheet-root .fortune-fx-editor { position: relative; z-index: 0; }
.sheet-root .fortune-tooltip { z-index: 1100 !important; }
.sheet-root .fortune-workarea:has(.fortune-toolbar-combo-popup) .fortune-tooltip { visibility: hidden !important; }
.sheet-root .fortune-toolbar-combo-popup,
.sheet-root .fortune-toolbar-menu,
.sheet-root .fortune-context-menu,
.sheet-root .fortune-filter-menu,
.sheet-root .fortune-dialog,
.sheet-root .fortune-dropdown,
.sheet-root .fortune-border-select-menu,
.sheet-root .fortune-sheet-menu,
.sheet-root .fortune-sheet-list,
.sheet-root .fortune-color-picker,
.sheet-root .fortune-border-style-picker-menu {
    background: #fff !important;
    color: #141414 !important;
    border: 1px solid #d5d5d5 !important;
    box-shadow: 0 12px 30px rgba(0,0,0,.2) !important;
}
.sheet-root .fortune-toolbar-combo-popup *,
.sheet-root .fortune-toolbar-menu *,
.sheet-root .fortune-context-menu *,
.sheet-root .fortune-filter-menu *,
.sheet-root .fortune-dialog *,
.sheet-root .fortune-dropdown *,
.sheet-root .fortune-border-select-menu *,
.sheet-root .fortune-sheet-menu *,
.sheet-root .fortune-sheet-list *,
.sheet-root .fortune-color-picker *,
.sheet-root .fortune-border-style-picker-menu * { color: #141414 !important; opacity: 1 !important; }
.sheet-root .fortune-toolbar-select {
    max-height: min(70vh, calc(100vh - 170px));
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
}
.sheet-root .fortune-toolbar-select::-webkit-scrollbar { display: block; width: 8px; }
.sheet-root .fortune-toolbar-select::-webkit-scrollbar-thumb { background: #777; border-radius: 4px; }
.sheet-root .fortune-toolbar-menu-line:hover,
.sheet-root .fortune-context-menu-item:hover,
.sheet-root .fortune-toolbar-menu-item:hover { background: #e8e8e8 !important; }
.sheet-root .fortune-dialog input,
.sheet-root .fortune-dialog select { background: #fff !important; color: #141414 !important; }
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
    let userInteracted = false;
    let live = { sheets: null, api: null };
    const interactionEvents = ['pointerdown', 'keydown', 'input', 'paste'];
    const markUserInteraction = () => { userInteracted = true; };
    for (const eventName of interactionEvents) {
        mount.addEventListener(eventName, markUserInteraction, true);
    }

    const host = {
        markDirty: () => ctx.onChanged(),
        hasUserInteracted: () => userInteracted,
        resetUserInteraction: () => { userInteracted = false; },
        toast: (message, tone) => ctx.toast(message, tone),
        askAI: (text) => ctx.askAI(text),
        registerLive: (instanceVersion, sheets, api) => {
            if (instanceVersion !== renderVersion || destroyed) return;
            live = { sheets, api };
            container.__sheetApi = api;
            container.__sheetLiveSheets = sheets;
        },
        undoAiEdit: () => {
            if (destroyed || !aiSnapshot || !reactRoot) return;
            const snapshot = aiSnapshot;
            aiSnapshot = null;
            applyContent(snapshot, { skipSnapshot: true });
            ctx.onChanged();
        },
        hasAiUndo: () => !!aiSnapshot
    };

    function liveContent() {
        try {
            const all = live.api?.getAllSheets?.();
            if (Array.isArray(all) && all.length) {
                const storage = toStorageSheets(all, live.api);
                const active = (all.find(sheet => sheet.status === 1) || all[0])?.name || null;
                return { format: 'fortune', sheets: storage, active };
            }
        } catch (error) {
            console.warn('[sheet-editor] getAllSheets failed:', error);
        }
        const sheets = Array.isArray(live.sheets) ? live.sheets : null;
        if (sheets) {
            const storage = toStorageSheets(sheets, live.api);
            const active = (sheets.find(sheet => sheet.status === 1) || sheets[0])?.name || null;
            return { format: 'fortune', sheets: storage, active };
        }
        return { format: 'fortune', sheets: file.content?.sheets || [], active: file.content?.active || null };
    }

    function applyContent(content, { skipSnapshot = false } = {}) {
        if (destroyed) return;
        if (!skipSnapshot) aiSnapshot = liveContent();
        host.resetUserInteraction();
        renderVersion += 1;
        reactRoot.unmount();
        reactRoot = createRoot(mount);
        reactRoot.render(React.createElement(SheetApp, {
            key: `sheet-${renderVersion}`,
            initial: content.sheets || [],
            initialActive: content.active,
            host,
            version: renderVersion
        }));
    }

    let initialContent = file.content || {};
    try {
        if (window.FilesCore) initialContent = window.FilesCore.normalizeContent('sheet', initialContent);
    } catch (error) {
        console.warn('[sheet-editor] normalize failed, using raw content:', error);
    }
    reactRoot = createRoot(mount);
    reactRoot.render(React.createElement(SheetApp, {
        key: 'sheet-0',
        initial: initialContent.sheets || [],
        initialActive: initialContent.active,
        host,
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
                    api.setSelection([{ row: [row, row], column: [col - 1, col - 1] }]);
                } catch { /* highlight is best-effort */ }
            }
        },
        focus() {
            mount.querySelector('canvas')?.focus?.();
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            for (const eventName of interactionEvents) {
                mount.removeEventListener(eventName, markUserInteraction, true);
            }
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