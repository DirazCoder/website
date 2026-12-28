(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    if (root) root.ArtifactCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const ARTIFACT_OPEN = '<artifact';
    const EDIT_OPEN = '<artifact-edit';
    const ARTIFACT_CLOSE = '</artifact>';
    const EDIT_CLOSE = '</artifact-edit>';
    const TYPES = new Set(['html', 'markdown', 'svg', 'mermaid', 'code']);

    function parseAttributes(source) {
        const attrs = {};
        let i = source.search(/\s/);
        if (i < 0) return attrs;
        while (i < source.length) {
            while (/\s/.test(source[i] || '')) i++;
            const start = i;
            while (i < source.length && !/[\s=]/.test(source[i])) i++;
            if (i === start) break;
            const name = source.slice(start, i);
            while (/\s/.test(source[i] || '')) i++;
            if (source[i] !== '=') continue;
            i++;
            while (/\s/.test(source[i] || '')) i++;
            let value = '';
            if (source[i] === '"' || source[i] === "'") {
                const quote = source[i++];
                const valueStart = i;
                while (i < source.length && source[i] !== quote) i++;
                value = source.slice(valueStart, i);
                if (source[i] === quote) i++;
            } else {
                const valueStart = i;
                while (i < source.length && !/\s/.test(source[i])) i++;
                value = source.slice(valueStart, i);
            }
            attrs[name] = decodeXmlEntities(value);
        }
        return attrs;
    }

    function tagEnd(source) {
        let quote = '';
        for (let i = 0; i < source.length; i++) {
            const char = source[i];
            if (quote) {
                if (char === quote) quote = '';
            } else if (char === '"' || char === "'") {
                quote = char;
            } else if (char === '>') {
                return i;
            }
        }
        return -1;
    }

    function longestSuffixPrefix(source, marker) {
        const max = Math.min(source.length, marker.length - 1);
        for (let length = max; length > 0; length--) {
            if (source.endsWith(marker.slice(0, length))) return length;
        }
        return 0;
    }

    function readInner(source, tag, from) {
        const startTag = `<${tag}>`;
        const endTag = `</${tag}>`;
        const start = source.indexOf(startTag, from);
        if (start < 0) return null;
        const end = source.indexOf(endTag, start + startTag.length);
        if (end < 0) return null;
        return { value: source.slice(start + startTag.length, end), end: end + endTag.length };
    }

    function decodeXmlEntities(value) {
        return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, entity) => {
            if (entity === 'amp') return '&';
            if (entity === 'lt') return '<';
            if (entity === 'gt') return '>';
            if (entity === 'quot') return '"';
            if (entity === 'apos') return "'";
            const code = entity[1].toLowerCase() === 'x'
                ? parseInt(entity.slice(2), 16)
                : parseInt(entity.slice(1), 10);
            return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match;
        });
    }

    function parseEditOperations(source) {
        const operations = [];
        let cursor = 0;
        while (true) {
            const start = source.indexOf('<replace>', cursor);
            if (start < 0) break;
            const end = source.indexOf('</replace>', start + 9);
            if (end < 0) return [];
            const oldValue = readInner(source, 'old', start + 9);
            const newValue = oldValue && readInner(source, 'new', oldValue.end);
            if (!oldValue || !newValue || newValue.end > end) return [];
            operations.push({
                old: decodeXmlEntities(oldValue.value),
                replacement: decodeXmlEntities(newValue.value)
            });
            cursor = end + 10;
        }
        return operations;
    }

    function countOccurrences(source, needle) {
        if (!needle) return 0;
        let count = 0;
        let cursor = 0;
        while ((cursor = source.indexOf(needle, cursor)) !== -1) {
            count++;
            cursor++;
        }
        return count;
    }

    class ArtifactStreamParser {
        constructor() {
            this.pending = '';
            this.mode = 'text';
            this.block = null;
            this.generatedId = 0;
        }

        feed(chunk) {
            this.pending += chunk;
            const result = { text: '', events: [], edits: [] };
            this._process(result);
            return result;
        }

        _process(result) {
            while (this.pending) {
                if (this.mode === 'artifact' || this.mode === 'edit') {
                    const closing = this.mode === 'artifact' ? ARTIFACT_CLOSE : EDIT_CLOSE;
                    const end = this.pending.indexOf(closing);
                    if (end >= 0) {
                        this._appendBlockContent(this.pending.slice(0, end), result);
                        this.pending = this.pending.slice(end + closing.length);
                        if (this.mode === 'artifact') {
                            result.events.push({ type: 'artifact-complete', artifact: this.block });
                        } else {
                            result.edits.push({
                                id: this.block.id,
                                operations: parseEditOperations(this.block.content)
                            });
                        }
                        this.mode = 'text';
                        this.block = null;
                        continue;
                    }
                    const keep = longestSuffixPrefix(this.pending, closing);
                    this._appendBlockContent(this.pending.slice(0, this.pending.length - keep), result);
                    this.pending = this.pending.slice(this.pending.length - keep);
                    return;
                }

                const editAt = this.pending.indexOf(EDIT_OPEN);
                const artifactAt = this.pending.indexOf(ARTIFACT_OPEN);
                let at = -1;
                let isEdit = false;
                if (editAt >= 0 && (artifactAt < 0 || editAt <= artifactAt)) {
                    at = editAt;
                    isEdit = true;
                } else if (artifactAt >= 0) {
                    at = artifactAt;
                }
                if (at < 0) {
                    const keep = Math.max(
                        longestSuffixPrefix(this.pending, ARTIFACT_OPEN),
                        longestSuffixPrefix(this.pending, EDIT_OPEN)
                    );
                    result.text += this.pending.slice(0, this.pending.length - keep);
                    this.pending = this.pending.slice(this.pending.length - keep);
                    return;
                }
                if (at > 0) {
                    result.text += this.pending.slice(0, at);
                    this.pending = this.pending.slice(at);
                }
                const end = tagEnd(this.pending);
                if (end < 0) {
                    if (this.pending.length > 8192) {
                        result.text += this.pending[0];
                        this.pending = this.pending.slice(1);
                        continue;
                    }
                    return;
                }
                const rawTag = this.pending.slice(0, end + 1);
                const nameMatch = /^<([a-z-]+)/.exec(rawTag);
                const expected = isEdit ? 'artifact-edit' : 'artifact';
                if (!nameMatch || nameMatch[1] !== expected) {
                    result.text += this.pending[0];
                    this.pending = this.pending.slice(1);
                    continue;
                }
                const attrs = parseAttributes(rawTag.slice(nameMatch[0].length, -1));
                this.pending = this.pending.slice(end + 1);
                this.block = isEdit
                    ? { id: attrs.id || '', content: '' }
                    : {
                        id: attrs.id || `artifact-${++this.generatedId}`,
                        type: attrs.type || 'code',
                        title: attrs.title || attrs.id || 'Untitled artifact',
                        language: attrs.language || '',
                        content: ''
                    };
                this.mode = isEdit ? 'edit' : 'artifact';
                if (!isEdit) result.events.push({ type: 'artifact-start', artifact: this.block });
            }
        }

        _appendBlockContent(content, result) {
            if (!content) return;
            this.block.content += content;
            if (this.mode === 'artifact') {
                result.events.push({ type: 'artifact-update', artifact: this.block });
            }
        }

        finish() {
            const result = { text: '', events: [], edits: [], failed: false };
            if (this.mode === 'artifact') {
                result.failed = true;
                result.events.push({ type: 'artifact-discarded', artifact: this.block });
            } else if (this.mode === 'edit') {
                result.failed = true;
            } else {
                result.text = this.pending;
            }
            this.pending = '';
            this.mode = 'text';
            this.block = null;
            return result;
        }
    }

    class ArtifactStore {
        constructor(versions = []) {
            this.versions = Array.isArray(versions) ? versions.filter(version =>
                version && typeof version === 'object'
                && typeof version.conversationId === 'string'
                && typeof version.artifactId === 'string'
            ).map(version => ({ ...version })) : [];
        }

        latest(conversationId, artifactId) {
            for (let i = this.versions.length - 1; i >= 0; i--) {
                const version = this.versions[i];
                if (version.conversationId === conversationId && version.artifactId === artifactId) return version;
            }
            return null;
        }

        add(conversationId, artifactId, type, title, content, source, language = '', responseId = null) {
            const previous = this.latest(conversationId, artifactId);
            const version = {
                conversationId,
                artifactId,
                version: previous ? previous.version + 1 : 1,
                type,
                language,
                responseId,
                title,
                content,
                createdAt: new Date().toISOString(),
                source
            };
            this.versions.push(version);
            return version;
        }

        applyEdit(conversationId, edit, responseId = null) {
            if (!edit || typeof edit.id !== 'string' || !Array.isArray(edit.operations)) {
                return { ok: false, reason: 'no_match' };
            }
            const latest = this.latest(conversationId, edit.id);
            if (!latest || !edit.operations.length) return { ok: false, reason: 'no_match' };
            let content = latest.content;
            for (const operation of edit.operations) {
                if (!operation.old) return { ok: false, reason: 'no_match' };
                const matches = countOccurrences(content, operation.old);
                if (matches !== 1) return { ok: false, reason: matches === 0 ? 'no_match' : 'multiple_matches' };
                const at = content.indexOf(operation.old);
                content = content.slice(0, at) + operation.replacement + content.slice(at + operation.old.length);
            }
            return {
                ok: true,
                version: this.add(
                    conversationId, edit.id, latest.type, latest.title, content, 'model',
                    latest.language || '', responseId
                )
            };
        }

        removeResponses(conversationId, responseIds, legacyArtifactIds = []) {
            const responses = new Set(responseIds);
            const legacyArtifacts = new Set(legacyArtifactIds);
            const previousLength = this.versions.length;
            this.versions = this.versions.filter(version => {
                if (version.conversationId !== conversationId) return true;
                if (version.responseId && responses.has(version.responseId)) return false;
                return !(version.responseId == null && version.source === 'model' && legacyArtifacts.has(version.artifactId));
            });
            return previousLength - this.versions.length;
        }

        latestForConversation(conversationId) {
            const latest = new Map();
            for (let i = this.versions.length - 1; i >= 0; i--) {
                const version = this.versions[i];
                if (version.conversationId === conversationId && !latest.has(version.artifactId)) {
                    latest.set(version.artifactId, version);
                }
            }
            return [...latest.values()];
        }

        context(conversationId, maxChars = 12000) {
            const versions = this.latestForConversation(conversationId)
                .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
            const included = [];
            let size = 0;
            for (const item of versions) {
                const escapeAttribute = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                const block = `<artifact id="${escapeAttribute(item.artifactId)}" version="${item.version}" type="${escapeAttribute(item.type)}" title="${escapeAttribute(item.title)}">${item.content}</artifact>`;
                if (size + block.length > maxChars) break;
                included.push({ item, block });
                size += block.length;
            }
            const omitted = versions.length - included.length;
            const note = omitted ? `\n<!-- Omitted ${omitted} artifact(s) to fit the context budget; content was not truncated. -->` : '';
            return `<current-artifacts>\n${included.reverse().map(entry => entry.block).join('\n')}${note}\n</current-artifacts>`;
        }
    }

    return { ArtifactStreamParser, ArtifactStore, parseEditOperations, countOccurrences, TYPES };
});
