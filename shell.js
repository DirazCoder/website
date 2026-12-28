'use strict';

// Shell: the app navigation (sidebar). Screens register their sidebar links
// only once they exist, so every visible link opens something real:
//
//   Shell.registerSidebarLink({ id, label, hint, onSelect })
//
// Comms keeps rendering the recent-chat list inside #conversations-list.

(function ShellInit() {
    const links = new Map();   // id -> { id, label, hint, onSelect }
    let navEl = null;

    function normalizeLink(entry) {
        if (!entry || typeof entry !== 'object') return null;
        const id = String(entry.id || '').trim().slice(0, 60);
        const label = String(entry.label || '').trim().slice(0, 60);
        if (!/^[a-z0-9-]+$/.test(id) || !label) return null;
        return {
            id,
            label,
            hint: typeof entry.hint === 'string' ? entry.hint.trim().slice(0, 24) : '',
            onSelect: typeof entry.onSelect === 'function' ? entry.onSelect : null
        };
    }

    function registerSidebarLink(entry) {
        const link = normalizeLink(entry);
        if (!link) return false;
        const existed = links.has(link.id);
        links.set(link.id, link);
        if (navEl) renderNav();
        return !existed;
    }

    function removeSidebarLink(id) {
        const removed = links.delete(String(id));
        if (navEl) renderNav();
        return removed;
    }

    // Rendered as DOM nodes (not innerHTML) so labels with special characters
    // can never inject markup.
    function renderNav() {
        if (!navEl) return;
        navEl.replaceChildren();
        for (const link of links.values()) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'sidebar-link';
            button.dataset.linkId = link.id;
            const label = document.createElement('span');
            label.textContent = link.label;
            button.appendChild(label);
            if (link.hint) {
                const hint = document.createElement('span');
                hint.className = 'sidebar-link-hint';
                hint.textContent = link.hint;
                button.appendChild(hint);
            }
            button.addEventListener('click', () => {
                if (window.innerWidth < 768) closeSidebar();
                link.onSelect?.();
            });
            navEl.appendChild(button);
        }
    }

    function openSidebar() {
        document.getElementById('conversations-sidebar')?.classList.remove('-translate-x-full');
    }

    function closeSidebar() {
        document.getElementById('conversations-sidebar')?.classList.add('-translate-x-full');
    }

    function sidebarIsOpen() {
        const sidebar = document.getElementById('conversations-sidebar');
        return !!sidebar && !sidebar.classList.contains('-translate-x-full');
    }

    function init() {
        navEl = document.getElementById('sidebar-nav');
        // Outside the chat section, so the sidebar can span the full window height.
        const sidebar = document.getElementById('conversations-sidebar');
        if (sidebar) document.body?.appendChild(sidebar);
        // Picking anything in the sidebar leaves the full page that is open.
        sidebar?.addEventListener?.('click', event => {
            if (!event.target.closest('.sidebar-link, .conversation-item, #new-conversation')
                || event.target.closest('.conversation-more')) return;
            window.Library?.close();
            window.Projects?.close();
        }, true);
        renderNav();
    }

    window.Shell = {
        registerSidebarLink,
        removeSidebarLink,
        openSidebar,
        closeSidebar,
        sidebarIsOpen,
        init,
        _links: links,
        _renderNav: renderNav,
        _normalizeLink: normalizeLink
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
