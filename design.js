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
    const COLORS = ['primary', 'secondary', 'background', 'surface', 'text'];
    const PRESETS = [
        { name: 'Paper', primary: '#b4532a', secondary: '#2f5d8a', background: '#faf9f5', surface: '#ffffff', text: '#1f2937', headingFont: 'Georgia, serif', radius: 6, spacing: 16 },
        { name: 'Midnight', primary: '#7c9cff', secondary: '#f2b866', background: '#111522', surface: '#1b2133', text: '#eef1f8', radius: 12, spacing: 16 },
        { name: 'Terminal', primary: '#4ade80', secondary: '#38bdf8', background: '#0c0f0c', surface: '#151a15', text: '#d9f2dc', font: '"Courier New", monospace', headingFont: '"Courier New", monospace', radius: 0, spacing: 12 },
        { name: 'Candy', primary: '#c2255c', secondary: '#5f3dc4', background: '#fff0f6', surface: '#ffffff', text: '#3b1025', font: 'Verdana, sans-serif', radius: 24, spacing: 20 }
    ];
    const drafts = new Map();   // unsaved edits by id, kept while the dialog is closed
    const state = { systems: [], defaultId: null, selectedId: null, loaded: false, loading: false, error: null };

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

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
            headingFont: [source.headingFont, existing.headingFont, source.font].find(f => FONTS.includes(f)) || FONTS[0],
            baseSize: Math.min(22, Math.max(12, Math.round(Number(source.baseSize ?? existing.baseSize) || 15))),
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
            Object.assign(state, normalizeSetting((data.settings || {})[SETTING_KEY]));
            state.loaded = true;
        } catch (error) {
            state.loaded = false;
            state.error = `Could not load design systems: ${error.message}`;
        }
        state.loading = false;
        if (!drafts.has(state.selectedId) && !state.systems.some(s => s.id === state.selectedId)) {
            state.selectedId = state.defaultId || state.systems[0]?.id || null;
        }
        render();
    }

    // Writes the whole list, so it must never run on top of a failed load.
    async function commit(systems, defaultId) {
        if (!state.loaded) return false;
        try {
            await api('PUT', '/api/store/settings', { key: SETTING_KEY, value: { systems, defaultId } });
        } catch (error) {
            getComms()?.showToast?.(`Could not save: ${error.message}`, 'error');
            return false;
        }
        Object.assign(state, { systems, defaultId });
        return true;
    }

    const saved = id => state.systems.find(item => item.id === id);
    const current = () => drafts.get(state.selectedId) || saved(state.selectedId);

    function select(id) { state.selectedId = id; render(); }

    function createFrom(source) {
        const system = normalizeSystem({ ...source, id: '', updatedAt: Date.now() });
        drafts.set(system.id, system);
        select(system.id);
    }

    function change(key, value) {
        const draft = drafts.get(state.selectedId) || { ...saved(state.selectedId) };
        draft[key] = value;
        drafts.set(draft.id, draft);
        refresh();
    }

    async function saveCurrent() {
        const draft = drafts.get(state.selectedId);
        if (!draft) return;
        const clean = normalizeSystem({ ...draft, updatedAt: Date.now() });
        const systems = saved(clean.id)
            ? state.systems.map(item => item.id === clean.id ? clean : item)
            : [...state.systems, clean];
        if (!await commit(systems, state.defaultId || clean.id)) return;
        drafts.delete(clean.id);
        render();
    }

    async function toggleDefault() {
        const id = state.selectedId;
        if (await commit(state.systems, state.defaultId === id ? null : id)) render();
    }

    async function deleteCurrent() {
        const id = state.selectedId;
        const systems = state.systems.filter(item => item.id !== id);
        if (saved(id) && !await commit(systems, state.defaultId === id ? (systems[0]?.id || null) : state.defaultId)) return;
        drafts.delete(id);
        select(state.defaultId || state.systems[0]?.id || null);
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

    function luminance(hex) {
        const [r, g, b] = [1, 3, 5].map(i => {
            const c = parseInt(hex.slice(i, i + 2), 16) / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const contrast = (a, b) => {
        const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (hi + 0.05) / (lo + 0.05);
    };
    const inkOn = hex => contrast(hex, '#000000') > contrast(hex, '#ffffff') ? '#000000' : '#ffffff';

    function toCss(s) {
        const vars = [...COLORS.map(key => [key, s[key]]), ['font-body', s.font], ['font-heading', s.headingFont],
            ['text-size', `${s.baseSize}px`], ['space', `${s.spacing}px`], ['radius', `${s.radius}px`]];
        return `:root {\n${vars.map(([k, v]) => `  --${k}: ${v};`).join('\n')}\n}`;
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function mkButton(label, onClick, className = 'ds-btn') {
        const button = el('button', className, label);
        button.type = 'button';
        button.addEventListener('click', onClick);
        return button;
    }

    function control(label, node) {
        const wrap = el('label', 'ds-field');
        wrap.append(el('span', '', label), node);
        return wrap;
    }

    function colorControl(key, system) {
        const picker = el('input');
        picker.type = 'color';
        const hex = el('input');
        hex.maxLength = 7;
        picker.value = hex.value = system[key];
        picker.addEventListener('input', () => { hex.value = picker.value; change(key, picker.value); });
        hex.addEventListener('input', () => {
            if (!/^#[0-9a-f]{6}$/i.test(hex.value)) return;
            picker.value = hex.value;
            change(key, hex.value);
        });
        picker.setAttribute('aria-label', `${key} picker`);
        const pair = el('div', 'ds-color');
        pair.append(picker, hex);
        return control(key[0].toUpperCase() + key.slice(1), pair);
    }

    function range(label, key, min, max, system) {
        const input = el('input');
        Object.assign(input, { type: 'range', min, max, value: system[key] });
        const wrap = control(`${label}: ${system[key]}px`, input);
        input.addEventListener('input', () => {
            wrap.firstChild.textContent = `${label}: ${input.value}px`;
            change(key, Number(input.value));
        });
        return wrap;
    }

    function fontControl(label, key, system) {
        const select = el('select');
        for (const font of FONTS) {
            const option = el('option', '', font.split(',')[0].replace(/"/g, ''));
            option.value = font;
            select.appendChild(option);
        }
        select.value = system[key];
        select.addEventListener('change', () => change(key, select.value));
        return control(label, select);
    }

    function renderList() {
        const list = contentEl.querySelector('.ds-list');
        if (!list) return;
        const ids = new Set([...state.systems.map(s => s.id), ...drafts.keys()]);
        list.replaceChildren(...[...ids].map(id => {
            const system = drafts.get(id) || saved(id);
            const item = mkButton('', () => select(id), 'ds-item');
            item.setAttribute('aria-current', String(id === state.selectedId));
            const dots = el('span', 'ds-dots');
            for (const key of ['primary', 'secondary', 'background']) {
                dots.appendChild(el('i')).style.background = system[key];
            }
            const tags = [id === state.defaultId && 'Default', drafts.has(id) && 'Unsaved'].filter(Boolean);
            item.append(dots, el('span', 'ds-name', system.name), el('small', '', tags.join(', ')));
            return item;
        }));
    }

    function refresh() {
        renderList();
        const system = current();
        const stage = contentEl.querySelector('.ds-stage');
        if (!system || !stage) return;
        const vars = {
            bg: system.background, surface: system.surface, text: system.text,
            primary: system.primary, secondary: system.secondary,
            'on-primary': inkOn(system.primary), 'on-secondary': inkOn(system.secondary),
            body: system.font, heading: system.headingFont,
            size: `${system.baseSize}px`, space: `${system.spacing}px`, radius: `${system.radius}px`
        };
        for (const [key, value] of Object.entries(vars)) stage.style.setProperty(`--p-${key}`, value);
        contentEl.querySelector('.ds-checks').replaceChildren(...[
            ['Text on background', system.text, system.background],
            ['Text on surface', system.text, system.surface],
            ['Button label', inkOn(system.primary), system.primary]
        ].map(([label, fg, bg]) => {
            const ratio = contrast(fg, bg);
            return el('li', ratio >= 4.5 ? 'pass' : 'fail',
                `${label} ${ratio.toFixed(1)}:1, ${ratio >= 4.5 ? 'readable' : 'hard to read'}`);
        }));
        contentEl.querySelector('.ds-save').disabled = !drafts.has(system.id);
        const star = contentEl.querySelector('.ds-default');
        star.textContent = system.id === state.defaultId ? 'Stop using as default' : 'Use as default';
        star.disabled = !saved(system.id);
    }

    function preview() {
        const stage = el('div', 'ds-stage');
        const nav = el('div', 'ds-nav');
        nav.append(el('strong', '', 'Acme'), el('span', '', 'Pricing'), el('span', '', 'Docs'));
        const card = el('div', 'ds-card');
        const input = el('input');
        input.placeholder = 'you@example.com';
        input.setAttribute('aria-label', 'Sample input');
        const row = el('div', 'ds-row');
        row.append(el('span', 'ds-primary', 'Get started'), el('span', 'ds-secondary', 'Learn more'));
        card.append(el('h4', '', 'Your next page'), el('p', '', 'This is how pages the AI builds will look.'), input, row);
        stage.append(nav, card);
        return stage;
    }

    function editor(system) {
        const form = el('div', 'ds-form');
        const name = el('input');
        name.value = system.name;
        name.maxLength = 80;
        name.addEventListener('input', () => change('name', name.value));
        const colors = el('div', 'ds-grid');
        colors.append(...COLORS.map(key => colorControl(key, system)));
        const type = el('div', 'ds-grid');
        type.append(fontControl('Heading font', 'headingFont', system), fontControl('Body font', 'font', system),
            range('Text size', 'baseSize', 12, 22, system), range('Spacing', 'spacing', 0, 64, system),
            range('Corner radius', 'radius', 0, 48, system));
        const notes = el('textarea');
        notes.rows = 3;
        notes.maxLength = 2000;
        notes.placeholder = 'e.g. no gradients, sentence-case headings';
        notes.value = system.notes;
        notes.addEventListener('input', () => change('notes', notes.value));
        form.append(control('Name', name), el('h3', '', 'Colors'), colors,
            el('h3', '', 'Type and shape'), type, control('Instructions for the AI', notes));

        const side = el('div', 'ds-side');
        const actions = el('div', 'ds-row');
        let armed = false;
        const remove = mkButton('Delete', () => {
            if (armed) return deleteCurrent();
            armed = true;
            remove.textContent = 'Click again to delete';
        }, 'ds-btn danger');
        actions.append(
            mkButton('Save', saveCurrent, 'ds-btn primary ds-save'),
            mkButton('Revert', () => { drafts.delete(system.id); select(saved(system.id) ? system.id : state.defaultId); }),
            mkButton('Use as default', toggleDefault, 'ds-btn ds-default'),
            mkButton('Duplicate', () => createFrom({ ...current(), name: `${current().name} copy` })),
            mkButton('Copy CSS', async () => {
                try {
                    await navigator.clipboard.writeText(toCss(current()));
                    getComms()?.showToast?.('CSS variables copied.');
                } catch { getComms()?.showToast?.('Could not copy the CSS.', 'error'); }
            }),
            remove);
        side.append(preview(), el('ul', 'ds-checks'), actions);
        return [form, side];
    }

    function render() {
        if (!contentEl) return;
        contentEl.replaceChildren();
        if (state.loading || !state.loaded) {
            contentEl.appendChild(el('p', 'ds-empty', state.error || 'Loading…'));
            return;
        }
        const nav = el('nav', 'ds-nav-col');
        const presets = el('div', 'ds-presets');
        presets.append(el('h3', '', 'Start from'),
            ...PRESETS.map(preset => mkButton(preset.name, () => createFrom(preset))));
        nav.append(el('div', 'ds-list'), presets);
        const system = current();
        const empty = el('p', 'ds-empty', 'Pick a starting style on the left to make your first design system.');
        contentEl.append(nav, ...(system ? editor(system) : [empty]));
        refresh();
    }

    // ── Shell ──
    function buildDialog() {
        backdrop = el('div', 'design-backdrop');
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = el('div', 'design-dialog');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Design systems');

        const bar = el('div', 'design-bar');
        bar.append(el('h2', '', 'Design systems'), mkButton('Close', close, 'app-close'));
        contentEl = el('div', 'design-content');
        dialog.append(bar, contentEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open() {
        if (!backdrop) buildDialog();
        backdrop.hidden = false;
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
