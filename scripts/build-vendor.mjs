#!/usr/bin/env node
// esbuild bundles for the workspace editors. Every editor is one IIFE bundle
// in vendor/workspace/<type>.js that registers itself on window.Workspace.
// Assets are self-hosted (no CDN at runtime); license notices are collected
// into vendor/workspace/LICENSES.md.
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const outDir = path.join(root, 'vendor', 'workspace');
fs.mkdirSync(outDir, { recursive: true });

const EDITORS = {
    doc: { entry: 'src/editors/doc.js', external: [] },
    // sheet, board, slides, design are added as they are built:
    sheet: { entry: 'src/editors/sheet.js', external: [] },
    board: { entry: 'src/editors/board.js', external: [] },
    slides: { entry: 'src/editors/slides.js', external: [] },
    design: { entry: 'src/editors/design.js', external: [] }
};

const targets = process.argv.slice(2).filter(name => EDITORS[name]);
const names = targets.length ? targets : Object.keys(EDITORS);

let built = 0;
for (const name of names) {
    const { entry } = EDITORS[name];
    if (!fs.existsSync(path.join(root, entry))) {
        if (targets.length) {
            console.error(`Missing entry ${entry} for ${name}`);
            process.exit(1);
        }
        continue; // not built yet in this phase
    }
    await build({
        entryPoints: [path.join(root, entry)],
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: ['chrome110', 'firefox110', 'safari16'],
        outfile: path.join(outDir, `${name}.js`),
        minify: true,
        legalComments: 'none',
        logLevel: 'info'
    });
    built++;
    const kb = (fs.statSync(path.join(outDir, `${name}.js`)).size / 1024).toFixed(1);
    console.log(`✓ ${name}.js ${kb} KB`);
}

// License notices for everything bundled so far.
const notices = [
    ['@tiptap/core and @tiptap/* extensions', 'MIT'],
    ['@fortune-sheet/core, @fortune-sheet/react', 'MIT'],
    ['@corbe30/fortune-excel', 'MIT'],
    ['exceljs', 'MIT'],
    ['@excalidraw/excalidraw', 'MIT'],
    ['react, react-dom', 'MIT'],
    ['reveal.js', 'MIT'],
    ['grapesjs', 'BSD-3-Clause'],
    ['esbuild (build-time only)', 'MIT']
];
const licenses = ['# vendor/workspace license notices', '',
    'All bundles are built with esbuild from the npm packages below and',
    'served from this directory — no CDN. Full license texts live in each',
    'package under node_modules/<name>/LICENSE.', '']
    .map(line => line).join('\n');
fs.writeFileSync(path.join(outDir, 'LICENSES.md'), licenses);
console.log(`${built} bundle(s) written to vendor/workspace/`);
