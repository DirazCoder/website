// Whiteboard editor: Excalidraw (MIT) bundle. React is bundled here (and in
// the sheet bundle) only — the rest of the app stays vanilla.
//
// Contract: load at construction, getContent() returns the file JSON,
// applyEdit(content) swaps the scene (one-click "Undo AI edit" restores the
// snapshot — Excalidraw's own undo only covers interactive edits),
// highlight(anchors) selects + scrolls to AI elements.

import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
// Self-hosted font/assets (no CDN): the library resolves its font files
// relative to this path at runtime.
if (typeof window !== 'undefined' && !window.EXCALIDRAW_ASSET_PATH) {
    window.EXCALIDRAW_ASSET_PATH = '/vendor/workspace/excalidraw-assets/';
}

import { Excalidraw, exportToBlob, exportToSvg, convertToExcalidrawElements } from '@excalidraw/excalidraw';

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

const EDITOR_CSS = `
.board-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--app-surface); }
.board-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-bottom: 1px solid var(--app-border-soft); }
.board-btn { display: inline-flex; align-items: center; padding: 7px 13px; background: var(--app-surface-2); border: 1px solid var(--app-border-input); border-radius: var(--app-radius); color: var(--app-text-2); font: 500 13px/1.2 var(--app-font); cursor: pointer; }
.board-btn:hover { background: var(--app-surface-hover); }
.board-btn:focus-visible { outline: 2px solid var(--app-accent); outline-offset: 2px; }
.board-btn.accent { color: var(--app-accent); }
.board-legend { margin-left: auto; color: var(--app-muted); font-size: 11.5px; }
.board-mount { flex: 1; min-height: 0; overflow: hidden; position: relative; }
/* Theme the Excalidraw chrome to the app */
.board-root .excalidraw .App-menu, .board-root .excalidraw .layer-ui__wrapper {
    --island-bg-color: #222222; --icon-fill-color: #f2f2f2; --button-bg: #2c2c2c;
    --button-hover-bg: #383838; --input-bg-color: #2c2c2c; --dialog-border: #3b3b3b;
}
body:has(.board-root) .App-menu__left,
body:has(.board-root) .App-mobile-menu,
body:has(.board-root) .dropdown-menu--mobile .dropdown-menu-container {
    max-height: min(360px, calc(100vh - 180px)) !important;
    overflow-y: auto !important;
    overscroll-behavior: contain;
}
body:has(.board-root) .App-menu__left,
body:has(.board-root) .App-mobile-menu {
    width: min(320px, calc(100vw - 32px)) !important;
    height: auto !important;
    border-radius: 12px;
}
body:has(.board-root) .dropdown-menu--mobile {
    left: 8px !important;
    right: auto !important;
    width: min(320px, calc(100vw - 32px)) !important;
}
body:has(.board-root) .dropdown-menu--mobile .dropdown-menu-container {
    width: 100% !important;
}
.board-root .excalidraw { --color-primary: #3b82f6; --color-danger: #f87171; }
`;

function injectStyles() {
    const existing = document.getElementById('board-editor-styles');
    if (existing) {
        existing.textContent = EDITOR_CSS;
        return;
    }
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'vendor/workspace/board.css';
    document.head.appendChild(link);
    const style = document.createElement('style');
    style.id = 'board-editor-styles';
    style.textContent = EDITOR_CSS;
    document.head.appendChild(style);
}

// Stored element JSON -> valid Excalidraw elements.
// Keep already-valid Excalidraw elements intact (so roundness, bindings,
// arrowheads, groups, fontFamily, etc. are never stripped); only run
// skeleton conversion for incomplete AI-generated elements.
function normalizeElements(elements) {
    if (!Array.isArray(elements) || !elements.length) return [];
    const active = elements.filter(element => element && !element.isDeleted);
    const needsConversion = active.some(
        element => element.version === undefined || element.versionNonce === undefined || element.seed === undefined
    );
    if (!needsConversion) return active;

    try {
        const skeletons = active.map(element => {
            const base = { ...element };
            if (element.type === 'text' || element.type === 'sticky') {
                base.text = element.text ?? element.originalText ?? '';
                base.fontSize = element.fontSize || 20;
                base.textAlign = element.textAlign || 'center';
                if (element.containerId) base.containerId = element.containerId;
            }
            if (Array.isArray(element.points)) base.points = element.points;
            return base;
        });
        const converted = convertToExcalidrawElements(skeletons, { regenerateIds: false });
        return Array.isArray(converted) && converted.length ? converted : active;
    } catch (error) {
        console.warn('[board-editor] convertToExcalidrawElements failed, using raw elements:', error);
        return active;
    }
}

function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

// ── React app ───────────────────────────────────────────────────────────────

function BoardApp({ initial, host, version }) {
    const excalidrawApiRef = useRef(null);
    const [aiUndoAvailable, setAiUndoAvailable] = useState(() => host.hasAiUndo());

    const handleChange = (elements, appState) => {
        host.registerLive(version, elements, appState, excalidrawApiRef.current);
        host.markDirty();
    };

    useEffect(() => {
        // Register the api as soon as Excalidraw hands it over, then stop polling.
        const timer = setInterval(() => {
            const api = excalidrawApiRef.current;
            if (api) {
                host.registerLive(version, api.getSceneElements(), api.getAppState(), api);
                clearInterval(timer);
            }
        }, 150);
        return () => clearInterval(timer);
    }, [version]);

    const exportPNG = async () => {
        const api = excalidrawApiRef.current;
        if (!api) return;
        try {
            const blob = await exportToBlob({
                elements: api.getSceneElements(),
                appState: { ...api.getAppState(), exportBackground: true },
                mimeType: 'image/png',
                files: api.getFiles()
            });
            download(blob, 'whiteboard.png');
            host.toast('Exported PNG');
        } catch (error) {
            host.toast(`PNG export failed: ${error.message}`);
        }
    };

    const exportSVG = async () => {
        const api = excalidrawApiRef.current;
        if (!api) return;
        try {
            const svg = await exportToSvg({
                elements: api.getSceneElements(),
                appState: { ...api.getAppState(), exportBackground: true },
                files: api.getFiles()
            });
            const text = new XMLSerializer().serializeToString(svg);
            download(new Blob([text], { type: 'image/svg+xml' }), 'whiteboard.svg');
            host.toast('Exported SVG');
        } catch (error) {
            host.toast(`SVG export failed: ${error.message}`);
        }
    };

    return React.createElement(
        React.Fragment,
        null,
        React.createElement(
            'div',
            { className: 'board-tools' },
            React.createElement('button', { className: 'board-btn', onClick: exportPNG }, 'Export PNG'),
            React.createElement('button', { className: 'board-btn', onClick: exportSVG }, 'Export SVG'),
            aiUndoAvailable && React.createElement(
                'button',
                {
                    className: 'board-btn accent',
                    onClick: () => {
                        host.undoAiEdit();
                        setAiUndoAvailable(host.hasAiUndo());
                    }
                },
                'Undo AI edit'
            ),
            React.createElement(
                'span',
                { className: 'board-legend' },
                'shapes, arrows, text and sticky notes — ask the AI to add or move elements'
            )
        ),
        React.createElement(
            'div',
            { className: 'board-mount' },
            React.createElement(Excalidraw, {
                excalidrawAPI: api => {
                    excalidrawApiRef.current = api;
                    if (api) host.registerLive(version, api.getSceneElements(), api.getAppState(), api);
                },
                initialData: {
                    elements: normalizeElements(initial.elements || []),
                    appState: {
                        ...(initial.appState || {}),
                        theme: 'dark',
                        viewBackgroundColor: initial.appState?.viewBackgroundColor || '#ffffff'
                    }
                },
                onChange: handleChange,
                UIOptions: {
                    canvasActions: {
                        loadScene: false,
                        saveToActiveFile: false,
                        export: false,
                        saveAsImage: true,
                        clearCanvas: true,
                        changeCanvasBackground: true
                    }
                }
            })
        )
    );
}

// ── Workspace contract wrapper ──────────────────────────────────────────────

function createBoardEditor({ container, file, ctx }) {
    injectStyles();
    container.replaceChildren();
    const root = el('div', { className: 'board-root' });
    container.appendChild(root);

    let destroyed = false;
    let aiSnapshot = null;
    let reactRoot = null;
    let renderVersion = 0;
    let live = { elements: null, appState: null, api: null };

    const host = {
        markDirty: () => {
            if (!destroyed) ctx.onChanged();
        },
        toast: (message, tone) => ctx.toast(message, tone),
        registerLive: (instanceVersion, elements, appState, api) => {
            if (destroyed || instanceVersion !== renderVersion) return;
            live = { elements, appState, api };
            container.__boardApi = api;
            container.__boardElements = elements;
        },
        undoAiEdit: () => {
            if (destroyed || !aiSnapshot || !live.api) return;
            const snapshot = aiSnapshot;
            aiSnapshot = null;
            live.api.updateScene({
                elements: snapshot.elements,
                appState: { viewBackgroundColor: snapshot.appState?.viewBackgroundColor || '#ffffff' }
            });
            ctx.onChanged();
        },
        hasAiUndo: () => !!aiSnapshot
    };

    function liveContent() {
        try {
            const elements = live.api?.getSceneElements?.();
            if (Array.isArray(elements)) {
                const appState = live.api.getAppState?.();
                return {
                    format: 'excalidraw',
                    elements: elements.map(e => ({ ...e })),
                    appState: { viewBackgroundColor: appState?.viewBackgroundColor || '#ffffff' }
                };
            }
        } catch { /* fall back below */ }
        return {
            format: 'excalidraw',
            elements: Array.isArray(live.elements) ? live.elements.filter(e => e && !e.isDeleted) : [],
            appState: { viewBackgroundColor: live.appState?.viewBackgroundColor || '#ffffff' }
        };
    }

    function applyContent(content) {
        if (destroyed) return;
        aiSnapshot = liveContent();
        renderVersion += 1;
        reactRoot.unmount();
        reactRoot = createRoot(root);
        reactRoot.render(React.createElement(BoardApp, {
            key: `board-${renderVersion}`,
            initial: { elements: content.elements || [], appState: content.appState },
            host,
            version: renderVersion
        }));
    }

    reactRoot = createRoot(root);
    reactRoot.render(React.createElement(BoardApp, {
        key: 'board-0',
        initial: { elements: file.content?.elements || [], appState: file.content?.appState },
        host,
        version: 0
    }));

    return {
        getContent() {
            return liveContent();
        },
        applyEdit(content) {
            try {
                if (!content || !Array.isArray(content.elements)) return false;
                applyContent(content);
                ctx.onChanged();
                return true;
            } catch (error) {
                console.error('[board-editor] applyEdit failed:', error);
                return false;
            }
        },
        highlight(anchors) {
            const ids = (Array.isArray(anchors) ? anchors : [])
                .filter(a => a?.kind === 'element').map(a => a.id);
            if (!ids.length || !live.api) return;
            const elements = live.api.getSceneElements().filter(e => ids.includes(e.id));
            if (!elements.length) return;
            live.api.scrollToContent(elements, { fitToViewport: true });
            live.api.updateScene({
                appState: {
                    selectedElementIds: Object.fromEntries(ids.map(id => [id, true]))
                }
            });
        },
        focus() {
            root.querySelector('canvas')?.focus?.();
        },
        destroy() {
            if (destroyed) return;
            destroyed = true;
            setTimeout(() => reactRoot?.unmount?.(), 0);
        }
    };
}

if (typeof window !== 'undefined' && window.Workspace && window.Workspace.registerEditor) {
    window.Workspace.registerEditor('board', createBoardEditor);
}