'use strict';

// Content panel: a grid of everything in the current chat — images, pasted
// text, files (pending + already-sent attachments + presented files) and
// artifacts — with thumbnails, type labels and line counts. Click previews
// text/images, opens artifacts, or downloads files. All names and content are
// untrusted: rendered with textContent / createElement only.

(function ContentPanelInit() {
    let backdrop = null;
    let contentEl = null;
    let previewEl = null;

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    // ── Pure helpers ────────────────────────────────────────────────────────

    function countLines(text) {
        const clean = String(text ?? '');
        return clean ? clean.split(/\r?\n/).length : 0;
    }

    function formatBytes(bytes) {
        const value = Number(bytes);
        if (!Number.isFinite(value) || value <= 0) return '';
        if (value < 1024) return `${Math.round(value)} B`;
        if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
        return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    }

    function approxSize(text) {
        const clean = String(text ?? '');
        if (!clean) return 0;
        return new Blob([clean]).size;
    }

    // Everything in the chat, grouped. Files already sent live in user
    // messages (msg._files or content parts); pending ones in Comms.pendingFiles;
    // presented ones in Comms.presentedFiles; artifacts in the artifact store.
    function collectItems(comms) {
        const images = [];
        const texts = [];
        const files = [];
        const artifacts = [];

        if (comms) {
            const history = Array.isArray(comms.history) ? comms.history : [];
            for (const message of history) {
                if (message?.role !== 'user') continue;
                let extracted = [];
                if (typeof comms._extractFilesFromMsg === 'function') {
                    try { extracted = comms._extractFilesFromMsg(message) || []; } catch { extracted = []; }
                } else if (Array.isArray(message._files)) {
                    extracted = message._files;
                }
                for (const file of extracted) {
                    if (!file) continue;
                    if (file.type === 'image' && file.data) images.push({ name: file.name || 'image', data: file.data });
                    else if (file.type === 'text' && file.data) texts.push({ name: file.name || 'text.txt', data: file.data });
                    else files.push({ name: file.name || 'file', data: file.data || null, type: file.type || 'binary' });
                }
            }
            for (const file of (Array.isArray(comms.pendingFiles) ? comms.pendingFiles : [])) {
                if (!file) continue;
                if (file.type === 'image' && file.data) images.push({ name: file.name || 'image', data: file.data });
                else if (file.type === 'text' && file.data) texts.push({ name: file.name || 'text.txt', data: file.data });
                else files.push({ name: file.name || 'file', data: file.data || null, type: file.type || 'binary' });
            }
            for (const file of (Array.isArray(comms.presentedFiles) ? comms.presentedFiles : [])) {
                if (!file) continue;
                files.push({ name: file.name || file.title || 'file', data: null, type: 'presented', size: file.size });
            }
            try {
                const store = comms._artifactStore();
                const conversationId = comms._conversationArtifactId();
                for (const version of store.latestForConversation(conversationId)) {
                    artifacts.push({
                        artifactId: version.artifactId,
                        title: version.title || 'Untitled artifact',
                        type: version.type || 'code',
                        content: version.content || '',
                        lines: countLines(version.content)
                    });
                }
            } catch { /* no artifacts */ }
        }
        return { images, texts, files, artifacts };
    }

    // ── Rendering ───────────────────────────────────────────────────────────

    function mkButton(label, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', onClick);
        return button;
    }

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'content-status';
        node.textContent = text;
        return node;
    }

    function section(label) {
        const heading = document.createElement('div');
        heading.className = 'content-section';
        heading.textContent = label;
        return heading;
    }

    function card(kind, name, meta, thumbBuilder, onClick) {
        const cardEl = document.createElement('button');
        cardEl.type = 'button';
        cardEl.className = 'content-card';
        const thumb = document.createElement('div');
        thumb.className = 'content-thumb';
        thumbBuilder(thumb);
        const title = document.createElement('div');
        title.className = 'content-card-title';
        title.textContent = name;
        const metaEl = document.createElement('div');
        metaEl.className = 'content-card-meta';
        metaEl.textContent = `${kind}${meta ? ' · ' + meta : ''}`;
        cardEl.append(thumb, title, metaEl);
        cardEl.addEventListener('click', onClick);
        return cardEl;
    }

    function render() {
        if (!contentEl) return;
        const comms = getComms();
        const items = collectItems(comms);
        contentEl.replaceChildren();

        const total = items.images.length + items.texts.length + items.files.length + items.artifacts.length;
        if (!total) {
            contentEl.appendChild(statusNode('Nothing in this chat yet — attach files, paste text or build artifacts and they appear here.'));
            return;
        }

        if (items.images.length) {
            contentEl.appendChild(section(`Images (${items.images.length})`));
            const grid = document.createElement('div');
            grid.className = 'content-grid';
            for (const image of items.images) {
                grid.appendChild(card('image', image.name, '', thumb => {
                    const img = document.createElement('img');
                    img.src = String(image.data);
                    img.alt = image.name;
                    img.loading = 'lazy';
                    thumb.appendChild(img);
                }, () => openImagePreview(image)));
            }
            contentEl.appendChild(grid);
        }

        if (items.texts.length) {
            contentEl.appendChild(section(`Pasted text (${items.texts.length})`));
            const grid = document.createElement('div');
            grid.className = 'content-grid';
            for (const text of items.texts) {
                grid.appendChild(card('text', text.name, `${countLines(text.data)} lines · ${formatBytes(approxSize(text.data))}`, thumb => {
                    const preview = document.createElement('div');
                    preview.className = 'content-thumb-text';
                    preview.textContent = String(text.data).split('\n').slice(0, 6).join('\n');
                    thumb.appendChild(preview);
                }, () => openTextPreview(text)));
            }
            contentEl.appendChild(grid);
        }

        if (items.files.length) {
            contentEl.appendChild(section(`Files (${items.files.length})`));
            const grid = document.createElement('div');
            grid.className = 'content-grid';
            for (const file of items.files) {
                const meta = file.size ? formatBytes(file.size) : (file.data ? formatBytes(approxSize(file.data)) : '');
                grid.appendChild(card('file', file.name, meta, thumb => {
                    thumb.classList.add('content-thumb-file');
                }, () => downloadItem(file)));
            }
            contentEl.appendChild(grid);
        }

        if (items.artifacts.length) {
            contentEl.appendChild(section(`Artifacts (${items.artifacts.length})`));
            const grid = document.createElement('div');
            grid.className = 'content-grid';
            for (const artifact of items.artifacts) {
                grid.appendChild(card(artifact.type, artifact.title, `${artifact.lines} lines`, thumb => {
                    const preview = document.createElement('div');
                    preview.className = 'content-thumb-text';
                    preview.textContent = String(artifact.content).split('\n').slice(0, 6).join('\n');
                    thumb.appendChild(preview);
                }, () => openArtifact(artifact.artifactId)));
            }
            contentEl.appendChild(grid);
        }
    }

    // ── Previews ────────────────────────────────────────────────────────────

    function closePreview() {
        previewEl?.remove();
        previewEl = null;
    }

    function buildPreview() {
        closePreview();
        previewEl = document.createElement('div');
        previewEl.className = 'content-preview-modal';
        previewEl.addEventListener('mousedown', event => { if (event.target === previewEl) closePreview(); });
        const closeBtn = mkButton('Close', closePreview);
        closeBtn.className = 'app-close';
        closeBtn.title = 'Close';
        previewEl.appendChild(closeBtn);
        document.body.appendChild(previewEl);
        return previewEl;
    }

    function openImagePreview(image) {
        const modal = buildPreview();
        const img = document.createElement('img');
        img.src = String(image.data);
        img.alt = image.name;
        const save = mkButton('Download', () => downloadDataUrl(image.data, image.name));
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:8px';
        actions.append(save);
        modal.append(img, actions);
    }

    function openTextPreview(text) {
        const modal = buildPreview();
        const pre = document.createElement('pre');
        pre.textContent = String(text.data);
        const copy = mkButton('Copy', () => {
            navigator.clipboard?.writeText(String(text.data)).then(() => { copy.textContent = 'Copied ✓'; });
        });
        const download = mkButton('Download', () => downloadText(String(text.data), text.name));
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:8px';
        actions.append(copy, download);
        modal.append(pre, actions);
    }

    function downloadDataUrl(dataUrl, name) {
        const anchor = document.createElement('a');
        anchor.href = String(dataUrl);
        anchor.download = String(name || 'download');
        anchor.click();
    }

    function downloadText(text, name) {
        const blob = new Blob([text], { type: 'text/plain' });
        const url = URL.createObjectURL(blob);
        downloadDataUrl(url, name);
        setTimeout(() => URL.revokeObjectURL(url), 5000);
    }

    function downloadItem(file) {
        if (file.data && /^data:/.test(String(file.data))) {
            downloadDataUrl(file.data, file.name);
        } else if (typeof file.data === 'string' && file.data) {
            downloadText(file.data, file.name);
        } else {
            getComms()?.showToast?.('This file has no stored copy — download it from the message where it was presented.');
        }
    }

    function openArtifact(artifactId) {
        close();
        getComms()?.openArtifactPanel?.(String(artifactId));
    }

    // ── Shell ───────────────────────────────────────────────────────────────

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'content-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'content-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Chat content');

        const bar = document.createElement('div');
        bar.className = 'content-bar';
        const heading = document.createElement('h2');
        heading.textContent = 'Chat content';
        const actions = document.createElement('div');
        actions.style.cssText = 'display:flex;gap:8px';
        actions.appendChild(Object.assign(mkButton('Close', close), { className: 'app-close', title: 'Close' }));
        bar.append(heading, actions);

        contentEl = document.createElement('div');
        contentEl.className = 'content-content';

        dialog.append(bar, contentEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open() {
        if (!backdrop) buildDialog();
        backdrop.hidden = false;
        render();
    }

    function close() {
        if (backdrop) backdrop.hidden = true;
        closePreview();
    }

    function isOpen() { return !!backdrop && !backdrop.hidden; }

    function init() {
        document.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            if (previewEl) { closePreview(); return; }
            if (isOpen()) close();
        });
        const button = document.getElementById('content-panel-btn');
        button?.addEventListener('click', open);
    }

    window.ContentPanel = { open, close, isOpen, init, collectItems, countLines, formatBytes, approxSize };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
