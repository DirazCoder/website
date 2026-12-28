'use strict';

// ServerStore: the browser half of the saved data layer (see store-core.js).
//
// The server is the durable home for chats, projects, artifacts and settings.
// localStorage stays the synchronous working cache the UI already reads, and
// this module mirrors every change to the server in the background:
//
//   - on startup it migrates local-only data up and server-only data down
//     (nothing is ever deleted, from either side);
//   - saving or deleting a conversation mirrors the same change;
//   - aether-* settings keys are pushed periodically and on page hide.
//
// Every call is failure-tolerant: if the server is down the app keeps working
// exactly as before, and the pending change is retried on the next save.

(function ServerStoreInit() {
    const CHAT_KEY = 'aether-conversations';
    // Device-specific or run-state keys that must not be treated as settings.
    const NON_SETTING_KEYS = new Set([
        'aether-custom-models', // an array owned by custom-models.js; mirroring it would stringify it
        'aether-conversations', 'aether-active-chat-run', 'aether-session-id']);

    function readLocalChats() {
        try { return JSON.parse(localStorage.getItem(CHAT_KEY) || '[]') || []; } catch { return []; }
    }

    function writeLocalChats(chats) {
        try { localStorage.setItem(CHAT_KEY, JSON.stringify(chats)); return true; }
        catch (error) {
            console.error('[ServerStore] Could not cache chats locally:', error);
            return false;
        }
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

    // ── One-time migration ─────────────────────────────────────────────────────

    let migrationDone = false;

    async function migrate() {
        if (migrationDone) return;
        migrationDone = true;
        try {
            const { chats: serverChats } = await api('GET', '/api/store/chats');
            const localChats = readLocalChats();

            const serverById = new Map(serverChats.map(chat => [chat.id, chat]));
            const localById = new Map(localChats.map(chat => [chat && chat.id, chat]));

            // Push local chats the server does not have, or newer versions of
            // chats the server already has (offline edits win on timestamp).
            let pushed = 0;
            for (const chat of localChats) {
                if (!chat || typeof chat.id !== 'string' || !chat.id) continue;
                const remote = serverById.get(chat.id);
                const localStamp = Number(chat.updatedAt || chat.timestamp) || 0;
                const remoteStamp = Number(remote?.updatedAt || remote?.timestamp) || 0;
                if (!remote || (localStamp && localStamp >= remoteStamp)) {
                    try { await api('PUT', '/api/store/chats', chat); pushed++; } catch (error) {
                        console.warn('[ServerStore] Chat upload failed:', error.message);
                    }
                }
            }

            // Pull server chats this browser does not know (new device, cleared
            // storage). Local cache is additive so nothing is overwritten.
            const missing = serverChats.filter(chat => !localById.has(chat.id));
            if (missing.length) {
                const merged = [...missing, ...localChats].sort((a, b) =>
                    (Number(b.updatedAt || b.timestamp) || 0) - (Number(a.updatedAt || a.timestamp) || 0));
                writeLocalChats(merged);
            }

            if (pushed || missing.length) {
                console.log(`[ServerStore] Migration: ${pushed} chat(s) pushed, ${missing.length} pulled`);
            }
            localStorage.setItem('aether-store-migrated', '1');
        } catch (error) {
            // Server unreachable: retry on the next save cycle, never block the app.
            console.warn('[ServerStore] Migration deferred:', error.message);
            migrationDone = false;
        }
        await restoreSettings();
        startSettingsSync();
    }

    async function restoreSettings() {
        try {
            const { settings } = await api('GET', '/api/store/settings');
            const restored = Object.keys(settings || {})
                .filter(key => /^aether-[a-z0-9-]+$/.test(key))
                .filter(key => localStorage.getItem(key) === null);
            for (const key of restored) localStorage.setItem(key, settings[key]);
            if (restored.length) console.log('[ServerStore] Restored', restored.length, 'setting(s) from the server');
        } catch (error) {
            console.warn('[ServerStore] Settings restore skipped:', error.message);
        }
    }

    // ── Settings sync ──────────────────────────────────────────────────────────

    function settingsSnapshot() {
        const snapshot = {};
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!/^aether-[a-z0-9-]+$/.test(key) || NON_SETTING_KEYS.has(key)) continue;
            const raw = localStorage.getItem(key);
            if (raw === null || raw.length > 256 * 1024) continue;
            let value;
            try { value = JSON.parse(raw); } catch { value = raw; }
            snapshot[key] = value;
        }
        return snapshot;
    }

    let lastPushedSnapshot = null;
    let settingsTimer = null;

    function pushSettingsNow() {
        const snapshot = settingsSnapshot();
        const encoded = JSON.stringify(snapshot);
        if (encoded === lastPushedSnapshot) return;
        lastPushedSnapshot = encoded;
        api('PUT', '/api/store/settings', { settings: snapshot }).catch(error => {
            console.warn('[ServerStore] Settings push failed:', error.message);
            lastPushedSnapshot = null; // retry next cycle
        });
    }

    function startSettingsSync() {
        if (settingsTimer) return;
        settingsTimer = setInterval(pushSettingsNow, 15000);
        window.addEventListener('pagehide', pushSettingsNow);
    }

    // ── Chat mirroring ─────────────────────────────────────────────────────────

    const pendingSaves = new Map();   // chat id -> timeout
    const inFlight = new Set();

    function queueSave(conversation, delay) {
        clearTimeout(pendingSaves.get(conversation.id));
        pendingSaves.set(conversation.id, setTimeout(() => {
            pendingSaves.delete(conversation.id);
            if (inFlight.has(conversation.id)) {
                queueSave(conversation, 60);   // a save is running; retry just after
                return;
            }
            inFlight.add(conversation.id);
            api('PUT', '/api/store/chats', conversation)
                .catch(error => console.warn('[ServerStore] Chat save failed:', error.message))
                .finally(() => {
                    inFlight.delete(conversation.id);
                    if (pendingSaves.has(conversation.id)) queueSave(conversation, 0);
                });
        }, delay));
    }

    function saveChat(conversation) {
        if (!conversation || typeof conversation.id !== 'string' || !conversation.id) return;
        queueSave(conversation, 800);
    }

    // Immediate variant for callers that need the server copy in place before
    // reading it back (for example the Projects screen after linking a chat).
    function saveChatNow(conversation) {
        if (!conversation || typeof conversation.id !== 'string' || !conversation.id) {
            return Promise.resolve(false);
        }
        clearTimeout(pendingSaves.get(conversation.id));
        pendingSaves.delete(conversation.id);
        const attempt = () => {
            inFlight.add(conversation.id);
            return api('PUT', '/api/store/chats', conversation)
                .then(() => true)
                .catch(error => {
                    console.warn('[ServerStore] Chat save failed:', error.message);
                    return false;
                })
                .finally(() => {
                    inFlight.delete(conversation.id);
                    if (pendingSaves.has(conversation.id)) queueSave(conversation, 0);
                });
        };
        if (inFlight.has(conversation.id)) {
            return new Promise(resolve => setTimeout(() => resolve(attempt()), 60));
        }
        return attempt();
    }

    function deleteChat(id) {
        if (!id) return;
        clearTimeout(pendingSaves.get(id));
        pendingSaves.delete(id);
        api('DELETE', `/api/store/chats/${encodeURIComponent(id)}`)
            .catch(error => console.warn('[ServerStore] Chat delete failed:', error.message));
    }

    async function searchChats(query) {
        return api('GET', `/api/store/search?q=${encodeURIComponent(String(query || '').slice(0, 200))}`);
    }

    window.ServerStore = {
        migrate,
        saveChat,
        saveChatNow,
        deleteChat,
        searchChats,
        settingsSnapshot,
        pushSettingsNow
    };
})();
