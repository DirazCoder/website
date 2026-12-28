const MAX_LCS_CELLS = 1_000_000;
const MAX_PREVIEW_LINES = 200;
const MAX_PREVIEW_CHARS = 12_000;

function splitLines(content) {
    const lines = String(content ?? '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    if (lines.at(-1) === '') lines.pop();
    return lines;
}

function createLineDiff(before, after) {
    const oldLines = splitLines(before);
    const newLines = splitLines(after);
    let prefix = 0;
    while (prefix < oldLines.length && prefix < newLines.length
        && oldLines[prefix] === newLines[prefix]) prefix++;

    let suffix = 0;
    while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
        && oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]) suffix++;

    const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix);
    const newMiddle = newLines.slice(prefix, newLines.length - suffix);
    const changes = [];
    let added = 0;
    let removed = 0;
    let previewChars = 0;
    let truncated = false;

    const record = (type, line, lineNumber) => {
        if (type === 'added') added++;
        else removed++;

        if (changes.length >= MAX_PREVIEW_LINES || previewChars + line.length > MAX_PREVIEW_CHARS) {
            truncated = true;
            return;
        }
        changes.push({ type, line, lineNumber });
        previewChars += line.length;
    };

    if (oldMiddle.length * newMiddle.length > MAX_LCS_CELLS) {
        oldMiddle.forEach((line, index) => record('removed', line, prefix + index + 1));
        newMiddle.forEach((line, index) => record('added', line, prefix + index + 1));
        truncated ||= oldMiddle.length + newMiddle.length > changes.length;
        return { added, removed, changes, truncated };
    }

    const rows = new Array(oldMiddle.length + 1);
    rows[oldMiddle.length] = new Uint32Array(newMiddle.length + 1);
    for (let oldIndex = oldMiddle.length - 1; oldIndex >= 0; oldIndex--) {
        const row = new Uint32Array(newMiddle.length + 1);
        const nextRow = rows[oldIndex + 1];
        for (let newIndex = newMiddle.length - 1; newIndex >= 0; newIndex--) {
            row[newIndex] = oldMiddle[oldIndex] === newMiddle[newIndex]
                ? nextRow[newIndex + 1] + 1
                : Math.max(nextRow[newIndex], row[newIndex + 1]);
        }
        rows[oldIndex] = row;
    }

    let oldIndex = 0;
    let newIndex = 0;
    while (oldIndex < oldMiddle.length && newIndex < newMiddle.length) {
        if (oldMiddle[oldIndex] === newMiddle[newIndex]) {
            oldIndex++;
            newIndex++;
        } else if (rows[oldIndex + 1][newIndex] >= rows[oldIndex][newIndex + 1]) {
            record('removed', oldMiddle[oldIndex], prefix + oldIndex + 1);
            oldIndex++;
        } else {
            record('added', newMiddle[newIndex], prefix + newIndex + 1);
            newIndex++;
        }
    }
    while (oldIndex < oldMiddle.length) {
        record('removed', oldMiddle[oldIndex], prefix + oldIndex + 1);
        oldIndex++;
    }
    while (newIndex < newMiddle.length) {
        record('added', newMiddle[newIndex], prefix + newIndex + 1);
        newIndex++;
    }

    return { added, removed, changes, truncated };
}

module.exports = { createLineDiff };
