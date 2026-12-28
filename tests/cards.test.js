'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCard, cardMarkdown, fetchLinkPreview, safeHttpUrl } = require('../cards-core');

test('recipe normalizes servings, clamps amounts, keeps steps and timers', () => {
    const card = normalizeCard({ type: 'recipe', title: 'Pancakes <script>', servings: 999,
        ingredients: [{ amount: 200, unit: 'g', item: 'Flour' }, { amount: null, unit: 'ml', item: 'Milk <b>' }, { item: '' }],
        steps: ['Mix <everything>', 'Fry'], timers: [{ label: 'Rest', minutes: 15 }, { label: 'bad', minutes: 0 }] });
    assert.equal(card.servings, 50, 'servings clamp');
    assert.equal(card.ingredients.length, 2, 'empty items dropped');
    assert.equal(card.ingredients[1].amount, null);
    assert.equal(card.title, 'Pancakes script', 'HTML stripped');
    assert.equal(card.ingredients[1].item, 'Milk b');
    assert.deepEqual(card.steps, ['1. Mix everything', '2. Fry']);
    assert.equal(card.timers.length, 1, 'zero-minute timers dropped');
    assert.equal(card.timers[0].minutes, 15);
    assert.ok(cardMarkdown(card).startsWith('```recipecard\n'));
});

test('quiz validates questions, options and answer indexes', () => {
    const good = normalizeCard({ type: 'quiz', title: 'Capitals',
        questions: [{ q: 'Capital of France?', options: ['Paris', 'London'], answer: 0 },
            { q: 'Bad', options: ['Only one'], answer: 5 }] });
    assert.equal(good.questions.length, 1, 'invalid question dropped');
    const bad = normalizeCard({ type: 'quiz', questions: [{ q: 'x', options: ['a'], answer: 0 }] });
    assert.match(bad.error, /needs questions/);
});

test('flashcards requires both sides', () => {
    const card = normalizeCard({ type: 'flashcards', cards: [{ front: 'Hola', back: 'Hello' }, { front: 'x' }, { front: 'Gracias', back: 'Thanks' }] });
    assert.equal(card.cards.length, 2, 'card missing a back is dropped');
    assert.match(normalizeCard({ type: 'flashcards', cards: [{ front: 'x' }] }).error, /at least 2/);
});

test('product cards never invent prices or links', () => {
    const card = normalizeCard({ type: 'product', title: 'Laptops', mode: 'carousel',
        products: [
            { name: 'ThinkPad', price: 899.999, currency: 'EUR', link: 'https://store.example/1', notes: ['16 GB RAM'] },
            { name: 'No-data laptop', price: 'unknown', link: 'javascript:alert(1)' }
        ] });
    assert.equal(card.mode, 'carousel');
    assert.equal(card.products[0].price, 900);
    assert.equal(card.products[0].link, 'https://store.example/1');
    assert.equal(card.products[1].price, null, 'unknown price stays null, not invented');
    assert.equal(card.products[1].link, null, 'javascript: link dropped');
});

test('linkpreview builds from the real page head', async () => {
    const fetchImpl = async () => ({ ok: true, text: async () =>
        '<html><head><title>Real Page</title><meta name="description" content="A real description">'
        + '<meta property="og:image" content="https://img.example/og.png"></head></html>' });
    const result = await fetchLinkPreview({ url: 'https://example.com/page', fetchImpl });
    assert.equal(result.title, 'Real Page');
    assert.equal(result.description, 'A real description');
    assert.equal(result.image, 'https://img.example/og.png');
    const bad = await fetchLinkPreview({ url: 'http://insecure.example', fetchImpl });
    assert.match(bad.error, /https/);
});

test('translation and draft cards round-trip with copyable text', () => {
    const translation = normalizeCard({ type: 'translation', from: 'Spanish', to: 'English',
        source: 'Hola, ¿cómo estás?', translated: 'Hello, how are you?' });
    assert.equal(translation.from, 'Spanish');
    assert.ok(cardMarkdown(translation).includes('Hola'));
    const draft = normalizeCard({ type: 'draft', kind: 'email', to: 'boss@example.com', subject: 'Status', body: 'Line 1\nLine 2' });
    assert.equal(draft.kind, 'email');
    assert.ok(draft.body.includes('\n'), 'line breaks preserved');
    assert.match(normalizeCard({ type: 'draft' }).error, /needs body/);
});

test('unknown types and malformed input are rejected', () => {
    assert.match(normalizeCard({ type: 'magic' }).error, /Unknown card type/);
    assert.match(normalizeCard(null).error, /object/);
    assert.match(normalizeCard({ type: 'recipe' }).error, /needs ingredients/);
    assert.equal(safeHttpUrl('https://ok.example/a'), 'https://ok.example/a');
    assert.equal(safeHttpUrl('ftp://nope'), null);
});
