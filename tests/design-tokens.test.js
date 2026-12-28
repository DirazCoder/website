'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const design = fs.readFileSync(path.join(ROOT, 'DESIGN.md'), 'utf8');

function cssTokens(source) {
    const tokens = {};
    // Collect every --app-* declaration inside <style> blocks (later wins, like CSS).
    for (const styleMatch of source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)) {
        for (const decl of styleMatch[1].matchAll(/(--app-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
            tokens[decl[1].trim()] = decl[2].trim();
        }
    }
    return tokens;
}

function designTokens(markdown) {
    const tokens = {};
    for (const row of markdown.matchAll(/^\|\s*`(--app-[a-z0-9-]+)`\s*\|\s*`([^`]+)`\s*\|/gm)) {
        tokens[row[1]] = row[2];
    }
    return tokens;
}

test('DESIGN.md token table exists and matches the CSS variables in index.html', () => {
    const css = cssTokens(html);
    const doc = designTokens(design);

    assert.ok(Object.keys(css).length >= 16, 'shared --app-* tokens are defined');
    assert.deepEqual(Object.keys(doc).sort(), Object.keys(css).sort(),
        'DESIGN.md documents exactly the tokens defined in index.html');
    for (const [name, value] of Object.entries(css)) {
        assert.equal(doc[name], value, `DESIGN.md value for ${name} matches index.html`);
    }
});

test('settings look uses the shared tokens instead of hard-coded values', () => {
    // The canonical Settings rules must reference the shared variables.
    const settingsBlock = html.slice(html.indexOf('#system {'), html.indexOf('@media (max-width: 767px)'));
    assert.match(settingsBlock, /var\(--app-accent\)/, 'switch checked state uses --app-accent');
    assert.match(settingsBlock, /var\(--app-surface-2\)/, 'inputs use --app-surface-2');
    assert.match(settingsBlock, /var\(--app-border-input\)/, 'input borders use --app-border-input');
    assert.match(settingsBlock, /var\(--app-danger\)/, 'destructive actions use --app-danger');
    // The old cyberpunk values must not creep back into the settings dialog rules.
    assert.doesNotMatch(settingsBlock, /#3b82f6/, 'no hard-coded accent in settings rules');
    assert.doesNotMatch(settingsBlock, /#f87171/, 'no hard-coded danger in settings rules');
});

test('DESIGN.md documents the flat rules', () => {
    for (const rule of ['No neon', 'sentence case', 'no emojis', 'focus', 'escaped']) {
        assert.ok(design.toLowerCase().includes(rule.toLowerCase()), `DESIGN.md mentions "${rule}"`);
    }
});
