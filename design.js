'use strict';

// Design systems: create, edit, delete, set default, live preview.
// Stored in the saved data layer under the aether-design-systems setting
// ({ systems: [...], defaultId }). The default is injected into the server's
// system prompt, so pages the AI builds use it — the app itself never changes.
// All names and notes are untrusted text: rendered with textContent only.

(function DesignInit() {
    const SETTING_KEY = 'aether-design-systems';
    const FONTS = ['system-ui, sans-serif', 'Georgia, serif', '"Times New Roman", serif',
        'Arial, Helvetica, sans-serif', 'Verdana, sans-serif', '"Courier New", monospace', 'Impact, sans-serif'];

    let backdrop = null;
    let contentEl = null;
    let state = {
        view: 'list',           // list | editor
        systems: [],
        defaultId: null,
        editing: null,          // working copy in the editor
        loading: false,
        error: null
    };

    // ── Data helpers ─────────────────────────────────────────────────────────────

    function normalizeColor(value, fallback) {
        return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
    }

    function normalizeSystem(raw, existing = {}) {
        const source = raw && typeof raw === 'object' ? raw : {};
        const spacing = Math.min(64, Math.max(0, Math.round(Number(source.spacing ?? existing.spacing ?? 8))));
        const radius = Math.min(48, Math.max(0, Math.round(Number(source.radius ?? existing.radius ?? 8))));
        return {
            id: typeof source.id === 'string' && source.id ? source.id : `ds-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            name: String(source.name ?? existing.name ?? 'Untitled system').trim().slice(0, 80) || 'Untitled system',
            primary: normalizeColor(source.primary, existing.primary || '#d97757'),
            secondary: normalizeColor(source.secondary, existing.secondary || '#3b82f6'),
            background: normalizeColor(source.background, existing.background || '#faf9f5'),
            surface: normalizeColor(source.surface, existing.surface || '#ffffff'),
            text: normalizeColor(source.text, existing.text || '#1f2937'),
            font: FONTS.includes(source.font) ? source.font : (existing.font || FONTS[0]),
            spacing,
            radius,
            notes: String(source.notes ?? existing.notes ?? '').slice(0, 2000),
            updatedAt: source.updatedAt || existing.updatedAt || Date.now()
        };
    }

    function normalizeSetting(raw) {
        const source = raw && typeof raw === 'object' ? raw : {};
        const systems = Array.isArray(source.systems)
            ? source.systems.map(system => normalizeSystem(system)).filter(system => system)
            : [];
        const defaultId = systems.some(system => system.id === source.defaultId) ? source.defaultId : null;
        return { systems, defaultId };
    }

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
            const data = await api('GET', '/api/store/settings');
            const raw = (data.settings || {})[SETTING_KEY];
            const parsed = normalizeSetting(raw);
            state.systems = parsed.systems;
            state.defaultId = parsed.defaultId;
        } catch (error) {
            state.error = `Could not load design systems: ${error.message}`;
            state.systems = [];
        }
        state.loading = false;
        render();
    }

    async function save() {
        const payload = { systems: state.systems, defaultId: state.defaultId };
        await api('PUT', '/api/store/settings', { key: SETTING_KEY, value: payload });
    }

    // ── Actions ──────────────────────────────────────────────────────────────────

    function newSystem() {
        state.editing = normalizeSystem({ name: 'New design system' });
        state.view = 'editor';
        render();
    }

    function editSystem(id) {
        const system = state.systems.find(item => item.id === id);
        if (!system) return;
        state.editing = { ...system };
        state.view = 'editor';
        render();
    }

    async function saveEditor() {
        const clean = normalizeSystem(state.editing);
        const index = state.systems.findIndex(item => item.id === clean.id);
        if (index >= 0) state.systems[index] = clean;
        else state.systems.push(clean);
        if (state.systems.length === 1) state.defaultId = clean.id;
        try {
            await save();
            state.view = 'list';
            state.editing = null;
            await load();
        } catch (error) {
            state.error = `Could not save: ${error.message}`;
            render();
        }
    }

    async function setDefault(id) {
        state.defaultId = state.defaultId === id ? null : id;
        try { await save(); render(); }
        catch (error) { state.error = `Could not set default: ${error.message}`; render(); }
    }

    async function deleteSystem(id) {
        const system = state.systems.find(item => item.id === id);
        if (!system || !window.confirm(`Delete "${system.name}"?`)) return;
        state.systems = state.systems.filter(item => item.id !== id);
        if (state.defaultId === id) state.defaultId = state.systems[0]?.id || null;
        try { await save(); }
        catch (error) { state.error = `Could not delete: ${error.message}`; }
        state.view = 'list';
        await load();
    }

    // ── Preview ─────────────────────────────────────────────────────────────────
    // Styles a sample card inside the dialog only. The app's own CSS is untouched.

    function previewStyles(system) {
        return {
            background: system.background,
            color: system.text,
            fontFamily: system.font,
            borderRadius: `${system.radius}px`,
            padding: `${system.spacing}px`
        };
    }

    function buildPreview(system) {
        const card = document.createElement('div');
        card.className = 'design-preview-card';
        Object.assign(card.style, previewStyles(system));
        const heading = document.createElement('div');
        heading.textContent = system.name || 'Untitled system';
        heading.style.cssText = `font:600 ${Math.max(14, system.spacing + 6)}px/1.3 ${system.font};margin-bottom:${Math.max(4, system.spacing / 2)}px`;
        const body = document.createElement('div');
        body.textContent = `Spacing ${system.spacing}px · Radius ${system.radius}px${system.notes ? ' · ' + system.notes : ''}`;
        body.style.cssText = `font:400 ${Math.max(11, system.spacing)}px/1.5 ${system.font}`;
        const button = document.createElement('span');
        button.textContent = 'Button';
        button.style.cssText = `display:inline-block;margin-top:${Math.max(6, system.spacing)}px;background:${system.primary};color:#fff;padding:${Math.max(4, system.spacing / 2)}px ${system.spacing * 1.5}px;border-radius:${Math.round(system.radius / 2)}px`;
        const tag = document.createElement('span');
        tag.textContent = 'Tag';
        tag.style.cssText = `display:inline-block;margin-left:${Math.max(4, system.spacing / 2)}px;background:${system.secondary};color:#fff;padding:2px ${Math.max(4, system.spacing / 2)}px;border-radius:${Math.round(system.radius / 4)}px`;
        card.append(heading, body, button, tag);
        return card;
    }

    // ── Rendering ────────────────────────────────────────────────────────────────

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'design-status';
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
        if (!state.systems.length) {
            contentEl.appendChild(statusNode('No design systems yet. Create one to give pages the AI builds a consistent look.'));
            return;
        }
        for (const system of state.systems) contentEl.appendChild(systemRow(system));
    }

    function systemRow(system) {
        const row = document.createElement('div');
        row.className = 'design-row';
        const swatch = document.createElement('span');
        swatch.style.cssText = `width:28px;height:28px;border-radius:50%;background:linear-gradient(135deg, ${system.primary} 50%, ${system.secondary} 50%)`;
        const main = document.createElement('div');
        main.className = 'design-row-main';
        const title = document.createElement('div');
        title.className = 'design-row-title';
        title.textContent = system.name + (system.id === state.defaultId ? '  ·  default' : '');
        const sub = document.createElement('div');
        sub.className = 'design-row-sub';
        sub.textContent = `${system.font.split(',')[0]} · spacing ${system.spacing}px · radius ${system.radius}px`;
        main.append(title, sub);
        const defaultBtn = mkButton(system.id === state.defaultId ? 'Clear default' : 'Set default', () => setDefault(system.id));
        row.append(swatch, main, defaultBtn);
        row.addEventListener('click', () => editSystem(system.id));
        return row;
    }

    function field(labelText, input) {
        const fieldEl = document.createElement('div');
        fieldEl.className = 'design-field';
        const label = document.createElement('label');
        label.textContent = labelText;
        label.className = 'design-full';
        fieldEl.append(label, input);
        return fieldEl;
    }

    function colorField(labelText, key) {
        const input = document.createElement('input');
        input.type = 'color';
        input.value = state.editing[key];
        input.setAttribute('aria-label', labelText);
        input.addEventListener('input', () => { state.editing[key] = input.value; refreshPreview(); });
        const wrap = document.createElement('div');
        wrap.className = 'design-color';
        wrap.append(input, document.createTextNode(labelText));
        return wrap;
    }

    function textInput(key, maxLength) {
        const input = document.createElement('input');
        input.type = 'text';
        input.value = state.editing[key];
        input.addEventListener('input', () => { state.editing[key] = input.value; });
        return input;
    }

    function refreshPreview() {
        const holder = contentEl.querySelector('.design-preview');
        if (!holder) return;
        const label = holder.querySelector('.design-preview-label');
        holder.replaceChildren(label, buildPreview(normalizeSystem(state.editing)));
    }

    function renderEditor() {
        contentEl.replaceChildren();
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'design-back';
        back.textContent = 'All design systems';
        back.addEventListener('click', () => { state.view = 'list'; state.editing = null; load(); });

        const form = document.createElement('div');
        form.className = 'design-form';

        const nameWrap = document.createElement('div');
        nameWrap.className = 'design-field design-full';
        const nameLabel = document.createElement('label');
        nameLabel.textContent = 'Name';
        const nameInput = textInput('name', 80);
        nameInput.setAttribute('aria-label', 'Design system name');
        nameWrap.append(nameLabel, nameInput);
        form.appendChild(nameWrap);

        const colors = document.createElement('div');
        colors.className = 'design-field design-full';
        const colorsLabel = document.createElement('label');
        colorsLabel.textContent = 'Colours';
        const colorRow = document.createElement('div');
        colorRow.className = 'design-colors';
        colorRow.append(colorField('Primary', 'primary'), colorField('Secondary', 'secondary'),
            colorField('Background', 'background'), colorField('Surface', 'surface'), colorField('Text', 'text'));
        colors.append(colorsLabel, colorRow);
        form.appendChild(colors);

        const fontSelect = document.createElement('select');
        fontSelect.setAttribute('aria-label', 'Font');
        for (const font of FONTS) {
            const option = document.createElement('option');
            option.value = font;
            option.textContent = font.split(',')[0].replace(/"/g, '');
            if (font === state.editing.font) option.selected = true;
            fontSelect.appendChild(option);
        }
        fontSelect.addEventListener('change', () => { state.editing.font = fontSelect.value; refreshPreview(); });
        form.appendChild(field('Font', fontSelect));

        const spacingInput = document.createElement('input');
        spacingInput.type = 'number';
        spacingInput.min = '0'; spacingInput.max = '64';
        spacingInput.value = state.editing.spacing;
        spacingInput.setAttribute('aria-label', 'Spacing in pixels');
        spacingInput.addEventListener('input', () => {
            state.editing.spacing = Math.min(64, Math.max(0, Math.round(Number(spacingInput.value) || 0)));
            refreshPreview();
        });
        form.appendChild(field('Spacing (px)', spacingInput));

        const radiusInput = document.createElement('input');
        radiusInput.type = 'number';
        radiusInput.min = '0'; radiusInput.max = '48';
        radiusInput.value = state.editing.radius;
        radiusInput.setAttribute('aria-label', 'Corner radius in pixels');
        radiusInput.addEventListener('input', () => {
            state.editing.radius = Math.min(48, Math.max(0, Math.round(Number(radiusInput.value) || 0)));
            refreshPreview();
        });
        form.appendChild(field('Corner radius (px)', radiusInput));

        const notes = document.createElement('textarea');
        notes.rows = 3;
        notes.value = state.editing.notes;
        notes.setAttribute('aria-label', 'Notes for the AI');
        notes.addEventListener('input', () => { state.editing.notes = notes.value.slice(0, 2000); });
        const notesWrap = field('Notes', notes);
        notesWrap.classList.add('design-full');
        form.appendChild(notesWrap);

        const actions = document.createElement('div');
        actions.className = 'design-button-row';
        actions.append(
            mkButton('Save', saveEditor),
            mkButton('Delete', () => deleteSystem(state.editing.id), { danger: true })
        );

        const preview = document.createElement('div');
        preview.className = 'design-preview';
        const previewLabel = document.createElement('div');
        previewLabel.className = 'design-preview-label';
        previewLabel.textContent = 'Live preview (pages the AI builds — the app itself never changes)';
        preview.append(previewLabel, buildPreview(state.editing));

        contentEl.append(back, form, actions, preview);
    }

    // ── Shell ────────────────────────────────────────────────────────────────────

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'design-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'design-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Design systems');

        const bar = document.createElement('div');
        bar.className = 'design-bar';
        const heading = document.createElement('h2');
        heading.textContent = 'Design systems';
        const actions = document.createElement('div');
        actions.className = 'design-actions';
        actions.append(mkButton('New design system', newSystem), Object.assign(mkButton('Close', close), { className: 'app-close', title: 'Close' }));
        bar.append(heading, actions);

        contentEl = document.createElement('div');
        contentEl.className = 'design-content';

        dialog.append(bar, contentEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open() {
        if (!backdrop) buildDialog();
        backdrop.hidden = false;
        state.view = 'list';
        state.editing = null;
        load();
    }

    function close() { if (backdrop) backdrop.hidden = true; }
    function isOpen() { return !!backdrop && !backdrop.hidden; }

    function init() {
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && isOpen()) close(); });
        if (window.PlusMenu?.register) {
            window.PlusMenu.register({ id: 'design-system', label: 'Design system', onSelect: open });
        }
    }

    window.Design = {
        open,
        close,
        isOpen,
        init,
        normalizeSystem,
        normalizeSetting,
        previewStyles,
        _state: state,
        _SETTING_KEY: SETTING_KEY
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
