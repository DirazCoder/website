const test = require('node:test');
const assert = require('node:assert/strict');
const {
    estimateMessagesTokens,
    recentMessagesPreservingLatestImage
} = require('../context-core');

test('image token estimates do not scale with base64 payload size', () => {
    const small = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,abc' } }] }];
    const large = [{ role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${'a'.repeat(500_000)}` } }] }];
    const textAndImage = [{
        role: 'user',
        content: [{ type: 'text', text: 'four' }, large[0].content[0]]
    }];

    assert.equal(estimateMessagesTokens(small), estimateMessagesTokens(large));
    assert.equal(estimateMessagesTokens(large), 1024);
    assert.equal(estimateMessagesTokens(textAndImage), 1025);
});

test('recent condensation context preserves only the latest user image', () => {
    const firstImage = { type: 'image_url', image_url: { url: 'data:image/png;base64,old' } };
    const latestImage = { type: 'image_url', image_url: { url: 'data:image/png;base64,current' } };
    const messages = [
        { role: 'user', content: [{ type: 'text', text: 'first' }, firstImage] },
        { role: 'assistant', content: 'older reply' },
        { role: 'user', content: [{ type: 'text', text: 'current' }, latestImage] },
        { role: 'assistant', content: 'current reply' }
    ];

    const recent = recentMessagesPreservingLatestImage(messages, 4);

    assert.deepEqual(recent[0].content[1], { type: 'text', text: '[Image was attached here]' });
    assert.equal(recent[2], messages[2]);
    assert.deepEqual(recent[2].content[1], latestImage);
    assert.equal(messages[0].content[1], firstImage);
});
