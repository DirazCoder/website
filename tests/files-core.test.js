'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.GEMINI_API_KEY = process.env.GEMINI_API_KEY || 'files-test';
const realSetInterval = global.setInterval;
global.setInterval = (...args) => {
    const timer = realSetInterval(...args);
    if (typeof timer.unref === 'function') timer.unref();
    return timer;
};
const server = require('../server');
const { executeTool, store, withDocumentModeCreateSchema, getDocumentModeCreateArgError } = server._testInternals;
const FilesCore = require('../files-core');

const SESSION = 'files-session';

// The tools write through the shared store: give it its own temp database.
store.initialize(fs.mkdtempSync(path.join(os.tmpdir(), 'aether-files-')));

test('selected Document creation requires non-empty insert_blocks content', () => {
    const createTool = {
        type: 'function',
        function: {
            name: 'lib_create_file',
            parameters: {
                properties: {
                    content: { type: 'object' },
                    initial_ops: { type: 'array', items: { type: 'object' } }
                },
                required: ['type', 'title']
            }
        }
    };
    const modeTool = withDocumentModeCreateSchema(createTool, 'doc');
    const parameters = modeTool.function.parameters;
    const operationSchema = parameters.properties.initial_ops.items;

    assert.ok(!Object.hasOwn(parameters.properties, 'content'));
    assert.ok(parameters.required.includes('initial_ops'));
    assert.equal(parameters.properties.initial_ops.minItems, 1);
    assert.deepEqual(operationSchema.required, ['op', 'blocks']);
    assert.deepEqual(operationSchema.properties.op.enum, ['insert_blocks']);
    assert.equal(operationSchema.properties.blocks.minItems, 1);
    assert.match(getDocumentModeCreateArgError({ content: {} }, 'doc'), /initial_ops/);
    assert.match(getDocumentModeCreateArgError({ initial_ops: [{ op: 'insert_blocks' }] }, 'doc'), /non-empty blocks array/);
    assert.match(getDocumentModeCreateArgError({ initial_ops: [{ op: 'insert_blocks', blocks: [] }] }, 'doc'), /non-empty blocks array/);
    assert.equal(getDocumentModeCreateArgError({
        initial_ops: [{ op: 'insert_blocks', after: null, blocks: [{ type: 'paragraph', text: 'Body' }] }]
    }, 'doc'), null);
});

test('selected Slides creation uses add_slide without relying on unknown ids', async () => {
    const createTool = {
        type: 'function',
        function: {
            name: 'lib_create_file',
            parameters: {
                properties: {
                    content: { type: 'object' },
                    initial_ops: { type: 'array', items: { type: 'object' } }
                },
                required: ['type', 'title']
            }
        }
    };
    const operationSchema = withDocumentModeCreateSchema(createTool, 'slides')
        .function.parameters.properties.initial_ops.items;
    assert.deepEqual(operationSchema.properties.op.enum, ['add_slide']);
    assert.deepEqual(operationSchema.required, ['op', 'layout']);
    assert.match(getDocumentModeCreateArgError({
        initial_ops: [{ op: 'update_slide', title: 'Title' }]
    }, 'slides'), /Do not use update_slide or guess slide IDs/);
    assert.equal(getDocumentModeCreateArgError({
        initial_ops: [{ op: 'add_slide', layout: 'title', title: 'Title' }]
    }, 'slides'), null);

    const created = await run('lib_create_file', {
        type: 'slides',
        title: 'Why Diraz Is Cool',
        initial_ops: [
            { op: 'add_slide', layout: 'title', title: 'Why Diraz Is Cool' },
            { op: 'add_slide', layout: 'title-bullets', title: 'The highlights', bullets: ['Curious', 'Creative'] }
        ]
    });
    assert.ok(created.file?.id);
    const slides = store.getFile(created.file.id).content.slides;
    assert.equal(slides.length, 2);
    assert.deepEqual(slides.map(slide => slide.title), ['Why Diraz Is Cool', 'The highlights']);
});

test('selected Spreadsheet rejects empty writes without leaving a library file', async () => {
    const createTool = {
        type: 'function',
        function: {
            name: 'lib_create_file',
            parameters: {
                properties: {
                    content: { type: 'object' },
                    initial_ops: { type: 'array', items: { type: 'object' } }
                },
                required: ['type', 'title']
            }
        }
    };
    const parameters = withDocumentModeCreateSchema(createTool, 'sheet').function.parameters;
    assert.deepEqual(parameters.properties.initial_ops.items.properties.op.enum,
        ['set_cells', 'add_sheet', 'rename_sheet', 'freeze']);
    assert.equal(parameters.properties.initial_ops.items.properties.cells.minItems, 1);
    assert.match(getDocumentModeCreateArgError({
        initial_ops: [{ op: 'set_cells', cells: [] }]
    }, 'sheet'), /non-empty cells array/);
    assert.equal(getDocumentModeCreateArgError({
        initial_ops: [{ op: 'set_cells', cells: [{ ref: 'A1', value: 'Task' }] }]
    }, 'sheet'), null);

    const title = 'Retryable project tracker';
    const failed = await run('lib_create_file', {
        type: 'sheet', title, initial_ops: [{ op: 'set_cells', cells: [] }]
    });
    assert.match(failed.error, /cells must be a non-empty array/);
    assert.equal((await run('lib_list_files', { type: 'sheet', query: title })).files.length, 0);

    const retried = await run('lib_create_file', {
        type: 'sheet',
        title,
        initial_ops: [{ op: 'set_cells', cells: [{ ref: 'A1', value: 'Task' }] }]
    });
    assert.ok(retried.file?.id);
    assert.equal((await run('lib_list_files', { type: 'sheet', query: title })).files.length, 1);
});

test('file creation rejects ignored initial_ops when canonical content is also supplied', async () => {
    const result = await run('lib_create_file', {
        type: 'sheet',
        title: 'Conflicting create input',
        content: {},
        initial_ops: [{ op: 'set_cells', cells: [] }]
    });
    assert.match(result.error, /either canonical content or initial_ops/);
    assert.equal((await run('lib_list_files', { type: 'sheet', query: 'Conflicting create input' })).files.length, 0);
});

test('failed initial operations leave no library file for any supported type', async () => {
    const cases = [
        {
            type: 'doc',
            invalid: { op: 'insert_blocks', after: null, blocks: [] },
            valid: { op: 'insert_blocks', after: null, blocks: [{ type: 'paragraph', text: 'Ready' }] }
        },
        {
            type: 'sheet',
            invalid: { op: 'set_cells', cells: [] },
            valid: { op: 'set_cells', cells: [{ ref: 'A1', value: 'Ready' }] }
        },
        {
            type: 'slides',
            invalid: { op: 'update_slide', id: 'unknown-slide', title: 'Ready' },
            valid: { op: 'add_slide', layout: 'title', title: 'Ready' }
        },
        {
            type: 'board',
            invalid: { op: 'update_element', id: 'unknown-element', text: 'Ready' },
            valid: { op: 'add_element', kind: 'rectangle', x: 10, y: 10, w: 100, h: 60 }
        },
        {
            type: 'design',
            invalid: { op: 'set_text', component: 'unknown-component', text: 'Ready' },
            valid: { op: 'add_block', block: 'heading', text: 'Ready' }
        }
    ];

    for (const item of cases) {
        const title = `Atomic create retry ${item.type}`;
        const failed = await run('lib_create_file', {
            type: item.type, title, initial_ops: [item.invalid]
        });
        assert.ok(failed.error, `${item.type} invalid create should fail`);
        assert.equal((await run('lib_list_files', { type: item.type, query: title })).files.length, 0,
            `${item.type} failed create must not leave a library file`);

        const retried = await run('lib_create_file', {
            type: item.type, title, initial_ops: [item.valid]
        });
        assert.ok(retried.file?.id, `${item.type} valid retry should create a file`);
        assert.equal((await run('lib_list_files', { type: item.type, query: title })).files.length, 1,
            `${item.type} retry should leave exactly one library file`);
    }
});

async function run(name, args) {
    return executeTool(name, args, 'conv-files', null, 'conv-files', { tasks: [], nextId: 1 }, false, false, null, SESSION);
}

// ── Pure ops: one per type, plus atomicity ──────────────────────────────────

test('doc ops: create, read as text, edit blocks, comments', async () => {
    const created = await run('lib_create_file', { type: 'doc', title: 'Onboarding guide' });
    assert.ok(created.file?.id, "file id returned");
    assert.equal(created.file.type, 'doc');
    assert.equal(created.file.version, 1);

    const edited = await run('lib_edit_file', {
        id: created.file.id,
        base_version: 1,
        ops: [
            { op: 'insert_blocks', after: null, blocks: [
                { type: 'heading', level: 2, text: 'Step 1: Install' },
                { type: 'paragraph', text: 'Download the **app** and sign in.' },
                { type: 'bulletList', items: ['Create account', 'Verify email'] },
                { type: 'codeBlock', language: 'bash', text: 'npm install' },
                { type: 'table', rows: [['Plan', 'Price'], ['Free', '0']] }
            ] },
            { op: 'add_comment', text: 'Add pricing details' }
        ]
    });
    assert.ok(edited.file?.version === 2, 'one batch = one version bump');
    assert.equal(edited.anchors?.length, 0, 'insert at end has no anchor yet');

    const read = await run('lib_read_file', { id: created.file.id });
    assert.match(read.content, /heading \|/);
    assert.match(read.content, /Download the app and sign in\./);
    assert.match(read.content, /codeBlock/);
    assert.equal(read.version, 2);
    assert.equal(read.next_offset, null, 'short file fits one page');
    const commentId = /^comment (\S+)/m.exec(read.content)?.[1];
    assert.ok(commentId, 'read projection exposes comment ids for resolve_comment');

    // set_text targets a block by id parsed from the projection.
    const blockLine = read.content.split('\n').find(line => line.includes('Install'));
    const blockId = blockLine.split(' | ')[0];
    const retext = await run('lib_edit_file', {
        id: created.file.id, base_version: 2,
        ops: [{ op: 'set_text', id: blockId, text: 'Step 1: Install `node` first' }]
    });
    assert.equal(retext.file.version, 3);
    assert.ok(retext.anchors.some(a => a.kind === 'block' && a.id === blockId), 'set_text anchors its block');
    const resolved = await run('lib_edit_file', {
        id: created.file.id, base_version: 3,
        ops: [{ op: 'resolve_comment', id: commentId }]
    });
    assert.equal(resolved.file.version, 4);
    assert.match((await run('lib_read_file', { id: created.file.id })).content, new RegExp(`${commentId} \\| resolved`));
    const md = FilesCore.docToMarkdown(store.getFile(created.file.id).content);
    assert.match(md, /## Step 1: Install `node` first/);
});

test('doc edits are atomic: a bad op rejects the whole batch', async () => {
    const created = await run('lib_create_file', { type: 'doc', title: 'Atomic test' });
    const first = await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'insert_blocks', after: null, blocks: [{ type: 'paragraph', text: 'one' }] }
    ]});
    const before = JSON.stringify(store.getFile(created.file.id).content);
    const failed = await run('lib_edit_file', { id: created.file.id, base_version: first.file.version, ops: [
        { op: 'insert_blocks', after: null, blocks: [{ type: 'paragraph', text: 'two' }] },
        { op: 'set_text', id: 'does-not-exist', text: 'boom' }
    ]});
    assert.ok(failed.error, 'batch rejected');
    assert.equal(JSON.stringify(store.getFile(created.file.id).content), before, 'content untouched');
});

test('lib_edit_file supports title-only renames and leaves malformed edits atomic', async () => {
    const created = await run('lib_create_file', { type: 'doc', title: 'Original title' });
    const renamed = await run('lib_edit_file', {
        id: created.file.id,
        base_version: 1,
        title: 'Renamed title'
    });
    assert.equal(renamed.file.title, 'Renamed title');
    assert.equal(renamed.file.version, 2);
    assert.equal(renamed.applied_ops, 0);

    const failed = await run('lib_edit_file', {
        id: created.file.id,
        base_version: 2,
        title: 'Should not be saved',
        ops: [{ text: 'missing operation name' }]
    });
    assert.match(failed.error, /op name/i);
    const unchanged = store.getFile(created.file.id);
    assert.equal(unchanged.title, 'Renamed title');
    assert.equal(unchanged.version, 2);
});

test('lib_edit_file explains the difference between file and block titles', async () => {
    const created = await run('lib_create_file', { type: 'doc', title: 'Original title' });
    const failed = await run('lib_edit_file', {
        id: created.file.id,
        base_version: 1,
        title: 'New file name',
        ops: [{ op: 'set_title', id: created.file.id }]
    });
    assert.match(failed.error, /top-level title renames the file/i);
    assert.equal(store.getFile(created.file.id).title, 'Original title');
    assert.equal(store.getFile(created.file.id).version, 1);
});

test('doc markdown round-trip preserves structure', () => {
    const md = '# Title\n\nSome **bold** and *italic* and `code`.\n\n- item one\n- item two\n\n> a quote\n\n```js\nlet x = 1;\n```';
    const content = FilesCore.markdownToDoc(md, [{ text: 'Check this', created_at: 1700000000000 }]);
    const out = FilesCore.docToMarkdown(content);
    assert.match(out, /# Title/);
    assert.match(out, /Some \*\*bold\*\*/);
    assert.match(out, /- item one/);
    assert.match(out, /> a quote/);
    assert.match(out, /let x = 1;/);
    assert.equal(content.comments.length, 1);
    assert.ok(content.doc.content.every(b => b.attrs?.blockId), 'every block gets an id');
});

test('sheet ops: cells, formulas, ranges, sheets, freeze', async () => {
    const created = await run('lib_create_file', { type: 'sheet', title: 'Budget' });
    const edited = await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'set_cells', cells: [
            { ref: 'A1', value: 'Item' },
            { ref: 'B1', value: 'Cost' },
            { range: 'A2:B3', values: [['Coffee', 3.5], ['Tea', 2.5]] },
            { ref: 'B4', value: '=SUM(B2:B3)' }
        ] },
        { op: 'add_sheet', name: 'Totals' },
        { op: 'freeze', sheet: 'Sheet1', rows: 1, cols: 0 }
    ]});
    assert.equal(edited.file.version, 2);
    const content = store.getFile(created.file.id).content;
    assert.equal(content.sheets.length, 2);
    const formulaCell = content.sheets[0].celldata.find(c => c.r === 3 && c.c === 1);
    assert.equal(formulaCell.v.f, '=SUM(B2:B3)');
    const read = await run('lib_read_file', { id: created.file.id });
    assert.match(read.content, /Sheet1!B4 = null =SUM\(B2:B3\)/);
    assert.match(read.content, /# Totals/);
    assert.deepEqual(content.sheets[0].frozen, [{ x: 0, y: 1 }]);
    assert.equal(content.active, 'Totals', 'add_sheet activates');
});

test('slides ops: add, update, reorder, delete guard', async () => {
    const created = await run('lib_create_file', { type: 'slides', title: 'Pitch' });
    const edited = await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'add_slide', layout: 'title-bullets', title: 'Problem', bullets: ['Slow', 'Costly'], notes: 'open strong' },
        { op: 'add_slide', layout: 'quote', quote: 'Ship it', attribution: 'Me' }
    ]});
    const slides = store.getFile(created.file.id).content.slides;
    assert.equal(slides.length, 3);
    assert.equal(slides[1].layout, 'title-bullets');
    const guard = await run('lib_edit_file', { id: created.file.id, ops: [{ op: 'delete_slide', id: slides[0].id }, { op: 'delete_slide', id: slides[1].id }, { op: 'delete_slide', id: slides[2].id }] });
    assert.match(guard.error, /only slide/);
    const reordered = await run('lib_edit_file', { id: created.file.id, ops: [{ op: 'reorder_slides', order: [slides[2].id, slides[0].id, slides[1].id] }] });
    assert.equal(reordered.file.version, 3);
    const read = await run('lib_read_file', { id: created.file.id });
    assert.match(read.content, /quote: Ship it — Me/);
});

test('board ops: shapes, arrows, text, update, delete', async () => {
    const created = await run('lib_create_file', { type: 'board', title: 'Flow' });
    const edited = await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'add_element', kind: 'sticky', x: 100, y: 100, text: 'Idea' },
        { op: 'add_element', kind: 'rectangle', x: 300, y: 100, w: 200, h: 90, text: 'Requirements' },
        { op: 'add_element', kind: 'arrow', x: 260, y: 145, toX: 300, toY: 145 },
        { op: 'add_element', kind: 'text', x: 50, y: 40, text: 'Flow diagram' }
    ]});
    const elements = store.getFile(created.file.id).content.elements;
    assert.equal(elements.length, 6, 'sticky and labeled rectangle each create bound text');
    assert.equal(elements[0].type, 'rectangle');
    assert.equal(elements[0].backgroundColor, '#fff3bf');
    assert.equal(elements[1].type, 'text');
    assert.equal(elements[1].text, 'Idea');
    assert.equal(elements[1].containerId, elements[0].id);
    assert.equal(elements[2].type, 'rectangle');
    assert.equal(elements[2].boundElements[0].id, elements[3].id);
    assert.equal(elements[3].type, 'text');
    assert.equal(elements[3].text, 'Requirements');
    assert.equal(elements[3].containerId, elements[2].id);
    assert.ok(elements[3].height > 28, 'bound labels use the shape interior, not a single-line strip');
    assert.equal(elements[4].type, 'arrow');
    const read = await run('lib_read_file', { id: created.file.id });
    const idLine = read.content.split('\n').find(l => l.includes('Idea'));
    const elementId = idLine.split(' | ')[0];
    const moved = await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'update_element', id: elementId, x: 400, y: 300 },
        { op: 'update_element', id: elements[2].id, x: 350, y: 120, width: 220, height: 100, text: 'Plan' }
    ]});
    assert.equal(moved.file.version, 3);
    let after = store.getFile(created.file.id).content.elements;
    const updatedShape = after.find(e => e.id === elements[2].id);
    const updatedLabel = after.find(e => e.containerId === elements[2].id);
    assert.equal(after.find(e => e.id === elementId).x, 400);
    assert.equal(updatedShape.x, 350);
    assert.equal(updatedLabel.x, updatedShape.x + 12);
    assert.equal(updatedLabel.width, updatedShape.width - 24);
    assert.equal(updatedLabel.text, 'Plan');
    await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'delete_element', id: elements[2].id }
    ]});
    after = store.getFile(created.file.id).content.elements;
    assert.equal(after.length, 4, 'deleting a labeled shape also deletes its bound text');
});

test('design ops: blocks, text, styles, attributes', async () => {
    const created = await run('lib_create_file', { type: 'design', title: 'Landing' });
    const edited = await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'add_block', block: 'heading', text: 'Welcome' },
        { op: 'add_block', block: 'button', text: 'Sign up', css: { 'background-color': '#d97757', padding: '10px' } },
        { op: 'add_block', block: 'paragraph', text: 'Body copy' }
    ]});
    let components = store.getFile(created.file.id).content.pages[0].component.components;
    assert.equal(components.length, 3);
    assert.equal(components[1].tagName, 'button');
    assert.equal(components[1].style['background-color'], '#d97757');
    const retext = await run('lib_edit_file', { id: created.file.id, ops: [
        { op: 'set_text', component: components[1].id, text: 'Get started' },
        { op: 'set_style', component: components[0].id, css: { color: '#191919' } },
        { op: 'set_attribute', component: components[2].id, name: 'data-kind', value: 'intro' }
    ]});
    assert.equal(retext.file.version, 3);
    assert.ok(retext.anchors.some(a => a.kind === 'component' && a.id === components[1].id), 'set_text anchors its component');
    components = store.getFile(created.file.id).content.pages[0].component.components;
    assert.equal(components[1].components[0].content, 'Get started');
    assert.equal(components[0].style.color, '#191919');
    assert.equal(components[2].attributes['data-kind'], 'intro');
    const removed = await run('lib_edit_file', { id: created.file.id, ops: [{ op: 'delete_component', component: components[2].id }] });
    assert.ok(removed.file.version === 4);
    assert.equal(store.getFile(created.file.id).content.pages[0].component.components.length, 2);
});

// ── Version discipline ───────────────────────────────────────────────────────

test('stale edits are rejected with the current version for re-read', async () => {
    const created = await run('lib_create_file', { type: 'doc', title: 'Concurrent' });
    const first = await run('lib_edit_file', { id: created.file.id, base_version: 1, ops: [
        { op: 'insert_blocks', after: null, blocks: [{ type: 'paragraph', text: 'v2 text' }] }
    ]});
    assert.equal(first.file.version, 2);
    const stale = await run('lib_edit_file', { id: created.file.id, base_version: 1, ops: [
        { op: 'insert_blocks', after: null, blocks: [{ type: 'paragraph', text: 'stale' }] }
    ]});
    assert.ok(stale.stale, 'stale flag set');
    assert.equal(stale.current_version, 2);
    assert.match(stale.error, /Re-read/);
    const retry = await run('lib_edit_file', { id: created.file.id, base_version: stale.current_version, ops: [
        { op: 'insert_blocks', after: null, blocks: [{ type: 'paragraph', text: 'fresh' }] }
    ]});
    assert.equal(retry.file.version, 3);
});

test('lib_read_file pages long files under the result cap', async () => {
    const created = await run('lib_create_file', { type: 'doc', title: 'Long doc' });
    const blocks = [];
    for (let i = 0; i < 120; i++) blocks.push({ type: 'paragraph', text: `Paragraph ${i} ${'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor '.repeat(3)}` });
    await run('lib_edit_file', { id: created.file.id, ops: [{ op: 'insert_blocks', after: null, blocks }] });
    const page1 = await run('lib_read_file', { id: created.file.id, offset: 0 });
    assert.ok(page1.next_offset !== null, 'more than one page');
    assert.ok(page1.content.length <= FilesCore.READ_PAGE_CHARS, 'page fits the cap');
    const page2 = await run('lib_read_file', { id: created.file.id, offset: page1.next_offset });
    assert.ok(page2.content.length > 0);
    assert.notEqual(page1.content, page2.content);
});

test('list, unknown ids and bad types', async () => {
    const listed = await run('lib_list_files', {});
    assert.ok(Array.isArray(listed.files));
    assert.ok(listed.files.some(f => f.type === 'doc' && f.title === 'Long doc'));
    const filtered = await run('lib_list_files', { type: 'sheet', query: 'Budget' });
    assert.ok(filtered.files.every(f => f.type === 'sheet'));
    assert.equal((await run('lib_read_file', { id: 'nope' })).error !== undefined, true);
    assert.equal((await run('lib_create_file', { type: 'movie', title: 'X' })).error !== undefined, true);
    assert.equal((await run('lib_edit_file', { id: 'nope', ops: [{ op: 'clear' }] })).error !== undefined, true);
    assert.equal((await run('lib_edit_file', { id: (await run('lib_list_files', {})).files[0].id, ops: [] })).error !== undefined, true);
});

// ── Store: versions, restore, soft delete, duplicate, migration ─────────────

test('store: versions list, restore, duplicate, soft delete with undo', () => {
    const file = store.createFile({ type: 'doc', title: 'History test', content: FilesCore.createContent('doc', 'History test') });
    store.saveFile(file.id, { content: FilesCore.markdownToDoc('v2 content'), source: 'user' });
    store.saveFile(file.id, { content: FilesCore.markdownToDoc('v3 content'), source: 'ai', note: 'AI rewrite' });
    const versions = store.listFileVersions(file.id);
    assert.equal(versions.length, 3);
    assert.equal(versions[0].version, 3);
    assert.equal(versions[0].source, 'ai');
    const restored = store.restoreFileVersion(file.id, 2);
    assert.equal(restored.file.version, 4, 'restore pushes a new version');
    assert.match(FilesCore.docToMarkdown(restored.file.content), /v2 content/);
    assert.equal(store.listFileVersions(file.id).length, 4);

    const dup = store.duplicateFile(file.id);
    assert.match(dup.file.title, /\(copy\)/);
    assert.notEqual(dup.file.id, file.id);

    assert.equal(store.softDeleteFile(file.id), true);
    assert.equal(store.getFile(file.id).deleted_at !== null, true);
    assert.equal(store.listFiles({ deleted: 'active' }).some(f => f.id === file.id), false);
    assert.equal(store.listFiles({ deleted: 'deleted' }).some(f => f.id === file.id), true);
    assert.equal(store.restoreFile(file.id), true);
    assert.equal(store.getFile(file.id).deleted_at, null);

    // Conflicting save is rejected untouched.
    const conflict = store.saveFile(file.id, { content: {}, base_version: 1 });
    assert.ok(conflict.conflict);
    assert.equal(store.getFile(file.id).version, 4);
});

test('migration: documents become files with versions and no data loss', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-files-migrate-'));
    const serverStore = require('../store-core');
    serverStore.initialize(dataDir);
    // Legacy documents including one "-backup" copy from the old AI undo.
    serverStore.upsertDocument({ id: 'doc-m1', title: 'Field notes', content: '# Notes\n\nWe saw **three** herons.' });
    serverStore.upsertDocument({ id: 'doc-m1-backup', title: 'Field notes (before AI edit)', content: '# Notes\n\nWe saw two herons.' });
    serverStore.upsertDocument({ id: 'doc-m2', title: 'List doc', content: '- a\n- b' });
    const migrated = serverStore.migrateDocumentsToFiles(FilesCore);
    assert.equal(migrated, 2);
    const m1 = serverStore.getFile('doc-m1');
    assert.equal(m1.type, 'doc');
    assert.equal(m1.version, 2, 'backup copy became version 1, current is version 2');
    assert.match(FilesCore.docToMarkdown(m1.content), /three/);
    const v1 = serverStore.getFileVersion('doc-m1', 1);
    assert.match(FilesCore.docToMarkdown(v1.content), /two herons/);
    const m2 = serverStore.getFile('doc-m2');
    assert.match(FilesCore.docToMarkdown(m2.content), /- a/);
    // A database backup was written before migration.
    const backups = fs.readdirSync(path.join(dataDir, 'backups')).filter(f => f.startsWith('db-pre-files-migration'));
    assert.equal(backups.length >= 1, true);
    // Idempotent: running again migrates nothing new.
    assert.equal(serverStore.migrateDocumentsToFiles(FilesCore), 0);
    serverStore._close();
    fs.rmSync(dataDir, { recursive: true, force: true });
});

test('migration carries document comments into the doc content', () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-files-comments-'));
    const serverStore = require('../store-core');
    serverStore.initialize(dataDir);
    serverStore.upsertDocument({ id: 'doc-c1', title: 'Commented', content: 'Body text', comments: [
        { text: 'Check tone', author: 'You' }, { text: '  ', author: 'You' }
    ]});
    serverStore.migrateDocumentsToFiles(FilesCore);
    const file = serverStore.getFile('doc-c1');
    assert.equal(file.content.comments.length, 1);
    assert.equal(file.content.comments[0].text, 'Check tone');
    serverStore._close();
    fs.rmSync(dataDir, { recursive: true, force: true });
});

// ── HTTP routes: CRUD, conflicts, ops, versions, export ──────────────────────

const http = require('node:http');
const { spawn } = require('node:child_process');
const ROOT = path.join(__dirname, '..');

function findFreePort() {
    return new Promise((resolve, reject) => {
        const srv = http.createServer();
        srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
        srv.on('error', reject);
    });
}

test('files API: create, save with version, 409 on stale, ops, versions, export', async () => {
    const port = await findFreePort();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aether-files-http-'));
    const child = spawn(process.execPath, ['server.js'], {
        cwd: ROOT,
        env: { ...process.env, PORT: String(port), LOCALAPPDATA: dataDir,
            GEMINI_API_KEY: 'files-http-test', NVIDIA_API_KEY: '', TAVILY_API_KEY: '' },
        stdio: ['ignore', 'ignore', 'ignore']
    });
    const request = (method, urlPath, body) => new Promise((resolve, reject) => {
        const payload = body === undefined ? null : JSON.stringify(body);
        const req = http.request({ host: '127.0.0.1', port, path: urlPath, method,
            headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {} },
            res => {
                const chunks = [];
                res.on('data', c => chunks.push(c));
                res.on('end', () => {
                    const raw = Buffer.concat(chunks);
                    let data = null;
                    try { data = JSON.parse(raw.toString()); } catch { data = { raw: raw.toString('base64') }; }
                    resolve({ status: res.statusCode, data, headers: res.headers, raw });
                });
            });
        req.on('error', reject);
        if (payload) req.write(payload);
        req.end();
    });
    try {
        let attempts = 0;
        while (attempts++ < 60) {
            const ready = await request('GET', '/api/files').catch(() => null);
            if (ready) break;
            await new Promise(r => setTimeout(r, 250));
        }

        // Create.
        const created = await request('POST', '/api/files', { type: 'sheet', title: 'HTTP budget' });
        assert.equal(created.status, 200);
        assert.equal(created.data.file.type, 'sheet');
        assert.equal(created.data.file.version, 1);
        const id = created.data.file.id;

        // Read.
        const fetched = await request('GET', `/api/files/${id}`);
        assert.equal(fetched.status, 200);
        assert.equal(fetched.data.file.title, 'HTTP budget');

        // Save with the right base_version.
        const content = fetched.data.file.content;
        content.sheets[0].celldata.push({ r: 0, c: 0, v: { v: 'Item', m: 'Item' } });
        const saved = await request('PUT', `/api/files/${id}`, { content, base_version: 1 });
        assert.equal(saved.status, 200);
        assert.equal(saved.data.file.version, 2);

        // Stale save is rejected without changing anything.
        const stale = await request('PUT', `/api/files/${id}`, { content, base_version: 1 });
        assert.equal(stale.status, 409);
        assert.equal(stale.data.conflict, true);

        // Op batch.
        const patched = await request('PATCH', `/api/files/${id}`, {
            base_version: 2,
            ops: [{ op: 'set_cells', cells: [{ ref: 'B1', value: 'Cost' }] }]
        });
        assert.equal(patched.status, 200);
        assert.equal(patched.data.file.version, 3);
        assert.equal(patched.data.applied_ops, 1);
        const badPatch = await request('PATCH', `/api/files/${id}`, {
            base_version: 2,
            ops: [{ op: 'set_cells', cells: [{ ref: 'C9', value: 'x' }] }]
        });
        assert.equal(badPatch.status, 409, 'stale op batch rejected');

        // Versions list + restore.
        const versions = await request('GET', `/api/files/${id}/versions`);
        assert.equal(versions.status, 200);
        assert.equal(versions.data.versions.length, 3);
        const restored = await request('POST', `/api/files/${id}/versions/2/restore`);
        assert.equal(restored.status, 200);
        assert.equal(restored.data.file.version, 4);

        // Duplicate, soft delete + undo.
        const dup = await request('POST', `/api/files/${id}/duplicate`);
        assert.equal(dup.status, 200);
        assert.match(dup.data.file.title, /\(copy\)/);
        assert.equal((await request('DELETE', `/api/files/${dup.data.file.id}`)).status, 200);
        const listed = await request('GET', '/api/files?type=sheet');
        assert.ok(!listed.data.files.some(f => f.id === dup.data.file.id), 'deleted file hidden from active list');
        const trashed = await request('GET', '/api/files?deleted=deleted');
        assert.ok(trashed.data.files.some(f => f.id === dup.data.file.id), 'appears in deleted list');
        assert.equal((await request('POST', `/api/files/${dup.data.file.id}/restore`)).status, 200);

        // Doc export: md and docx.
        const docFile = await request('POST', '/api/files', { type: 'doc', title: 'Export me' });
        await request('PATCH', `/api/files/${docFile.data.file.id}`, {
            base_version: 1,
            ops: [{ op: 'insert_blocks', after: null, blocks: [
                { type: 'heading', level: 2, text: 'Exported heading' },
                { type: 'paragraph', text: 'Exported **bold** body.' }
            ] }]
        });
        const md = await request('GET', `/api/files/${docFile.data.file.id}/export?format=md`);
        assert.match(md.raw.toString(), /## Exported heading/);
        assert.match(md.raw.toString(), /Exported \*\*bold\*\* body\./);
        assert.match(md.headers['content-type'], /text\/markdown/);
        const docx = await request('GET', `/api/files/${docFile.data.file.id}/export?format=docx`);
        assert.equal(docx.headers['content-type'], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        assert.ok(docx.raw.length > 1000, 'real docx package');

        // Unknown type rejected.
        assert.equal((await request('POST', '/api/files', { type: 'movie', title: 'X' })).status, 400);
    } finally {
        child.kill('SIGTERM');
        await new Promise(r => { child.on('exit', r); setTimeout(r, 3000); });
        fs.rmSync(dataDir, { recursive: true, force: true });
    }
}, 30000);
