'use strict';

// Chat cards: recipe (servings stepper, timers), quiz, flashcards, product
// compare/pick, link preview, translation, draft. Rendered from fenced
// ```type+card blocks produced by the make_card tool. All data is untrusted
// JSON: parsed defensively, rendered with textContent only.

(function CardsInit() {
    const FENCEABLE = ['recipecard', 'quizcard', 'flashcardscard', 'productcard', 'linkpreviewcard', 'translationcard', 'draftcard'];

    function placeholder(type, source) {
        return '<div class="info-card-block chat-card" data-card-type="' + type + '" data-card-src="'
            + String(source).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
            + '" data-card-pending="1"><div class="info-card-status">Loading card…</div></div>';
    }

    function clean(value, max) {
        return String(value ?? '').replace(/[<>]/g, '').slice(0, max);
    }

    function parseCard(type, source) {
        try {
            const data = JSON.parse(source);
            if (!data || typeof data !== 'object') return null;
            return data;
        } catch { return null; }
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    // ── Recipe ────────────────────────────────────────────────────────────────

    function renderRecipe(block, data) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');
        const baseServings = Math.max(1, Math.round(Number(data.servings) || 1));
        let servings = baseServings;

        const header = el('div', 'recipe-header');
        const stepper = el('div', 'card-stepper');
        const minus = el('button', 'card-step-btn', '−');
        const count = el('span', 'card-step-count');
        const plus = el('button', 'card-step-btn', '+');
        minus.setAttribute('aria-label', 'Fewer servings');
        plus.setAttribute('aria-label', 'More servings');
        stepper.append(minus, count, plus);
        header.append(el('div', 'recipe-title', clean(data.title, 100)), stepper);

        const list = el('ul', 'card-ingredients');
        const ingredients = (Array.isArray(data.ingredients) ? data.ingredients : []).slice(0, 40);
        const FRACTIONS = [[0.125, '⅛'], [0.25, '¼'], [0.333, '⅓'], [0.5, '½'], [0.667, '⅔'], [0.75, '¾']];
        const pretty = value => {
            const whole = Math.floor(value);
            const match = FRACTIONS.find(([size]) => Math.abs(value - whole - size) < 0.01);
            return match ? `${whole || ''}${match[1]}` : String(Math.round(value * 100) / 100);
        };
        const render = () => {
            count.textContent = `${servings} serving${servings === 1 ? '' : 's'}`;
            list.replaceChildren();
            for (const ing of ingredients) {
                const amount = ing.amount === null || ing.amount === undefined ? '' : pretty(Number(ing.amount) * servings / baseServings);
                const line = el('li', 'card-ingredient');
                line.append(el('span', 'recipe-amount', `${amount} ${clean(ing.unit, 30)}`.trim()), el('span', '', clean(ing.item, 120)));
                list.appendChild(line);
            }
        };
        render();
        minus.addEventListener('click', () => { servings = Math.max(1, servings - 1); render(); });
        plus.addEventListener('click', () => { servings = Math.min(50, servings + 1); render(); });

        const steps = el('ol', 'card-steps');
        for (const step of (Array.isArray(data.steps) ? data.steps : []).slice(0, 30)) {
            // The list numbers itself, so drop the "1. " the validator adds.
            steps.appendChild(el('li', 'card-step-text', clean(step, 600).replace(/^\d+\.\s+/, '')));
        }

        const timers = el('div', 'card-timers');
        for (const timer of (Array.isArray(data.timers) ? data.timers : []).slice(0, 10)) {
            const minutes = Math.max(0, Math.round(Number(timer.minutes) || 0));
            if (!minutes) continue;
            const button = el('button', 'card-timer-btn', `${clean(timer.label, 80)} · ${minutes} min`);
            let interval = null, left = minutes * 60;
            button.addEventListener('click', () => {
                if (interval) return;
                button.classList.add('running');
                interval = setInterval(() => {
                    left -= 1;
                    const mm = String(Math.floor(left / 60)).padStart(2, '0');
                    const ss = String(left % 60).padStart(2, '0');
                    button.textContent = `${clean(timer.label, 80)} · ${mm}:${ss}`;
                    if (left <= 0) {
                        clearInterval(interval);
                        interval = null;
                        button.classList.remove('running');
                        button.classList.add('done');
                        button.textContent = `${clean(timer.label, 80)} · done ✓`;
                    }
                }, 1000);
            });
            timers.appendChild(button);
        }

        block.append(header, el('div', 'recipe-heading', 'Ingredients'), list, el('div', 'recipe-heading', 'Method'), steps, timers);
    }

    // ── Quiz ──────────────────────────────────────────────────────────────────

    function renderQuiz(block, data) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');
        const questions = (Array.isArray(data.questions) ? data.questions : []).slice(0, 30)
            .filter(q => q && Array.isArray(q.options) && q.options.length >= 2);
        let index = 0, score = 0;

        const title = el('div', 'info-card-place', clean(data.title, 100));
        const holder = el('div');

        const showQuestion = () => {
            holder.replaceChildren();
            if (index >= questions.length) {
                holder.appendChild(el('div', 'card-quiz-score',
                    `Score: ${score} / ${questions.length}`));
                const restart = el('button', 'card-timer-btn', 'Restart');
                restart.addEventListener('click', () => { index = 0; score = 0; showQuestion(); });
                holder.appendChild(restart);
                return;
            }
            const q = questions[index];
            holder.appendChild(el('div', 'card-quiz-count', `Question ${index + 1} of ${questions.length}`));
            holder.appendChild(el('div', 'card-quiz-q', clean(q.q, 300)));
            for (const [i, option] of q.options.slice(0, 6).entries()) {
                const optionBtn = el('button', 'card-quiz-option', clean(option, 160));
                optionBtn.addEventListener('click', () => {
                    const correct = i === Number(q.answer);
                    if (correct) score += 1;
                    optionBtn.classList.add(correct ? 'correct' : 'wrong');
                    for (const sibling of holder.querySelectorAll('.card-quiz-option')) {
                        sibling.disabled = true;
                        if (sibling !== optionBtn) sibling.classList.add('dim');
                    }
                    index += 1;
                    setTimeout(showQuestion, 700);
                });
                holder.appendChild(optionBtn);
            }
        };
        showQuestion();
        block.append(title, holder);
    }

    // ── Flashcards ────────────────────────────────────────────────────────────

    function renderFlashcards(block, data) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');
        const cards = (Array.isArray(data.cards) ? data.cards : []).slice(0, 60)
            .filter(c => c && c.front && c.back);
        let index = 0, flipped = false;

        const title = el('div', 'info-card-place', clean(data.title, 100));
        const flipper = el('button', 'card-flip');
        const counter = el('div', 'card-quiz-count');
        const controls = el('div', 'card-stepper');
        const prev = el('button', 'card-step-btn', '‹ Prev');
        const next = el('button', 'card-step-btn', 'Next ›');
        controls.append(prev, next);

        const show = () => {
            flipped = false;
            flipper.className = 'card-flip';
            flipper.textContent = clean(cards[index].front, 300);
            counter.textContent = `${index + 1} / ${cards.length}`;
        };
        flipper.addEventListener('click', () => {
            flipped = !flipped;
            flipper.classList.toggle('flipped', flipped);
            flipper.textContent = flipped ? clean(cards[index].back, 300) : clean(cards[index].front, 300);
        });
        prev.addEventListener('click', () => { if (index > 0) { index -= 1; show(); } });
        next.addEventListener('click', () => { if (index < cards.length - 1) { index += 1; show(); } });
        show();
        block.append(title, counter, flipper, controls);
    }

    // ── Product ───────────────────────────────────────────────────────────────

    function renderProduct(block, data) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');
        const products = (Array.isArray(data.products) ? data.products : []).slice(0, 8);
        const title = el('div', 'info-card-place', clean(data.title, 100));
        const grid = el('div', 'card-product-grid');
        for (const product of products) {
            const cell = el('div', 'card-product');
            cell.appendChild(el('div', 'card-product-name', clean(product.name, 120)));
            const price = Number.isFinite(Number(product.price)) && product.price !== null
                ? `${product.price} ${clean(product.currency, 8) || ''}`.trim()
                : 'Price not provided';
            cell.appendChild(el('div', 'card-product-price', price));
            for (const note of (Array.isArray(product.notes) ? product.notes : []).slice(0, 6)) {
                cell.appendChild(el('div', 'card-product-note', '· ' + clean(note, 120)));
            }
            const link = typeof product.link === 'string' && /^https:\/\//.test(product.link) ? product.link : null;
            if (link) {
                const anchor = document.createElement('a');
                anchor.href = link;
                anchor.textContent = clean(product.source, 80) || 'Source link';
                anchor.target = '_blank';
                anchor.rel = 'noopener noreferrer';
                anchor.className = 'card-product-link';
                cell.appendChild(anchor);
            } else {
                cell.appendChild(el('div', 'card-product-note', product.source ? 'Source: ' + clean(product.source, 80) : 'No source link'));
            }
            grid.appendChild(cell);
        }
        block.append(title, grid);
    }

    // ── Link preview / translation / draft ─────────────────────────────────────

    function renderLinkPreview(block, data) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');
        const anchor = document.createElement('a');
        const url = typeof data.url === 'string' && /^https:\/\//.test(data.url) ? data.url : '#';
        anchor.href = url;
        anchor.target = '_blank';
        anchor.rel = 'noopener noreferrer';
        anchor.className = 'card-link-preview';
        const title = el('div', 'card-product-name', clean(data.title, 140) || url);
        const description = el('div', 'card-product-note', clean(data.description, 400) || 'No description.');
        const urlLine = el('div', 'card-product-note', url);
        anchor.append(title, description, urlLine);
        block.appendChild(anchor);
    }

    function renderTranslation(block, data) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');
        const head = el('div', 'info-card-place', `${clean(data.from, 40)} → ${clean(data.to, 40)}`);
        const source = el('div', 'card-translate-src', clean(data.source, 1500));
        const translated = el('div', 'card-translate-out', clean(data.translated, 2000));
        const copy = el('button', 'card-timer-btn', 'Copy translation');
        copy.addEventListener('click', () => {
            navigator.clipboard?.writeText(String(data.translated || '')).then(() => { copy.textContent = 'Copied ✓'; });
        });
        block.append(head, source, translated, copy);
    }

    function renderDraft(block, data) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');
        const title = el('div', 'info-card-place', clean(data.title, 100) || 'Draft');
        const meta = el('div', 'card-product-note',
            [data.to ? 'To: ' + clean(data.to, 120) : null, data.subject ? 'Subject: ' + clean(data.subject, 200) : null]
                .filter(Boolean).join(' · ') || (data.kind === 'text' ? 'Message draft' : 'Email draft'));
        const body = el('div', 'card-draft-body', clean(data.body, 4000));
        const copy = el('button', 'card-timer-btn', 'Copy draft');
        copy.addEventListener('click', () => {
            navigator.clipboard?.writeText(String(data.body || '')).then(() => { copy.textContent = 'Copied ✓'; });
        });
        block.append(title, meta, body, copy);
    }

    const RENDERERS = {
        recipecard: renderRecipe, quizcard: renderQuiz, flashcardscard: renderFlashcards,
        productcard: renderProduct, linkpreviewcard: renderLinkPreview,
        translationcard: renderTranslation, draftcard: renderDraft
    };

    function hydrate() {
        for (const block of document.querySelectorAll('.chat-card[data-card-pending]')) {
            const type = block.getAttribute('data-card-type');
            const source = block.getAttribute('data-card-src') || '';
            const data = parseCard(type, source);
            if (!data || !RENDERERS[type]) {
                block.replaceChildren();
                block.appendChild(el('div', 'info-card-status', 'Card data could not be read.'));
                block.removeAttribute('data-card-pending');
                continue;
            }
            try {
                RENDERERS[type](block, data);
            } catch {
                block.replaceChildren();
                block.appendChild(el('div', 'info-card-status', 'Card could not be rendered.'));
                block.removeAttribute('data-card-pending');
            }
        }
    }

    let observer = null;
    function start() {
        if (observer) return;
        let frameQueued = false;
        observer = new MutationObserver(() => {
            if (frameQueued) return;
            frameQueued = true;
            requestAnimationFrame(() => { frameQueued = false; hydrate(); });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        hydrate();
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();

    window.Cards = { placeholder, hydrate, FENCEABLE };
})();
