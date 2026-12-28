'use strict';

// The "+" menu in the message box (it replaces the old Attach button).
// Entries register as they become available, so the menu only ever shows
// actions that really work. All rendering is textContent-only.

(function PlusMenuInit() {
    const entries = new Map();   // id -> { id, label, shortcut, onSelect, danger }
    let menuEl = null;
    let installed = false;

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    function normalize(entry) {
        if (!entry || typeof entry !== 'object') return null;
        const id = String(entry.id || '').trim().slice(0, 60);
        const label = String(entry.label || '').trim().slice(0, 80);
        if (!/^[a-z0-9-]+$/.test(id) || !label) return null;
        return {
            id,
            label,
            shortcut: typeof entry.shortcut === 'string' ? entry.shortcut.slice(0, 24) : '',
            onSelect: typeof entry.onSelect === 'function' ? entry.onSelect : null,
            danger: entry.danger === true
        };
    }

    // Register or replace an entry. Returns true when the id is new.
    function register(entry) {
        const item = normalize(entry);
        if (!item) return false;
        const isNew = !entries.has(item.id);
        entries.set(item.id, item);
        if (menuEl && !menuEl.hidden) renderMenu();
        return isNew;
    }

    function remove(id) {
        const removed = entries.delete(String(id));
        if (menuEl && !menuEl.hidden) renderMenu();
        return removed;
    }

    function buildMenu() {
        const menu = document.createElement('div');
        menu.className = 'chat-menu';   // shared flat menu styles
        menu.setAttribute('role', 'menu');
        menu.hidden = true;
        menu.addEventListener('click', event => {
            if (event.target === menu) closeMenu();
        });
        document.body.appendChild(menu);
        return menu;
    }

    function menuItem(item) {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('role', 'menuitem');
        if (item.danger) button.className = 'chat-menu-danger';
        const text = document.createElement('span');
        text.textContent = item.label;
        button.appendChild(text);
        if (item.shortcut) {
            const hint = document.createElement('span');
            hint.className = 'chat-menu-hint';
            hint.textContent = item.shortcut;
            button.appendChild(hint);
        }
        button.addEventListener('click', () => {
            closeMenu();
            item.onSelect?.();
        });
        return button;
    }

    function renderMenu() {
        if (!menuEl) return;
        menuEl.replaceChildren();
        if (!entries.size) {
            menuEl.hidden = true;
            return;
        }
        for (const item of entries.values()) menuEl.appendChild(menuItem(item));
    }

    function openMenu() {
        if (!menuEl) menuEl = buildMenu();
        renderMenu();
        const button = document.getElementById('plus-menu-btn');
        const rect = (button || document.body).getBoundingClientRect();
        menuEl.hidden = false;
        const menuRect = menuEl.getBoundingClientRect();
        // The composer sits at the bottom, so the menu opens upward.
        const left = Math.min(rect.left, window.innerWidth - menuRect.width - 8);
        menuEl.style.left = `${Math.max(8, left)}px`;
        menuEl.style.top = `${Math.max(8, rect.top - menuRect.height - 8)}px`;
        menuEl.querySelector('button')?.focus();
    }

    function closeMenu() {
        if (menuEl) menuEl.hidden = true;
    }

    function menuIsOpen() {
        return !!menuEl && !menuEl.hidden;
    }

    function isOpen() { return menuIsOpen(); }

    // ── Built-in actions ────────────────────────────────────────────────────────

    function triggerUpload() {
        // The upload window owns this once it loads; plain file input before that.
        if (window.Upload && typeof window.Upload.open === 'function') {
            window.Upload.open();
            return;
        }
        const input = document.getElementById('file-input');
        input?.click();
    }

    function toggleWebSearch() {
        document.getElementById('web-search-toggle')?.click();
    }

    function openArtifacts() {
        getComms()?.toggleArtifactPanel?.();
    }

    function addToProject() {
        const id = getComms()?.currentConversationId;
        if (!id) return getComms()?.showToast?.('Open a chat first, then add it to a project.');
        if (window.Projects?.pickFor) window.Projects.pickFor(id);
    }

    function init() {
        if (installed) return;
        installed = true;

        const button = document.getElementById('plus-menu-btn');
        button?.addEventListener('click', () => (menuIsOpen() ? closeMenu() : openMenu()));
        document.addEventListener('click', event => {
            if (!menuIsOpen()) return;
            if (event.target instanceof Node && menuEl?.contains(event.target)) return;
            if (event.target instanceof Node && button?.contains(event.target)) return;
            closeMenu();
        }, true);
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && menuIsOpen()) { closeMenu(); return; }
            if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'u') {
                event.preventDefault();
                closeMenu();
                triggerUpload();
            }
        });

        // Base entries: everything here already works.
        register({ id: 'upload', label: 'Upload files', shortcut: 'Ctrl+U', onSelect: triggerUpload });
        register({ id: 'artifacts', label: 'Your artifacts', onSelect: openArtifacts });
        register({ id: 'add-to-project', label: 'Add to project', onSelect: addToProject });
        register({ id: 'web-search', label: 'Web search on/off', onSelect: toggleWebSearch });
        // Take a screenshot, Design system and Plugins register when their
        // features are built (items 11, 12, 13).
    }

    window.PlusMenu = {
        init,
        register,
        remove,
        openMenu,
        closeMenu,
        isOpen,
        triggerUpload,
        _entries: entries,
        _normalize: normalize
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
