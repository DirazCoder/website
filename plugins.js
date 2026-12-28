'use strict';

// Plugins: bundles of skills and MCP connectors. Browse the catalog, add,
// remove, toggle on/off, and see exactly what each plugin can access.
// A disabled plugin's skills and connector tools disappear from the AI's
// toolset (enforced server-side on every turn). All text is untrusted:
// rendered with textContent only.

(function PluginsInit() {
    let backdrop = null;
    let contentEl = null;
    let state = {
        view: 'list',           // list | editor
        plugins: [],
        catalog: { skills: [], servers: [] },
        editing: null,          // {id, name, description, skills:Set, connectors:Set}
        expanded: null,          // plugin id whose access panel is open
        loading: false,
        error: null
    };

    async function api(method, url, body) {
        const response = await fetch(url, {
            method,
            headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
            body: body !== undefined ? JSON.stringify(body) : undefined
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
        return data;
    }

    async function load() {
        state.loading = true;
        state.error = null;
        render();
        try {
            const [pluginsData, catalogData] = await Promise.all([
                api('GET', '/api/plugins'),
                api('GET', '/api/plugins/catalog')
            ]);
            state.plugins = Array.isArray(pluginsData.plugins) ? pluginsData.plugins : [];
            state.catalog = {
                skills: Array.isArray(catalogData.skills) ? catalogData.skills : [],
                servers: Array.isArray(catalogData.servers) ? catalogData.servers : []
            };
        } catch (error) {
            state.error = `Could not load plugins: ${error.message}`;
            state.plugins = [];
        }
        state.loading = false;
        render();
    }

    async function savePlugins() {
        await api('PUT', '/api/plugins', { plugins: state.plugins });
    }

    // ── Actions ─────────────────────────────────────────────────────────────────

    function newPlugin() {
        state.editing = {
            id: `plugin-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: 'New plugin',
            description: '',
            skills: new Set(),
            connectors: new Set()
        };
        state.view = 'editor';
        render();
    }

    function editPlugin(id) {
        const plugin = state.plugins.find(item => item.id === id);
        if (!plugin) return;
        state.editing = {
            id: plugin.id,
            name: plugin.name,
            description: plugin.description || '',
            skills: new Set(plugin.skills || []),
            connectors: new Set(plugin.connectors || [])
        };
        state.view = 'editor';
        render();
    }

    async function saveEditor() {
        const editing = state.editing;
        if (!editing) return;
        const clean = {
            id: editing.id,
            name: String(editing.name).trim().slice(0, 80) || 'Untitled plugin',
            description: String(editing.description).slice(0, 500),
            skills: [...editing.skills].slice(0, 50),
            connectors: [...editing.connectors].slice(0, 20),
            enabled: true
        };
        const index = state.plugins.findIndex(item => item.id === clean.id);
        const previous = index >= 0 ? state.plugins[index] : null;
        if (index >= 0) state.plugins[index] = { ...clean, enabled: previous?.enabled !== false };
        else state.plugins.push(clean);
        try {
            await savePlugins();
            state.view = 'list';
            state.editing = null;
            await load();
        } catch (error) {
            state.error = `Could not save: ${error.message}`;
            render();
        }
    }

    async function togglePlugin(id) {
        const plugin = state.plugins.find(item => item.id === id);
        if (!plugin) return;
        plugin.enabled = plugin.enabled === false;
        try {
            await savePlugins();
            render();
        } catch (error) {
            plugin.enabled = !plugin.enabled;
            state.error = `Could not toggle: ${error.message}`;
            render();
        }
    }

    async function deletePlugin(id) {
        const plugin = state.plugins.find(item => item.id === id);
        if (!plugin || !window.confirm(`Delete "${plugin.name}"?`)) return;
        state.plugins = state.plugins.filter(item => item.id !== id);
        try { await savePlugins(); }
        catch (error) { state.error = `Could not delete: ${error.message}`; }
        await load();
    }

    // ── Rendering ────────────────────────────────────────────────────────────────

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'plugins-status';
        node.textContent = text;
        return node;
    }

    function mkButton(label, onClick, opts = {}) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        if (opts.danger) button.style.color = 'var(--app-danger)';
        button.addEventListener('click', event => { event.stopPropagation(); onClick(); });
        return button;
    }

    function render() {
        if (!contentEl) return;
        if (state.view === 'editor') return renderEditor();
        contentEl.replaceChildren();
        if (state.loading) { contentEl.appendChild(statusNode('Loading…')); return; }
        if (state.error) contentEl.appendChild(statusNode(state.error));
        if (!state.plugins.length) {
            contentEl.appendChild(statusNode('No plugins yet. A plugin bundles skills and MCP connectors; turning one off removes its tools from the AI.'));
            return;
        }
        for (const plugin of state.plugins) contentEl.appendChild(pluginRow(plugin));
    }

    // What the plugin can access, resolved against the live catalog.
    function accessSummary(plugin) {
        const skills = (plugin.skills || []).map(name => {
            const found = state.catalog.skills.find(skill => skill.name === name);
            return found?.description || name;
        });
        const servers = (plugin.connectors || []).map(id => {
            const found = state.catalog.servers.find(server => server.id === id);
            return found ? `${found.name} (${found.toolCount} tools)` : `${id} (not configured)`;
        });
        return { skills, servers };
    }

    function pluginRow(plugin) {
        const row = document.createElement('div');
        row.className = 'plugin-row';

        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.textContent = plugin.enabled === false ? 'Off' : 'On';
        toggle.addEventListener('click', event => { event.stopPropagation(); togglePlugin(plugin.id); });

        const main = document.createElement('div');
        main.className = 'plugin-row-main';
        const title = document.createElement('div');
        title.className = 'plugin-row-title';
        title.textContent = plugin.name;
        const sub = document.createElement('div');
        sub.className = 'plugin-row-sub';
        sub.textContent = `${(plugin.skills || []).length} skills · ${(plugin.connectors || []).length} connectors`
            + (plugin.description ? ` · ${plugin.description}` : '');
        main.append(title, sub);

        // Access panel: what this plugin can use, expanded on click.
        if (state.expanded === plugin.id) {
            const access = accessSummary(plugin);
            const panel = document.createElement('div');
            panel.className = 'plugin-access';
            const lines = [];
            if (access.skills.length) lines.push('Skills: ' + access.skills.join(', '));
            else lines.push('Skills: none');
            if (access.servers.length) lines.push('Connectors: ' + access.servers.join(', '));
            else lines.push('Connectors: none');
            panel.textContent = lines.join('\n');
            panel.style.whiteSpace = 'pre-line';
            main.appendChild(panel);
        }

        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:6px;flex:none';
        actions.append(
            mkButton('Access', () => { state.expanded = state.expanded === plugin.id ? null : plugin.id; render(); }),
            mkButton('Edit', () => editPlugin(plugin.id)),
            mkButton('Delete', () => deletePlugin(plugin.id), { danger: true })
        );

        row.append(toggle, main, actions);
        return row;
    }

    function renderEditor() {
        contentEl.replaceChildren();
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'plugins-back';
        back.textContent = 'All plugins';
        back.addEventListener('click', () => { state.view = 'list'; state.editing = null; load(); });

        const nameWrap = document.createElement('div');
        nameWrap.className = 'plugin-editor-field';
        const nameLabel = document.createElement('label');
        nameLabel.textContent = 'Name';
        const nameInput = document.createElement('input');
        nameInput.type = 'text';
        nameInput.value = state.editing.name;
        nameInput.setAttribute('aria-label', 'Plugin name');
        nameInput.addEventListener('input', () => { state.editing.name = nameInput.value; });
        nameWrap.append(nameLabel, nameInput);

        const descWrap = document.createElement('div');
        descWrap.className = 'plugin-editor-field';
        const descLabel = document.createElement('label');
        descLabel.textContent = 'Description';
        const descInput = document.createElement('textarea');
        descInput.rows = 2;
        descInput.value = state.editing.description;
        descInput.setAttribute('aria-label', 'Plugin description');
        descInput.addEventListener('input', () => { state.editing.description = descInput.value; });
        descWrap.append(descLabel, descInput);

        contentEl.append(back, nameWrap, descWrap);

        // Skills picker
        const skillsLabel = document.createElement('div');
        skillsLabel.className = 'plugins-section';
        skillsLabel.textContent = 'Skills';
        contentEl.appendChild(skillsLabel);
        if (!state.catalog.skills.length) {
            contentEl.appendChild(statusNode('No skills are installed.'));
        } else {
            const skillsList = document.createElement('div');
            skillsList.className = 'plugin-pick-list';
            for (const skill of state.catalog.skills) {
                skillsList.appendChild(pickRow(skill.name, skill.description,
                    state.editing.skills.has(skill.name),
                    checked => checked ? state.editing.skills.add(skill.name) : state.editing.skills.delete(skill.name)));
            }
            contentEl.appendChild(skillsList);
        }

        // Connectors picker
        const serversLabel = document.createElement('div');
        serversLabel.className = 'plugins-section';
        serversLabel.textContent = 'MCP connectors';
        contentEl.appendChild(serversLabel);
        if (!state.catalog.servers.length) {
            contentEl.appendChild(statusNode('No MCP connectors configured. Add servers first.'));
        } else {
            const serversList = document.createElement('div');
            serversList.className = 'plugin-pick-list';
            for (const server of state.catalog.servers) {
                serversList.appendChild(pickRow(server.name, `${server.status} · ${server.toolCount} tools`,
                    state.editing.connectors.has(server.id),
                    checked => checked ? state.editing.connectors.add(server.id) : state.editing.connectors.delete(server.id)));
            }
            contentEl.appendChild(serversList);
        }

        const actions = document.createElement('div');
        actions.className = 'plugin-button-row';
        actions.append(mkButton('Save', saveEditor), mkButton('Cancel', () => { state.view = 'list'; state.editing = null; load(); }));
        contentEl.appendChild(actions);
    }

    function pickRow(titleText, subText, checked, onChange) {
        const row = document.createElement('label');
        row.className = 'plugin-pick';
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = checked;
        input.addEventListener('change', () => onChange(input.checked));
        const main = document.createElement('span');
        main.className = 'plugin-pick-main';
        const title = document.createElement('span');
        title.style.display = 'block';
        title.textContent = titleText;
        const sub = document.createElement('span');
        sub.className = 'plugin-pick-sub';
        sub.textContent = subText || '';
        main.append(title, sub);
        row.append(input, main);
        return row;
    }

    // ── Shell ────────────────────────────────────────────────────────────────────

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'plugins-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'plugins-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Plugins');

        const bar = document.createElement('div');
        bar.className = 'plugins-bar';
        const heading = document.createElement('h2');
        heading.textContent = 'Plugins';
        const actions = document.createElement('div');
        actions.className = 'plugins-actions';
        actions.append(mkButton('New plugin', newPlugin), Object.assign(mkButton('Close', close), { className: 'app-close', title: 'Close' }));
        bar.append(heading, actions);

        contentEl = document.createElement('div');
        contentEl.className = 'plugins-content';

        dialog.append(bar, contentEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open() {
        if (!backdrop) buildDialog();
        backdrop.hidden = false;
        state.view = 'list';
        state.editing = null;
        state.expanded = null;
        load();
    }

    function close() { if (backdrop) backdrop.hidden = true; }
    function isOpen() { return !!backdrop && !backdrop.hidden; }

    function init() {
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && isOpen()) close(); });
        if (window.PlusMenu?.register) {
            window.PlusMenu.register({ id: 'plugins', label: 'Plugins', onSelect: open });
        }
    }

    window.Plugins = { open, close, isOpen, init, _state: state };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
