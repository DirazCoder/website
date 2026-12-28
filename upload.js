'use strict';

// Upload window: drag and drop files, Choose files, or attach an earlier
// artifact from this conversation. All attached content goes through the
// composer's existing queueFile path, so previews and sending behave the same.

(function UploadInit() {
    let backdrop = null;
    let artifactsEl = null;
    let state = { loading: false, artifacts: [] };

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    // The conversation's latest artifacts (title, type, content), newest first.
    function currentArtifacts() {
        const comms = getComms();
        if (!comms || !comms.currentConversationId) return [];
        try {
            const store = comms._artifactStore();
            return store.latestForConversation(comms.currentConversationId)
                .filter(version => version && typeof version.content === 'string')
                .map(version => ({
                    artifactId: String(version.artifactId),
                    title: String(version.title || 'Untitled artifact').slice(0, 120),
                    type: String(version.type || ''),
                    content: version.content
                }));
        } catch { return []; }
    }

    // Turn an artifact into a File the composer already knows how to queue.
    async function artifactToFile(artifact) {
        const type = artifact.type || 'text/plain';
        const base = (artifact.title || 'artifact').replace(/[\\/:*?"<>|]/g, '_');
        if (type.startsWith('image/') && /^data:image\//i.test(artifact.content)) {
            const blob = await (await fetch(artifact.content)).blob();
            const ext = (blob.type.split('/')[1] || 'png').split('+')[0];
            return new File([blob], `${base}.${ext}`, { type: blob.type });
        }
        // Text-ish artifacts (html, markdown, code) attach as text.
        let ext = 'txt';
        if (type.includes('html')) ext = 'html';
        else if (type.includes('markdown')) ext = 'md';
        else if (type.includes('javascript')) ext = 'js';
        else if (type.includes('json')) ext = 'json';
        return new File([artifact.content], `${base}.${ext}`, { type });
    }

    async function attachArtifact(artifact) {
        const comms = getComms();
        if (!comms) return;
        try {
            const file = await artifactToFile(artifact);
            comms.queueFile(file);
            close();
            comms.showToast?.(`Attached "${artifact.title}".`);
        } catch (error) {
            comms.showToast?.(`Could not attach the artifact: ${error.message}`, 'error');
        }
    }

    // ── Rendering (text-only) ───────────────────────────────────────────────────

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'upload-status';
        node.textContent = text;
        return node;
    }

    function renderArtifacts() {
        if (!artifactsEl) return;
        artifactsEl.replaceChildren();
        if (!state.artifacts.length) {
            artifactsEl.appendChild(statusNode('No artifacts in this chat yet.'));
            return;
        }
        for (const artifact of state.artifacts) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'upload-artifact';
            const title = document.createElement('span');
            title.className = 'upload-artifact-title';
            title.textContent = artifact.title;
            const badge = document.createElement('span');
            badge.className = 'library-badge';
            badge.textContent = artifact.type || 'artifact';
            button.append(title, badge);
            button.addEventListener('click', () => void attachArtifact(artifact));
            artifactsEl.appendChild(button);
        }
    }

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'upload-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'upload-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Upload');

        const heading = document.createElement('h3');
        heading.textContent = 'Upload';
        const intro = document.createElement('p');
        intro.textContent = 'Drag files here, choose files, or attach an earlier artifact from this chat.';

        // Drop zone
        const zone = document.createElement('div');
        zone.className = 'upload-dropzone';
        const zoneTitle = document.createElement('div');
        zoneTitle.className = 'upload-drop-title';
        zoneTitle.textContent = 'Drag and drop files here';
        const zoneSub = document.createElement('div');
        zoneSub.textContent = 'or use the buttons below';
        zone.append(zoneTitle, zoneSub);
        zone.addEventListener('dragover', event => {
            event.preventDefault();
            zone.classList.add('active');
        });
        zone.addEventListener('dragleave', () => zone.classList.remove('active'));
        zone.addEventListener('drop', event => {
            event.preventDefault();
            zone.classList.remove('active');
            const files = Array.from(event.dataTransfer?.files || []);
            if (!files.length) return;
            const comms = getComms();
            // Same path as the file picker: max 10 files per drop.
            files.slice(0, 10).forEach(file => comms?.queueFile?.(file));
            if (files.length > 10) comms?.showToast?.(`Limited to 10 files. ${files.length - 10} file(s) ignored.`, 'warning');
            close();
        });

        // Choose files row
        const chooseRow = document.createElement('div');
        chooseRow.className = 'upload-choose-row';
        const chooseBtn = document.createElement('button');
        chooseBtn.type = 'button';
        chooseBtn.textContent = 'Choose files';
        chooseBtn.addEventListener('click', () => {
            close();
            document.getElementById('file-input')?.click();
        });
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', close);
        chooseRow.append(chooseBtn, cancelBtn);

        // Earlier artifacts
        const label = document.createElement('div');
        label.className = 'upload-artifacts-label';
        label.textContent = 'Earlier artifacts';
        artifactsEl = document.createElement('div');
        artifactsEl.className = 'upload-artifact-list';

        dialog.append(heading, intro, zone, chooseRow, label, artifactsEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open() {
        if (!backdrop) buildDialog();
        state.loading = true;
        state.artifacts = [];
        renderArtifacts();
        backdrop.hidden = false;
        state.loading = false;
        state.artifacts = currentArtifacts();
        renderArtifacts();
    }

    function close() {
        if (backdrop) backdrop.hidden = true;
    }

    function isOpen() {
        return !!backdrop && !backdrop.hidden;
    }

    function init() {
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape' && isOpen()) close();
        });
        // Take over the "+" menu upload entry: it now opens this window.
        // Ctrl+U in plusmenu.js calls the same trigger.
        if (window.PlusMenu?.register) {
            window.PlusMenu.register({
                id: 'upload',
                label: 'Upload files',
                shortcut: 'Ctrl+U',
                onSelect: open
            });
        }
    }

    window.Upload = {
        open,
        close,
        isOpen,
        init,
        currentArtifacts,
        artifactToFile,
        _renderArtifacts: renderArtifacts
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
