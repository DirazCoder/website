'use strict';
// Turns a tool's JSON input or output into short readable lines for the chat's tool blocks.
// Anything that is not a JSON object or array is returned untouched.
(function () {
    const MAX_TEXT = 140;
    const MAX_LINES = 12;

    const label = key => String(key).replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    const shorten = text => {
        const flat = String(text).replace(/\s+/g, ' ').trim();
        return flat.length > MAX_TEXT ? `${flat.slice(0, MAX_TEXT)}…` : flat;
    };
    const nameOf = item => (item && typeof item === 'object'
        ? item.title || item.name || item.item || item.path || item.instruction || item.q
        : item);
    const count = (number, noun) => `${number} ${noun}${number === 1 ? '' : 's'}`;

    function describe(value) {
        if (Array.isArray(value)) {
            const names = value.slice(0, 3).map(nameOf).filter(Boolean).map(name => shorten(name).slice(0, 50));
            return `${count(value.length, 'item')}${names.length ? `: ${names.join(', ')}${value.length > 3 ? ', …' : ''}` : ''}`;
        }
        if (value && typeof value === 'object') {
            const parts = [value.type, value.title || value.name].filter(Boolean);
            for (const [key, inner] of Object.entries(value)) {
                if (Array.isArray(inner)) parts.push(`${inner.length} ${label(key)}`);
            }
            return parts.length ? shorten(parts.join(', ')) : count(Object.keys(value).length, 'field');
        }
        return shorten(value);
    }

    function summarize(input) {
        let value = input;
        if (typeof input === 'string') {
            try { value = JSON.parse(input); } catch { return input; }
        }
        if (!value || typeof value !== 'object') return String(input);
        if (Array.isArray(value)) return describe(value);
        const lines = Object.entries(value)
            // progress_note is already shown as chat text, and markdown repeats the card data.
            .filter(([key, inner]) => !['progress_note', 'markdown'].includes(key) && inner !== null && inner !== '')
            .map(([key, inner]) => `${label(key)}: ${describe(inner)}`);
        const hidden = lines.length - MAX_LINES;
        return [...lines.slice(0, MAX_LINES), ...(hidden > 0 ? [`… ${hidden} more`] : [])].join('\n') || '(nothing)';
    }

    window.summarizeToolData = summarize;
})();
