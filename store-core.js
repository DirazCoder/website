'use strict';

// One server-side data layer for everything the app saves: chats, projects,
// artifacts, settings, memories and MCP server configs. Backed by node:sqlite
// with FTS5 for chat/artifact search. The database lives in the AETHER
// app-data folder outside the project, so nothing here can be served by URL.
//
// Every table is created idempotently, and legacy JSON files are imported
// once (with a timestamped backup kept next to them) before use.

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomUUID } = require('node:crypto');

// Chat search body cap: the FTS index only needs the words, not every byte.
const MAX_FTS_BODY_CHARS = 200000;

let db = null;
let backupDir = null;

function initialize(appDataDir) {
    fs.mkdirSync(appDataDir, { recursive: true });
    backupDir = path.join(appDataDir, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    db = new DatabaseSync(path.join(appDataDir, 'aether.db'));
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec(`
        CREATE TABLE IF NOT EXISTS chats (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0,
            pinned INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            project_id TEXT,
            data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            instructions TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS artifacts (
            id TEXT PRIMARY KEY,
            chat_id TEXT NOT NULL DEFAULT '',
            title TEXT NOT NULL DEFAULT '',
            type TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0,
            archived INTEGER NOT NULL DEFAULT 0,
            data TEXT NOT NULL DEFAULT '{}'
        );
        CREATE TABLE IF NOT EXISTS published_pages (
            id TEXT PRIMARY KEY,
            content TEXT NOT NULL DEFAULT '',
            content_type TEXT NOT NULL DEFAULT 'text/html',
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS documents (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '',
            comments TEXT NOT NULL DEFAULT '[]',
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS files (
            id TEXT PRIMARY KEY,
            type TEXT NOT NULL DEFAULT 'doc',
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '{}',
            version INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL DEFAULT 0,
            deleted_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS file_versions (
            file_id TEXT NOT NULL,
            version INTEGER NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            content TEXT NOT NULL DEFAULT '{}',
            source TEXT NOT NULL DEFAULT 'user',
            note TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (file_id, version)
        );
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS memories (
            session_id TEXT NOT NULL,
            id TEXT NOT NULL,
            content TEXT NOT NULL,
            tags TEXT NOT NULL DEFAULT '[]',
            created_at INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (session_id, id)
        );
        CREATE TABLE IF NOT EXISTS mcp_servers (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS shared_chats (
            token TEXT PRIMARY KEY,
            conversation_id TEXT NOT NULL UNIQUE,
            created_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS chats_fts USING fts5(
            chat_id UNINDEXED, title, body, tokenize = 'unicode61'
        );
    `);
    return module.exports;
}

function requireDb() {
    if (!db) throw new Error('store-core is not initialized; call initialize(appDataDir) first');
    return db;
}

// ── Backups and legacy JSON migration ─────────────────────────────────────────

function backupFile(file, label) {
    try {
        if (!fs.existsSync(file)) return null;
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backup = path.join(backupDir, `${label}-${stamp}.json`);
        fs.copyFileSync(file, backup);
        return backup;
    } catch (error) {
        console.error(`[Store] Could not back up ${file}:`, error.message);
        return null;
    }
}

// Imports a legacy JSON file into a table exactly once, keeping the original
// file untouched as its own backup. Returns the imported rows.
function importLegacyJson(file, table, insertRow) {
    try {
        if (!fs.existsSync(file)) return 0;
        const count = requireDb().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
        if (count > 0) return 0;
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        backupFile(file, `legacy-${table}`);
        const rows = insertRow(parsed);
        if (rows > 0) console.log(`[Store] Migrated ${rows} row(s) from ${path.basename(file)} into ${table}`);
        return rows;
    } catch (error) {
        console.error(`[Store] Legacy import for ${table} failed:`, error.message);
        return 0;
    }
}

// ── Chats ─────────────────────────────────────────────────────────────────────
// The chat entry JSON (history, artifacts, presentedFiles, ...) is stored whole
// in chats.data so a migration can never drop a field the client knows about.

function chatBodyText(entry) {
    const parts = [String(entry?.title || '')];
    for (const message of Array.isArray(entry?.history) ? entry.history : []) {
        if (!message) continue;
        if (typeof message.content === 'string') parts.push(message.content);
        else if (Array.isArray(message.content)) {
            for (const part of message.content) {
                if (part?.type === 'text' && typeof part.text === 'string') parts.push(part.text);
            }
        }
    }
    return parts.join('\n').slice(0, MAX_FTS_BODY_CHARS);
}

function upsertChat(entry) {
    if (!entry || typeof entry.id !== 'string' || !entry.id) throw new Error('Chat entry must have a string id');
    const now = Date.now();
    const updatedAt = Number(entry.updatedAt || entry.timestamp || now) || now;
    const row = requireDb().prepare('SELECT created_at FROM chats WHERE id = ?').get(entry.id);
    const createdAt = row ? row.created_at : (Number(entry.timestamp) || updatedAt);
    const data = JSON.stringify(entry);
    const body = chatBodyText(entry);
    const run = requireDb().prepare(`
        INSERT INTO chats (id, title, created_at, updated_at, pinned, archived, project_id, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            updated_at = excluded.updated_at,
            pinned = excluded.pinned,
            archived = excluded.archived,
            project_id = excluded.project_id,
            data = excluded.data
    `);
    run.run(
        entry.id,
        String(entry.title || '').slice(0, 300),
        createdAt,
        updatedAt,
        entry.pinned ? 1 : 0,
        entry.archived ? 1 : 0,
        typeof entry.projectId === 'string' && entry.projectId ? entry.projectId : null,
        data
    );
    // Keep the derived artifact index and the search index in step.
    requireDb().prepare('DELETE FROM artifacts WHERE chat_id = ?').run(entry.id);
    const insertArtifact = requireDb().prepare(`
        INSERT OR REPLACE INTO artifacts (id, chat_id, title, type, content, created_at, updated_at, archived, data)
        VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
    `);
    for (const artifact of Array.isArray(entry.artifacts) ? entry.artifacts : []) {
        if (!artifact || typeof artifact.id !== 'string' || !artifact.id) continue;
        insertArtifact.run(
            artifact.id,
            entry.id,
            String(artifact.title || '').slice(0, 300),
            String(artifact.type || ''),
            String(artifact.content || '').slice(0, 50000),
            Number(artifact.createdAt) || updatedAt,
            Number(artifact.updatedAt) || updatedAt,
            JSON.stringify(artifact)
        );
    }
    requireDb().prepare('DELETE FROM chats_fts WHERE chat_id = ?').run(entry.id);
    requireDb().prepare('INSERT INTO chats_fts (chat_id, title, body) VALUES (?, ?, ?)')
        .run(entry.id, String(entry.title || '').slice(0, 300), body);
    return { id: entry.id, createdAt };
}

function listChats() {
    return requireDb().prepare('SELECT data FROM chats ORDER BY updated_at DESC').all()
        .map(row => safeParse(row.data, null))
        .filter(Boolean);
}

function getChat(id) {
    const row = requireDb().prepare('SELECT data FROM chats WHERE id = ?').get(String(id));
    return row ? safeParse(row.data, null) : null;
}

function deleteChat(id) {
    const result = requireDb().prepare('DELETE FROM chats WHERE id = ?').run(String(id));
    requireDb().prepare('DELETE FROM chats_fts WHERE chat_id = ?').run(String(id));
    requireDb().prepare('DELETE FROM artifacts WHERE chat_id = ?').run(String(id));
    return result.changes > 0;
}

function searchChats(query, { limit = 20 } = {}) {
    const text = String(query || '').trim();
    if (!text) return [];
    const ftsQuery = `"${text.replace(/"/g, '""')}"*`;
    try {
        const rows = requireDb().prepare(`
            SELECT c.id AS id, c.title AS title, c.updated_at AS updated_at,
                   snippet(chats_fts, 2, '', '', ' … ', 24) AS snippet
            FROM chats_fts f JOIN chats c ON c.id = f.chat_id
            WHERE chats_fts MATCH ?
            ORDER BY rank LIMIT ?
        `).all(ftsQuery, limit);
        return rows.map(row => ({
            id: row.id,
            title: String(row.title || ''),
            updated_at: Number(row.updated_at) || 0,
            snippet: String(row.snippet || '')
        }));
    } catch {
        // FTS reserved words fall through to a plain LIKE search on titles.
        const like = `%${text.replace(/[%_]/g, ' ')}%`;
        return requireDb().prepare(`
            SELECT id, title, updated_at FROM chats
            WHERE title LIKE ? ORDER BY updated_at DESC LIMIT ?
        `).all(like, limit).map(row => ({
            id: row.id,
            title: String(row.title || ''),
            updated_at: Number(row.updated_at) || 0,
            snippet: String(row.title || '')
        }));
    }
}

// ── Artifacts ─────────────────────────────────────────────────────────────────

function listArtifacts() {
    return requireDb().prepare('SELECT data FROM artifacts ORDER BY updated_at DESC').all()
        .map(row => safeParse(row.data, null))
        .filter(Boolean);
}

function searchArtifacts(query, { limit = 10 } = {}) {
    const text = String(query || '').trim();
    if (!text) return [];
    const like = `%${text.replace(/[%_]/g, ' ')}%`;
    return requireDb().prepare(`
        SELECT id, chat_id, title, type, updated_at,
               substr(CASE WHEN instr(lower(title), lower(?)) > 0 THEN title ELSE substr(content, 1, 160) END, 1, 160) AS snippet
        FROM artifacts
        WHERE title LIKE ? OR content LIKE ?
        ORDER BY updated_at DESC LIMIT ?
    `).all(like, like, like, limit).map(row => ({
        id: row.id,
        chatId: row.chat_id,
        title: String(row.title || ''),
        type: String(row.type || ''),
        updated_at: Number(row.updated_at) || 0,
        snippet: String(row.snippet || '')
    }));
}

function searchProjects(query, { limit = 10 } = {}) {
    const text = String(query || '').trim();
    if (!text) return [];
    const like = `%${text.replace(/[%_]/g, ' ')}%`;
    return requireDb().prepare(`
        SELECT id, name, instructions, updated_at FROM projects
        WHERE name LIKE ? OR instructions LIKE ?
        ORDER BY updated_at DESC LIMIT ?
    `).all(like, like, limit).map(row => ({
        id: row.id,
        name: String(row.name || ''),
        updated_at: Number(row.updated_at) || 0,
        snippet: String(row.instructions || '').slice(0, 160)
    }));
}

// ── Documents ─────────────────────────────────────────────────────────────────

function normalizeComment(comment) {
    if (!comment || typeof comment !== 'object') return null;
    const text = String(comment.text || '').trim().slice(0, 4000);
    if (!text) return null;
    return {
        id: typeof comment.id === 'string' && comment.id ? comment.id.slice(0, 60) : `c-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        author: String(comment.author || 'You').slice(0, 60),
        text,
        resolved: comment.resolved === true,
        created_at: Number(comment.created_at) || Date.now()
    };
}

function upsertDocument(doc) {
    const now = Date.now();
    const id = String(doc.id || '');
    const comments = JSON.stringify((Array.isArray(doc.comments) ? doc.comments : [])
        .map(normalizeComment).filter(Boolean));
    requireDb().prepare(`INSERT INTO documents (id, title, content, comments, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET title = excluded.title, content = excluded.content,
            comments = excluded.comments, updated_at = excluded.updated_at`)
        .run(id, String(doc.title || '').slice(0, 200), String(doc.content || '').slice(0, 512 * 1024),
            comments, Number(doc.created_at) || now, now);
    return getDocument(id);
}

function getDocument(id) {
    const row = requireDb().prepare('SELECT * FROM documents WHERE id = ?').get(String(id || ''));
    if (!row) return null;
    let comments = [];
    try { comments = JSON.parse(row.comments) || []; } catch { comments = []; }
    return { id: row.id, title: row.title, content: row.content, comments,
        created_at: row.created_at, updated_at: row.updated_at };
}

function listDocuments() {
    return requireDb().prepare('SELECT id, title, created_at, updated_at FROM documents ORDER BY updated_at DESC').all();
}

function deleteDocument(id) {
    return requireDb().prepare('DELETE FROM documents WHERE id = ?').run(String(id || '')).changes > 0;
}

// ── Files (the multi-editor workspace) ───────────────────────────────────────
// Content is per-type JSON (see files-core.js). Every save bumps `version` and
// appends to file_versions; edits carry the version they read so stale writes
// are rejected instead of merged.

function parseFileRow(row, { withContent = true } = {}) {
    if (!row) return null;
    const file = {
        id: row.id,
        type: row.type,
        title: row.title,
        version: Number(row.version) || 1,
        created_at: Number(row.created_at) || 0,
        updated_at: Number(row.updated_at) || 0,
        deleted_at: row.deleted_at ? Number(row.deleted_at) : null
    };
    if (withContent) {
        try { file.content = JSON.parse(row.content); } catch { file.content = null; }
    }
    return file;
}

function listFiles({ type = null, query = null, deleted = 'active' } = {}) {
    const where = [];
    const params = [];
    if (type) { where.push('type = ?'); params.push(String(type)); }
    if (deleted === 'active') where.push('deleted_at IS NULL');
    else if (deleted === 'deleted') where.push('deleted_at IS NOT NULL');
    const text = String(query || '').trim();
    if (text) { where.push('title LIKE ?'); params.push(`%${text.replace(/[%_]/g, ' ')}%`); }
    const sql = `SELECT id, type, title, version, created_at, updated_at, deleted_at FROM files
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY updated_at DESC LIMIT 500`;
    return requireDb().prepare(sql).all(...params).map(row => ({
        id: row.id, type: row.type, title: row.title, version: Number(row.version) || 1,
        created_at: Number(row.created_at) || 0, updated_at: Number(row.updated_at) || 0,
        deleted_at: row.deleted_at ? Number(row.deleted_at) : null
    }));
}

function getFile(id, { withContent = true, includeDeleted = true } = {}) {
    const row = requireDb().prepare('SELECT * FROM files WHERE id = ?').get(String(id || ''));
    if (!row) return null;
    if (!includeDeleted && row.deleted_at) return null;
    return parseFileRow(row, { withContent });
}

// id → parsed content, for building library previews without loading full rows.
function getFilesContent(ids) {
    const list = (Array.isArray(ids) ? ids : []).map(String).filter(Boolean).slice(0, 100);
    const out = new Map();
    if (!list.length) return out;
    const placeholders = list.map(() => '?').join(',');
    for (const row of requireDb().prepare(`SELECT id, content FROM files WHERE id IN (${placeholders})`).all(...list)) {
        try { out.set(row.id, JSON.parse(row.content)); } catch { out.set(row.id, null); }
    }
    return out;
}

function insertFileVersion(fileId, version, title, content, source, note) {
    requireDb().prepare(`INSERT OR REPLACE INTO file_versions
        (file_id, version, title, content, source, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(String(fileId), Number(version), String(title || '').slice(0, 200),
            JSON.stringify(content), String(source || 'user').slice(0, 20), String(note || '').slice(0, 300), Date.now());
}

function createFile({ id, type, title, content }) {
    const cleanType = String(type || '');
    const cleanTitle = String(title || '').trim().slice(0, 200) || 'Untitled';
    if (!['doc', 'sheet', 'slides', 'board', 'design'].includes(cleanType)) {
        throw new Error(`Unknown file type: ${cleanType}`);
    }
    const now = Date.now();
    const fileId = String(id || `file-${now}-${Math.random().toString(36).slice(2, 8)}`);
    requireDb().prepare(`INSERT INTO files (id, type, title, content, version, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, NULL)`)
        .run(fileId, cleanType, cleanTitle, JSON.stringify(content ?? {}), now, now);
    insertFileVersion(fileId, 1, cleanTitle, content ?? {}, 'user', 'Created');
    return getFile(fileId);
}

// Optimistic-concurrency save. base_version must match the stored version; a
// mismatch returns { conflict: true, current_version } and changes nothing.
function saveFile(id, { title, content, base_version, source = 'user', note = '' }) {
    const file = getFile(id);
    if (!file) return { error: 'File not found.' };
    if (file.deleted_at) return { error: 'This file is deleted.' };
    if (base_version !== undefined && base_version !== null
        && Number(base_version) !== file.version) {
        return { conflict: true, current_version: file.version };
    }
    const nextTitle = title !== undefined ? String(title).trim().slice(0, 200) : file.title;
    if (!nextTitle) return { error: 'File title must be non-empty.' };
    const nextContent = content !== undefined ? content : file.content;
    const version = file.version + 1;
    const now = Date.now();
    requireDb().prepare(`UPDATE files SET title = ?, content = ?, version = ?, updated_at = ? WHERE id = ?`)
        .run(nextTitle, JSON.stringify(nextContent), version, now, String(id));
    insertFileVersion(String(id), version, nextTitle, nextContent, source, note);
    return { file: getFile(id) };
}

function duplicateFile(id) {
    const file = getFile(id);
    if (!file) return { error: 'File not found.' };
    const now = Date.now();
    const newId = `file-${now}-${Math.random().toString(36).slice(2, 8)}`;
    requireDb().prepare(`INSERT INTO files (id, type, title, content, version, created_at, updated_at, deleted_at)
        VALUES (?, ?, ?, ?, 1, ?, ?, NULL)`)
        .run(newId, file.type, `${file.title.slice(0, 190)} (copy)`, JSON.stringify(file.content), now, now);
    insertFileVersion(newId, 1, `${file.title.slice(0, 190)} (copy)`, file.content, 'user', `Duplicated from ${file.id}`);
    return { file: getFile(newId) };
}

function softDeleteFile(id) {
    const result = requireDb().prepare('UPDATE files SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL')
        .run(Date.now(), String(id || ''));
    return result.changes > 0;
}

function restoreFile(id) {
    const result = requireDb().prepare('UPDATE files SET deleted_at = NULL WHERE id = ?').run(String(id || ''));
    return result.changes > 0;
}

function purgeDeletedFiles() {
    const rows = requireDb().prepare('SELECT id FROM files WHERE deleted_at IS NOT NULL').all();
    const purge = requireDb().prepare('DELETE FROM files WHERE id = ?');
    const purgeVersions = requireDb().prepare('DELETE FROM file_versions WHERE file_id = ?');
    let count = 0;
    requireDb().exec('BEGIN');
    try {
        for (const row of rows) { purgeVersions.run(row.id); purge.run(row.id); count++; }
        requireDb().exec('COMMIT');
    } catch (error) {
        requireDb().exec('ROLLBACK');
        throw error;
    }
    return count;
}

function listFileVersions(fileId) {
    return requireDb().prepare(`SELECT version, title, source, note, created_at FROM file_versions
        WHERE file_id = ? ORDER BY version DESC LIMIT 200`).all(String(fileId || ''))
        .map(row => ({ version: Number(row.version), title: row.title, source: row.source,
            note: row.note, created_at: Number(row.created_at) || 0 }));
}

function getFileVersion(fileId, version) {
    const row = requireDb().prepare('SELECT * FROM file_versions WHERE file_id = ? AND version = ?')
        .get(String(fileId || ''), Number(version));
    if (!row) return null;
    let content = null;
    try { content = JSON.parse(row.content); } catch { content = null; }
    return { version: Number(row.version), title: row.title, content, source: row.source,
        note: row.note, created_at: Number(row.created_at) || 0 };
}

// Restore pushes the old version as a NEW head version; nothing is overwritten.
function restoreFileVersion(fileId, version) {
    const file = getFile(fileId);
    if (!file) return { error: 'File not found.' };
    if (file.deleted_at) return { error: 'This file is deleted.' };
    const old = getFileVersion(fileId, version);
    if (!old) return { error: 'Version not found.' };
    return saveFile(fileId, { title: old.title, content: old.content, source: 'restore', note: `Restored from version ${version}` });
}

// ── Database backup + documents → files migration ───────────────────────────
// The whole database is snapshotted with VACUUM INTO before any migration
// touches it. Documents become doc files; "-backup" copies (the old one-level
// AI undo) become version rows, so no byte of user data is lost.

function backupDatabase(label) {
    try {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const target = path.join(backupDir, `db-${String(label || 'manual').replace(/[^a-z0-9-]/gi, '')}-${stamp}.db`);
        requireDb().prepare(`VACUUM INTO '${target.replace(/'/g, "''")}'`).run();
        console.log(`[Store] Database backed up to ${path.basename(target)}`);
        return target;
    } catch (error) {
        console.error('[Store] Database backup failed:', error.message);
        return null;
    }
}

function migrateDocumentsToFiles(FilesCore) {
    try {
        const count = requireDb().prepare(`SELECT COUNT(*) AS n FROM files WHERE type = 'doc'`).get().n;
        const alreadyMigrated = getSetting('files-documents-migrated', false);
        if (count > 0 || alreadyMigrated) return 0;
        const documents = requireDb().prepare('SELECT * FROM documents ORDER BY created_at ASC').all();
        if (!documents.length) {
            setSetting('files-documents-migrated', true);
            return 0;
        }
        backupDatabase('pre-files-migration');
        let migrated = 0;
        const backups = new Map();   // base id -> backup document row
        for (const doc of documents) {
            if (String(doc.id).endsWith('-backup')) {
                backups.set(String(doc.id).slice(0, -'-backup'.length), doc);
            }
        }
        for (const doc of documents) {
            if (String(doc.id).endsWith('-backup')) continue;
            let comments = [];
            try { comments = JSON.parse(doc.comments) || []; } catch { comments = []; }
            const current = FilesCore.markdownToDoc(String(doc.content || ''), comments);
            const backup = backups.get(String(doc.id));
            if (backup) {
                const contentV1 = FilesCore.markdownToDoc(String(backup.content || ''), []);
                const now = Date.now();
                requireDb().prepare(`INSERT INTO files (id, type, title, content, version, created_at, updated_at, deleted_at)
                    VALUES (?, 'doc', ?, ?, 2, ?, ?, NULL)`)
                    .run(String(doc.id), String(doc.title || ''), JSON.stringify(current),
                        Number(doc.created_at) || now, Date.now());
                insertFileVersion(String(doc.id), 1, String(backup.title || doc.title || ''), contentV1, 'ai', 'Backup copy (migrated)');
                insertFileVersion(String(doc.id), 2, String(doc.title || ''), current, 'user', 'Migrated from documents');
            } else {
                const now = Date.now();
                requireDb().prepare(`INSERT INTO files (id, type, title, content, version, created_at, updated_at, deleted_at)
                    VALUES (?, 'doc', ?, ?, 1, ?, ?, NULL)`)
                    .run(String(doc.id), String(doc.title || ''), JSON.stringify(current),
                        Number(doc.created_at) || now, Number(doc.updated_at) || now);
                insertFileVersion(String(doc.id), 1, String(doc.title || ''), current, 'user', 'Migrated from documents');
            }
            migrated++;
        }
        setSetting('files-documents-migrated', true);
        console.log(`[Store] Migrated ${migrated} document(s) (+${backups.size} backup copies) into files`);
        return migrated;
    } catch (error) {
        console.error('[Store] Documents → files migration failed:', error.message);
        return 0;
    }
}

// ── Settings ──────────────────────────────────────────────────────────────────

function getSetting(key, fallback = null) {
    const row = requireDb().prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    if (!row) return fallback;
    return safeParse(row.value, fallback);
}

function setSetting(key, value) {
    const json = JSON.stringify(value === undefined ? null : value);
    requireDb().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run(String(key), json);
    return true;
}

// ── Published pages (unguessable public links) ─────────────────────────────────

function upsertPage(page) {
    const now = Date.now();
    const created = page.created_at || now;
    requireDb().prepare(`INSERT INTO published_pages (id, content, content_type, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET content = excluded.content,
            content_type = excluded.content_type, updated_at = excluded.updated_at`)
        .run(String(page.id || ''), String(page.content || ''), String(page.content_type || 'text/html'),
            Number(created) || now, now);
    return getPage(page.id);
}

function getPage(id) {
    const row = requireDb().prepare('SELECT id, content, content_type, created_at, updated_at FROM published_pages WHERE id = ?')
        .get(String(id || ''));
    if (!row) return null;
    return { id: row.id, content: row.content, content_type: row.content_type,
        created_at: row.created_at, updated_at: row.updated_at };
}

function deletePage(id) {
    return requireDb().prepare('DELETE FROM published_pages WHERE id = ?').run(String(id || '')).changes > 0;
}

function allSettings() {
    const out = {};
    for (const row of requireDb().prepare('SELECT key, value FROM settings').all()) {
        const parsed = safeParse(row.value, null);
        if (parsed !== null) out[row.key] = parsed;
    }
    return out;
}

// ── Memories ──────────────────────────────────────────────────────────────────

function listMemories(sessionId) {
    return requireDb().prepare('SELECT id, content, tags, created_at FROM memories WHERE session_id = ? ORDER BY created_at ASC')
        .all(String(sessionId))
        .map(row => ({
            id: row.id,
            content: row.content,
            tags: safeParse(row.tags, []),
            created_at: row.created_at,
            createdAt: row.created_at
        }));
}

function upsertMemory(sessionId, memory) {
    if (!memory || typeof memory.content !== 'string') throw new Error('Memory must have string content');
    const id = String(memory.id || `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 100);
    requireDb().prepare(`
        INSERT INTO memories (session_id, id, content, tags, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(session_id, id) DO UPDATE SET content = excluded.content, tags = excluded.tags
    `).run(
        String(sessionId),
        id,
        memory.content,
        JSON.stringify(Array.isArray(memory.tags) ? memory.tags : []),
        Number(memory.created_at) || Date.now()
    );
    return id;
}

function deleteMemory(sessionId, id) {
    const result = requireDb().prepare('DELETE FROM memories WHERE session_id = ? AND id = ?').run(String(sessionId), String(id));
    return result.changes > 0;
}

function clearMemories(sessionId) {
    const result = requireDb().prepare('DELETE FROM memories WHERE session_id = ?').run(String(sessionId));
    return result.changes;
}

// The whole list per session is small (<= 100 rows); replacing it keeps the
// sqlite copy in step with the in-memory array without diffing ids.
function replaceSessionMemories(sessionId, memories) {
    const insert = requireDb().prepare('INSERT INTO memories (session_id, id, content, tags, created_at) VALUES (?, ?, ?, ?, ?)');
    requireDb().exec('BEGIN');
    try {
        requireDb().prepare('DELETE FROM memories WHERE session_id = ?').run(String(sessionId));
        for (const memory of Array.isArray(memories) ? memories : []) {
            if (!memory || typeof memory.content !== 'string') continue;
            insert.run(
                String(sessionId),
                String(memory.id || `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`).slice(0, 100),
                memory.content,
                JSON.stringify(Array.isArray(memory.tags) ? memory.tags : []),
                Number(memory.timestamp || memory.created_at) || Date.now()
            );
        }
        requireDb().exec('COMMIT');
    } catch (error) {
        requireDb().exec('ROLLBACK');
        throw error;
    }
    return true;
}

function allMemorySessions() {
    const out = new Map();
    for (const row of requireDb().prepare('SELECT session_id, id, content, tags, created_at FROM memories ORDER BY created_at ASC').all()) {
        if (!out.has(row.session_id)) out.set(row.session_id, []);
        out.get(row.session_id).push({
            id: row.id, content: row.content, tags: safeParse(row.tags, []), created_at: row.created_at
        });
    }
    return out;
}

// ── MCP servers ────────────────────────────────────────────────────────────────

function listMCPServers() {
    return requireDb().prepare('SELECT id, data FROM mcp_servers').all()
        .map(row => ({ id: row.id, ...safeParse(row.data, {}) }));
}

function upsertMCPServer(id, config) {
    requireDb().prepare('INSERT INTO mcp_servers (id, data) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
        .run(String(id), JSON.stringify(config));
}

function deleteMCPServer(id) {
    const result = requireDb().prepare('DELETE FROM mcp_servers WHERE id = ?').run(String(id));
    return result.changes > 0;
}

function mcpServerCount() {
    return requireDb().prepare('SELECT COUNT(*) AS n FROM mcp_servers').get().n;
}

// ── Projects (schema lives here; UI arrives with the Projects item) ───────────

function upsertProject(project) {
    if (!project || typeof project.id !== 'string' || !project.id) throw new Error('Project must have a string id');
    const now = Date.now();
    requireDb().prepare(`
        INSERT INTO projects (id, name, instructions, created_at, updated_at, archived)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            name = excluded.name, instructions = excluded.instructions,
            updated_at = excluded.updated_at, archived = excluded.archived
    `).run(
        project.id,
        String(project.name || '').slice(0, 200),
        String(project.instructions || '').slice(0, 20000),
        Number(project.createdAt) || now,
        now,
        project.archived ? 1 : 0
    );
    return true;
}

function listProjects() {
    return requireDb().prepare('SELECT id, name, instructions, created_at, updated_at, archived FROM projects ORDER BY updated_at DESC').all()
        .map(row => ({ ...row, archived: !!row.archived }));
}

function deleteProject(id) {
    const result = requireDb().prepare('DELETE FROM projects WHERE id = ?').run(String(id));
    return result.changes > 0;
}


// ── Shared chats (read-only unguessable links) ────────────────────────────────

function createShareToken(conversationId) {
    requireDb().prepare('DELETE FROM shared_chats WHERE conversation_id = ?').run(String(conversationId));
    let token;
    do { token = randomUUID().replace(/-/g, '') + randomUUID().replace(/-/g, ''); }
    while (requireDb().prepare('SELECT 1 FROM shared_chats WHERE token = ?').get(token));
    requireDb().prepare('INSERT INTO shared_chats (token, conversation_id, created_at) VALUES (?, ?, ?)')
        .run(token, String(conversationId), Date.now());
    return token;
}

function getSharedChat(token) {
    const row = requireDb().prepare('SELECT conversation_id FROM shared_chats WHERE token = ?').get(String(token || ''));
    return row ? getChat(row.conversation_id) : null;
}

function getShareByConversation(conversationId) {
    const row = requireDb().prepare('SELECT token FROM shared_chats WHERE conversation_id = ?').get(String(conversationId));
    return row ? row.token : null;
}

function deleteShare(conversationId) {
    const result = requireDb().prepare('DELETE FROM shared_chats WHERE conversation_id = ?').run(String(conversationId));
    return result.changes > 0;
}

function safeParse(text, fallback) {
    try { return JSON.parse(text); } catch { return fallback; }
}

module.exports = {
    initialize,
    backupFile,
    importLegacyJson,
    // chats
    upsertChat,
    listChats,
    getChat,
    deleteChat,
    searchChats,
    // artifacts
    listArtifacts,
    searchArtifacts,
    // projects
    searchProjects,
    // settings
    getSetting,
    setSetting,
    allSettings,
    upsertPage,
    getPage,
    deletePage,
    upsertDocument,
    getDocument,
    listDocuments,
    deleteDocument,
    // files (multi-editor workspace)
    listFiles,
    getFile,
    getFilesContent,
    createFile,
    saveFile,
    duplicateFile,
    softDeleteFile,
    restoreFile,
    purgeDeletedFiles,
    listFileVersions,
    getFileVersion,
    restoreFileVersion,
    backupDatabase,
    migrateDocumentsToFiles,
    // memories
    listMemories,
    upsertMemory,
    deleteMemory,
    clearMemories,
    replaceSessionMemories,
    allMemorySessions,
    // mcp
    listMCPServers,
    upsertMCPServer,
    deleteMCPServer,
    mcpServerCount,
    // projects
    upsertProject,
    listProjects,
    deleteProject,
    // shared chats
    createShareToken,
    getSharedChat,
    getShareByConversation,
    deleteShare,
    // test seams
    _dbPathFor: dir => path.join(dir, 'aether.db'),
    _close() { if (db) { db.close(); db = null; } }
};
