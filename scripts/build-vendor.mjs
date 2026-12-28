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
        conditions: ['browser', 'production'],
        minify: true,
        legalComments: 'none',
        logLevel: 'info'
    });
    built++;
    // Excalidraw appends its esm.sh CDN fallback to every font URL list even
    // when EXCALIDRAW_ASSET_PATH is set. We self-host everything: strip the
    // fallback push so no request ever leaves this origin.
    if (name === 'board') {
        const bundlePath = path.join(outDir, 'board.js');
        const before = fs.readFileSync(bundlePath, 'utf8');
        const patched = before.replace(
            /return r\.push\(new URL\(t,[A-Za-z_$][\w$]*\.ASSETS_FALLBACK_URL\)\),r\}/g,
            'return r}');
        if (patched === before) throw new Error('board.js: CDN fallback strip pattern did not match');
        fs.writeFileSync(bundlePath, patched);
    }
    const kb = (fs.statSync(path.join(outDir, `${name}.js`)).size / 1024).toFixed(1);
    console.log(`✓ ${name}.js ${kb} KB`);
}

// Excalidraw's stylesheet references its own woff2 fonts: copy the fonts and
// emit a rewritten board.css so everything is served from vendor/ (no CDN).
function copyExcalidrawAssets() {
    const pkg = path.join(root, 'node_modules', '@excalidraw', 'excalidraw', 'dist', 'prod');
    const fontSrc = path.join(pkg, 'fonts');
    // Served at /vendor/workspace/excalidraw-assets/ (window.EXCALIDRAW_ASSET_PATH).
    const fontDest = path.join(outDir, "excalidraw-assets", "fonts");
    fs.rmSync(fontDest, { recursive: true, force: true });
    fs.mkdirSync(fontDest, { recursive: true });
    const copyDir = (src, dest) => {
        for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
            const from = path.join(src, entry.name);
            const to = path.join(dest, entry.name);
            if (entry.isDirectory()) { fs.mkdirSync(to, { recursive: true }); copyDir(from, to); }
            else fs.copyFileSync(from, to);
        }
    };
    copyDir(fontSrc, fontDest);
    const css = fs.readFileSync(path.join(pkg, 'index.css'), 'utf8')
        .replace(/url\(["']?\.\/fonts\//g, 'url("excalidraw-assets/fonts/');
    fs.writeFileSync(path.join(outDir, 'board.css'), css);
    console.log('✓ board.css + fonts/excalidraw (self-hosted)');
}
copyExcalidrawAssets();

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
