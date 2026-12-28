'use strict';

function extractMemoryFromMessage(message) {
    if (typeof message !== 'string') return null;
    const clean = message.replace(/\[File:[^\]]+\]\s*```[\s\S]*?```/g, '').replace(/\[File:[^\]]+\]/g, '').trim();
    if (!clean) return null;
    const sentences = clean.split(/(?<=[.!?])\s+|[\r\n]+/);
    for (const sentence of sentences) {
        const match = sentence.match(/^(?:please\s+)?remember\s+(?:(?:that)\s+)?(.+?)[.!?]?$/i)
            || sentence.match(/^save\s+this:\s*(.+?)[.!?]?$/i)
            || sentence.match(/^don't\s+forget\s*(?::|that)?\s*(.+?)[.!?]?$/i);
        if (!match) continue;
        const content = match[1].trim();
        if (content.length > 3 && content.length < 300) return content;
    }
    return null;
}

module.exports = { extractMemoryFromMessage };
