'use strict';

// Documents: create, read, edit, comment, export to .md and .docx.
// Stored in the saved data layer; the export endpoints do the conversion.
// All titles, content and comments are untrusted text: textContent only.

(function DocumentsInit() {
    let backdrop = null;
    let contentEl = null;
    let state = {
        view: 'list',           // list | editor
        documents: [],
        editing: null,          // {id, title, content, comments}
        preview: false,
        loading: false,
        error: null
    };

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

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

    async function load() {
        state.loading = true;
        state.error = null;
        render();
        try {
            const data = await api('GET', '/api/documents');
            state.documents = Array.isArray(data.documents) ? data.documents : [];
        } catch (error) {
            state.error = `Could not load documents: ${error.message}`;
            state.documents = [];
        }
        state.loading = false;
        render();
    }

    // ── Actions ─────────────────────────────────────────────────────────────

    async function newDocument() {
        const title = await window.askText('New document title');
        if (title === null) return;
        const clean = title.trim().slice(0, 200);
        if (!clean) return getComms()?.showToast?.('Document title cannot be empty.');
        try {
            const data = await api('POST', '/api/documents', { title: clean, content: `# ${clean}\n\n` });
            await load();
            openEditor(data.document.id);
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function openEditor(id) {
        try {
            const data = await api('GET', `/api/documents/${encodeURIComponent(id)}`);
            state.editing = data.document;
            state.preview = false;
            state.view = 'editor';
            render();
        } catch (error) {
            state.error = `Could not open the document: ${error.message}`;
            render();
        }
    }

    async function saveEditor() {
        const doc = state.editing;
        if (!doc) return;
        try {
            await api('PUT', '/api/documents', { id: doc.id, title: doc.title, content: doc.content });
            getComms()?.showToast?.('Document saved.');
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function deleteDocument(id) {
        const doc = state.documents.find(item => item.id === id) || state.editing;
        if (!doc || !window.confirm(`Delete "${doc.title}"?`)) return;
        try {
            await api('DELETE', `/api/documents/${encodeURIComponent(id)}`);
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
        state.view = 'list';
        state.editing = null;
        await load();
    }

    async function addComment(text) {
        const doc = state.editing;
        if (!doc || !text.trim()) return;
        try {
            const data = await api('POST', `/api/documents/${encodeURIComponent(doc.id)}/comments`, { text: text.trim() });
            state.editing.comments = data.comments || [];
            render();
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function setCommentResolved(commentId, resolved) {
        const doc = state.editing;
        if (!doc) return;
        try {
            await api('PUT', `/api/documents/${encodeURIComponent(doc.id)}/comments/${encodeURIComponent(commentId)}`, { resolved });
            const comment = doc.comments.find(item => item.id === commentId);
            if (comment) comment.resolved = resolved;
            render();
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function deleteComment(commentId) {
        const doc = state.editing;
        if (!doc) return;
        try {
            await api('DELETE', `/api/documents/${encodeURIComponent(doc.id)}/comments/${encodeURIComponent(commentId)}`);
            doc.comments = doc.comments.filter(item => item.id !== commentId);
            render();
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    function exportDocument(format) {
        const doc = state.editing;
        if (!doc) return;
        window.open(`/api/documents/${encodeURIComponent(doc.id)}/export?format=${format}`, '_blank');
    }

    // ── Rendering ───────────────────────────────────────────────────────────

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'documents-status';
        node.textContent = text;
        return node;
    }

    function mkButton(label, onClick, opts = {}) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.className = `doc-btn${opts.primary ? ' primary' : ''}${opts.danger ? ' danger' : ''}`;
        button.addEventListener('click', event => { event.stopPropagation(); onClick(); });
        return button;
    }

    function render() {
        if (!contentEl) return;
        if (state.view === 'editor') return renderEditor();
        contentEl.replaceChildren();
        if (state.loading) { contentEl.appendChild(statusNode('Loading…')); return; }
        if (state.error) contentEl.appendChild(statusNode(state.error));
        if (!state.documents.length) {
            const empty = document.createElement('div');
            empty.className = 'documents-empty';
            const title = document.createElement('h3');
            title.textContent = 'No documents yet';
            const hint = document.createElement('p');
            hint.textContent = 'Write in markdown, then export as .md or .docx.';
            empty.append(title, hint, mkButton('Create a document', newDocument, { primary: true }));
            contentEl.appendChild(empty);
            return;
        }
        for (const doc of state.documents) contentEl.appendChild(documentRow(doc));
    }

    function formatDate(stamp) {
        const date = new Date(Number(stamp) || 0);
        return Number.isFinite(date.getTime()) && date.getTime() > 0
            ? date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
    }

    function documentRow(doc) {
        const row = document.createElement('div');
        row.className = 'document-row';
        row.addEventListener('click', () => openEditor(doc.id));
        const main = document.createElement('div');
        main.className = 'document-row-main';
        const title = document.createElement('div');
        title.className = 'document-row-title';
        title.textContent = String(doc.title || 'Untitled document');
        const sub = document.createElement('div');
        sub.className = 'document-row-sub';
        sub.textContent = formatDate(doc.updated_at);
        main.append(title, sub);
        const meta = document.createElement('div');
        meta.style.cssText = 'display:flex;gap:6px;flex:none';
        meta.append(
            mkButton('Open', () => openEditor(doc.id)),
            mkButton('Delete', () => deleteDocument(doc.id), { danger: true })
        );
        row.append(main, meta);
        return row;
    }

    function renderEditor() {
        const doc = state.editing;
        contentEl.replaceChildren();

        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'documents-back';
        back.textContent = 'All documents';
        back.addEventListener('click', () => { state.view = 'list'; state.editing = null; load(); });

        const titleWrap = document.createElement('div');
        titleWrap.className = 'document-field';
        const titleLabel = document.createElement('label');
        titleLabel.textContent = 'Title';
        const titleInput = document.createElement('input');
        titleInput.type = 'text';
        titleInput.value = doc.title;
        titleInput.setAttribute('aria-label', 'Document title');
        titleInput.addEventListener('input', () => { doc.title = titleInput.value; });
        titleWrap.append(titleLabel, titleInput);

        const contentLabel = document.createElement('label');
        contentLabel.textContent = state.preview ? 'Preview (read-only)' : 'Content (markdown)';
        const editor = document.createElement('textarea');
        editor.className = 'document-editor';
        editor.value = doc.content;
        editor.setAttribute('aria-label', 'Document content');
        editor.addEventListener('input', () => { doc.content = editor.value; });
        const preview = document.createElement('div');
        preview.className = 'document-preview';
        if (state.preview) preview.innerHTML = getComms()?.parseMarkdown?.(doc.content || '') || '';

        const contentWrap = document.createElement('div');
        contentWrap.className = 'document-field';
        contentWrap.append(contentLabel, state.preview ? preview : editor);

        const actions = document.createElement('div');
        actions.className = 'document-button-row';
        actions.append(
            mkButton('Save', saveEditor, { primary: true }),
            mkButton(state.preview ? 'Edit' : 'Preview', () => { state.preview = !state.preview; render(); }),
            mkButton('Export .md', () => exportDocument('md')),
            mkButton('Export .docx', () => exportDocument('docx')),
            mkButton('Delete', () => deleteDocument(doc.id), { danger: true })
        );

        // Comments
        const commentsLabel = document.createElement('div');
        commentsLabel.className = 'documents-section';
        commentsLabel.textContent = `Comments (${(doc.comments || []).length})`;
        const commentInput = document.createElement('input');
        commentInput.type = 'text';
        commentInput.placeholder = 'Write a comment and press Enter';
        commentInput.setAttribute('aria-label', 'New comment');
        commentInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') { addComment(commentInput.value); commentInput.value = ''; }
        });
        const commentList = document.createElement('div');
        commentList.style.marginTop = '8px';
        if (!doc.comments?.length) {
            commentList.appendChild(statusNode('No comments yet.'));
        } else {
            for (const comment of doc.comments) commentList.appendChild(commentNode(comment));
        }

        contentEl.append(back, titleWrap, contentWrap, actions,
            commentsLabel, commentInput, commentList);
    }

    function commentNode(comment) {
        const node = document.createElement('div');
        node.className = 'document-comment' + (comment.resolved ? ' resolved' : '');
        const head = document.createElement('div');
        head.className = 'document-comment-head';
        const meta = document.createElement('span');
        meta.className = 'document-comment-meta';
        meta.textContent = `${comment.author || 'You'} · ${formatDate(comment.created_at)}`;
        const commentActions = document.createElement('div');
        commentActions.className = 'document-comment-actions';
        commentActions.append(
            mkButton(comment.resolved ? 'Reopen' : 'Resolve', () => setCommentResolved(comment.id, !comment.resolved)),
            mkButton('Delete', () => deleteComment(comment.id), { danger: true })
        );
        head.append(meta, commentActions);
        const text = document.createElement('div');
        text.className = 'document-comment-text';
        text.textContent = String(comment.text || '');
        node.append(head, text);
        return node;
    }

    // ── Shell ───────────────────────────────────────────────────────────────

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'documents-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'documents-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Documents');

        const bar = document.createElement('div');
        bar.className = 'documents-bar';
        const heading = document.createElement('h2');
        heading.textContent = 'Documents';
        const actions = document.createElement('div');
        actions.className = 'documents-actions';
        actions.append(mkButton('New document', newDocument, { primary: true }), Object.assign(mkButton('Close', close), { className: 'app-close', title: 'Close' }));
        bar.append(heading, actions);

        contentEl = document.createElement('div');
        contentEl.className = 'documents-content';

        dialog.append(bar, contentEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open() {
        if (!backdrop) buildDialog();
        backdrop.hidden = false;
        state.view = 'list';
        state.editing = null;
        load();
    }

    function close() { if (backdrop) backdrop.hidden = true; }
    function isOpen() { return !!backdrop && !backdrop.hidden; }

    function init() {
        document.addEventListener('keydown', event => { if (event.key === 'Escape' && isOpen()) close(); });
        if (window.Shell?.registerSidebarLink) {
            window.Shell.registerSidebarLink({ id: 'documents', label: 'Documents', onSelect: open });
        }
    }

    window.Documents = { open, close, isOpen, init, _state: state };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
