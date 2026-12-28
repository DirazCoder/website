'use strict';

function replaceExact(content, oldString, newString, replaceAll = false) {
    if (typeof oldString !== 'string' || !oldString) return { ok: false, reason: 'empty_old_string', count: 0 };
    if (typeof newString !== 'string') return { ok: false, reason: 'invalid_new_string', count: 0 };
    if (oldString === newString) return { ok: false, reason: 'unchanged', count: 0 };
    if (typeof content !== 'string') return { ok: false, reason: 'invalid_content', count: 0 };

    let count = 0;
    let index = 0;
    while ((index = content.indexOf(oldString, index)) !== -1) {
        count++;
        index += oldString.length;
    }
    if (count === 0) return { ok: false, reason: 'no_match', count: 0 };
    if (count > 1 && !replaceAll) return { ok: false, reason: 'multiple_matches', count };

    let out = '';
    let cursor = 0;
    if (replaceAll) {
        index = 0;
        while ((index = content.indexOf(oldString, cursor)) !== -1) {
            out += content.slice(cursor, index) + newString;
            cursor = index + oldString.length;
        }
        out += content.slice(cursor);
    } else {
        index = content.indexOf(oldString);
        out = content.slice(0, index) + newString + content.slice(index + oldString.length);
    }
    return { ok: true, content: out, count };
}

module.exports = { replaceExact };
