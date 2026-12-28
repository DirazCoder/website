'use strict';

// Connector finder: search the official MCP registry and SUGGEST servers.
// Nothing is added or connected until an explicit click on "Add connector";
// the click posts one server config to the existing /api/mcp endpoint, which
// owns connecting. All registry text is untrusted: textContent only.

(function ConnectorsInit() {
    let backdrop = null;
    let contentEl = null;
    let state = { query: '', results: null, loading: false, error: null };

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    async function search(query) {
        state.query = query;
        state.loading = true;
        state.error = null;
        render();
        try {
            const response = await fetch(`/api/connectors/search?q=${encodeURIComponent(query)}`);
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            state.results = Array.isArray(data.results) ? data.results : [];
        } catch (error) {
            state.error = `Search failed: ${error.message}`;
            state.results = null;
        }
        state.loading = false;
        render();
    }

    // The config this suggestion would add. Remote servers use a URL;
    // packaged servers use npx/uvx with the registry-pinned version.
    function configFor(result) {
        if (result.remotes.length) {
            return { url: result.remotes[0] };
        }
        if (result.packages.length) {
            const pkg = result.packages[0];
            const run = pkg.run.split(/\s+/);
            return { command: run[0], args: run.slice(1) };
        }
        return null;
    }

    async function addConnector(result) {
        const config = configFor(result);
        if (!config) return;
        const detail = config.url ? `URL: ${config.url}` : `Command: ${config.command} ${config.args.join(' ')}`;
        if (!window.confirm(`Add connector "${result.title}"?\n\n${detail}\n\nIt only starts connecting after you add it.`)) return;
        try {
            // The single-server add format: {name, url} or {name, command, args}.
            const payload = config.url
                ? { name: result.title || result.name, url: config.url }
                : { name: result.title || result.name, command: config.command, args: config.args };
            const response = await fetch('/api/mcp', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
            getComms()?.showToast?.(`Connector "${result.title}" added.`);
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    // ── Rendering ───────────────────────────────────────────────────────────

    function mkButton(label, onClick, opts = {}) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        if (opts.danger) button.style.color = 'var(--app-danger)';
        button.addEventListener('click', onClick);
        return button;
    }

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'connectors-status';
        node.textContent = text;
        return node;
    }

    function resultRow(result) {
        const row = document.createElement('div');
        row.className = 'connector-row';
        const title = document.createElement('div');
        title.className = 'connector-title';
        title.textContent = result.title;
        const description = document.createElement('div');
        description.className = 'connector-desc';
        description.textContent = result.description || 'No description.';
        const badges = document.createElement('div');
        badges.className = 'connector-badges';
        for (const url of result.remotes) {
            const badge = document.createElement('span');
            badge.className = 'connector-badge';
            badge.textContent = url.slice(0, 80);
            badges.appendChild(badge);
        }
        for (const pkg of result.packages) {
            const badge = document.createElement('span');
            badge.className = 'connector-badge';
            badge.textContent = pkg.run.slice(0, 90);
            badges.appendChild(badge);
        }
        const actions = document.createElement('div');
        actions.className = 'connector-actions';
        if (configFor(result)) {
            actions.appendChild(mkButton('Add connector', () => addConnector(result)));
        } else {
            actions.appendChild(mkButton('No install method', () => {}, {}));
            actions.firstChild.disabled = true;
        }
        if (result.websiteUrl) {
            const link = document.createElement('a');
            link.href = result.websiteUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = 'Website';
            link.style.cssText = 'font:400 12px/1 var(--app-font);color:#93c5fd;align-self:center;text-decoration:none';
            actions.appendChild(link);
        }
        row.append(title, description, badges, actions);
        return row;
    }

    function render() {
        if (!contentEl) return;
        contentEl.replaceChildren();
        if (state.loading) { contentEl.appendChild(statusNode('Searching the registry…')); return; }
        if (state.error) { contentEl.appendChild(statusNode(state.error)); return; }
        if (state.results === null) {
            contentEl.appendChild(statusNode('Search the official MCP registry for connectors. Results are suggestions — nothing is added until you click "Add connector".'));
            return;
        }
        if (!state.results.length) {
            contentEl.appendChild(statusNode(`No connectors found for "${state.query}".`));
            return;
        }
        for (const result of state.results) contentEl.appendChild(resultRow(result));
    }

    // ── Shell ────────────────────────────────────────────────────────────────

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'connectors-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'connectors-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Connector finder');

        const bar = document.createElement('div');
        bar.className = 'connectors-bar';
        const heading = document.createElement('h2');
        heading.textContent = 'Find connectors';
        const actions = document.createElement('div');
        actions.className = 'connector-actions';
        actions.appendChild(Object.assign(mkButton('Close', close), { className: 'app-close', title: 'Close' }));
        bar.append(heading, actions);

        const toolbar = document.createElement('div');
        toolbar.className = 'connectors-toolbar';
        const input = document.createElement('input');
        input.type = 'search';
        input.placeholder = 'Search connectors (e.g. github, slack, postgres…)';
        input.setAttribute('aria-label', 'Search connectors');
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter' && input.value.trim()) search(input.value.trim().slice(0, 100));
        });
        toolbar.appendChild(input);

        contentEl = document.createElement('div');
        contentEl.className = 'connectors-content';

        const attribution = document.createElement('div');
        attribution.className = 'connectors-attribution';
        attribution.textContent = 'Results from the MCP Community Registry (registry.modelcontextprotocol.io). Adding a connector is always your click.';

        dialog.append(bar, toolbar, contentEl, attribution);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open() {
        if (!backdrop) buildDialog();
        backdrop.hidden = false;
        backdrop.querySelector('.connectors-toolbar input')?.focus();
    }

    function close() { if (backdrop) backdrop.hidden = true; }
    function isOpen() { return !!backdrop && !backdrop.hidden; }

    function init() {
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && isOpen()) close(); });
        if (window.Shell?.registerSidebarLink) {
            window.Shell.registerSidebarLink({ id: 'connectors', label: 'Connectors', onSelect: open });
        }
    }

    window.Connectors = { open, close, isOpen, init, _state: state, _configFor: configFor };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
