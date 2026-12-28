'use strict';

// Card validation for the chat card types (recipe, quiz, flashcards, product,
// link preview, translation, draft). Pure: the make_card tool validates with
// this and hands back a fenced block the model pastes verbatim. All fields are
// untrusted text: cleaned, clamped and HTML-stripped. Prices and links are
// never invented — a product without a price shows "not provided".

const TYPES = ['recipe', 'quiz', 'flashcards', 'product', 'linkpreview', 'translation', 'draft'];

function clean(value, max) {
    return String(value ?? '').replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(value, max, maxLines) {
    return String(value ?? '').replace(/[<>]/g, '').split(/\r?\n/).map(l => l.trim().slice(0, 400)).filter(Boolean).slice(0, maxLines).join('\n').slice(0, max);
}

function safeHttpUrl(value) {
    const url = String(value ?? '').trim();
    return /^https:\/\/[^\s"'<>]+$/.test(url) ? url : null;
}

function numberOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
}

// Models send amounts as 2, "2", "1/2", "2 1/4" or "2½".
const FRACTIONS = { '¼': ' 1/4', '½': ' 1/2', '¾': ' 3/4', '⅓': ' 1/3', '⅔': ' 2/3', '⅛': ' 1/8' };
function parseAmount(value) {
    const text = String(value ?? '').replace(/[¼½¾⅓⅔⅛]/g, c => FRACTIONS[c]).trim();
    const parts = text.match(/^(?:(\d+)\s+)?(\d+)\/(\d+)$/);
    if (!parts) return numberOrNull(value);
    return Number(parts[3]) ? Number(parts[1] || 0) + Number(parts[2]) / Number(parts[3]) : null;
}

function normalizeRecipe(data) {
    const ingredients = (Array.isArray(data.ingredients) ? data.ingredients : []).slice(0, 40).map(item => {
        const amount = parseAmount(item?.amount ?? item?.quantity);
        // An amount that is not a number ("a pinch", "2-3") is kept as text so it never disappears.
        const unparsed = amount === null ? clean(item?.amount ?? item?.quantity, 20) : '';
        return {
            amount,
            unit: clean(`${unparsed} ${item?.unit ?? ''}`, 30),
            item: clean(item?.item || item?.name, 120) || null
        };
    }).filter(item => item.item);
    if (!ingredients.length) return { error: 'A recipe card needs ingredients with names.' };
    return {
        type: 'recipe',
        title: clean(data.title, 100) || 'Recipe',
        servings: Math.min(50, Math.max(1, Math.round(numberOrNull(data.servings) || 1))),
        ingredients,
        steps: (Array.isArray(data.steps) ? data.steps : []).slice(0, 30).map((step, i) => `${i + 1}. ${cleanMultiline(typeof step === 'string' ? step : step?.instruction || step?.text, 600, 3)}`).filter(Boolean),
        timers: (Array.isArray(data.timers) ? data.timers : (Array.isArray(data.steps) ? data.steps : [])
            .map((step, i) => ({ label: `Step ${i + 1}`, minutes: (numberOrNull(step?.timerSeconds) || 0) / 60 }))).slice(0, 10).map(timer => ({
            label: clean(timer?.label, 80) || 'Timer',
            minutes: Math.min(720, Math.max(0, Math.round(numberOrNull(timer?.minutes) || 0)))
        })).filter(timer => timer.minutes > 0)
    };
}

function normalizeQuiz(data) {
    const questions = (Array.isArray(data.questions) ? data.questions : []).slice(0, 30).map(item => {
        const options = (Array.isArray(item?.options) ? item.options : []).slice(0, 6).map(o => clean(o, 160)).filter(Boolean);
        const answer = Math.trunc(numberOrNull(item?.answer) ?? -1);
        if (!clean(item?.q, 300) || options.length < 2 || answer < 0 || answer >= options.length) return null;
        return { q: clean(item.q, 300), options, answer };
    }).filter(Boolean);
    if (questions.length < 1) return { error: 'A quiz card needs questions with 2+ options and a valid answer index.' };
    return { type: 'quiz', title: clean(data.title, 100) || 'Quiz', questions };
}

function normalizeFlashcards(data) {
    const cards = (Array.isArray(data.cards) ? data.cards : []).slice(0, 60).map(item => {
        const front = clean(item?.front, 300);
        const back = clean(item?.back, 300);
        return front && back ? { front, back } : null;
    }).filter(Boolean);
    if (cards.length < 2) return { error: 'A flashcards card needs at least 2 cards with front and back.' };
    return { type: 'flashcards', title: clean(data.title, 100) || 'Flashcards', cards };
}

function normalizeProduct(data) {
    const products = (Array.isArray(data.products) ? data.products : []).slice(0, 8).map(item => {
        const name = clean(item?.name, 120);
        if (!name) return null;
        const link = safeHttpUrl(item?.link);
        const image = safeHttpUrl(item?.image);
        const price = numberOrNull(item?.price);
        return {
            name,
            price: price !== null ? Math.round(price * 100) / 100 : null,
            currency: clean(item?.currency, 8) || null,
            source: clean(item?.source, 80) || null,
            link, image,
            notes: (Array.isArray(item?.notes) ? item.notes : []).slice(0, 6).map(n => clean(n, 120)).filter(Boolean)
        };
    }).filter(Boolean);
    if (products.length < 1) return { error: 'A product card needs at least one product with a name.' };
    return {
        type: 'product',
        title: clean(data.title, 100) || 'Product comparison',
        mode: ['pick', 'carousel', 'compare'].includes(data.mode) ? data.mode : 'compare',
        products
    };
}

function normalizeLinkPreview(data) {
    const url = safeHttpUrl(data.url);
    if (!url) return { error: 'A link preview needs a valid https URL.' };
    return {
        type: 'linkpreview',
        url,
        title: clean(data.title, 140) || url,
        description: cleanMultiline(data.description, 400, 3),
        image: safeHttpUrl(data.image),
        attribution: clean(data.attribution, 100) || null
    };
}

function normalizeTranslation(data) {
    const source = cleanMultiline(data.source, 1500, 20);
    const translated = cleanMultiline(data.translated, 2000, 20);
    if (!source || !translated) return { error: 'A translation card needs source text and its translation.' };
    return {
        type: 'translation',
        from: clean(data.from, 40) || 'Original',
        to: clean(data.to, 40) || 'Translation',
        source, translated
    };
}

function normalizeDraft(data) {
    const body = cleanMultiline(data.body, 4000, 60);
    if (!body) return { error: 'A draft card needs body text.' };
    return {
        type: 'draft',
        kind: data.kind === 'text' ? 'text' : 'email',
        title: clean(data.title, 100) || (data.kind === 'text' ? 'Message draft' : 'Email draft'),
        to: clean(data.to, 120) || null,
        subject: clean(data.subject, 200) || null,
        body
    };
}

const NORMALIZERS = {
    recipe: normalizeRecipe, quiz: normalizeQuiz, flashcards: normalizeFlashcards,
    product: normalizeProduct, linkpreview: normalizeLinkPreview,
    translation: normalizeTranslation, draft: normalizeDraft
};

function normalizeCard(raw) {
    const source = raw && typeof raw === 'object' ? raw : null;
    if (!source) return { error: 'Card must be an object.' };
    // Small models often leave out type, so work it out from the fields that are there.
    const type = clean(source.type, 20)
        || (source.ingredients ? 'recipe' : source.questions ? 'quiz' : source.cards ? 'flashcards' : source.products ? 'product' : '');
    if (!NORMALIZERS[type]) return { error: `Unknown card type "${type}". Valid: ${TYPES.join(', ')}.` };
    return NORMALIZERS[type](source);
}

// The fenced block the model pastes verbatim.
function cardMarkdown(card) {
    const block = { ...card };
    return '```' + card.type + 'card\n' + JSON.stringify(block) + '\n```';
}

// Link preview enrichment: read the page head server-side.
async function fetchLinkPreview({ url, fetchImpl = null, timeoutMs = 8000 }) {
    const target = safeHttpUrl(url);
    if (!target) return { error: 'Link preview needs a valid https URL.' };
    const fetcher = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) return { error: 'Link preview is not available (no fetch).' };
    try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let response;
        try {
            response = await fetcher(target, { signal: controller.signal, headers: { 'User-Agent': 'Aether/1.0 (educational sandbox)' } });
        } finally {
            clearTimeout(timer);
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const html = (await response.text()).slice(0, 200 * 1024);
        const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim().slice(0, 140) || '';
        const description = (html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1]
            || html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)?.[1]
            || '').replace(/\s+/g, ' ').trim().slice(0, 400);
        const image = safeHttpUrl(html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/i)?.[1]);
        return { url: target, title: title || null, description, image };
    } catch (error) {
        return { error: `Link preview failed: ${error.message}` };
    }
}

module.exports = { normalizeCard, cardMarkdown, fetchLinkPreview, TYPES, clean, safeHttpUrl };
