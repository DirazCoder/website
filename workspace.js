'use strict';

// Workspace: the multi-editor panel (Docs, Sheets, Slides, Whiteboard, Design)
// docked right of the chat, plus the editor registry, autosave with visible
// saved state, version history, AI-edit sync and chat file cards.
//
// Editors are lazy-loaded bundles from vendor/workspace/<type>.js that call
// Workspace.registerEditor(type, factory) themselves. Until one registers, a
// read-only projection of the file is shown, so a file can never be lost to a
// missing editor.
//
// Every editor instance implements:
//   load(file) · getContent() · applyEdit(ops) · highlight(anchors) · destroy()
// and reports edits through ctx.onChanged(). A failed load leaves no editor,
// hence no autosave — a broken file can never be overwritten by a save.

(function WorkspaceInit() {
    const TYPE_META = {
        doc: { label: 'Document', icon: 'doc', source: 'vendor/workspace/doc.js' },
        sheet: { label: 'Spreadsheet', icon: 'sheet', source: 'vendor/workspace/sheet.js' },
        slides: { label: 'Slides', icon: 'slides', source: 'vendor/workspace/slides.js' },
        board: { label: 'Whiteboard', icon: 'board', source: 'vendor/workspace/board.js' },
        design: { label: 'Design', icon: 'design', source: 'vendor/workspace/design.js' }
    };
    const NARROW = 900;               // below this the panel takes the whole view
    const AUTOSAVE_MS = 1200;

    const editors = new Map();        // type -> factory
    const tabs = new Map();           // file id -> tab state
    const loadingScripts = new Map(); // type -> Promise

    let panelEl = null;
    let tabsEl = null;
    let bodyEl = null;
    let statusEl = null;
    let historyPop = null;
    let activeId = null;
    let panelWidth = Number(localStorage.getItem('workspace-width')) || 620;
    let fullscreen = false;
    let narrow = window.innerWidth < NARROW;

    const state = { open: false };

    function getComms() {
        return window.Comms || null;
    }

    // ── API helpers ─────────────────────────────────────────────────────────

    async function api(method, url, body) {
        const response = await fetch(url, {
            method,
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const error = new Error(data.error || `HTTP ${response.status}`);
            error.status = response.status;
            error.data = data;
            throw error;
        }
        return data;
    }

    // ── Panel DOM ───────────────────────────────────────────────────────────

    function svgIcon(name, size = 14) {
        const paths = {
            doc: 'M7 3h7l3 3v15H7zM14 3v3h3',
            sheet: 'M4 4h16v16H4zM4 10h16M10 4v16M16 4v16',
            slides: 'M3 5h18v11H3zM8 20h8M12 16v4',
            board: 'M4 5h16v11H4zM8 20l8-4M8 16l8 4',
            design: 'M3 21h18M6 21V8l6-5 6 5v13zM10 21v-6h4v6',
            close: 'M6 6l12 12M18 6L6 18',
            plus: 'M12 5v14M5 12h14',
            expand: 'M4 9V4h5M20 15v5h-5M4 15v5h5M20 9V4h-5',
            collapse: 'M9 4v5H4M15 20v-5h5M9 20v-5H4M15 4v5h5',
            history: 'M12 8v4l3 3M3 12a9 9 0 1 0 3-6.7M3 4v5h5',
            sidebar: 'M4 4h16v16H4zM15 4v16'
        };
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('width', String(size));
        svg.setAttribute('height', String(size));
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '1.8');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('d', paths[name] || paths.doc);
        svg.appendChild(path);
        return svg;
    }

    function mkButton(label, title, onClick, icon) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ws-icon-btn';
        button.title = title || label;
        button.setAttribute('aria-label', title || label);
        if (icon) button.appendChild(svgIcon(icon));
        else button.textContent = label;
        button.addEventListener('click', event => { event.stopPropagation(); onClick(); });
        return button;
    }

    function buildPanel() {
        panelEl = document.createElement('div');
        panelEl.id = 'workspace-panel';
        panelEl.className = 'workspace-panel';
        panelEl.hidden = true;

        const resizer = document.createElement('div');
        resizer.className = 'workspace-resizer';
        resizer.setAttribute('role', 'separator');
        resizer.setAttribute('aria-orientation', 'vertical');
        resizer.title = 'Drag to resize';
        let dragStartX = 0;
        let dragStartW = 0;
        let resizing = false;

        const endResize = event => {
            if (!resizing) return;
            resizing = false;
            if (event && typeof event.pointerId === 'number') {
                try { resizer.releasePointerCapture(event.pointerId); } catch { /* already released */ }
            }
            document.body.classList.remove('ws-resizing');
            localStorage.setItem('workspace-width', String(Math.round(panelEl.getBoundingClientRect().width)));
        };

        resizer.addEventListener('pointerdown', event => {
            event.preventDefault();
            resizing = true;
            try { resizer.setPointerCapture(event.pointerId); } catch { /* synthetic events */ }
            dragStartX = event.clientX;
            dragStartW = panelEl.getBoundingClientRect().width;
            document.body.classList.add('ws-resizing');
        });
        resizer.addEventListener('pointermove', event => {
            if (!resizing) return;
            const delta = dragStartX - event.clientX;
            applyWidth(dragStartW + delta);
        });
        resizer.addEventListener('pointerup', endResize);
        resizer.addEventListener('pointercancel', endResize);
        resizer.addEventListener('lostpointercapture', endResize);

        const bar = document.createElement('div');
        bar.className = 'workspace-bar';

        tabsEl = document.createElement('div');
        tabsEl.className = 'workspace-tabs';
        tabsEl.setAttribute('role', 'tablist');

        const controls = document.createElement('div');
        controls.className = 'workspace-controls';
        statusEl = document.createElement('span');
        statusEl.className = 'ws-status';
        statusEl.textContent = '';
        controls.append(
            statusEl,
            mkButton('History', 'Version history', toggleHistory, 'history'),
            mkButton('New file', 'New file', () => window.Library?.open('files'), 'plus'),
            mkButton('Expand', 'Full screen', toggleFullscreen, fullscreen ? 'collapse' : 'expand'),
            mkButton('Hide panel', 'Hide panel', () => close(), 'sidebar')
        );
        bar.append(tabsEl, controls);

        bodyEl = document.createElement('div');
        bodyEl.className = 'workspace-body';

        historyPop = document.createElement('div');
        historyPop.className = 'workspace-history';
        historyPop.hidden = true;

        panelEl.append(resizer, bar, bodyEl, historyPop);
        document.body.appendChild(panelEl);

        const appEl = document.getElementById('app');
        if (appEl) {
            const appObserver = new MutationObserver(syncPanelTop);
            appObserver.observe(appEl, { attributes: true, attributeFilter: ['class'] });
        }
        const headerEl = document.querySelector('#app > header');
        if (headerEl && typeof ResizeObserver !== 'undefined') {
            const headerObserver = new ResizeObserver(() => {
                requestAnimationFrame(syncPanelTop);
            });
            headerObserver.observe(headerEl);
        }

        applyWidth(panelWidth);
        syncNarrow();

        document.addEventListener('pointerdown', event => {
            if (!historyPop.hidden && !historyPop.contains(event.target)
                && !controls.contains(event.target)) historyPop.hidden = true;
        }, true);
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            if (!historyPop.hidden) { historyPop.hidden = true; return; }
            if (fullscreen) { toggleFullscreen(); return; }
            if (narrow || window.innerWidth < NARROW) { if (state.open) close(); }
        });
    }

    function applyWidth(width) {
        if (window.innerWidth < NARROW) return;
        const max = Math.min(window.innerWidth * 0.6, 1200);
        const min = 380;
        panelWidth = Math.max(min, Math.min(max, width));
        panelEl.style.width = `${Math.round(panelWidth)}px`;
        document.documentElement.style.setProperty('--workspace-w', `${Math.round(panelWidth)}px`);
    }

    function syncPanelTop() {
        if (!panelEl || fullscreen || narrow) return;
        const header = document.querySelector('#app > header');
        const top = header && getComputedStyle(header).display !== 'none'
            ? Math.max(0, header.getBoundingClientRect().bottom)
            : 0;
        panelEl.style.top = `${Math.round(top)}px`;
    }

    function syncNarrow() {
        narrow = window.innerWidth < NARROW;
        document.body.classList.toggle('workspace-fullscreen', fullscreen);
        document.body.classList.toggle('workspace-narrow', narrow && !fullscreen);
        if (!narrow) applyWidth(panelWidth);
        else if (panelEl) panelEl.style.top = '0px';
        syncPanelTop();
    }

    function toggleFullscreen() {
        fullscreen = !fullscreen;
        document.body.classList.toggle('workspace-fullscreen', fullscreen);
        document.body.classList.toggle('workspace-narrow', narrow && !fullscreen);
        syncPanelTop();
        const button = panelEl.querySelector('.ws-icon-btn[aria-label="Full screen"], .ws-icon-btn[aria-label="Exit full screen"]');
        if (button) {
            button.setAttribute('aria-label', fullscreen ? 'Exit full screen' : 'Full screen');
            button.title = fullscreen ? 'Exit full screen' : 'Full screen';
            button.replaceChildren(svgIcon(fullscreen ? 'collapse' : 'expand'));
        }
    }

    function openPanel() {
        if (!panelEl) buildPanel();
        panelEl.hidden = false;
        state.open = true;
        document.body.classList.add('workspace-open');
        syncNarrow();
        if (!narrow) applyWidth(panelWidth);
    }

    function close() {
        if (!panelEl) return;
        if (historyPop) historyPop.hidden = true;
        panelEl.hidden = true;
        state.open = false;
        document.body.classList.remove('workspace-open', 'workspace-fullscreen', 'workspace-narrow');
        if (fullscreen) fullscreen = false;
    }

    // ── Tabs ────────────────────────────────────────────────────────────────

    function tabOf(id) { return tabs.get(id); }

    function renderTabs() {
        if (!tabsEl) return;
        tabsEl.replaceChildren();
        for (const [id, tab] of tabs) {
            const meta = TYPE_META[tab.file?.type] || TYPE_META.doc;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'workspace-tab' + (id === activeId ? ' active' : '');
            button.dataset.fileId = id;
            button.setAttribute('role', 'tab');
            button.setAttribute('aria-selected', id === activeId ? 'true' : 'false');
            const icon = svgIcon(meta.icon, 13);
            icon.classList.add('ws-tab-icon');
            const label = document.createElement('span');
            label.className = 'ws-tab-label';
            label.textContent = tab.file?.title || meta.label;
            button.append(icon, label);
            const closeBtn = document.createElement('span');
            closeBtn.className = 'ws-tab-close';
            closeBtn.setAttribute('role', 'button');
            closeBtn.setAttribute('aria-label', 'Close tab');
            closeBtn.appendChild(svgIcon('close', 10));
            closeBtn.addEventListener('click', event => {
                event.stopPropagation();
                closeTab(id);
            });
            button.appendChild(closeBtn);
            if (tab.dirty) {
                const dot = document.createElement('span');
                dot.className = 'ws-tab-dirty';
                dot.title = 'Unsaved changes';
                button.appendChild(dot);
            }
            button.addEventListener('click', () => activate(id));
            button.addEventListener('auxclick', event => { if (event.button === 1) closeTab(id); });
            tabsEl.appendChild(button);
        }
        if (!tabs.size) statusEl.textContent = '';
    }

    async function closeTab(id, { force = false } = {}) {
        const tab = tabOf(id);
        if (!tab) return;
        if (tab.dirty && !force) {
            const choice = window.confirm(`"${tab.file.title}" has unsaved changes. Close anyway and lose them?`);
            if (!choice) return;
        }
        clearTimeout(tab.saveTimer);
        if (historyPop) historyPop.hidden = true;
        try { tab.editor?.destroy?.(); } catch { /* best effort */ }
        tab.container.remove();
        tabs.delete(id);
        if (activeId === id) {
            const next = [...tabs.keys()].pop() || null;
            if (next) await activate(next);
            else { activeId = null; close(); }
        }
        renderTabs();
        renderActive();
    }

    async function activate(id) {
        if (activeId === id) return;
        if (historyPop) historyPop.hidden = true;
        activeId = id;
        renderTabs();
        renderActive();
        const tab = tabOf(id);
        if (tab && !tab.editor && !tab.loadFailed) await instantiateEditor(tab);
        tab?.editor?.focus?.();
    }

    function renderActive() {
        if (!bodyEl) return;
        for (const [id, tab] of tabs) {
            tab.container.style.display = id === activeId ? '' : 'none';
        }
    }

    function setStatus(text, tone) {
        if (!statusEl) return;
        statusEl.textContent = text;
        statusEl.className = 'ws-status' + (tone ? ` ws-status-${tone}` : '');
    }

    function tabStatus(tab) {
        if (tab.loading) return setStatus('Loading…');
        if (tab.loadFailed) return setStatus('Could not load', 'error');
        if (tab.saving) return setStatus('Saving…');
        if (tab.dirty) return setStatus('Unsaved changes', 'warn');
        if (tab.conflict) return setStatus('Conflict — reload needed', 'error');
        setStatus('Saved');
    }

    // ── Opening files ───────────────────────────────────────────────────────

    async function openFile(id, { highlight = null } = {}) {
        openPanel();
        let tab = tabOf(id);
        if (!tab) {
            tab = await createTab(id);
            if (!tab) return null;
        }
        if (highlight) tab.pendingHighlight = highlight;
        await activate(id);
        if (tab.pendingHighlight && tab.editor) {
            tab.editor.highlight(tab.pendingHighlight);
            tab.pendingHighlight = null;
        }
        return tab;
    }

    async function createTab(id) {
        const container = document.createElement('div');
        container.className = 'workspace-editor';
        container.dataset.fileId = id;
        bodyEl.appendChild(container);
        const tab = {
            id, container, file: null, editor: null, dirty: false, saving: false,
            loading: true, loadFailed: false, conflict: false, pendingHighlight: null,
            saveTimer: null, lastSaved: null, instantiating: null
        };
        tabs.set(id, tab);
        renderTabs();
        try {
            const data = await api('GET', `/api/files/${encodeURIComponent(id)}`);
            tab.file = data.file;
            tab.loading = false;
            if (!data.file || data.file.deleted_at) throw new Error('File not found.');
        } catch (error) {
            tab.loading = false;
            tab.loadFailed = true;
            tab.container.appendChild(errorNode(error.message));
            renderTabs();
            tabStatus(tab);
            return tab;
        }
        tabStatus(tab);
        await instantiateEditor(tab);
        return tab;
    }

    async function instantiateEditor(tab) {
        if (tab.editor || tab.instantiating) return tab.instantiating;
        const run = Promise.resolve().then(async () => {
            const type = tab.file.type;
            const container = tab.container;
            if (!editors.has(type)) {
                const ok = await loadEditorScript(type);
                if (!ok) {
                    container.appendChild(projectionNode(tab.file));
                    return;
                }
            }
            const factory = editors.get(type);
            try {
                const editor = factory({
                    container,
                    file: tab.file,
                    ctx: makeContext(tab)
                });
                tab.editor = editor;
                if (tab.pendingHighlight) {
                    editor.highlight(tab.pendingHighlight);
                    tab.pendingHighlight = null;
                }
            } catch (error) {
                console.error('[Workspace] Editor failed to load:', error);
                container.appendChild(errorNode(`The editor could not start: ${error.message}. The file is safe.`));
            } finally {
                tab.instantiating = null;
            }
        });
        tab.instantiating = run;
        return run;
    }

    function loadEditorScript(type) {
        if (loadingScripts.has(type)) return loadingScripts.get(type);
        const meta = TYPE_META[type];
        if (!meta) return Promise.resolve(false);
        const promise = new Promise(resolve => {
            const script = document.createElement('script');
            script.src = meta.source;
            script.onload = () => resolve(editors.has(type));
            script.onerror = () => resolve(false);
            document.head.appendChild(script);
        }).then(ok => {
            loadingScripts.delete(type);
            return ok;
        });
        loadingScripts.set(type, promise);
        return promise;
    }

    function makeContext(tab) {
        return {
            onChanged() {
                tab.edits = (tab.edits || 0) + 1;
                if (tab.dirty) return;
                tab.dirty = true;
                renderTabs();
                tabStatus(tab);
                scheduleSave(tab);
            },
            onSaved() { tabStatus(tab); },
            askAI(text) {
                const comms = getComms();
                const input = document.getElementById('chat-input');
                if (!input) return;
                const quoted = `"${String(text).slice(0, 800)}"\n\n`;
                input.value = quoted + input.value;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.focus();
                input.style.outline = '2px solid var(--app-accent)';
                setTimeout(() => { input.style.outline = ''; }, 1200);
                comms?.showToast?.('Selection added to the chat — describe what to change.');
            },
            file: tab.file,
            toast(message, tone) {
                getComms()?.showToast?.(message, tone);
            }
        };
    }

    // ── Autosave ────────────────────────────────────────────────────────────

    function scheduleSave(tab) {
        clearTimeout(tab.saveTimer);
        tab.saveTimer = setTimeout(() => saveTab(tab), AUTOSAVE_MS);
    }

    async function saveTab(tab, { silent = false } = {}) {
        if (!tab.editor || tab.saving || tab.loadFailed) return;
        if (!tab.dirty && !silent) return;
        let content;
        const savedEdits = tab.edits;
        try {
            content = tab.editor.getContent();
        } catch (error) {
            getComms()?.showToast?.(`Could not read the editor state: ${error.message}`, 'error');
            return;
        }
        tab.saving = true;
        tabStatus(tab);
        try {
            const data = await api('PUT', `/api/files/${encodeURIComponent(tab.id)}`, {
                title: tab.file.title,
                content,
                base_version: tab.file.version
            });
            tab.file = data.file;
            // Edits made while the request was in flight are not in `content`.
            tab.dirty = tab.edits !== savedEdits;
            tab.saving = false;
            tab.lastSaved = Date.now();
            if (tab.dirty) scheduleSave(tab);
        } catch (error) {
            tab.saving = false;
            if (error.status === 409) {
                tab.conflict = true;
                renderConflict(tab, error.data?.current_version ?? null);
            } else {
                getComms()?.showToast?.(`Could not save: ${error.message}`, 'error');
                scheduleSave(tab);
            }
        }
        renderTabs();
        tabStatus(tab);
    }

    function renderConflict(tab, currentVersion) {
        const existing = tab.container.querySelector('.ws-conflict');
        if (existing) existing.remove();
        const banner = document.createElement('div');
        banner.className = 'ws-conflict';
        banner.setAttribute('role', 'alert');
        const text = document.createElement('span');
        text.textContent = `This file changed elsewhere (saved version ${currentVersion ?? '?'}). Reload it, or keep your copy in a new file.`;
        const actions = document.createElement('div');
        const reload = mkButton('Reload theirs', 'Discard your changes and reload the saved version', async () => {
            await reloadTab(tab);
            getComms()?.showToast?.('Reloaded the saved version.');
        });
        const mine = mkButton('Save as copy', 'Save your version as a new file', async () => {
            try {
                const data = await api('POST', `/api/files/${encodeURIComponent(tab.id)}/duplicate`);
                const created = await api('PUT', `/api/files/${encodeURIComponent(data.file.id)}`, {
                    title: `${tab.file.title} (my version)`,
                    content: tab.editor.getContent()
                });
                banner.remove();
                tab.conflict = false;
                await openFile(created.file.id);
                getComms()?.showToast?.('Your version was saved as a copy.');
            } catch (error) {
                getComms()?.showToast?.(error.message, 'error');
            }
        });
        actions.append(reload, mine);
        banner.append(text, actions);
        tab.container.prepend(banner);
        tabStatus(tab);
    }

    async function reloadTab(tab) {
        try {
            if (tab.instantiating) await tab.instantiating;
            const data = await api('GET', `/api/files/${encodeURIComponent(tab.id)}`);
            tab.file = data.file;
            tab.conflict = false;
            tab.dirty = false;
            tab.container.querySelector('.ws-conflict')?.remove();
            if (tab.editor) {
                tab.editor.destroy();
                tab.editor = null;
                tab.container.replaceChildren();
            }
            await instantiateEditor(tab);
        } catch (error) {
            getComms()?.showToast?.(`Could not reload: ${error.message}`, 'error');
        }
        renderTabs();
        tabStatus(tab);
    }

    function renameTab(id) {
        const tab = tabOf(id);
        if (!tab || tab.loading || tab.loadFailed || !tab.file) return;
        const input = window.prompt?.('Rename file', tab.file.title);
        if (input === null) return;
        const title = input.trim().slice(0, 200);
        if (!title || title === tab.file.title) return;
        api('PUT', `/api/files/${encodeURIComponent(id)}`, { title, base_version: tab.file.version })
            .then(data => {
                tab.file = data.file;
                renderTabs();
            })
            .catch(error => getComms()?.showToast?.(error.message, 'error'));
    }

    // ── Version history ─────────────────────────────────────────────────────

    function positionHistoryPopover() {
        if (!panelEl || historyPop.hidden) return;
        const panelRect = panelEl.getBoundingClientRect();
        const barBottom = panelEl.querySelector('.workspace-bar')?.getBoundingClientRect().bottom
            ?? panelRect.top + 46;
        const editorToolsBottom = bodyEl?.querySelector('.board-tools')?.getBoundingClientRect().bottom ?? 0;
        const preferredTop = Math.max(barBottom, editorToolsBottom) + 8;
        const availableBelow = window.innerHeight - preferredTop - 12;
        const maxHeight = Math.min(360, Math.max(120, availableBelow));
        const top = availableBelow >= 160
            ? preferredTop
            : Math.max(panelRect.top + 8, window.innerHeight - maxHeight - 12);
        historyPop.style.top = `${Math.round(top - panelRect.top)}px`;
        historyPop.style.maxHeight = `${Math.max(120, Math.min(360, window.innerHeight - top - 12))}px`;
    }

    function historySourceLabel(source) {
        if (source === 'ai') return 'AI edit';
        if (source === 'user') return 'Manual edit';
        if (source === 'restore') return 'Restored edit';
        return 'Saved change';
    }

    async function toggleHistory() {
        if (!historyPop.hidden) { historyPop.hidden = true; return; }
        const tab = tabOf(activeId);
        if (!tab) return;
        historyPop.replaceChildren();
        const heading = document.createElement('div');
        heading.className = 'ws-history-heading';
        heading.textContent = 'Version history';
        historyPop.appendChild(heading);
        const list = document.createElement('div');
        list.className = 'ws-history-list';
        list.textContent = 'Loading…';
        historyPop.appendChild(list);
        historyPop.hidden = false;
        positionHistoryPopover();
        try {
            const data = await api('GET', `/api/files/${encodeURIComponent(tab.id)}/versions`);
            list.replaceChildren();
            for (const version of data.versions) {
                const row = document.createElement('div');
                row.className = 'ws-history-row' + (version.version === tab.file.version ? ' current' : '');
                const main = document.createElement('div');
                main.className = 'ws-history-main';
                const title = document.createElement('span');
                title.textContent = historySourceLabel(version.source);
                const date = document.createElement('span');
                date.className = 'ws-history-date';
                const savedAt = new Date(version.created_at).toLocaleString();
                date.textContent = savedAt;
                main.append(title, date);
                if (version.note) {
                    const note = document.createElement('div');
                    note.className = 'ws-history-note';
                    note.textContent = version.note;
                    main.appendChild(note);
                }
                if (version.version !== tab.file.version) {
                    const restore = mkButton('Restore', `Restore saved point from ${savedAt}`, async () => {
                        try {
                            await api('POST', `/api/files/${encodeURIComponent(tab.id)}/versions/${version.version}/restore`);
                            await reloadTab(tab);
                            historyPop.hidden = true;
                            getComms()?.showToast?.(`Restored saved point from ${savedAt}.`);
                        } catch (error) {
                            getComms()?.showToast?.(error.message, 'error');
                        }
                    });
                    row.append(main, restore);
                } else {
                    const current = document.createElement('span');
                    current.className = 'ws-history-current';
                    current.textContent = 'current';
                    row.append(main, current);
                }
                list.appendChild(row);
            }
            positionHistoryPopover();
        } catch (error) {
            list.textContent = error.message;
        }
    }

    // ── AI edits from the chat ──────────────────────────────────────────────

    const pendingToolCalls = new Map();   // call id -> { tool, args }

    function rememberToolCall(callId, tool, args) {
        if (tool !== 'lib_edit_file' || !Array.isArray(args?.ops)) return;
        if (pendingToolCalls.size > 50) pendingToolCalls.clear();
        pendingToolCalls.set(String(callId), { tool, args });
    }

    function handleToolResult(callId, tool, result, messageDiv) {
        if (!result || typeof result !== 'object') return;
        const file = result.file;
        if (!file || !file.id) return;
        const created = tool === 'lib_create_file';
        const anchors = Array.isArray(result.anchors) ? result.anchors : null;
        const remembered = pendingToolCalls.get(String(callId));
        pendingToolCalls.delete(String(callId));
        const ops = remembered?.args?.ops || null;

        const tab = tabOf(file.id);
        if (tab && !tab.loadFailed) {
            syncOpenTab(tab, { version: file.version, anchors, ops });
        }
        if (Array.isArray(anchors) && anchors.length) {
            offerWalkthrough(file.id, anchors);
        }
        window.Library?.refreshFiles?.();
        if (created) void openFile(file.id);
        if (messageDiv) {
            appendFileCard(messageDiv, file, created, result);
        }
    }

    async function syncOpenTab(tab, { version, anchors, ops }) {
        if (tab.conflict) return;
        if (tab.editor && ops && window.FilesCore) {
            try {
                const local = tab.editor.getContent();
                const applied = window.FilesCore.applyOps(tab.file.type, local, ops);
                if (!applied.ok) throw new Error(applied.error);
                if (tab.editor.applyEdit(applied.content) === false) throw new Error('editor rejected the edit');
                tab.file.version = version;
                if (anchors?.length) tab.editor.highlight?.(anchors);
                getComms()?.showToast?.(`AI edited "${tab.file.title}" — changes applied on top of yours.`);
                return;
            } catch (error) {
                console.warn('[Workspace] Could not merge AI edit:', error);
                tab.conflict = true;
                renderConflict(tab, version);
                return;
            }
        }
        await reloadTab(tab);
        const fresh = tabOf(tab.id);
        if (fresh?.editor && anchors?.length) fresh.editor.highlight(anchors);
    }

    // ── Optional AI-edit walkthrough ────────────────────────────────────────

    let walkthrough = null;

    function offerWalkthrough(fileId, anchors) {
        dismissWalkthrough();
        walkthrough = { fileId, anchors, index: 0, bar: null };
        const bar = el2('div', 'ws-walkthrough');
        bar.setAttribute('role', 'status');
        const label = el2('span', 'ws-walkthrough-text');
        label.textContent = `AI changed ${anchors.length} place${anchors.length === 1 ? '' : 's'}.`;
        const start = el2('button', 'ws-walkthrough-btn');
        start.textContent = 'Walk through';
        start.addEventListener('click', () => {
            void openFile(walkthrough.fileId);
            setTimeout(() => stepWalkthrough(0), 250);
        });
        const close = el2('button', 'ws-walkthrough-close');
        close.setAttribute('aria-label', 'Dismiss');
        close.textContent = '\u00d7';
        close.addEventListener('click', dismissWalkthrough);
        bar.append(label, start, close);
        document.body.appendChild(bar);
        walkthrough.bar = bar;
        setTimeout(() => { if (walkthrough?.bar === bar) bar.classList.add('show'); }, 10);
        setTimeout(dismissWalkthrough, 30000);
    }

    function stepWalkthrough(index) {
        if (!walkthrough) return;
        const tab = tabOf(walkthrough.fileId);
        if (!tab?.editor) return dismissWalkthrough();
        const anchors = walkthrough.anchors;
        if (index >= anchors.length) return dismissWalkthrough();
        walkthrough.index = index;
        tab.editor.highlight([anchors[index]]);
        const bar = walkthrough.bar;
        if (!bar) return;
        bar.querySelector('.ws-walkthrough-text').textContent = `Change ${index + 1} of ${anchors.length}`;
        let next = bar.querySelector('.ws-walkthrough-next');
        if (!next) {
            next = el2('button', 'ws-walkthrough-btn ws-walkthrough-next');
            next.textContent = 'Next';
            next.addEventListener('click', () => stepWalkthrough(walkthrough ? walkthrough.index + 1 : 0));
            bar.insertBefore(next, bar.querySelector('.ws-walkthrough-close'));
        }
        next.textContent = index + 1 >= anchors.length ? 'Done' : 'Next';
    }

    function dismissWalkthrough() {
        if (!walkthrough) return;
        const bar = walkthrough.bar;
        walkthrough = null;
        if (bar) {
            bar.classList.remove('show');
            setTimeout(() => bar.remove(), 250);
        }
    }

    function el2(tag, className) {
        const node = document.createElement(tag);
        node.className = className;
        return node;
    }

    function appendFileCard(messageDiv, file, created, result = {}) {
        const meta = TYPE_META[file.type] || TYPE_META.doc;
        const content = messageDiv.querySelector('.message-content');
        let cards = messageDiv.querySelector('.ws-file-cards');
        if (!cards) {
            cards = document.createElement('div');
            cards.className = 'ws-file-cards';
            if (content?.parentElement) content.parentElement.insertBefore(cards, content.nextSibling);
            else messageDiv.appendChild(cards);
        }
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'ws-file-card' + (created ? ' created' : ' updated');
        card.dataset.fileId = file.id;
        const icon = svgIcon(meta.icon, 16);
        const text = document.createElement('span');
        text.className = 'ws-file-card-text';
        const verb = created ? 'Created' : 'Updated';
        text.textContent = `${verb} ${meta.label.toLowerCase()}: ${file.title}`;
        const openLabel = document.createElement('span');
        openLabel.className = 'ws-file-card-open';
        openLabel.textContent = created ? 'Open' : 'Show';
        card.append(icon, text, openLabel);
        card.addEventListener('click', () => {
            openFile(file.id, { highlight: created ? null : (Array.isArray(result.anchors) ? result.anchors : null) });
        });
        const existing = [...cards.querySelectorAll('.ws-file-card')].find(item => item.dataset.fileId === file.id);
        if (existing) existing.replaceWith(card);
        else cards.appendChild(card);
    }

    // ── Read-only projection fallback (no editor bundle yet) ────────────────

    function projectionNode(file) {
        const wrap = document.createElement('div');
        wrap.className = 'ws-projection';
        const note = document.createElement('div');
        note.className = 'ws-projection-note';
        note.textContent = 'This editor is not installed yet. Showing the file contents read-only.';
        const pre = document.createElement('pre');
        try {
            pre.textContent = window.FilesCore?.projectFile(file.type, file.content).text || '(empty)';
        } catch (error) {
            pre.textContent = `Could not read this file: ${error.message}`;
        }
        wrap.append(note, pre);
        return wrap;
    }

    function errorNode(message) {
        const node = document.createElement('div');
        node.className = 'ws-error';
        node.textContent = message;
        return node;
    }

    // ── Editor registration (bundles call this) ─────────────────────────────

    function registerEditor(type, factory) {
        if (!TYPE_META[type]) throw new Error(`Unknown file type: ${type}`);
        editors.set(type, factory);
        for (const tab of tabs.values()) {
            if (tab.file?.type === type && !tab.editor && !tab.loadFailed) {
                tab.container.replaceChildren();
                instantiateEditor(tab);
            }
        }
    }

    // ── Public API ──────────────────────────────────────────────────────────

    window.Workspace = {
        openFile,
        open: openPanel,
        close,
        isOpen: () => state.open,
        registerEditor,
        handleToolResult,
        renderFileCard(messageDiv, record) {
            if (!record?.fileId) return;
            appendFileCard(messageDiv, {
                id: record.fileId,
                type: record.type,
                title: record.title,
                version: record.version
            }, record.created);
        },
        rememberToolCall,
        get activeFileId() { return activeId; },
        _tabs: tabs,
        _state: state
    };

    document.addEventListener('DOMContentLoaded', () => {
        document.body.addEventListener('dblclick', event => {
            const tab = event.target.closest?.('.workspace-tab');
            if (tab?.dataset.fileId) renameTab(tab.dataset.fileId);
        });
    });

    window.addEventListener('resize', () => {
        if (!panelEl || !state.open) return;
        syncNarrow();
        positionHistoryPopover();
    });
})();