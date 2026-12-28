'use strict';

// Your library: Recents, Artifacts and Chats with search, type and
// active/archived filters. Chats come from the local cache (kept in step with
// the server by ServerStore); artifacts come from the server's artifact index.
// All titles and snippets are untrusted text: rendered with textContent only.

(function LibraryInit() {
    const TABS = ['recents', 'artifacts', 'chats'];
    let backdrop = null;
    let contentEl = null;
    let state = {
        tab: 'recents',
        query: '',
        type: 'all',
        archive: 'active',       // active | archived | all
        loading: false,
        error: null,
        chats: [],
        artifacts: []
    };

    function readLocalChats() {
        try {
            return JSON.parse(localStorage.getItem('aether-conversations') || '[]') || [];
        } catch { return []; }
    }

    function chatStamp(chat) {
        return Number(chat?.updatedAt || chat?.timestamp) || 0;
    }

    function normalizeChats(raw) {
        return (Array.isArray(raw) ? raw : [])
            .filter(chat => chat && typeof chat.id === 'string' && chat.id
                && (chat.history === undefined || Array.isArray(chat.history)))
            .map(chat => ({
                id: chat.id,
                title: String(chat.title || 'Untitled conversation').slice(0, 120),
                updatedAt: chatStamp(chat),
                archived: chat.archived === true,
                snippet: firstUserText(chat)
            }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    function firstUserText(chat) {
        const message = (Array.isArray(chat.history) ? chat.history : []).find(m => m?.role === 'user');
        if (!message) return '';
        if (typeof message.content === 'string') return message.content.slice(0, 160);
        if (Array.isArray(message.content)) {
            const part = message.content.find(p => p?.type === 'text');
            return part ? String(part.text).slice(0, 160) : '';
        }
        return '';
    }

    function normalizeArtifacts(raw) {
        return (Array.isArray(raw) ? raw : [])
            .filter(artifact => artifact && typeof artifact.id === 'string' && artifact.id)
            .map(artifact => ({
                id: artifact.id,
                chatId: String(artifact.chatId || artifact.conversationId || ''),
                title: String(artifact.title || 'Untitled artifact').slice(0, 120),
                type: String(artifact.type || '').slice(0, 60) || 'artifact',
                updatedAt: Number(artifact.updatedAt || artifact.updated_at || artifact.createdAt) || 0,
                snippet: String(artifact.content || '').slice(0, 160).trim()
            }))
            .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    function artifactKind(type) {
        if (type.startsWith('image')) return 'image';
        if (type === 'text/html' || type === 'html') return 'html';
        if (type.includes('markdown')) return 'markdown';
        if (type === 'react' || type.includes('javascript')) return 'code';
        return 'text';
    }

    // Pure filter used by every tab.
    function filterChats(chats, { query, archive }) {
        const q = String(query || '').trim().toLocaleLowerCase();
        return chats.filter(chat => {
            if (archive === 'active' && chat.archived) return false;
            if (archive === 'archived' && !chat.archived) return false;
            if (q && !chat.title.toLocaleLowerCase().includes(q) && !chat.snippet.toLocaleLowerCase().includes(q)) return false;
            return true;
        });
    }

    function filterArtifacts(artifacts, { query, type }) {
        const q = String(query || '').trim().toLocaleLowerCase();
        return artifacts.filter(artifact => {
            if (type !== 'all' && artifactKind(artifact.type) !== type) return false;
            if (q && !artifact.title.toLocaleLowerCase().includes(q)
                && !artifact.snippet.toLocaleLowerCase().includes(q)) return false;
            return true;
        });
    }

    function recentsItems(chats, artifacts, limit = 20) {
        return [
            ...chats.filter(chat => !chat.archived).map(chat => ({ kind: 'chat', item: chat, at: chat.updatedAt })),
            ...artifacts.map(artifact => ({ kind: 'artifact', item: artifact, at: artifact.updatedAt }))
        ].sort((a, b) => b.at - a.at).slice(0, limit);
    }

    function formatDate(stamp) {
        const date = new Date(Number(stamp) || 0);
        if (!Number.isFinite(date.getTime()) || date.getTime() === 0) return '';
        return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    }

    async function refresh() {
        state.loading = true;
        state.error = null;
        render();
        try {
            const [chats, artifactsResponse] = await Promise.all([
                Promise.resolve(readLocalChats()),
                fetch('/api/store/artifacts').then(r => r.json())
            ]);
            state.chats = normalizeChats(chats);
            state.artifacts = normalizeArtifacts(artifactsResponse.artifacts || []);
        } catch (error) {
            state.error = `Could not load the library: ${error.message}`;
            state.chats = normalizeChats(readLocalChats());
            state.artifacts = [];
        }
        state.loading = false;
        render();
    }

    // ── Rendering (text nodes only) ─────────────────────────────────────────────

    function render() {
        if (!contentEl) return;
        contentEl.replaceChildren();
        if (state.loading) {
            contentEl.appendChild(statusNode('Loading…'));
            return;
        }
        if (state.tab === 'artifacts') {
            renderArtifacts();
            return;
        }
        if (state.tab === 'chats') {
            renderChats();
            return;
        }
        renderRecents();
    }

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'library-status';
        node.textContent = text;
        return node;
    }

    // Opens a new chat with the prompt filled in, for the person to finish.
    function startPrompt(text) {
        close();
        document.getElementById('new-conversation')?.click();
        const input = document.getElementById('chat-input');
        if (!input) return;
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
    }

    function emptyState() {
        const ideas = [
            ['Build a habit tracker', 'App', 'Build me a habit tracker web app.'],
            ['Turn notes into a plan', 'Document', 'Turn these notes into a clear plan:\n\n'],
            ['Mock up a landing page', 'Design', 'Mock up a landing page for '],
            ['Pitch an idea', 'Slides', 'Make me a short pitch deck for ']
        ];
        const box = document.createElement('div');
        box.className = 'library-empty';
        const title = document.createElement('h3');
        title.textContent = 'Make something';
        const text = document.createElement('p');
        text.textContent = 'A document, slides, or any app you can describe.';
        const surprise = document.createElement('button');
        surprise.type = 'button';
        surprise.textContent = 'Surprise me';
        surprise.addEventListener('click', () => startPrompt(ideas[Math.floor(Math.random() * ideas.length)][2]));
        const grid = document.createElement('div');
        grid.className = 'library-ideas';
        for (const [name, kind, prompt] of ideas) {
            const card = document.createElement('button');
            card.type = 'button';
            const small = document.createElement('small');
            small.textContent = kind;
            card.append(name, small);
            card.addEventListener('click', () => startPrompt(prompt));
            grid.appendChild(card);
        }
        box.append(title, text, surprise, grid);
        return box;
    }

    function renderRecents() {
        const items = recentsItems(filterChats(state.chats, { query: state.query, archive: state.archive }), filterArtifacts(state.artifacts, { query: state.query, type: state.type }));
        if (state.error) contentEl.appendChild(statusNode(state.error));
        if (!items.length) {
            contentEl.appendChild(state.query ? statusNode('Nothing matches this search.') : emptyState());
            return;
        }
        for (const entry of items) {
            if (entry.kind === 'chat') contentEl.appendChild(chatRow(entry.item, false));
            else contentEl.appendChild(artifactRow(entry.item, false));
        }
    }

    function renderChats() {
        const chats = filterChats(state.chats, { query: state.query, archive: state.archive });
        if (state.error) contentEl.appendChild(statusNode(state.error));
        if (!chats.length) {
            const archived = state.archive === 'archived';
            contentEl.appendChild(statusNode(archived ? 'No archived chats.' : 'No chats yet. Start one with New chat.'));
            return;
        }
        for (const chat of chats) contentEl.appendChild(chatRow(chat, true));
    }

    function renderArtifacts() {
        const artifacts = filterArtifacts(state.artifacts, { query: state.query, type: state.type });
        if (state.error) contentEl.appendChild(statusNode(state.error));
        if (!artifacts.length && !state.query && state.type === 'all') {
            contentEl.appendChild(emptyState());
            return;
        }
        if (!artifacts.length) {
            contentEl.appendChild(statusNode(state.query || state.type !== 'all'
                ? 'No artifacts match this search or filter.'
                : 'No artifacts yet. Ask the assistant to build one and it will show up here.'));
            return;
        }
        const grid = document.createElement('div');
        grid.className = 'library-grid';
        for (const artifact of artifacts) {
            const card = document.createElement('button');
            card.type = 'button';
            card.className = 'library-card';
            const preview = document.createElement('div');
            preview.className = 'library-card-preview';
            preview.textContent = artifact.snippet || artifact.title;
            const title = document.createElement('div');
            title.className = 'library-item-title';
            title.textContent = artifact.title;
            const meta = document.createElement('div');
            meta.className = 'library-card-meta';
            const badge = document.createElement('span');
            badge.className = 'library-badge';
            badge.textContent = artifactKind(artifact.type);
            const date = document.createElement('span');
            date.textContent = formatDate(artifact.updatedAt);
            meta.append(badge, date);
            card.append(preview, title, meta);
            card.addEventListener('click', () => openArtifact(artifact));
            grid.appendChild(card);
        }
        contentEl.appendChild(grid);
    }

    function chatRow(chat, withActions) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'library-item';
        const main = document.createElement('div');
        main.className = 'library-item-main';
        const title = document.createElement('div');
        title.className = 'library-item-title';
        title.textContent = chat.title;
        const sub = document.createElement('div');
        sub.className = 'library-item-sub';
        sub.textContent = chat.snippet || 'No messages';
        main.append(title, sub);
        const meta = document.createElement('div');
        meta.className = 'library-item-meta';
        const badge = document.createElement('span');
        badge.className = 'library-badge';
        badge.textContent = 'chat';
        const date = document.createElement('span');
        date.textContent = formatDate(chat.updatedAt);
        meta.append(badge, date);
        if (withActions) {
            const archive = document.createElement('button');
            archive.type = 'button';
            archive.className = 'library-item-action';
            archive.textContent = chat.archived ? 'Unarchive' : 'Archive';
            archive.addEventListener('click', event => {
                event.stopPropagation();
                setChatArchived(chat.id, !chat.archived);
            });
            const del = document.createElement('button');
            del.type = 'button';
            del.className = 'library-item-action library-danger';
            del.textContent = 'Delete';
            del.addEventListener('click', event => {
                event.stopPropagation();
                confirmDelete(chat);
            });
            meta.append(archive, del);
        }
        row.append(main, meta);
        row.addEventListener('click', () => openChat(chat.id));
        return row;
    }

    function artifactRow(artifact, withActions) {
        void withActions;
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'library-item';
        const main = document.createElement('div');
        main.className = 'library-item-main';
        const title = document.createElement('div');
        title.className = 'library-item-title';
        title.textContent = artifact.title;
        const sub = document.createElement('div');
        sub.className = 'library-item-sub';
        sub.textContent = artifact.snippet || artifact.type;
        main.append(title, sub);
        const meta = document.createElement('div');
        meta.className = 'library-item-meta';
        const badge = document.createElement('span');
        badge.className = 'library-badge';
        badge.textContent = artifactKind(artifact.type);
        const date = document.createElement('span');
        date.textContent = formatDate(artifact.updatedAt);
        meta.append(badge, date);
        row.append(main, meta);
        row.addEventListener('click', () => openArtifact(artifact));
        return row;
    }

    // ── Actions ─────────────────────────────────────────────────────────────────

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    function openChat(id) {
        close();
        getComms()?.loadConversation(String(id));
    }

    async function openArtifact(artifact) {
        close();
        const comms = getComms();
        if (!comms) return;
        if (artifact.chatId) {
            // Make sure the chat is in the local cache before loading it.
            try {
                const cached = JSON.parse(localStorage.getItem('aether-conversations') || '[]');
                if (!cached.some(chat => chat?.id === artifact.chatId)) {
                    const response = await fetch(`/api/store/chats/${encodeURIComponent(artifact.chatId)}`);
                    if (response.ok) {
                        const { chat } = await response.json();
                        if (chat) localStorage.setItem('aether-conversations',
                            JSON.stringify([chat, ...cached]));
                    }
                }
            } catch { /* the chat stays missing; the panel just won't open */ }
            comms.loadConversation(artifact.chatId);
        }
        setTimeout(() => {
            if (typeof comms.openArtifactPanel === 'function') comms.openArtifactPanel(artifact.id);
        }, 80);
    }

    // Toggle archived on a conversation entry in the local cache and mirror it
    // to the server through the same save path Comms uses.
    function setChatArchived(convId, archived) {
        try {
            const chats = readLocalChats();
            const chat = chats.find(entry => entry?.id === convId);
            if (!chat) return false;
            chat.archived = archived === true;
            chat.updatedAt = Date.now();
            localStorage.setItem('aether-conversations', JSON.stringify(chats));
            window.ServerStore?.saveChat(chat);
            const chat2 = getComms();
            if (chat2 && typeof chat2.loadConversationsList === 'function') chat2.loadConversationsList();
            refresh();
            return true;
        } catch (error) {
            console.error('[Library] Could not archive chat:', error);
            return false;
        }
    }

    function confirmDelete(chat) {
        const comms = getComms();
        if (!comms) return;
        if (window.confirm(`Delete chat "${chat.title}"? This also deletes its workspace.`)) {
            comms.deleteConversation(chat.id);
            setTimeout(refresh, 50);
        }
    }

    function newChat() {
        close();
        getComms()?.clearChat();
    }

    // ── Shell ──────────────────────────────────────────────────────────────────

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'library-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => {
            if (event.target === backdrop) close();
        });

        const dialog = document.createElement('div');
        dialog.className = 'library-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Your library');

        const bar = document.createElement('div');
        bar.className = 'library-bar';
        const heading = document.createElement('h2');
        heading.textContent = 'Your library';
        const actions = document.createElement('div');
        actions.className = 'library-actions';
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = 'Close';
        closeBtn.classList.add('app-close');
        closeBtn.title = 'Close';
        closeBtn.addEventListener('click', close);
        bar.append(heading, actions);

        const toolbar = document.createElement('div');
        toolbar.className = 'library-toolbar';
        const search = document.createElement('input');
        search.type = 'search';
        search.placeholder = 'Search your library…';
        search.setAttribute('aria-label', 'Search your library');
        search.addEventListener('input', () => {
            state.query = search.value;
            render();
        });
        const typeFilter = document.createElement('select');
        typeFilter.setAttribute('aria-label', 'Filter by type');
        for (const [value, label] of [['all', 'All types'], ['html', 'HTML pages'], ['code', 'Code'], ['markdown', 'Markdown'], ['text', 'Text'], ['image', 'Images']]) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            typeFilter.appendChild(option);
        }
        typeFilter.addEventListener('change', () => {
            state.type = typeFilter.value;
            render();
        });
        const archiveFilter = document.createElement('select');
        archiveFilter.setAttribute('aria-label', 'Filter by active or archived');
        for (const [value, label] of [['active', 'Active'], ['archived', 'Archived'], ['all', 'All']]) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = label;
            archiveFilter.appendChild(option);
        }
        archiveFilter.addEventListener('change', () => {
            state.archive = archiveFilter.value;
            render();
        });
        const menu = document.createElement('details');
        menu.className = 'library-new';
        const summary = document.createElement('summary');
        summary.textContent = 'New';
        const items = document.createElement('div');
        const choose = (label, onClick) => {
            const item = document.createElement('button');
            item.type = 'button';
            item.textContent = label;
            item.addEventListener('click', () => { menu.open = false; onClick(); });
            items.appendChild(item);
        };
        choose('Document', () => { close(); window.Documents?.open(); });
        choose('Slides', () => startPrompt('Make me a slide deck about '));
        choose('Spreadsheet', () => startPrompt('Make me a spreadsheet for '));
        choose('App', () => startPrompt('Build me a small web app that '));
        choose('Chat', newChat);
        choose('Plugins', () => { close(); window.Plugins?.open(); });
        menu.append(summary, items);
        backdrop.addEventListener('click', event => { if (!menu.contains(event.target)) menu.open = false; });
        actions.append(search, closeBtn);

        const tabs = document.createElement('div');
        tabs.className = 'library-tabs';
        for (const tab of TABS) {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.tab = tab;
            button.textContent = tab === 'recents' ? 'Recents' : tab === 'artifacts' ? 'Artifacts' : 'Chats';
            button.addEventListener('click', () => {
                state.tab = tab;
                typeFilter.hidden = tab === 'artifacts' ? false : tab !== 'recents';
                archiveFilter.hidden = tab === 'artifacts';
                syncTabs();
                render();
            });
            tabs.appendChild(button);
        }

        contentEl = document.createElement('div');
        contentEl.className = 'library-content';

        toolbar.append(tabs, typeFilter, archiveFilter, menu);
        dialog.append(bar, toolbar, contentEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);

        function syncTabs() {
            for (const button of tabs.querySelectorAll('button')) {
                if (button.dataset.tab === state.tab) button.setAttribute('aria-current', 'true');
                else button.removeAttribute('aria-current');
            }
        }
        syncTabs();
        typeFilter.hidden = state.tab !== 'artifacts' && state.tab !== 'recents';
        archiveFilter.hidden = state.tab === 'artifacts';
    }

    function open(tab) {
        if (!backdrop) buildDialog();
        state.tab = TABS.includes(tab) ? tab : 'recents';
        if (!backdrop.hidden) {
            refresh();
            return;
        }
        backdrop.hidden = false;
        // Re-read local chats so a chat saved after the last open shows up.
        state.chats = normalizeChats(readLocalChats());
        render();
        refresh();
    }

    function close() {
        if (backdrop) backdrop.hidden = true;
    }

    function isOpen() {
        return !!backdrop && !backdrop.hidden;
    }

    function init() {
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && isOpen()) close();
        });
        if (window.Shell?.registerSidebarLink) {
            window.Shell.registerSidebarLink({
                id: 'library',
                label: 'Your library',
                onSelect: open
            });
        }
    }

    window.Library = {
        open,
        close,
        isOpen,
        init,
        _normalizeChats: normalizeChats,
        _normalizeArtifacts: normalizeArtifacts,
        _filterChats: filterChats,
        _filterArtifacts: filterArtifacts,
        _recentsItems: recentsItems,
        _artifactKind: artifactKind,
        _setChatArchived: setChatArchived
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
