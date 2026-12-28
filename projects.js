'use strict';

// Projects: create, search, rename, delete. Each project has chats, files
// (artifacts from its chats) and custom instructions. A chat can be added to a
// project from here or from the chat "..." menu. All names, instructions and
// titles from the server are untrusted text: rendered with textContent only.

(function ProjectsInit() {
    let backdrop = null;
    let contentEl = null;
    let state = {
        view: 'list',           // list | detail
        projectId: null,
        projects: [],
        query: '',
        loading: false,
        error: null
    };

    function getComms() {
        if (window.Comms) return window.Comms;
        try { return typeof Comms !== 'undefined' ? Comms : null; } catch { return null; }
    }

    function readLocalChats() {
        try { return JSON.parse(localStorage.getItem('aether-conversations') || '[]') || []; }
        catch { return []; }
    }

    function writeLocalChats(chats) {
        try { localStorage.setItem('aether-conversations', JSON.stringify(chats)); } catch { /* cache full */ }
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

    function formatDate(stamp) {
        const date = new Date(Number(stamp) || 0);
        if (!Number.isFinite(date.getTime()) || date.getTime() === 0) return '';
        return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    }

    // ── Data ─────────────────────────────────────────────────────────────────────

    async function loadProjects() {
        state.loading = true;
        state.error = null;
        render();
        try {
            const data = await api('GET', '/api/store/projects');
            state.projects = Array.isArray(data.projects) ? data.projects : [];
        } catch (error) {
            state.error = `Could not load projects: ${error.message}`;
            state.projects = [];
        }
        state.loading = false;
        render();
        refreshChrome();
    }

    // Project names also show in the sidebar and the chat header.
    function refreshChrome() {
        getComms()?.loadConversationsList?.();
        window.ChatMenu?.refreshTitle?.();
    }

    function currentProject() {
        const id = getComms()?.currentConversationId;
        const chat = readLocalChats().find(entry => entry?.id === id);
        return state.projects.find(project => project.id === chat?.projectId) || null;
    }

    async function createProject() {
        const name = await window.askText('New project name');
        if (name === null) return;
        const clean = name.trim().slice(0, 200);
        if (!clean) return getComms()?.showToast?.('Project name cannot be empty.');
        try {
            const data = await api('POST', '/api/store/projects', { name: clean });
            await loadProjects();
            openDetail(data.project.id);
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function renameProject(project) {
        const name = await window.askText('Rename project', project.name);
        if (name === null) return;
        const clean = name.trim().slice(0, 200);
        if (!clean) return getComms()?.showToast?.('Project name cannot be empty.');
        try {
            await api('PUT', '/api/store/projects', { id: project.id, name: clean });
            await loadProjects();
            if (state.view === 'detail' && state.projectId === project.id) renderDetail({ ...project, name: clean });
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function saveInstructions(project, textarea) {
        const instructions = String(textarea.value || '').slice(0, 20000);
        try {
            await api('PUT', '/api/store/projects', { id: project.id, instructions });
            getComms()?.showToast?.('Instructions saved.');
            await loadProjects();
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    async function deleteProject(project) {
        if (!window.confirm(`Delete project "${project.name}"? Its chats are kept and simply unlinked.`)) return;
        try {
            await api('DELETE', `/api/store/projects/${encodeURIComponent(project.id)}`);
            // Unlink this browser's chats from the deleted project and mirror it.
            const chats = readLocalChats();
            const unlinked = [];
            for (const chat of chats) {
                if (chat?.projectId === project.id) {
                    chat.projectId = null;
                    unlinked.push(chat);
                }
            }
            if (unlinked.length) {
                writeLocalChats(chats);
                for (const chat of unlinked) window.ServerStore?.saveChat(chat);
            }
            state.view = 'list';
            state.projectId = null;
            await loadProjects();
        } catch (error) {
            getComms()?.showToast?.(error.message, 'error');
        }
    }

    // Link the chat entry in the local cache and mirror to the server.
    function linkChat(conversationId, projectId) {
        const chats = readLocalChats();
        const chat = chats.find(entry => entry?.id === conversationId);
        if (!chat) return false;
        chat.projectId = projectId;
        chat.updatedAt = Date.now();
        writeLocalChats(chats);
        const server = window.ServerStore;
        if (server && typeof server.saveChatNow === 'function') {
            server.saveChatNow(chat);   // link changes matter immediately
        } else {
            server?.saveChat?.(chat);
        }
        refreshChrome();
        return true;
    }

    function unlinkChat(conversationId) {
        return linkChat(conversationId, null);
    }

    function addCurrentChat(project) {
        const comms = getComms();
        const id = comms?.currentConversationId;
        if (!id) return getComms()?.showToast?.('Open a chat first, then add it to a project.');
        if (!linkChat(id, project.id)) return;
        getComms()?.showToast?.('Chat added to project.');
        // Give the immediate server save a beat to land, then show the detail.
        setTimeout(() => openDetail(project.id), 250);
    }

    // ── Rendering ────────────────────────────────────────────────────────────────

    function render() {
        if (!contentEl) return;
        if (state.view === 'detail') return;   // the detail view is drawn by renderDetail
        contentEl.replaceChildren();
        if (state.loading) {
            contentEl.appendChild(statusNode('Loading…'));
            return;
        }
        renderList();
    }

    function statusNode(text) {
        const node = document.createElement('div');
        node.className = 'projects-status';
        node.textContent = text;
        return node;
    }

    function renderList() {
        if (state.error) contentEl.appendChild(statusNode(state.error));
        const q = state.query.trim().toLocaleLowerCase();
        const matches = state.projects.filter(project =>
            !q || String(project.name || '').toLocaleLowerCase().includes(q)
            || String(project.instructions || '').toLocaleLowerCase().includes(q));
        if (!matches.length) {
            contentEl.appendChild(statusNode(state.projects.length
                ? 'No projects match this search.'
                : 'No projects yet. Create one to group related chats, files and instructions.'));
            return;
        }
        for (const project of matches) contentEl.appendChild(projectRow(project));
    }

    function projectRow(project) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'project-row';
        const main = document.createElement('div');
        main.className = 'project-row-main';
        const title = document.createElement('div');
        title.className = 'project-row-title';
        title.textContent = String(project.name || 'Untitled project');
        const sub = document.createElement('div');
        sub.className = 'project-row-sub';
        sub.textContent = String(project.instructions || 'No custom instructions').slice(0, 120);
        main.append(title, sub);
        const meta = document.createElement('div');
        meta.className = 'project-row-meta';
        meta.textContent = formatDate(project.updated_at || project.updatedAt);
        row.append(main, meta);
        row.addEventListener('click', () => openDetail(project.id));
        return row;
    }

    async function openDetail(projectId) {
        state.view = 'detail';
        state.projectId = projectId;
        state.error = null;
        contentEl.replaceChildren(statusNode('Loading…'));
        try {
            const data = await api('GET', `/api/store/projects/${encodeURIComponent(projectId)}`);
            if (state.view !== 'detail' || state.projectId !== projectId) return;   // user navigated away
            renderDetail(data.project, data.chats);
        } catch (error) {
            state.error = error.message;
            contentEl.replaceChildren();
            contentEl.appendChild(statusNode(`Could not open project: ${error.message}`));
        }
    }

    function renderDetail(project, chats = []) {
        if (!contentEl) return;
        contentEl.replaceChildren();

        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'projects-back';
        back.textContent = 'All projects';
        back.addEventListener('click', () => { state.view = 'list'; loadProjects(); });

        const heading = document.createElement('h2');
        heading.style.cssText = 'font:600 18px/1.2 var(--app-font);color:var(--app-text);margin:8px 0 16px';
        heading.textContent = String(project?.name || 'Project');

        const actions = document.createElement('div');
        actions.className = 'project-button-row';
        const renameBtn = mkButton('Rename', () => renameProject(project));
        const addChatBtn = mkButton('Add current chat', () => addCurrentChat(project));
        const deleteBtn = mkButton('Delete project', () => deleteProject(project));
        deleteBtn.style.color = 'var(--app-danger)';
        actions.append(renameBtn, deleteBtn);

        const head = document.createElement('div');
        head.className = 'project-head';
        head.append(heading, actions);

        const main = document.createElement('div');
        const side = document.createElement('aside');
        side.className = 'project-side';
        const columns = document.createElement('div');
        columns.className = 'project-columns';
        columns.append(main, side);
        contentEl.append(back, head, columns);

        const composer = document.createElement('div');
        composer.className = 'project-composer';
        const prompt = document.createElement('textarea');
        prompt.placeholder = 'Start a chat in this project';
        prompt.setAttribute('aria-label', 'Start a chat in this project');
        const start = () => startChat(project, prompt.value);
        prompt.addEventListener('keydown', event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); start(); }
        });
        composer.append(prompt, mkButton('Send', start));
        main.appendChild(composer);

        // Custom instructions
        const instructionsLabel = document.createElement('div');
        instructionsLabel.className = 'projects-section';
        instructionsLabel.textContent = 'Custom instructions';
        const textarea = document.createElement('textarea');
        textarea.className = 'project-instructions';
        textarea.placeholder = 'Instructions the assistant uses for chats in this project';
        textarea.setAttribute('aria-label', 'Project custom instructions');
        textarea.value = String(project?.instructions || '');
        const saveRow = document.createElement('div');
        saveRow.className = 'project-button-row';
        const saveBtn = mkButton('Save instructions', () => saveInstructions(project, textarea));
        saveRow.appendChild(saveBtn);
        side.append(instructionsLabel, textarea, saveRow);

        // Chats
        const chatsLabel = document.createElement('div');
        chatsLabel.className = 'projects-section';
        chatsLabel.textContent = `Chats (${chats.length})`;
        main.appendChild(chatsLabel);
        if (!chats.length) {
            main.appendChild(statusNode('No chats yet. Type above to start one.'));
        } else {
            for (const chat of chats) main.appendChild(chatRow(chat));
        }
        main.appendChild(addChatBtn);
        {
        }

        // Files: artifacts from this project's chats
        const files = chats.flatMap(chat => (Array.isArray(chat?.artifacts) ? chat.artifacts : []).map(a => a && { ...a, chatId: chat.id }))
            .filter(artifact => artifact && artifact.id);
        const filesLabel = document.createElement('div');
        filesLabel.className = 'projects-section';
        filesLabel.textContent = `Files (${files.length})`;
        side.appendChild(filesLabel);
        if (!files.length) {
            side.appendChild(statusNode('No files yet. Artifacts created in this project\'s chats appear here.'));
        } else {
            const grid = document.createElement('div');
            grid.className = 'library-grid';
            for (const artifact of files) {
                const card = document.createElement('button');
                card.type = 'button';
                card.className = 'library-card';
                const preview = document.createElement('div');
                preview.className = 'library-card-preview';
                preview.textContent = String(artifact.content || '').slice(0, 160) || artifact.title;
                const title = document.createElement('div');
                title.className = 'library-item-title';
                title.textContent = String(artifact.title || 'Untitled artifact');
                card.append(preview, title);
                card.addEventListener('click', () => openChatArtifact(artifact.chatId, artifact.id));
                grid.appendChild(card);
            }
            side.appendChild(grid);
        }
    }

    function startChat(project, value) {
        const text = String(value || '').trim();
        const comms = getComms();
        const input = document.getElementById('chat-input');
        if (!text || !comms || !input) return;
        close();
        document.getElementById('new-conversation')?.click();
        // Create and link the chat before sending, so later saves keep the link.
        comms.currentConversationId = 'conv-' + Date.now();
        comms.saveConversation(true);
        linkChat(comms.currentConversationId, project.id);
        input.value = text;
        comms.send();
    }

    function chatRow(chat) {
        const row = document.createElement('div');
        row.className = 'project-row';
        const main = document.createElement('div');
        main.className = 'project-row-main';
        const title = document.createElement('div');
        title.className = 'project-row-title';
        title.textContent = String(chat.title || 'Untitled conversation');
        const sub = document.createElement('div');
        sub.className = 'project-row-sub';
        sub.textContent = formatDate(chat.timestamp || chat.updatedAt);
        main.append(title, sub);
        const remove = mkButton('Remove', () => {
            if (unlinkChat(chat.id)) {
                getComms()?.showToast?.('Chat removed from project.');
                openDetail(state.projectId);
            }
        });
        row.append(main, remove);
        row.addEventListener('click', event => {
            if (event.target instanceof Node && remove.contains(event.target)) return;
            openChatArtifact(chat.id, null);
        });
        return row;
    }

    function openChatArtifact(conversationId, artifactId) {
        close();
        const comms = getComms();
        if (!comms) return;
        comms.loadConversation(String(conversationId));
        if (artifactId) setTimeout(() => comms.openArtifactPanel?.(String(artifactId)), 80);
    }

    function mkButton(label, onClick) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.addEventListener('click', event => { event.stopPropagation(); onClick(); });
        return button;
    }

    // ── Picker (used by the chat "..." menu) ────────────────────────────────────

    let pickerEl = null;

    async function pickFor(conversationId) {
        closePicker();
        let projects = [];
        try {
            const data = await api('GET', '/api/store/projects');
            projects = Array.isArray(data.projects) ? data.projects : [];
        } catch (error) {
            getComms()?.showToast?.(`Could not load projects: ${error.message}`, 'error');
            return;
        }
        pickerEl = document.createElement('div');
        pickerEl.className = 'search-backdrop';
        pickerEl.addEventListener('mousedown', event => { if (event.target === pickerEl) closePicker(); });
        const dialog = document.createElement('div');
        dialog.className = 'share-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Add chat to project');
        const heading = document.createElement('h3');
        heading.textContent = 'Add chat to project';
        const intro = document.createElement('p');
        intro.textContent = projects.length
            ? 'Choose a project for this chat.'
            : 'No projects yet. Create one in Projects first.';
        dialog.append(heading, intro);
        for (const project of projects) {
            const option = mkButton(String(project.name || 'Untitled project'), async () => {
                if (linkChat(conversationId, project.id)) {
                    closePicker();
                    getComms()?.showToast?.('Chat added to project.');
                }
            });
            option.style.width = '100%';
            option.style.justifyContent = 'flex-start';
            dialog.appendChild(option);
        }
        const closeBtn = mkButton('Cancel', closePicker);
        const actions = document.createElement('div');
        actions.className = 'share-actions';
        actions.appendChild(closeBtn);
        dialog.appendChild(actions);
        pickerEl.appendChild(dialog);
        document.body.appendChild(pickerEl);
    }

    function closePicker() {
        pickerEl?.remove();
        pickerEl = null;
    }

    // ── Shell ──────────────────────────────────────────────────────────────────

    function buildDialog() {
        backdrop = document.createElement('div');
        backdrop.className = 'projects-backdrop';
        backdrop.hidden = true;
        backdrop.addEventListener('mousedown', event => { if (event.target === backdrop) close(); });

        const dialog = document.createElement('div');
        dialog.className = 'projects-dialog';
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', 'Projects');

        const bar = document.createElement('div');
        bar.className = 'projects-bar';
        const heading = document.createElement('h2');
        heading.textContent = 'Projects';
        const actions = document.createElement('div');
        actions.className = 'share-actions';
        const newBtn = mkButton('New project', createProject);
        const closeBtn = mkButton('Close', close);
        closeBtn.className = 'app-close';
        closeBtn.title = 'Close';
        actions.append(newBtn, closeBtn);
        bar.append(heading, actions);

        const toolbar = document.createElement('div');
        toolbar.className = 'projects-toolbar';
        const search = document.createElement('input');
        search.type = 'search';
        search.placeholder = 'Search projects…';
        search.setAttribute('aria-label', 'Search projects');
        search.addEventListener('input', () => {
            state.query = search.value;
            if (state.view === 'list') render();
        });
        toolbar.appendChild(search);

        contentEl = document.createElement('div');
        contentEl.className = 'projects-content';

        dialog.append(bar, toolbar, contentEl);
        backdrop.appendChild(dialog);
        document.body.appendChild(backdrop);
    }

    function open(projectId) {
        if (!backdrop) buildDialog();
        backdrop.hidden = false;
        if (projectId) return openDetail(projectId);
        state.view = 'list';
        state.projectId = null;
        render();
        loadProjects();
    }

    function close() {
        if (backdrop) backdrop.hidden = true;
        closePicker();
    }

    function isOpen() {
        return !!backdrop && !backdrop.hidden;
    }

    function init() {
        loadProjects();
        document.addEventListener('keydown', event => {
            if (event.key === 'Escape') {
                if (pickerEl) { closePicker(); return; }
                if (isOpen()) close();
            }
        });
        if (window.Shell?.registerSidebarLink) {
            window.Shell.registerSidebarLink({
                id: 'projects',
                label: 'Projects',
                onSelect: open
            });
        }
    }

    window.Projects = {
        open,
        close,
        isOpen,
        pickFor,
        list: () => state.projects,
        current: currentProject,
        init,
        _linkChat: linkChat,
        _formatDate: formatDate
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
