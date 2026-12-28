'use strict';

const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const sandbox = require('../sandbox');

test('present_files enforces the per-call file limit before starting the guest', async () => {
    const files = Array.from({ length: 11 }, (_, index) => ({ path: `file-${index}.txt` }));
    await assert.rejects(sandbox.presentFiles(files), /maximum of 10 files/);
});

test('sandbox exposes and validates shared workspace path helpers', () => {
    assert.equal(sandbox.workspaceRoot('conv-1'), '/home/user/work');
    assert.equal(sandbox.workspaceRoot('conv-2'), '/home/user/work');
    assert.equal(sandbox.diskPathFor('conv-1'), sandbox.diskPathFor('conv-2'));
    assert.equal(sandbox.guestPath('folder/file.txt', { workspaceId: 'conv-1' }),
        '/home/user/work/folder/file.txt');
    assert.throws(() => sandbox.guestPath('../secret', { workspaceId: 'conv-1' }), /traversal/i);
    assert.throws(() => sandbox.guestPath('ok', { workspaceId: '../bad' }), /Invalid conversation workspace ID/);
    assert.equal(sandbox.isBinaryContent(Buffer.from([0, 65, 66])), true);
    assert.equal(sandbox.isBinaryContent(Buffer.from('hello')), false);
});

test('destroyPresentedFiles removes only the requested conversation folder', async () => {
    const dataRoot = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
    const presentedRoot = path.join(dataRoot, 'AETHER', 'unkernel', 'presented-files');
    const conversationId = `conv-${randomUUID()}`;
    const otherConversationId = `conv-${randomUUID()}`;
    const keyFor = id => createHash('sha256').update(id).digest('hex');
    const targetDir = path.join(presentedRoot, keyFor(conversationId));
    const otherDir = path.join(presentedRoot, keyFor(otherConversationId));

    await fs.mkdir(targetDir, { recursive: true });
    await fs.mkdir(otherDir, { recursive: true });
    try {
        await sandbox.destroyPresentedFiles(conversationId);
        await assert.rejects(fs.access(targetDir), { code: 'ENOENT' });
        await fs.access(otherDir);
    } finally {
        await fs.rm(otherDir, { recursive: true, force: true });
    }
});

test('files written by write_file stay editable by commands; input attachments stay read-only', {
    skip: process.env.RUN_SANDBOX_INTEGRATION === '1' ? false : 'Set RUN_SANDBOX_INTEGRATION=1 to boot the guest VM'
}, async () => {
    const workspaceId = `perm-${randomUUID()}`;
    try {
        await sandbox.writeFile('editable.txt', 'first line\n', { workspaceId });

        const mode = await sandbox.runCommand('stat -c %a editable.txt', { workspaceId });
        assert.equal(mode.exit_code, 0, `stat failed: ${mode.stderr}`);
        assert.equal(mode.stdout.trim(), '644', 'write_file files must be user-writable (0644)');

        const append = await sandbox.runCommand("printf 'second line\\n' >> editable.txt && cat editable.txt", { workspaceId });
        assert.equal(append.exit_code, 0, `appending to a write_file file failed: ${append.stderr}`);
        assert.match(append.stdout, /first line/);
        assert.match(append.stdout, /second line/);

        const sed = await sandbox.runCommand("sed -i 's/second line/edited line/' editable.txt", { workspaceId });
        assert.equal(sed.exit_code, 0, `in-place edit failed: ${sed.stderr}`);
        const afterSed = await sandbox.readFile('editable.txt', { workspaceId });
        assert.match(afterSed.bytes.toString(), /edited line/);

        // Overwriting the same path with write_file again must still work.
        await sandbox.writeFile('editable.txt', 'replaced\n', { workspaceId });
        const replaced = await sandbox.readFile('editable.txt', { workspaceId });
        assert.equal(replaced.bytes.toString(), 'replaced\n');

        // Uploaded attachments are deliberately read-only.
        await sandbox.writeInputFile('notes.txt', 'attachment', { workspaceId });
        const inputMode = await sandbox.runCommand('stat -c %a input/notes.txt', { workspaceId });
        assert.equal(inputMode.exit_code, 0);
        assert.equal(inputMode.stdout.trim(), '444', 'input attachments stay read-only');
        const tamper = await sandbox.runCommand("printf 'tamper' >> input/notes.txt", { workspaceId });
        assert.notEqual(tamper.exit_code, 0, 'editing an uploaded input file must be denied');
        assert.match(tamper.stderr, /denied|read-only/i);
    } finally {
        const cleanup = await sandbox.runCommand(
            'rm -f editable.txt input/notes.txt; rm -rf "/home/user/.aether-workspace-snapshots/' + workspaceId + '"',
            { workspaceId }
        );
        assert.equal(cleanup.error, undefined);
        await sandbox.shutdown();
    }
});

test('workspace retries restore snapshots and stop aborts the guest command', {
    skip: process.env.RUN_SANDBOX_INTEGRATION === '1' ? false : 'Set RUN_SANDBOX_INTEGRATION=1 to boot the guest VM'
}, async () => {
    const workspaceId = `test-${randomUUID()}`;
    const conversationId = `conv-${randomUUID()}`;
    const otherConversationId = `conv-${randomUUID()}`;
    const turnId = `msg-${Date.now()}`;
    let childPid;

    try {
        await sandbox.writeFile('probe.txt', 'before', { workspaceId });
        await sandbox.checkpointWorkspace(workspaceId, turnId);
        await sandbox.writeFile('probe.txt', 'after', { workspaceId });
        await sandbox.restoreWorkspace(workspaceId, turnId);
        const restored = await sandbox.readFile('probe.txt', { workspaceId });
        assert.equal(restored.bytes.toString(), 'before');

        await sandbox.writeFile('a.txt', 'version one', { workspaceId });
        await sandbox.writeFile('b.txt', 'never presented', { workspaceId });
        const source = await sandbox.readWorkspaceSource('a.txt', { workspaceId });
        assert.equal(source.bytes.toString(), 'version one');
        const firstPresentation = await sandbox.presentFiles([
            { path: 'a.txt' },
            { path: 'a.txt' }
        ], { workspaceId, conversationId });
        assert.deepEqual(firstPresentation.errors, []);
        assert.equal(firstPresentation.presented.length, 1, 'duplicate paths in one call are ignored');
        assert.equal(firstPresentation.presented[0].version, 1);
        await assert.rejects(sandbox.readPresentedFile('b.txt', 1, { workspaceId, conversationId }), /Presented file/);

        const repeatedPresentation = await sandbox.presentFiles([{ path: 'a.txt' }], { workspaceId, conversationId });
        assert.equal(repeatedPresentation.presented[0].version, 1);
        assert.equal(repeatedPresentation.presented[0].unchanged, true);

        await sandbox.writeFile('a.txt', 'version two', { workspaceId });
        const changedPresentation = await sandbox.presentFiles([{ path: 'a.txt' }], { workspaceId, conversationId });
        assert.equal(changedPresentation.presented[0].version, 2);
        assert.equal((await sandbox.readPresentedFile('a.txt', 1, { workspaceId, conversationId })).bytes.toString(), 'version one');
        assert.equal((await sandbox.readPresentedFile('a.txt', 2, { workspaceId, conversationId })).bytes.toString(), 'version two');
        const otherConversationPresentation = await sandbox.presentFiles([{ path: 'a.txt' }], {
            workspaceId,
            conversationId: otherConversationId
        });
        assert.equal(otherConversationPresentation.presented[0].version, 1, 'versions are isolated by conversation ID');

        const outsidePath = `/tmp/${workspaceId}-outside`;
        const presentationSetup = await sandbox.runCommand(
            `printf secret > '${outsidePath}'; ln -s '${outsidePath}' outside-link; mkdir -p directory; dd if=/dev/zero of=oversized.bin bs=1048576 count=26 2>/dev/null`,
            { workspaceId }
        );
        assert.equal(presentationSetup.exit_code, 0);
        await assert.rejects(sandbox.readWorkspaceSource('outside-link', { workspaceId }), /outside the workspace/i);
        await assert.rejects(sandbox.readWorkspaceSource('missing.txt', { workspaceId }), /File not found/);
        const rejected = await sandbox.presentFiles([
            { path: '../secret' },
            { path: 'outside-link' },
            { path: 'missing.txt' },
            { path: 'directory' },
            { path: 'oversized.bin' }
        ], { workspaceId, conversationId });
        assert.equal(rejected.presented.length, 0);
        assert.match(rejected.errors.find(item => item.path === '../secret').error, /traversal|outside/i);
        assert.match(rejected.errors.find(item => item.path === 'outside-link').error, /outside the workspace/i);
        assert.match(rejected.errors.find(item => item.path === 'missing.txt').error, /File not found: missing\.txt\. Check the path\./);
        assert.match(rejected.errors.find(item => item.path === 'directory').error, /is a directory/);
        assert.match(rejected.errors.find(item => item.path === 'oversized.bin').error, /File too large to present/);

        const inputResult = await sandbox.runCommand(
            'IFS= read -r answer; printf "answer=%s\\n" "$answer"',
            { workspaceId, stdin: 'provided\n' }
        );
        assert.equal(inputResult.exit_code, 0);
        assert.match(inputResult.stdout, /answer=provided/);

        const controller = new AbortController();
        const startedAt = Date.now();
        const command = sandbox.runCommand(
            '(sleep 2; printf alive > child-survived.txt) & echo $! > child.pid; wait',
            { workspaceId, signal: controller.signal }
        );
        setTimeout(() => controller.abort(), 1200);
        const result = await command;
        assert.equal(result.cancelled, true);
        assert.ok(Date.now() - startedAt < 5000, 'cancelled command should stop promptly');
        childPid = (await sandbox.readFile('child.pid', { workspaceId })).bytes.toString().trim();
        await new Promise(resolve => setTimeout(resolve, 2200));
        await assert.rejects(sandbox.readFile('child-survived.txt', { workspaceId }), { code: 'ENOENT' });
    } finally {
        const cleanup = await sandbox.runCommand(
            `if [ -n "${childPid || ''}" ]; then kill -KILL -- -${childPid} 2>/dev/null || true; fi; rm -rf "/home/user/work/conversations/${workspaceId}" "/home/user/.aether-workspace-snapshots/${workspaceId}"; rm -f "/tmp/${workspaceId}-outside"`,
            { workspaceId }
        );
        assert.equal(cleanup.error, undefined);
        const dataRoot = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
        for (const id of [conversationId, otherConversationId]) {
            const presentationKey = createHash('sha256').update(id).digest('hex');
            await fs.rm(path.join(dataRoot, 'AETHER', 'unkernel', 'presented-files', presentationKey), { recursive: true, force: true });
        }
        await sandbox.shutdown();
    }
});
