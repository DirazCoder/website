'use strict';

// Publish an HTML artifact as a page with a private, unguessable link.
// The page is served with a strict sandbox CSP; the preview here is a
// sandboxed iframe too (no same-origin access back into the app).

(function PublishInit() {
    let backdrop = null;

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

    // Comms is a top-level const in the page, not a window property.
    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    function currentArtifact() {
        const comms = getComms();
        const id = comms?._artifactSelectedId;
        if (!id) return null;
        try {
            const store = comms._artifactStore();
            const conversationId = comms._conversationArtifactId();
            const latest = store.latestForConversation(conversationId)
                .find(version => version.artifactId === id);
            if (!latest) return null;
            return { artifactId: latest.artifactId, title: latest.title, type: latest.type, content: latest.content };
        } catch { return null; }
    }

    function isHtml(artifact) {
        return artifact && /html/i.test(String(artifact.type || ''));
    }

    function mkButton(label, onClick, opts = {}) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        if (opts.danger) button.style.color = 'var(--app-danger)';
        button.addEventListener('click', onClick);
        return button;
    }

    function buildDialog(page, artifact) {
        backdrop = document.createElement('div');
        backdrop.className = 'publish-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'publish-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Publish page');

        const bar = document.createElement('div');
        bar.className = 'publish-bar';
        const heading = document.createElement('h3');
        heading.textContent = 'Publish page';
        const closeBtn = mkButton('Close', close);
        closeBtn.className = 'app-close';
        closeBtn.title = 'Close';
        bar.append(heading, closeBtn);

        const content = document.createElement('div');
        content.className = 'publish-content';

        const note = document.createElement('div');
        note.className = 'publish-note';
        note.textContent = 'Private by default: the link contains 32 random characters — unguessable. Anyone who has it can view the page. The page runs in a sandbox and cannot reach this app or its API.';

        content.appendChild(note);
        dialog.append(bar, content);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
        render(page, artifact, content);
    }

    function render(page, artifact, content) {
        let note = content.querySelector('.publish-note');
        if (!note) {
            note = document.createElement('div');
            note.className = 'publish-note';
        }
        content.replaceChildren(note);

        if (page) {
            // ── Published: link, preview, update, delete ──────────────────────
            const linkRow = document.createElement('div');
            linkRow.className = 'publish-link';
            const urlBox = document.createElement('div');
            urlBox.className = 'publish-url';
            urlBox.textContent = location.origin + page.url;
            const copyBtn = mkButton('Copy link', () => {
                navigator.clipboard?.writeText(location.origin + page.url)
                    .then(() => { copyBtn.textContent = 'Copied ✓'; });
            });
            linkRow.append(urlBox, copyBtn);

            const frame = document.createElement('iframe');
            frame.className = 'publish-preview';
            frame.setAttribute('title', 'Published page preview');
            frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups');
            frame.src = page.url;

            const actions = document.createElement('div');
            actions.className = 'publish-actions';
            actions.append(
                // Read the artifact fresh on click; the dialog snapshot may be stale.
                mkButton('Update from this artifact', () => {
                    const fresh = currentArtifact();
                    if (!fresh) return getComms()?.showToast?.('The artifact is no longer open.');
                    updatePage(page.id, fresh);
                }),
                mkButton('Delete (unpublish)', () => deletePage(page.id), { danger: true })
            );

            content.append(linkRow, frame, actions);
        } else {
            // ── Not published yet ────────────────────────────────────────────
            const actions = document.createElement('div');
            actions.className = 'publish-actions';
            const publishBtn = mkButton('Publish this page', () => publish(artifact));
            if (!isHtml(artifact)) publishBtn.disabled = true;
            actions.appendChild(publishBtn);
            const hint = document.createElement('div');
            hint.className = 'publish-status';
            hint.textContent = isHtml(artifact)
                ? `Publishing "${artifact.title}" with a fresh, unguessable link.`
                : 'Only HTML artifacts can be published as pages.';
            content.append(actions, hint);
        }
    }

    async function publish(artifact) {
        try {
            const data = await api('POST', '/api/pages', { content: artifact.content, content_type: 'text/html' });
            open(data.page);
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function updatePage(id, artifact) {
        try {
            await api('PUT', `/api/pages/${id}`, { content: artifact.content });
            getComms()?.showToast?.('Published page updated.');
            open({ id, url: `/pages/${id}` });
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function deletePage(id) {
        if (!window.confirm('Unpublish this page? The link stops working immediately.')) return;
        try {
            await api('DELETE', `/api/pages/${id}`);
            getComms()?.showToast?.('Page deleted.');
            open(null);
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    function open(page) {
        const artifact = currentArtifact();
        if (!backdrop) buildDialog(page, artifact);
        const content = backdrop.querySelector('.publish-content');
        render(page, artifact, content);
        backdrop.hidden = false;
    }

    function close() { if (backdrop) backdrop.hidden = true; }
    function isOpen() { return !!backdrop && !backdrop.hidden; }

    function openForCurrent() {
        const artifact = currentArtifact();
        if (!artifact) return getComms()?.showToast?.('Open an HTML artifact first, then publish it.');
        open(null);
    }

    function init() {
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && isOpen()) close(); });
    }

    window.Publish = { open, close, isOpen, openForCurrent, init, currentArtifact, _isHtml: isHtml };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
