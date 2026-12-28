'use strict';

// The "..." menu beside the chat title: Pin, Rename, Share chat, Delete, plus
// keyboard shortcuts (P, R, Backspace) that never fire while typing.

(function ChatMenuInit() {
    let menuEl = null;
    let shareDialogEl = null;
    let targetId = null; // chat the open menu acts on; null = current chat

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    function readChats() {
        try { return JSON.parse(localStorage.getItem('aether-conversations') || '[]') || []; }
        catch { return []; }
    }

    function writeChats(chats) {
        try { localStorage.setItem('aether-conversations', JSON.stringify(chats)); } catch { /* full cache */ }
    }

    function currentEntry() {
        const comms = getComms();
        const id = targetId || comms?.currentConversationId;
        if (!id) return null;
        return readChats().find(chat => chat?.id === id) || null;
    }

    function updateEntry(convId, mutate) {
        const chats = readChats();
        const chat = chats.find(entry => entry?.id === convId);
        if (!chat) return null;
        mutate(chat);
        writeChats(chats);
        if (window.ServerStore) ServerStore.saveChat(chat);
        const comms = getComms();
        if (comms && typeof comms.loadConversationsList === 'function') comms.loadConversationsList();
        refreshTitle();
        return chat;
    }

    function refreshTitle() {
        const titleEl = document.getElementById('chat-title');
        if (!titleEl) return;
        const comms = getComms();
        const entry = readChats().find(chat => chat?.id === comms?.currentConversationId);
        const project = window.Projects?.current?.();
        titleEl.textContent = (project ? `${project.name} / ` : '')
            + (entry ? String(entry.title || 'Untitled conversation') : 'New chat');
        void comms;
    }

    // ── Actions ────────────────────────────────────────────────────────────────

    function togglePin() {
        const entry = currentEntry();
        if (!entry) return;
        updateEntry(entry.id, chat => { chat.pinned = chat.pinned !== true; });
        closeMenu();
    }

    function rename() {
        const entry = currentEntry();
        if (!entry) return;
        const next = window.prompt('Rename chat', String(entry.title || ''));
        if (next === null) return closeMenu();
        const clean = next.trim().slice(0, 120);
        if (!clean) return closeMenu();
        updateEntry(entry.id, chat => { chat.title = clean; });
        closeMenu();
    }

    function deleteChat() {
        const entry = currentEntry();
        if (!entry) return;
        closeMenu();
        if (!window.confirm(`Delete chat "${entry.title || 'Untitled'}"? This also deletes its workspace.`)) return;
        getComms()?.deleteConversation(entry.id);
    }

    function addToProject() {
        const entry = currentEntry();
        if (!entry) return;
        closeMenu();
        if (window.Projects && typeof window.Projects.pickFor === 'function') {
            window.Projects.pickFor(entry.id);
        }
    }

    async function toggleShare() {
        const entry = currentEntry();
        if (!entry) return;
        closeMenu();
        try {
            const response = await fetch('/api/share', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ conversationId: entry.id, action: 'status' })
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            showShareDialog(entry.id, data.shared === true ? data.url : null);
        } catch (error) {
            const comms = getComms();
            if (comms?.showToast) comms.showToast(`Share failed: ${error.message}`, 'error');
        }
    }

    function showShareDialog(conversationId, existingUrl) {
        closeShareDialog();
        const backdrop = document.createElement('div');
        backdrop.className = 'search-backdrop';
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) closeShareDialog(); });
        const dialog = document.createElement('div');
        dialog.className = 'share-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Share chat');

        const heading = document.createElement('h3');
        heading.textContent = 'Share chat';
        const intro = document.createElement('p');
        intro.textContent = existingUrl
            ? 'Anyone with this link can read this chat. It shows no keys or tokens and can be turned off at any time.'
            : 'Turn on a private link for this chat. Anyone with the link can read it (never any keys or tokens).';
        dialog.append(heading, intro);

        let urlInput = null;
        if (existingUrl) {
            const row = document.createElement('div');
            row.className = 'share-url-row';
            urlInput = document.createElement('input');
            urlInput.readOnly = true;
            urlInput.value = existingUrl;
            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.textContent = 'Copy';
            copyBtn.addEventListener('click', () => {
                navigator.clipboard?.writeText(existingUrl);
                closeShareDialog();
                getComms()?.showToast('Link copied.');
            });
            row.append(urlInput, copyBtn);
            dialog.appendChild(row);
        }

        const actions = document.createElement('div');
        actions.className = 'share-actions';
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.textContent = existingUrl ? 'Turn off sharing' : 'Turn on sharing';
        toggleBtn.addEventListener('click', async () => {
            try {
                const response = await fetch('/api/share', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ conversationId, action: existingUrl ? 'off' : 'on' })
                });
                const data = await response.json();
                if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
                if (existingUrl) {
                    closeShareDialog();
                    getComms()?.showToast('Sharing turned off.');
                } else {
                    closeShareDialog();
                    showShareDialog(conversationId, data.url);
                }
            } catch (error) {
                getComms()?.showToast(`Share failed: ${error.message}`, 'error');
            }
        });
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.textContent = 'Close';
        closeBtn.addEventListener('click', closeShareDialog);
        actions.append(toggleBtn, closeBtn);
        dialog.appendChild(actions);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
        shareDialogEl = backdrop;
    }

    function closeShareDialog() {
        shareDialogEl?.remove();
        shareDialogEl = null;
    }

    // ── Menu ──────────────────────────────────────────────────────────────────

    function buildMenu() {
        const menu = document.createElement('div');
        menu.className = 'chat-menu';
        menu.setAttribute('role', 'menu');
        menu.hidden = true;
        document.body.appendChild(menu);
        menu.addEventListener('click', event => {
            if (event.target === menu) closeMenu();
        });
        return menu;
    }

    function menuItem(label, hint, onSelect, danger = false) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'menuitem');
        if (danger) button.className = 'chat-menu-danger';
        const text = document.createElement('span');
        text.textContent = label;
        button.appendChild(text);
        if (hint) {
            const hintEl = document.createElement('span');
            hintEl.className = 'chat-menu-hint';
            hintEl.textContent = hint;
            button.appendChild(hintEl);
        }
        button.addEventListener('click', onSelect);
        return button;
    }

    function openMenu(convId = null, point = null) {
        const comms = getComms();
        if (!comms) return;
        targetId = convId;
        const entry = currentEntry();
        if (!entry) return;
        if (!menuEl) menuEl = buildMenu();
        menuEl.replaceChildren();
        menuEl.appendChild(menuItem(entry.pinned ? 'Unpin chat' : 'Pin chat', 'P', togglePin));
        menuEl.appendChild(menuItem('Rename chat', 'R', rename));
        menuEl.appendChild(menuItem('Add to project', '', addToProject));
        menuEl.appendChild(menuItem('Share chat', '', toggleShare));
        const separator = document.createElement('div');
        separator.className = 'chat-menu-separator';
        menuEl.appendChild(separator);
        menuEl.appendChild(menuItem('Delete chat', 'Backspace', deleteChat, true));

        const button = document.getElementById('chat-menu-btn');
        const rect = point ? { left: point.x, bottom: point.y - 6 }
            : button ? button.getBoundingClientRect() : { left: 40, bottom: 72 };
        menuEl.hidden = false;
        const menuRect = menuEl.getBoundingClientRect();
        const left = Math.min(rect.left, window.innerWidth - menuRect.width - 8);
        const top = Math.min(rect.bottom + 6, window.innerHeight - menuRect.height - 8);
        menuEl.style.left = `${Math.max(8, left)}px`;
        menuEl.style.top = `${Math.max(8, top)}px`;
        menuEl.querySelector('button')?.focus();
    }

    function closeMenu() {
        if (!menuEl) return;
        menuEl.hidden = true;
        targetId = null;
    }

    function menuIsOpen() {
        return !!menuEl && !menuEl.hidden;
    }

    // ── Keyboard ───────────────────────────────────────────────────────────────

    function isTyping(target) {
        if (!(target instanceof Element)) return false;
        return !!target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]');
    }

    function onKeydown(event) {
        if (event.key === 'Escape') {
            if (menuIsOpen()) { closeMenu(); return; }
            if (shareDialogEl) { closeShareDialog(); return; }
            return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        if (isTyping(event.target)) return;
        if (!currentEntry()) return;
        if (event.key === 'p' || event.key === 'P') { event.preventDefault(); togglePin(); }
        else if (event.key === 'r' || event.key === 'R') { event.preventDefault(); rename(); }
        else if (event.key === 'Backspace') { event.preventDefault(); deleteChat(); }
    }

    // ── Init ───────────────────────────────────────────────────────────────────

    function init() {
        const button = document.getElementById('chat-menu-btn');
        button?.addEventListener('click', () => (menuIsOpen() ? closeMenu() : openMenu()));
        document.addEventListener('click', event => {
            if (!menuIsOpen()) return;
            if (event.target instanceof Node && menuEl?.contains(event.target)) return;
            if (event.target instanceof Node && button?.contains(event.target)) return;
            closeMenu();
        }, true);
        document.addEventListener('keydown', onKeydown);
        document.addEventListener('contextmenu', event => {
            const item = event.target instanceof Element && event.target.closest('.conversation-item');
            if (!item) { closeMenu(); return; }
            event.preventDefault();
            // The keyboard menu key reports 0,0, so anchor to the row instead.
            const rect = item.getBoundingClientRect();
            const point = event.clientX || event.clientY
                ? { x: event.clientX, y: event.clientY }
                : { x: rect.left + 12, y: rect.bottom };
            openMenu(item.dataset.convId, point);
        });

        // Keep the title in step with the conversation lifecycle.
        const comms = getComms();
        if (comms) {
            for (const name of ['loadConversation', 'saveConversation', 'clearChat', 'deleteConversation']) {
                const original = comms[name];
                if (typeof original !== 'function') continue;
                comms[name] = function (...args) {
                    const result = original.apply(this, args);
                    Promise.resolve(result).then(() => refreshTitle()).catch(() => {});
                    return result;
                };
            }
        }
        refreshTitle();
    }

    window.ChatMenu = {
        init,
        openMenu,
        closeMenu,
        togglePin,
        rename,
        deleteChat,
        refreshTitle,
        _isTyping: isTyping,
        _currentEntry: currentEntry
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
