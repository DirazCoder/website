'use strict';
// The list lives only in server settings, where server.js reads it on each chat request.
window.addEventListener('load', async () => {
    const byId = id => document.getElementById(id);
    const selector = byId('model-selector');
    const dropdown = byId('model-pill-dropdown');
    const status = byId('custom-model-status');
    let models = [];

    function render() {
        document.querySelectorAll('[data-custom-model]').forEach(node => node.remove());
        byId('custom-model-list').replaceChildren();
        for (const model of models) {
            const option = new Option(model.name, model.key);
            option.dataset.customModel = '';
            selector.add(option);

            const quick = document.createElement('button');
            quick.type = 'button';
            quick.role = 'menuitem';
            quick.dataset.customModel = '';
            quick.className = 'w-full text-left text-[10px] px-2 py-1.5 text-gray-300 hover:text-cyan-400 rounded';
            quick.textContent = model.name;
            quick.addEventListener('click', () => {
                select(model.key);
                dropdown.classList.add('hidden');
                byId('active-model-pill').setAttribute('aria-expanded', 'false');
            });
            dropdown.append(quick);

            const row = document.createElement('li');
            row.className = 'profile-row';
            row.textContent = `${model.name} (${model.modelId})`;
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = 'Remove';
            remove.addEventListener('click', async () => {
                const wasSelected = selector.value === model.key;
                if (!await save(models.filter(other => other.key !== model.key))) return;
                if (wasSelected) select('gemini');
            });
            row.append(remove);
            byId('custom-model-list').append(row);
        }
    }

    function select(key) {
        selector.value = key;
        selector.dispatchEvent(new Event('change'));
    }

    async function save(next) {
        try {
            const response = await fetch('/api/store/settings', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ key: 'aether-custom-models', value: next })
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
        } catch (error) {
            status.textContent = `Could not save: ${error.message}`;
            return false;
        }
        const current = selector.value;
        models = next;
        render();
        selector.value = current;
        status.textContent = '';
        return true;
    }

    try {
        const response = await fetch('/api/store/settings');
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const saved = (await response.json()).settings['aether-custom-models'];
        if (Array.isArray(saved)) models = saved;
    } catch (error) {
        // Leave Add disabled: saving over a list we could not read would erase it.
        status.textContent = `Could not load custom models: ${error.message}`;
        byId('custom-model-add').disabled = true;
        return;
    }
    render();
    const remembered = localStorage.getItem('aether-model');
    if (models.some(model => model.key === remembered)) select(remembered);

    byId('custom-model-add').addEventListener('click', async () => {
        const name = byId('custom-model-name').value.trim();
        const modelId = byId('custom-model-id').value.trim();
        if (!name || !/^[\w./:-]{1,128}$/.test(modelId)) {
            status.textContent = 'Enter a name and a model ID without spaces.';
            return;
        }
        const model = { key: `custom-${Date.now().toString(36)}`, name, modelId, provider: byId('custom-model-provider').value };
        if (!await save([...models, model])) return;
        byId('custom-model-name').value = byId('custom-model-id').value = '';
        select(model.key);
    });
});
