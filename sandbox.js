'use strict';
// Runs agent commands inside Unkernel. Conversations share one persistent guest disk;
// host files are transferred explicitly, never mounted.

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const MAX_BUFFER = 1024 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_BYTES = 5 * 1024 * 1024;
const MAX_COMMAND_STDIN_BYTES = 64 * 1024;
const MAX_PRESENTED_FILE_BYTES = 25 * 1024 * 1024;
const MAX_WORKSPACE_SNAPSHOT_SOURCE_BYTES = 1024 * 1024 * 1024;
const MAX_WORKSPACE_SNAPSHOT_BYTES = 128 * 1024 * 1024;
const MAX_WORKSPACE_SNAPSHOTS = 12;
const GUEST_ROOT = '/home/user/work';
const WORKSPACE_SNAPSHOT_ROOT = '/home/user/.aether-workspace-snapshots';
const LEGACY_WORKSPACE_ID = 'legacy';
const TRANSFER_ROOT = '/transfer';
const DATA_ROOT = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share'),
    'AETHER',
    'unkernel'
);
const DATA_DISK_PATH = path.join(DATA_ROOT, 'agent-workspace.img');
const PRESENTED_FILES_ROOT = path.join(DATA_ROOT, 'presented-files');
const BINARY_EXTENSIONS = new Set([
    '.a', '.apk', '.avif', '.bin', '.bmp', '.class', '.dll', '.exe', '.gif', '.gz', '.jar',
    '.jpeg', '.jpg', '.o', '.pdf', '.png', '.so', '.tar', '.wasm', '.webp', '.zip'
]);
const PRESENTED_MIME_TYPES = {
    '.avif': 'image/avif',
    '.bmp': 'image/bmp',
    '.css': 'text/css',
    '.gif': 'image/gif',
    '.htm': 'text/html',
    '.html': 'text/html',
    '.jpeg': 'image/jpeg',
    '.jpg': 'image/jpeg',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.md': 'text/markdown',
    '.mmd': 'text/plain',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp'
};

// One shared VM, disk image and job queue is used by all conversations.
// MCP servers get their own VM as well.
const MCP_KEY = '\0mcp';
// Unkernel defaults to 2048 MiB per VM on Node.
// Alpine itself boots in ~48 MiB; the rest is headroom for npm/pip/JDK/gcc. zram adds compressed swap.
const VM_RESOURCES = { memoryMiB: 1536, zram: true, cpus: 2 };
const MCP_VM_RESOURCES = { memoryMiB: 512, zram: true, cpus: 1 };
const IDLE_VM_MS = 10 * 60 * 1000;
const runtimes = new Map();   // key -> { promise, lastUsed }
const stopping = new Map();   // key -> promise while a VM is shutting down
const queues = new Map();     // key -> tail of that key's job chain
const pending = new Map();    // key -> number of queued or running jobs
const mcpProcesses = new Map(); // key -> Set of MCP server processes running in that VM
const SHARED_RUNTIME_KEY = 'shared';

function runtimeKey(key) {
    return key === MCP_KEY ? MCP_KEY : SHARED_RUNTIME_KEY;
}

function packageNetwork(directBackend) {
    // Unrestricted guest network: local single-user setup, no host/port policy.
    return directBackend();
}

async function ensureWorkspace(vm, workspaceId) {
    const root = workspaceRoot(workspaceId);
    await checkedExec(vm, 'mkdir', ['-p', `${root}/input`, `${root}/output`], { cwd: '/' });
    return root;
}

function enqueue(key, work) {
    key = runtimeKey(key);
    pending.set(key, (pending.get(key) || 0) + 1);
    const job = (queues.get(key) || Promise.resolve()).then(work);
    const tail = job.catch(() => {}).finally(() => {
        pending.set(key, Math.max(0, (pending.get(key) || 0) - 1));
        const runtime = runtimes.get(key);
        if (runtime) runtime.lastUsed = Date.now();
    });
    queues.set(key, tail);
    return job;
}

function diskPathFor(key) {
    if (key === MCP_KEY) return path.join(DATA_ROOT, 'workspaces', 'mcp.img');
    return DATA_DISK_PATH;
}

function workspaceRoot(workspaceId = 'default') {
    if (typeof workspaceId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(workspaceId)) {
        throw new Error('Invalid conversation workspace ID');
    }
    return GUEST_ROOT;
}

function guestPath(userPath, { allowRoot = false, workspaceId = 'default' } = {}) {
    const raw = String(userPath ?? '').replace(/\\/g, '/');
    if (raw.startsWith('/') || raw.includes('\0')) throw new Error('Path must be relative to the isolated workspace');
    const parts = raw.split('/').filter(part => part && part !== '.');
    if (parts.includes('..')) throw new Error('Path traversal blocked');
    if (!parts.length && !allowRoot) throw new Error('A file path is required');
    const root = workspaceRoot(workspaceId);
    return parts.length ? `${root}/${parts.join('/')}` : root;
}

function describeExecError(result, command) {
    const detail = (result.stderr || result.stdout || '').trim();
    return new Error(detail || `${command} failed with exit code ${result.exitCode}`);
}

async function execGuest(vm, command, args = [], { timeoutMs = 30000, maxBuffer = MAX_BUFFER, cwd = GUEST_ROOT, signal, input } = {}) {
    return vm.exec(command, args, {
        cwd,
        maxBuffer,
        signal: signal ? AbortSignal.any([AbortSignal.timeout(timeoutMs), signal]) : AbortSignal.timeout(timeoutMs),
        ...(input === undefined ? {} : { input })
    });
}

async function checkedExec(vm, command, args = [], options) {
    const result = await execGuest(vm, command, args, options);
    if (result.exitCode !== 0) throw describeExecError(result, command);
    return result;
}

async function syncGuest(vm) {
    if (!await vm.sync({ timeout: 10000 })) {
        throw new Error('Unkernel did not flush the persistent guest disk within 10 seconds');
    }
}

async function boot(key) {
    const api = await import('unkernel/node');
    const support = await api.checkSupport();
    if (!support.ok) {
        throw new Error(`Sandbox unavailable (needs Node >= 24): ${support.problems.join('; ')}`);
    }

    const diskPath = diskPathFor(key);
    await fs.mkdir(path.dirname(diskPath), { recursive: true });
    const kernel = await api.loadKernelModule(api.bundledKernelUrl);
    const bundled = api.bundledBoot(kernel);
    if (!bundled.datadisk) throw new Error('Unkernel kernel bundle has no persistent data disk template');

    try {
        await fs.access(diskPath);
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await api.createImageFromKwsparse(diskPath, bundled.datadisk);
    }

    const transferFs = new api.MemoryFs();
    const distro = await api.fetchDistro('alpine');
    const disk = await api.openDisk(diskPath);
    const vm = await api.createKernel({
        kernel,
        distro,
        disks: [disk],
        ...(key === MCP_KEY ? MCP_VM_RESOURCES : VM_RESOURCES),
        mounts: {
            [TRANSFER_ROOT]: { fs: transferFs, readOnly: true }
        },
        net: packageNetwork(api.directBackend)
    });

    await checkedExec(vm, 'mkdir', ['-p', `${GUEST_ROOT}/input`, `${GUEST_ROOT}/output`], { cwd: '/' });
    await prepareApk(vm);
    await syncGuest(vm);
    return { api, vm, transferFs };
}

// Make sure apk can actually find dev packages (openjdk, nodejs, go, ...): enable the community
// repo and refresh the index. Best effort, never blocks boot.
const APK_SETUP_SCRIPT = `
f=/etc/apk/repositories
ver=$(cut -d. -f1,2 /etc/alpine-release 2>/dev/null)
mkdir -p /etc/apk
touch "$f"
main=$(grep -E '/main/?$' "$f" | head -n1)
if [ -z "$main" ] && [ -n "$ver" ]; then
    main="https://dl-cdn.alpinelinux.org/alpine/v$ver/main"
    echo "$main" >> "$f"
fi
if [ -n "$main" ] && ! grep -Eq '/community/?$' "$f"; then
    echo "$main" | sed 's#/main/*$#/community#' >> "$f"
fi
echo "alpine: $(cat /etc/alpine-release 2>/dev/null) arch: $(uname -m)"
cat "$f"
apk update 2>&1 | tail -n 5
`;

async function prepareApk(vm) {
    try {
        const result = await execGuest(vm, 'sh', ['-c', APK_SETUP_SCRIPT], { cwd: '/', timeoutMs: 90000 });
        const out = `${result.stdout || ''}${result.stderr || ''}`.trim();
        console.log(`[Sandbox] apk setup (exit ${result.exitCode}):\n${out}`);
    } catch (error) {
        console.warn('[Sandbox] apk setup skipped:', error.message);
    }
}

async function getRuntime(key = 'default') {
    key = runtimeKey(key);
    await stopping.get(key);
    let runtime = runtimes.get(key);
    if (!runtime) {
        runtime = { promise: null, lastUsed: Date.now() };
        runtime.promise = boot(key).catch(error => {
            if (runtimes.get(key) === runtime) runtimes.delete(key);
            throw error;
        });
        runtimes.set(key, runtime);
    }
    runtime.lastUsed = Date.now();
    return runtime.promise;
}

async function stopRuntime(key, reason) {
    key = runtimeKey(key);
    const runtime = runtimes.get(key);
    if (!runtime) return;
    runtimes.delete(key);
    const work = (async () => {
        try {
            const { vm } = await runtime.promise;
            await Promise.all([...(mcpProcesses.get(key) || [])].map(process => stopMCPProcess(process)));
            await syncGuest(vm);
            await vm.stop({ reason });
        } catch (error) {
            console.warn(`[Sandbox] stopping VM failed: ${error.message}`);
        } finally {
            queues.delete(key);
            pending.delete(key);
            stopping.delete(key);
        }
    })();
    stopping.set(key, work);
    return work;
}

// Free RAM from VMs nobody has touched for a while. Their disks stay, so files and snapshots survive.
const idleTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, runtime] of runtimes) {
        if ((pending.get(key) || 0) > 0) continue;
        if (key === MCP_KEY && mcpProcesses.get(MCP_KEY)?.size) continue;
        if (now - runtime.lastUsed > IDLE_VM_MS) void stopRuntime(key, 'idle');
    }
}, 60 * 1000);
idleTimer.unref();

function destroyWorkspace(workspaceId) {
    return enqueue(workspaceId, () => stopRuntime(workspaceId, 'workspace removed from shared disk'));
}

function destroyPresentedFiles(conversationId, workspaceId = 'default') {
    return fs.rm(presentedFileStorageDir(conversationId, workspaceId), { recursive: true, force: true });
}

async function transferFile(vm, transferFs, destination, bytes, mode) {
    const transferName = randomUUID();
    const transferPath = `/${transferName}`;
    transferFs.writeFile(transferPath, bytes, { mode: 0o400 });
    try {
        await checkedExec(vm, 'mkdir', ['-p', path.posix.dirname(destination)]);
        await checkedExec(vm, 'cp', [`${TRANSFER_ROOT}/${transferName}`, destination]);
        if (mode) await checkedExec(vm, 'chmod', [mode, destination]);
        await syncGuest(vm);
    } finally {
        transferFs.rm(transferPath, { force: true });
    }
}

async function statGuest(vm, filePath) {
    const result = await execGuest(vm, 'stat', ['-c', '%F %s %Y', '--', filePath]);
    if (result.exitCode !== 0) {
        const detail = (result.stderr || result.stdout || '').trim();
        const error = new Error(detail || `stat failed with exit code ${result.exitCode}`);
        if (/no such file|can't stat|not found/i.test(detail)) error.code = 'ENOENT';
        throw error;
    }
    const match = result.stdout.trim().match(/^(.*?)\s+(\d+)\s+(-?\d+)$/);
    if (!match) throw new Error(`Could not read file metadata for ${filePath}`);
    return { type: match[1], size: Number(match[2]), mtime: Number(match[3]) };
}

async function readGuestBytes(vm, filePath, size, maxBytes = MAX_FILE_BYTES) {
    if (!Number.isSafeInteger(size) || size < 0) throw new Error(`Invalid file size for ${filePath}`);
    if (size > maxBytes) throw new Error(`File too large (max ${maxBytes} bytes)`);
    const encodedLimit = Math.ceil(size * 4 / 3) + 65536;
    const result = await checkedExec(
        vm,
        'sh',
        ['-c', 'base64 < "$1"', 'sh', filePath],
        { maxBuffer: encodedLimit }
    );
    return Buffer.from(result.stdout.replace(/\s/g, ''), 'base64');
}

async function readProcessOutput(stream, limit) {
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) {
                const error = new Error('Command killed: output exceeded 1 MiB');
                error.code = 'ENOBUFS';
                throw error;
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
}

// Restrictions are applied as root inside private namespaces, then dropped to the normal user.
// A new network namespace has no route out; read-only remounts block every file change.
// no_new_privs stops sudo from undoing either. Any failed step fails the command.
const REMOUNT_READ_ONLY = `awk '$3 !~ /^(proc|sysfs|devpts|cgroup2?)$/ {print $2}' /proc/mounts | while read -r m; do mount -o remount,bind,ro "$m" || exit 1; done`;
const DROP_USER = `exec su user -s /bin/sh -c 'exec setpriv --nnp sh -c "$0"' "$0"`;

function commandArgv(command, { offline, readOnly }) {
    if (!offline && !readOnly) return ['sh', ['-c', command]];
    const script = readOnly ? `set -e\n${REMOUNT_READ_ONLY}\n${DROP_USER}` : DROP_USER;
    const namespaces = [...(offline ? ['-n'] : []), ...(readOnly ? ['-m'] : [])];
    return ['unshare', [...namespaces, 'sh', '-c', script, command]];
}

async function run(command, timeoutMs, workspaceId, signal, stdin, offline, readOnly) {
    if (signal?.aborted) return { stdout: '', stderr: '', exit_code: null, error: 'Command cancelled by user.', cancelled: true };
    let runtime;
    try {
        runtime = await getRuntime(workspaceId);
    } catch (error) {
        return { stdout: '', stderr: '', exit_code: null, error: error.message };
    }
    try {
        if (signal?.aborted) return { stdout: '', stderr: '', exit_code: null, error: 'Command cancelled by user.', cancelled: true };
        const cwd = await ensureWorkspace(runtime.vm, workspaceId);
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const spawnSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
        const [file, args] = commandArgv(String(command), { offline, readOnly });
        const process = await runtime.vm.spawn(file, args, {
            pty: false,
            cwd,
            user: offline || readOnly ? 'root' : 'user',
            signal: spawnSignal
        });
        let terminationCause = null;
        let terminationError = null;
        let terminationPromise = null;
        const forceKill = cause => {
            terminationCause ||= cause;
            if (!terminationPromise) {
                terminationPromise = (async () => {
                    const result = await execGuest(
                        runtime.vm,
                        'sh',
                        ['-c', 'kill -KILL -- -"$1"', 'sh', String(process.pid)],
                        { cwd: '/', timeoutMs: 5000 }
                    );
                    if (result.exitCode !== 0 && process.exitCode === null) {
                        process.kill('SIGKILL');
                        await process.close();
                        throw describeExecError(result, 'kill command process group');
                    }
                })();
            }
            return terminationPromise;
        };
        const onAbort = () => {
            forceKill(signal?.aborted ? 'cancelled' : 'timeout').catch(error => {
                terminationError = error;
            });
        };
        signal?.addEventListener('abort', onAbort, { once: true });
        timeoutSignal.addEventListener('abort', onAbort, { once: true });

        const stdoutTask = readProcessOutput(process.stdout, MAX_BUFFER);
        const stderrTask = readProcessOutput(process.stderr, MAX_BUFFER);
        const stdinTask = (async () => {
            const writer = process.stdin.getWriter();
            try {
                if (stdin !== undefined) await writer.write(stdin);
                await writer.close();
            } catch (error) {
                if (error.code !== 'EPIPE') throw error;
            } finally {
                writer.releaseLock();
            }
        })();
        if (signal?.aborted || timeoutSignal.aborted) onAbort();

        let outputs;
        let end;
        let executionError = null;
        try {
            [outputs, end] = await Promise.all([
                Promise.all([stdoutTask, stderrTask, stdinTask]),
                process.ended
            ]);
        } catch (error) {
            executionError = error;
            if (!terminationCause) {
                try { await forceKill(error.code === 'ENOBUFS' ? 'output-limit' : 'error'); }
                catch (killError) { terminationError = killError; }
            }
            await Promise.allSettled([stdoutTask, stderrTask, stdinTask, process.ended]);
            if (terminationError) throw terminationError;
            if (error.code !== 'ENOBUFS' && !terminationCause) throw error;
        } finally {
            signal?.removeEventListener('abort', onAbort);
            timeoutSignal.removeEventListener('abort', onAbort);
        }

        await syncGuest(runtime.vm);
        if (terminationError) throw terminationError;
        if (terminationCause === 'cancelled') {
            return { stdout: '', stderr: '', exit_code: null, error: 'Command cancelled by user.', cancelled: true };
        }
        if (terminationCause === 'timeout') {
            return { stdout: '', stderr: '', exit_code: null, error: `Command timed out after ${timeoutMs / 1000}s and was killed` };
        }
        if (terminationCause === 'output-limit') {
            return { stdout: '', stderr: '', exit_code: null, error: 'Command killed: output exceeded 1 MiB' };
        }
        if (terminationCause === 'error') throw executionError;
        return {
            stdout: outputs?.[0] || '',
            stderr: outputs?.[1] || '',
            exit_code: end?.code ?? process.exitCode
        };
    } catch (error) {
        try { await syncGuest(runtime.vm); }
        catch (syncError) { return { stdout: '', stderr: '', exit_code: null, error: syncError.message }; }
        if (signal?.aborted) {
            return { stdout: '', stderr: '', exit_code: null, error: 'Command cancelled by user.', cancelled: true };
        }
        if (error.code === 'ABORTED') {
            return { stdout: '', stderr: '', exit_code: null, error: `Command timed out after ${timeoutMs / 1000}s and was killed` };
        }
        if (error.code === 'ENOBUFS') {
            return { stdout: '', stderr: '', exit_code: null, error: 'Command killed: output exceeded 1 MiB' };
        }
        if (error.code === 'ABORTED' && signal?.aborted) {
            return { stdout: '', stderr: '', exit_code: null, error: 'Command cancelled by user.', cancelled: true };
        }
        if (error.code === 'ECONNRESET') runtimes.delete(workspaceId);
        return { stdout: '', stderr: '', exit_code: null, error: `Sandbox error: ${error.message}` };
    }
}

function runCommand(command, { timeoutMs = 120000, workspaceId = 'default', signal, stdin, offline = false, readOnly = false } = {}) {
    if (stdin !== undefined && typeof stdin !== 'string') {
        return Promise.reject(new Error('Command stdin must be a string'));
    }
    if (typeof stdin === 'string' && Buffer.byteLength(stdin, 'utf8') > MAX_COMMAND_STDIN_BYTES) {
        return Promise.reject(new Error('Command stdin exceeds the 64 KiB limit'));
    }
    if (signal?.aborted) {
        return Promise.resolve({ stdout: '', stderr: '', exit_code: null, error: 'Command cancelled by user.', cancelled: true });
    }
    return enqueue(workspaceId, async () => run(command, timeoutMs, workspaceId, signal, stdin, offline, readOnly));
}

function execArgs(command, args = [], options = {}) {
    if (typeof command !== 'string' || !command.trim()) return Promise.reject(new Error('Executable name is required'));
    if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
        return Promise.reject(new Error('Arguments must be strings'));
    }
    const workspaceId = options.workspaceId || 'default';
    const timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : 120000;
    const shellCommand = [command, ...args].map(value => `'${value.replace(/'/g, "'\\''")}'`).join(' ');
    return runCommand(shellCommand, { timeoutMs, workspaceId, signal: options.signal, stdin: options.stdin });
}

async function screenshotPage(url, { workspaceId = 'default', outputPath = 'screenshot.png' } = {}) {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) throw new Error('Screenshot URL must be HTTP(S)');
    if (!/^[A-Za-z0-9._/-]+$/.test(outputPath) || outputPath.includes('..') || outputPath.endsWith('/')) {
        throw new Error('Invalid screenshot output path');
    }
    const browserCheck = await runCommand(
        'for b in chromium chromium-browser google-chrome chrome firefox; do if command -v "$b" >/dev/null 2>&1; then command -v "$b"; break; fi; done',
        { workspaceId, timeoutMs: 30000 }
    );
    const browser = (browserCheck.stdout || '').trim().split('\n')[0];
    if (!browser) return { error: 'No supported browser executable is installed in the sandbox.' };
    const escapedUrl = url.replace(/'/g, "'\\''");
    const escapedOutput = outputPath.replace(/'/g, "'\\''");
    const command = `${browser} --headless --disable-gpu --no-sandbox --screenshot='${escapedOutput}' '${escapedUrl}'`;
    const result = await runCommand(command, { workspaceId, timeoutMs: 120000 });
    if (result.error || result.exit_code !== 0) return { error: result.error || result.stderr || 'Screenshot capture failed', exit_code: result.exit_code };
    try {
        await readFile(outputPath, { workspaceId });
    } catch (error) {
        return { error: `Screenshot was not created: ${error.message}` };
    }
    return { success: true, path: outputPath };
}

function workspaceSnapshotPath(workspaceId, turnId) {
    if (typeof turnId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/.test(turnId)) {
        throw new Error('Invalid workspace checkpoint turn ID');
    }
    workspaceRoot(workspaceId);
    return `${WORKSPACE_SNAPSHOT_ROOT}/${workspaceId}/${turnId}.tar.gz`;
}

async function pruneWorkspaceSnapshots(vm, directory) {
    const listing = await execGuest(vm, 'ls', ['-1t', directory], { cwd: '/' });
    if (listing.exitCode !== 0) throw describeExecError(listing, 'ls');
    const oldSnapshots = listing.stdout.trim().split('\n').filter(Boolean).slice(MAX_WORKSPACE_SNAPSHOTS);
    for (const name of oldSnapshots) {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}\.tar\.gz$/.test(name)) continue;
        await checkedExec(vm, 'rm', ['-f', `${directory}/${name}`], { cwd: '/' });
    }
}

function checkpointWorkspace(workspaceId, turnId, { signal } = {}) {
    if (signal?.aborted) return Promise.reject(new Error('Workspace checkpoint cancelled'));
    return enqueue(workspaceId, async () => {
        if (signal?.aborted) throw new Error('Workspace checkpoint cancelled');
        const { vm } = await getRuntime(workspaceId);
        const root = await ensureWorkspace(vm, workspaceId);
        const archive = workspaceSnapshotPath(workspaceId, turnId);
        const directory = archive.slice(0, archive.lastIndexOf('/'));
        const temporary = `${archive}.${randomUUID()}.tmp`;
        await checkedExec(vm, 'mkdir', ['-p', directory], { cwd: '/', signal });

        const sizeResult = await checkedExec(vm, 'du', ['-sk', root], { cwd: '/', signal });
        const sizeMatch = sizeResult.stdout.trim().match(/^(\d+)/);
        if (!sizeMatch) throw new Error('Could not determine workspace size for a safe checkpoint');
        if (Number(sizeMatch[1]) * 1024 > MAX_WORKSPACE_SNAPSHOT_SOURCE_BYTES) {
            throw new Error('Workspace is too large to checkpoint safely (maximum 1 GiB)');
        }

        try {
            const tarArgs = ['-czf', temporary];
            tarArgs.push('-C', root, '.');
            await checkedExec(vm, 'tar', tarArgs, { cwd: '/', timeoutMs: 120000, signal });
            const stat = await statGuest(vm, temporary);
            if (stat.size > MAX_WORKSPACE_SNAPSHOT_BYTES) {
                throw new Error('Compressed workspace checkpoint exceeds the 128 MiB limit');
            }
            await checkedExec(vm, 'mv', [temporary, archive], { cwd: '/', signal });
            await pruneWorkspaceSnapshots(vm, directory);
            await syncGuest(vm);
        } finally {
            await execGuest(vm, 'rm', ['-f', temporary], { cwd: '/' });
        }
    });
}

function restoreWorkspace(workspaceId, turnId, { signal } = {}) {
    if (signal?.aborted) return Promise.reject(new Error('Workspace restore cancelled'));
    return enqueue(workspaceId, async () => {
        if (signal?.aborted) throw new Error('Workspace restore cancelled');
        const { vm } = await getRuntime(workspaceId);
        const root = await ensureWorkspace(vm, workspaceId);
        const archive = workspaceSnapshotPath(workspaceId, turnId);
        let archiveStat;
        try {
            archiveStat = await statGuest(vm, archive);
        } catch (error) {
            if (error.code === 'ENOENT') {
                throw new Error(`Workspace checkpoint for turn ${turnId} is unavailable; this turn cannot be safely resent`);
            }
            throw error;
        }
        if (archiveStat.type !== 'regular file') throw new Error('Workspace checkpoint is not a regular file');
        if (archiveStat.size > MAX_WORKSPACE_SNAPSHOT_BYTES) throw new Error('Workspace checkpoint exceeds the 128 MiB restore limit');

        const restoreId = randomUUID();
        const temporaryRoot = `/home/user/.aether-workspace-restore-${restoreId}`;
        const stagedRoot = `${temporaryRoot}/workspace`;
        const previousRoot = `${root}.restore-${restoreId}`;
        try {
            await checkedExec(vm, 'mkdir', ['-p', stagedRoot], { cwd: '/', signal });
            await checkedExec(vm, 'tar', ['-xzf', archive, '-C', stagedRoot], { cwd: '/', timeoutMs: 120000, signal });

            await checkedExec(vm, 'sh', ['-c',
                'set -e; mv "$1" "$2"; if mv "$3" "$1"; then rm -rf "$2" "$4"; else mv "$2" "$1"; exit 1; fi',
                'sh', root, previousRoot, stagedRoot, temporaryRoot
            ], { cwd: '/', signal });
            await syncGuest(vm);
        } finally {
            await execGuest(vm, 'rm', ['-rf', temporaryRoot], { cwd: '/' });
        }
    });
}

function spawnMCPProcess(command, args = [], env = {}, { workspaceId } = {}) {
    if (typeof command !== 'string' || !command.trim() || command.includes('\0')) {
        return Promise.reject(new Error('MCP command must be a non-empty executable name'));
    }
    if (!Array.isArray(args) || args.length > 128 || args.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
        return Promise.reject(new Error('MCP args must be an array of at most 128 strings'));
    }
    if (!env || typeof env !== 'object' || Array.isArray(env)) {
        return Promise.reject(new Error('MCP env must be an object'));
    }
    const entries = Object.entries(env);
    const envBytes = entries.reduce((total, [key, value]) => total + Buffer.byteLength(key) + Buffer.byteLength(String(value)), 0);
    if (entries.length > 64 || entries.some(([key, value]) =>
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)
        || ['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL'].includes(key)
        || typeof value !== 'string'
        || value.includes('\0')
    ) || envBytes > 32768 || command.length > 256 || args.some(arg => Buffer.byteLength(arg) > 8192)) {
        return Promise.reject(new Error('MCP command, arguments, or environment exceed limits or contain invalid values'));
    }

    // With a workspaceId the server runs inside the shared conversation VM, working directory = the
    // shared workspace, so MCP tools see exactly the files run_command sees. Without one it runs in
    // the separate MCP VM (used only to discover the server's tools).
    const key = workspaceId === undefined ? MCP_KEY : runtimeKey(workspaceId);
    return enqueue(key, async () => {
        const { vm } = await getRuntime(key);
        const cwd = key === MCP_KEY ? GUEST_ROOT : await ensureWorkspace(vm, workspaceId);
        const process = await vm.spawn(command, args, {
            pty: false,
            cwd,
            user: 'user',
            env
        });
        let group = mcpProcesses.get(key);
        if (!group) mcpProcesses.set(key, group = new Set());
        group.add(process);
        process.ended.finally(() => group.delete(process)).catch(() => {});
        return process;
    });
}

async function stopMCPProcess(process) {
    const group = [...mcpProcesses.values()].find(set => set.has(process));
    if (!group) return;
    try {
        await process.close();
    } finally {
        group.delete(process);
    }
}

// MCP calls go straight to the server's stdio, not through the job queue, so tell the idle
// reaper this conversation's VM is still in use.
function touchWorkspace(workspaceId) {
    workspaceId = runtimeKey(workspaceId);
    const runtime = runtimes.get(workspaceId);
    if (runtime) runtime.lastUsed = Date.now();
}

function execArgs(argv, { workspaceId = 'default', timeoutMs = 120000, signal } = {}) {
    if (!Array.isArray(argv) || argv.length === 0 || argv.length > 128
        || argv.some(arg => typeof arg !== 'string' || arg.includes('\0'))) {
        return Promise.reject(new Error('argv must contain at most 128 strings'));
    }
    return enqueue(workspaceId, async () => {
        const runtime = await getRuntime(workspaceId);
        const cwd = await ensureWorkspace(runtime.vm, workspaceId);
        const result = await execGuest(runtime.vm, argv[0], argv.slice(1), {
            cwd,
            timeoutMs,
            signal,
            maxBuffer: 8000
        });
        return {
            stdout: result.stdout || '',
            stderr: result.stderr || '',
            exitCode: result.exitCode
        };
    });
}

function readFile(userPath, { maxBytes = MAX_FILE_BYTES, workspaceId = 'default' } = {}) {
    return enqueue(workspaceId, async () => {
        const { vm } = await getRuntime(workspaceId);
        await ensureWorkspace(vm, workspaceId);
        const filePath = guestPath(userPath, { workspaceId });
        const stat = await statGuest(vm, filePath);
        if (stat.type !== 'regular file') throw new Error(`Not a regular file: ${userPath}`);
        const bytes = await readGuestBytes(vm, filePath, stat.size, maxBytes);
        return { bytes, size: stat.size };
    });
}

function readWorkspaceSource(userPath, { workspaceId = 'default' } = {}) {
    return enqueue(workspaceId, async () => {
        const { vm } = await getRuntime(workspaceId);
        const root = await ensureWorkspace(vm, workspaceId);
        const filePath = guestPath(userPath, { workspaceId });
        const realRoot = (await checkedExec(vm, 'realpath', [root], { cwd: '/' })).stdout.replace(/\r?\n$/, '').replace(/\/+$/, '');
        const resolvedResult = await execGuest(vm, 'realpath', [filePath], { cwd: '/' });
        if (resolvedResult.exitCode !== 0) {
            const detail = (resolvedResult.stderr || resolvedResult.stdout || '').trim();
            if (/no such file|not found|can't canonicalize/i.test(detail)) {
                throw new Error(`File not found: ${String(userPath)}.`);
            }
            throw new Error(detail || `Could not resolve file: ${String(userPath)}`);
        }

        const resolvedPath = resolvedResult.stdout.replace(/\r?\n$/, '');
        if (resolvedPath !== realRoot && !resolvedPath.startsWith(`${realRoot}/`)) {
            throw new Error('Path is outside the workspace');
        }
        let stat;
        try {
            stat = await statGuest(vm, resolvedPath);
        } catch (error) {
            if (error.code === 'ENOENT') throw new Error(`File not found: ${String(userPath)}.`);
            throw error;
        }
        if (stat.type.includes('directory')) throw new Error(`${String(userPath)} is a directory.`);
        if (stat.type !== 'regular file') throw new Error(`${String(userPath)} is not a regular file.`);
        if (stat.size > MAX_FILE_BYTES) {
            throw new Error(`File too large to open (max ${MAX_FILE_BYTES} bytes).`);
        }

        const bytes = await readGuestBytes(vm, resolvedPath, stat.size, MAX_FILE_BYTES);
        const extension = path.posix.extname(filePath).toLowerCase();
        const binary = BINARY_EXTENSIONS.has(extension) || isBinaryContent(bytes);
        return {
            bytes,
            path: filePath.slice(root.length + 1),
            size: stat.size,
            binary,
            mimeType: PRESENTED_MIME_TYPES[extension] || (binary ? 'application/octet-stream' : 'text/plain')
        };
    });
}

function workspaceFilesExist(userPaths, { workspaceId = 'default' } = {}) {
    if (!Array.isArray(userPaths)) return Promise.reject(new Error('paths must be an array'));
    const unique = [...new Set(userPaths.map(p => String(p ?? '')))].slice(0, 100);
    return enqueue(workspaceId, async () => {
        const { vm } = await getRuntime(workspaceId);
        const root = await ensureWorkspace(vm, workspaceId);
        const realRoot = (await checkedExec(vm, 'realpath', [root], { cwd: '/' })).stdout.replace(/\r?\n$/, '').replace(/\/+$/, '');
        const result = {};
        const resolved = [];
        for (const userPath of unique) {
            try {
                resolved.push([userPath, guestPath(userPath, { workspaceId })]);
            } catch {
                result[userPath] = false;
            }
        }
        if (resolved.length) {
            const out = await checkedExec(
                vm,
                'sh',
                ['-c', 'root=$1; shift; for p in "$@"; do r=$(realpath "$p" 2>/dev/null) || { echo 0; continue; }; case "$r" in "$root"|"$root"/*) [ -f "$r" ] && echo 1 || echo 0 ;; *) echo 0 ;; esac; done', 'sh', realRoot, ...resolved.map(r => r[1])],
                { cwd: '/' }
            );
            const flags = out.stdout.split(/\r?\n/).filter(Boolean);
            resolved.forEach(([userPath], i) => { result[userPath] = flags[i] === '1'; });
        }
        return result;
    });
}

function presentedFileStorageDir(conversationId, workspaceId) {
    const identity = typeof conversationId === 'string' && conversationId ? conversationId : workspaceId;
    if (identity.length > 256 || identity.includes('\0')) throw new Error('Invalid presentation conversation ID');
    const key = createHash('sha256').update(identity).digest('hex');
    return path.join(PRESENTED_FILES_ROOT, key);
}

async function writePresentedManifest(manifestPath, manifest) {
    const temporaryManifest = `${manifestPath}.${randomUUID()}.tmp`;
    try {
        await fs.writeFile(temporaryManifest, JSON.stringify(manifest), { mode: 0o600 });
        await fs.rename(temporaryManifest, manifestPath);
    } finally {
        await fs.rm(temporaryManifest, { force: true });
    }
}

function presentFiles(files, { workspaceId = 'default', conversationId = workspaceId } = {}) {
    if (!Array.isArray(files)) return Promise.reject(new Error('files must be an array'));
    if (files.length > 10) return Promise.reject(new Error('A maximum of 10 files can be presented per call'));

    return enqueue(workspaceId, async () => {
        const { vm } = await getRuntime(workspaceId);
        const root = await ensureWorkspace(vm, workspaceId);
        const realRoot = (await checkedExec(vm, 'realpath', [root], { cwd: '/' })).stdout.replace(/\n$/, '').replace(/\/+$/, '');
        const storageDir = presentedFileStorageDir(conversationId, workspaceId);
        await fs.mkdir(storageDir, { recursive: true, mode: 0o700 });
        const manifestPath = path.join(storageDir, 'manifest.json');
        let manifest = Object.create(null);
        try {
            manifest = Object.assign(Object.create(null), JSON.parse(await fs.readFile(manifestPath, 'utf8')));
        } catch (error) {
            if (error.code !== 'ENOENT') throw new Error(`Could not read presented-file manifest: ${error.message}`);
        }

        const seen = new Set();
        const presented = [];
        const errors = [];
        for (const item of files) {
            const rawPath = typeof item?.path === 'string' ? item.path : '';
            const displayPath = rawPath.replace(/\\/g, '/');
            let relativePath = '';
            try {
                if (!rawPath || rawPath.includes('\0')) throw new Error('A file path is required');
                const candidatePath = displayPath.split('/').filter(part => part && part !== '.').join('/');
                if (seen.has(candidatePath)) continue;
                seen.add(candidatePath);
                const filePath = guestPath(rawPath, { workspaceId });
                relativePath = filePath.slice(root.length + 1);

                const resolvedResult = await execGuest(vm, 'realpath', [filePath], { cwd: '/' });
                if (resolvedResult.exitCode !== 0) {
                    const detail = (resolvedResult.stderr || resolvedResult.stdout || '').trim();
                    if (/no such file|not found|can't canonicalize/i.test(detail)) {
                        throw new Error(`File not found: ${displayPath}. Check the path.`);
                    }
                    throw new Error(detail || `Could not resolve file: ${displayPath}`);
                }
                const resolvedPath = resolvedResult.stdout.replace(/\n$/, '');
                if (resolvedPath !== realRoot && !resolvedPath.startsWith(`${realRoot}/`)) {
                    throw new Error(`Path is outside the workspace: ${displayPath}`);
                }

                let stat;
                try {
                    stat = await statGuest(vm, resolvedPath);
                } catch (error) {
                    if (error.code === 'ENOENT') {
                        throw new Error(`File not found: ${displayPath}. Check the path.`);
                    }
                    throw error;
                }
                if (stat.type.includes('directory')) {
                    throw new Error(`${displayPath} is a directory. Present individual files.`);
                }
                if (stat.type !== 'regular file') {
                    throw new Error(`${displayPath} is not a regular file.`);
                }
                if (stat.size > MAX_PRESENTED_FILE_BYTES) {
                    throw new Error(`File too large to present: ${displayPath}.`);
                }

                const bytes = await readGuestBytes(vm, resolvedPath, stat.size, MAX_PRESENTED_FILE_BYTES);
                const digest = createHash('sha256').update(bytes).digest('hex');
                const extension = path.posix.extname(relativePath).toLowerCase();
                const binary = BINARY_EXTENSIONS.has(extension) || isBinaryContent(bytes);
                const mimeType = PRESENTED_MIME_TYPES[extension] || (binary ? 'application/octet-stream' : 'text/plain');
                const title = typeof item?.title === 'string' && item.title.trim()
                    ? item.title.trim().slice(0, 200)
                    : path.posix.basename(relativePath);
                const originalEntry = Object.hasOwn(manifest, relativePath) ? manifest[relativePath] : null;
                const validEntry = originalEntry
                    && Number.isSafeInteger(originalEntry.version)
                    && originalEntry.version >= 0
                    && Array.isArray(originalEntry.versions);
                if (originalEntry && !validEntry) {
                    throw new Error(`Invalid presented-file manifest entry: ${displayPath}`);
                }
                const previous = validEntry
                    ? { version: originalEntry.version, versions: originalEntry.versions.map(item => ({ ...item })) }
                    : { version: 0, versions: [] };
                let version = previous.version;
                let unchanged = false;
                if (previous.versions.at(-1)?.hash === digest) {
                    unchanged = true;
                } else {
                    version++;
                    const fileKey = createHash('sha256').update(relativePath).digest('hex');
                    const snapshotName = `${fileKey}-v${version}-${digest.slice(0, 12)}.bin`;
                    const snapshotPath = path.join(storageDir, snapshotName);
                    let createdSnapshot = false;
                    try {
                        await fs.writeFile(snapshotPath, bytes, { flag: 'wx', mode: 0o600 });
                        createdSnapshot = true;
                    } catch (error) {
                        if (error.code !== 'EEXIST') throw error;
                        const existingBytes = await fs.readFile(snapshotPath);
                        if (createHash('sha256').update(existingBytes).digest('hex') !== digest) throw error;
                    }
                    previous.versions.push({
                        version,
                        hash: digest,
                        size: bytes.length,
                        binary,
                        mimeType,
                        title,
                        snapshotName
                    });
                    previous.version = version;
                    manifest[relativePath] = previous;
                    try {
                        await writePresentedManifest(manifestPath, manifest);
                    } catch (error) {
                        if (createdSnapshot) await fs.rm(snapshotPath, { force: true });
                        if (originalEntry) manifest[relativePath] = originalEntry;
                        else delete manifest[relativePath];
                        throw error;
                    }
                }
                const latest = previous.versions.at(-1);
                if (unchanged && latest.title !== title) {
                    latest.title = title;
                    manifest[relativePath] = previous;
                    try {
                        await writePresentedManifest(manifestPath, manifest);
                    } catch (error) {
                        manifest[relativePath] = originalEntry;
                        throw error;
                    }
                }
                presented.push({
                    path: relativePath,
                    title: latest.title,
                    version,
                    size: latest.size,
                    binary: latest.binary,
                    mimeType: latest.mimeType,
                    unchanged
                });
            } catch (error) {
                errors.push({ path: displayPath || '(invalid path)', error: error.message });
            }
        }
        return { presented, errors };
    });
}

function readPresentedFile(userPath, version, { workspaceId = 'default', conversationId = workspaceId } = {}) {
    return enqueue(workspaceId, async () => {
        workspaceRoot(workspaceId);
        const relativePath = String(userPath ?? '').replace(/\\/g, '/');
        const parts = relativePath.split('/').filter(part => part && part !== '.');
        if (!parts.length || parts.includes('..') || relativePath.startsWith('/')) {
            throw new Error('Invalid presented-file path');
        }
        if (!Number.isSafeInteger(Number(version)) || Number(version) < 1) {
            throw new Error('Invalid presented-file version');
        }
        const normalizedPath = parts.join('/');
        const storageDir = presentedFileStorageDir(conversationId, workspaceId);
        let manifest;
        try {
            manifest = JSON.parse(await fs.readFile(path.join(storageDir, 'manifest.json'), 'utf8'));
        } catch (error) {
            if (error.code === 'ENOENT') throw new Error('Presented file not found');
            throw new Error(`Could not read presented-file manifest: ${error.message}`);
        }
        const pathEntry = Object.hasOwn(manifest, normalizedPath) ? manifest[normalizedPath] : null;
        const snapshot = pathEntry?.versions?.find(item => item.version === Number(version));
        if (!snapshot) throw new Error('Presented file version not found');
        if (typeof snapshot.snapshotName !== 'string'
            || !/^[a-f0-9]{64}-v[1-9]\d*-[a-f0-9]{12}\.bin$/.test(snapshot.snapshotName)) {
            throw new Error('Invalid presented-file snapshot metadata');
        }
        const bytes = await fs.readFile(path.join(storageDir, snapshot.snapshotName));
        if (!Number.isSafeInteger(snapshot.size) || snapshot.size !== bytes.length) {
            throw new Error('Presented file snapshot size mismatch');
        }
        if (typeof snapshot.hash !== 'string'
            || createHash('sha256').update(bytes).digest('hex') !== snapshot.hash) {
            throw new Error('Presented file snapshot integrity check failed');
        }
        return {
            bytes,
            path: normalizedPath,
            name: path.posix.basename(normalizedPath),
            title: snapshot.title,
            version: snapshot.version,
            size: snapshot.size,
            binary: snapshot.binary,
            mimeType: snapshot.mimeType
        };
    });
}

function writeFile(userPath, content, { workspaceId = 'default' } = {}) {
    return enqueue(workspaceId, async () => {
        const { vm, transferFs } = await getRuntime(workspaceId);
        await ensureWorkspace(vm, workspaceId);
        const filePath = guestPath(userPath, { workspaceId });
        const bytes = Buffer.from(String(content), 'utf8');
        if (bytes.length > MAX_FILE_BYTES) throw new Error(`File too large (max ${MAX_FILE_BYTES} bytes)`);
        // 0644 so files created by write_file stay editable by later run_command
        // calls (they run as the same unprivileged user); input/ attachments are
        // deliberately still transferred read-only.
        await transferFile(vm, transferFs, filePath, bytes, '0644');
        return bytes.length;
    });
}

function writeInputFile(fileName, content, { workspaceId = 'default' } = {}) {
    return enqueue(workspaceId, async () => {
        const { vm, transferFs } = await getRuntime(workspaceId);
        await ensureWorkspace(vm, workspaceId);
        const safeName = path.posix.basename(String(fileName).replace(/\\/g, '/'));
        if (!safeName || safeName === '.' || safeName === '..') throw new Error('Invalid attachment filename');
        const filePath = guestPath(`input/${safeName}`, { workspaceId });
        const bytes = Buffer.from(String(content), 'utf8');
        if (bytes.length > MAX_INPUT_BYTES) throw new Error(`Attachment too large (max ${MAX_INPUT_BYTES} bytes)`);
        await transferFile(vm, transferFs, filePath, bytes, '0444');
        return `input/${safeName}`;
    });
}

function listFiles(userPath = '.', { workspaceId = 'default' } = {}) {
    return enqueue(workspaceId, async () => {
        const { vm } = await getRuntime(workspaceId);
        const root = await ensureWorkspace(vm, workspaceId);
        const directory = guestPath(userPath, { allowRoot: true, workspaceId });
        const result = await checkedExec(vm, 'find', [directory, '-mindepth', '1', '-maxdepth', '1', '-print0'], {
            maxBuffer: MAX_BUFFER
        });
        const paths = result.stdout.split('\0').filter(Boolean);
        const entries = [];
        for (const filePath of paths) {
            const stat = await statGuest(vm, filePath);
            let type = 'file';
            if (stat.type.includes('directory')) type = 'directory';
            else if (stat.type.includes('symbolic link')) type = 'symlink';
            entries.push({
                name: filePath.slice(directory === root ? root.length + 1 : directory.length + 1),
                type,
                size: type === 'directory' ? null : stat.size
            });
        }
        return { path: userPath || '.', entries };
    });
}

function deleteFile(userPath, { workspaceId = 'default' } = {}) {
    return enqueue(workspaceId, async () => {
        const { vm } = await getRuntime(workspaceId);
        await ensureWorkspace(vm, workspaceId);
        const filePath = guestPath(userPath, { workspaceId });
        const stat = await statGuest(vm, filePath);
        if (stat.type === 'directory') throw new Error('Cannot delete directories with delete_file; use run_command with rm -r');
        await checkedExec(vm, 'rm', [filePath]);
        await syncGuest(vm);
    });
}

function isBinaryContent(bytes) {
    if (bytes.includes(0)) return true;
    try {
        const safeLength = bytes.length > 4 ? bytes.length - 4 : bytes.length;
        new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, safeLength));
        return false;
    } catch {
        return true;
    }
}

function shutdown() {
    return Promise.allSettled([...runtimes.keys()].map(key =>
        enqueue(key, () => stopRuntime(key, 'AETHER server shutdown'))
    ));
}

module.exports = {
    diskPathFor,
    workspaceRoot,
    guestPath,
    isBinaryContent,
    workspaceSnapshotPath,
    execArgs,
    screenshotPage,
    runCommand,
    execArgs,
    checkpointWorkspace,
    restoreWorkspace,
    spawnMCPProcess,
    stopMCPProcess,
    readFile,
    readWorkspaceSource,
    workspaceFilesExist,
    presentFiles,
    readPresentedFile,
    writeFile,
    writeInputFile,
    listFiles,
    deleteFile,
    destroyWorkspace,
    destroyPresentedFiles,
    touchWorkspace,
    shutdown
};
