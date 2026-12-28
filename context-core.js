const IMAGE_TOKEN_ESTIMATE = 1024;

function estimateContentTokens(content) {
    if (typeof content === 'string') return content.length / 4;
    if (!Array.isArray(content)) return JSON.stringify(content ?? '').length / 4;

    return content.reduce((tokens, part) => {
        if (part?.type === 'image_url') return tokens + IMAGE_TOKEN_ESTIMATE;
        if (part?.type === 'text' && typeof part.text === 'string') {
            return tokens + part.text.length / 4;
        }
        return tokens + JSON.stringify(part).length / 4;
    }, 0);
}

function estimateMessagesTokens(messages) {
    return messages.reduce((tokens, message) => tokens + estimateContentTokens(message.content), 0);
}

function stripImagesForCondensing(messages) {
    return messages.map(message => {
        if (!Array.isArray(message.content)) return message;
        return {
            ...message,
            content: message.content.map(part => part.type === 'image_url'
                ? { type: 'text', text: '[Image was attached here]' }
                : part)
        };
    });
}

function recentMessagesPreservingLatestImage(messages, count) {
    const start = Math.max(0, messages.length - count);
    let latestImageMessageIndex = -1;
    for (let index = messages.length - 1; index >= 0; index--) {
        const message = messages[index];
        if (message.role === 'user' && Array.isArray(message.content)
            && message.content.some(part => part.type === 'image_url')) {
            latestImageMessageIndex = index;
            break;
        }
    }

    return messages.slice(start).map((message, offset) => {
        const messageIndex = start + offset;
        return messageIndex === latestImageMessageIndex
            ? message
            : stripImagesForCondensing([message])[0];
    });
}

module.exports = {
    estimateContentTokens,
    estimateMessagesTokens,
    recentMessagesPreservingLatestImage,
    stripImagesForCondensing
};
