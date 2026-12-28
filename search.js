'use strict';

// Global search palette (Ctrl+Shift+K) across chats, projects and artifacts,
// served by /api/store/search. Everything rendered here is untrusted data
// (titles, snippets) and goes through textContent, never innerHTML.

(function SearchInit() {
    const DEBOUNCE_MS = 160;
    let backdrop = null;
    let input = null;
    let resultsEl = null;
    let state = { loading: false, error: null, chats: [], artifacts: [], projects: [] };
    let flatItems = [];       // ordered [{ kind, data }]
    let selectedIndex = 0;
    let debounceTimer = null;
    let searchToken = 0;
    let lastQuery = '';
    let installed = false;

    function formatDate(updatedAt) {
        const date = new Date(Number(updatedAt) || 0);
        if (!Number.isFinite(date.getTime()) || date.getTime() === 0) return '';
        const now = new Date();
        const sameYear = date.getFullYear() === now.getFullYear();
        return date.toLocaleDateString(undefined, sameYear
            ? { month: 'short', day: 'numeric' }
            : { year: 'numeric', month: 'short', day: 'numeric' });
    }

    function buildFlatItems() {
        const items = [];
        for (const chat of state.chats) items.push({ kind: 'chat', data: chat });
        for (const project of state.projects) items.push({ kind: 'project', data: project });
        for (const artifact of state.artifacts) items.push({ kind: 'artifact', data: artifact });
        return items;
    }

    function render() {
        if (!resultsEl) return;
        resultsEl.replaceChildren();
        if (state.error) {
            const status = document.createElement('div');
            status.className = 'search-status';
            status.textContent = state.error;
            resultsEl.appendChild(status);
            return;
        }
        if (state.loading) {
            const status = document.createElement('div');
            status.className = 'search-status';
            status.textContent = 'Searching…';
            resultsEl.appendChild(status);
            return;
        }
        const groups = [
            { kind: 'chat', label: 'Chats', items: state.chats },
            { kind: 'project', label: 'Projects', items: state.projects },
            { kind: 'artifact', label: 'Artifacts', items: state.artifacts }
        ];
        let any = false;
        for (const group of groups) {
            if (!group.items.length) continue;
            any = true;
            const label = document.createElement('div');
            label.className = 'search-group-label';
            label.textContent = group.label;
            resultsEl.appendChild(label);
            for (const item of group.items) {
                resultsEl.appendChild(renderItem(group.kind, item));
            }
        }
        if (!any) {
            const status = document.createElement('div');
            status.className = 'search-status';
            status.textContent = lastQuery ? `No results for "${lastQuery}".` : 'Type to search chats, projects and artifacts.';
            resultsEl.appendChild(status);
        }
    }

    function renderItem(kind, item) {
        const index = flatItems.findIndex(entry => entry.kind === kind && entry.data.id === item.id);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'search-item' + (index === selectedIndex ? ' selected' : '');
        button.dataset.index = String(index);

        const title = document.createElement('div');
        title.className = 'search-item-title';
        const kindLabel = document.createElement('span');
        kindLabel.className = 'search-item-kind';
        kindLabel.textContent = kind === 'artifact' ? (item.type || 'artifact') : kind;
        const name = document.createElement('span');
        name.className = 'search-item-name';
        name.textContent = String(item.title || item.name || 'Untitled');
        const date = document.createElement('span');
        date.className = 'search-item-date';
        date.textContent = formatDate(item.updated_at || item.updatedAt);
        title.append(kindLabel, name, date);
        button.appendChild(title);

        const snippetText = String(item.snippet || '').trim();
        if (snippetText) {
            const snippet = document.createElement('div');
            snippet.className = 'search-item-snippet';
            snippet.textContent = snippetText;
            button.appendChild(snippet);
        }
        button.addEventListener('click', () => selectIndex(index));
        return button;
    }

    function updateSelection() {
        const nodes = resultsEl ? [...resultsEl.querySelectorAll('.search-item')] : [];
        nodes.forEach(node => {
            node.classList.toggle('selected', Number(node.dataset.index) === selectedIndex);
            if (Number(node.dataset.index) === selectedIndex) node.scrollIntoView({ block: 'nearest' });
        });
    }

    async function runSearch(query) {
        const token = ++searchToken;
        state = { loading: true, error: null, chats: [], artifacts: [], projects: [] };
        flatItems = [];
        selectedIndex = 0;
        render();
        if (!query) {
            state.loading = false;
            render();
            return;
        }
        try {
            const response = await fetch(`/api/store/search?q=${encodeURIComponent(query)}`);
            const data = await response.json();
            if (token !== searchToken) return;   // a newer query already finished
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            state = {
                loading: false,
                error: null,
                chats: Array.isArray(data.chats) ? data.chats : [],
                artifacts: Array.isArray(data.artifacts) ? data.artifacts : [],
                projects: Array.isArray(data.projects) ? data.projects : []
            };
        } catch (error) {
            if (token !== searchToken) return;
            state = { loading: false, error: `Search failed: ${error.message}`, chats: [], artifacts: [], projects: [] };
        }
        flatItems = buildFlatItems();
        selectedIndex = flatItems.length ? 0 : -1;
        render();
    }

    function onInput() {
        const query = (input?.value || '').trim().slice(0, 200);
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            if (query === lastQuery) return;
            lastQuery = query;
            runSearch(query);
        }, DEBOUNCE_MS);
    }

    function moveSelection(delta) {
        if (!flatItems.length) return;
        selectedIndex = Math.max(0, Math.min(flatItems.length - 1, selectedIndex + delta));
        updateSelection();
    }

    function selectIndex(index) {
        const entry = flatItems[index];
        if (!entry) return;
        close();
        void openResult(entry);
    }

    // If a chat exists on the server but not in this browser's cache (for
    // example a new device), fetch it into the cache before loading it.
    async function ensureChatCached(chatId) {
        const chatId_ = String(chatId || '');
        if (!chatId_) return;
        try {
            const cached = JSON.parse(localStorage.getItem('aether-conversations') || '[]');
            if (cached.some(chat => chat && chat.id === chatId_)) return;
            const response = await fetch(`/api/store/chats/${encodeURIComponent(chatId_)}`);
            if (!response.ok) return;
            const { chat } = await response.json();
            if (!chat || chat.id !== chatId_) return;
            const merged = [chat, ...cached].sort((a, b) =>
                (Number(b.updatedAt || b.timestamp) || 0) - (Number(a.updatedAt || a.timestamp) || 0));
            localStorage.setItem('aether-conversations', JSON.stringify(merged));
        } catch (error) {
            console.warn('[Search] Could not fetch chat into local cache:', error.message);
        }
    }

    // Comms is a top-level const in the main page script: it is not a window
    // property, but script-level bindings are shared, so fall back to it.
    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; }
        catch { return null; }
    }

    async function openResult(entry) {
        const comms = getComms();
        if (!comms) return;
        if (entry.kind === 'chat') {
            await ensureChatCached(entry.data.id);
            comms.loadConversation(String(entry.data.id));
        } else if (entry.kind === 'artifact') {
            const chatId = String(entry.data.chatId || entry.data.chat_id || '');
            if (chatId) {
                await ensureChatCached(chatId);
                comms.loadConversation(chatId);
            }
            // After the conversation loads, open the artifact panel for it.
            setTimeout(() => {
                if (typeof comms.openArtifactPanel === 'function' && entry.data.id) {
                    comms.openArtifactPanel(String(entry.data.id));
                }
            }, 80);
        } else if (entry.kind === 'project') {
            if (window.Projects && typeof window.Projects.open === 'function') window.Projects.open(entry.data.id);
        }
    }

    function buildPalette() {
        backdrop = document.createElement('div');
        backdrop.className = 'search-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => {
            if (event.target === backdrop) close();
        });

        const palette = document.createElement('div');
        palette.className = 'search-palette';
        palette.setAttribute('role', 'dialog');
        palette.setAttribute('aria-modal', 'true');
        palette.setAttribute('aria-label', 'Search');

        const inputRow = document.createElement('div');
        inputRow.className = 'search-input-row';
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('width', '16');
        icon.setAttribute('height', '16');
        icon.setAttribute('fill', 'none');
        icon.setAttribute('stroke', 'currentColor');
        icon.setAttribute('stroke-width', '2');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('stroke-linecap', 'round');
        path.setAttribute('stroke-linejoin', 'round');
        path.setAttribute('d', 'm21 21-4.34-4.34M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0Z');
        icon.appendChild(path);
        input = document.createElement('input');
        input.className = 'search-input';
        input.type = 'search';
        input.placeholder = 'Search chats, projects, artifacts…';
        input.setAttribute('aria-label', 'Search chats, projects and artifacts');
        input.autocomplete = 'off';
        input.spellcheck = false;
        const kbd = document.createElement('span');
        kbd.className = 'search-kbd-hint';
        kbd.textContent = 'Esc to close';
        inputRow.append(icon, input, kbd);

        resultsEl = document.createElement('div');
        resultsEl.className = 'search-results';

        palette.append(inputRow, resultsEl);
        backdrop.appendChild(palette);
        document.body.appendChild(backdrop);

        input.addEventListener('input', onInput);
        input.addEventListener('keydown', event => {
            if (event.key === 'ArrowDown') { event.preventDefault(); moveSelection(1); }
            else if (event.key === 'ArrowUp') { event.preventDefault(); moveSelection(-1); }
            else if (event.key === 'Enter') { event.preventDefault(); selectIndex(selectedIndex); }
            else if (event.key === 'Escape') { event.preventDefault(); close(); }
        });
    }

    function open() {
        if (!backdrop) buildPalette();
        backdrop.hidden = false;
        lastQuery = '';
        input.value = '';
        state = { loading: false, error: null, chats: [], artifacts: [], projects: [] };
        flatItems = [];
        selectedIndex = -1;
        render();
        input.focus();
    }

    function close() {
        if (!backdrop) return;
        backdrop.hidden = true;
        clearTimeout(debounceTimer);
        searchToken++;
    }

    function isOpen() {
        return !!backdrop && !backdrop.hidden;
    }

    function init() {
        if (installed) return;
        installed = true;

        document.addEventListener('keydown', event => {
            if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'k') {
                event.preventDefault();
                if (isOpen()) close(); else open();
            } else if (event.key === 'Escape' && isOpen()) {
                close();
            }
        });

        // Sidebar link (only added once this screen exists — it does now).
        if (window.Shell?.registerSidebarLink) {
            window.Shell.registerSidebarLink({
                id: 'search',
                label: 'Search',
                hint: 'Ctrl+Shift+K',
                onSelect: open
            });
        }
    }

    window.Search = {
        open,
        close,
        isOpen,
        init,
        _buildFlatItems: buildFlatItems,
        _formatDate: formatDate
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
