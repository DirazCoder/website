'use strict';

// InfoCards: renders ```weathercard and ```mapcard fenced blocks in chat.
// Weather comes from Open-Meteo, maps from Leaflet with OpenStreetMap tiles
// (served locally from vendor/). All card data is untrusted JSON: parsed
// defensively and rendered with textContent only.

(function InfoCardsInit() {
    const LEAFLET_URL = 'vendor/leaflet.js';
    let leafletLoading = null;

    function placeholder(type, source) {
        const noun = type === 'weathercard' ? 'weather card' : 'map';
        return '<div class="info-card-block" data-card-type="' + type + '" data-card-src="'
            + String(source).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
            + '" data-card-pending="1"><div class="info-card-status">Loading ' + noun + '…</div></div>';
    }

    function clean(value, max) {
        return String(value ?? '').replace(/[<>]/g, '').slice(0, max);
    }

    function parseCard(source) {
        try {
            const data = JSON.parse(source);
            if (!data || typeof data !== 'object') return null;
            if (data.type === 'weathercard') {
                return {
                    type: 'weathercard',
                    place: clean(data.place, 100),
                    current: {
                        temperature: Math.round(Number(data.current?.temperature) || 0),
                        description: clean(data.current?.description, 60),
                        wind: Math.round(Number(data.current?.wind) || 0),
                        humidity: Math.round(Number(data.current?.humidity) || 0)
                    },
                    days: (Array.isArray(data.days) ? data.days : []).slice(0, 7).map(day => ({
                        date: clean(day?.date, 10),
                        description: clean(day?.description, 60),
                        max: Math.round(Number(day?.max) || 0),
                        min: Math.round(Number(day?.min) || 0)
                    })),
                    attribution: clean(data.attribution, 100) || 'Weather data by Open-Meteo.com'
                };
            }
            if (data.type === 'mapcard') {
                const markers = (Array.isArray(data.markers) ? data.markers : []).slice(0, 10).map(marker => ({
                    lat: Number(marker?.lat), lon: Number(marker?.lon), title: clean(marker?.title, 100)
                })).filter(marker => Number.isFinite(marker.lat) && Number.isFinite(marker.lon)
                    && Math.abs(marker.lat) <= 90 && Math.abs(marker.lon) <= 180);
                if (!markers.length) return null;
                return {
                    type: 'mapcard',
                    label: clean(data.label, 100),
                    markers,
                    attribution: clean(data.attribution, 120) || 'Map data © OpenStreetMap contributors'
                };
            }
            return null;
        } catch { return null; }
    }

    function failCard(block, message) {
        block.replaceChildren();
        const note = document.createElement('div');
        note.className = 'info-card-status';
        note.textContent = message;
        block.appendChild(note);
    }

    function renderWeather(block, card) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');

        const place = document.createElement('div');
        place.className = 'info-card-place';
        place.textContent = card.place;

        const current = document.createElement('div');
        current.className = 'info-card-current';
        const temp = document.createElement('span');
        temp.className = 'info-card-temp';
        temp.textContent = `${card.current.temperature}°C`;
        const desc = document.createElement('span');
        desc.className = 'info-card-desc';
        desc.textContent = card.current.description;
        current.append(temp, desc);

        const meta = document.createElement('div');
        meta.className = 'info-card-meta';
        meta.textContent = `Wind ${card.current.wind} km/h · Humidity ${card.current.humidity}%`;

        const strip = document.createElement('div');
        strip.className = 'info-card-days';
        for (const day of card.days) {
            const cell = document.createElement('div');
            cell.className = 'info-card-day';
            const date = document.createElement('span');
            date.textContent = day.date.slice(5);
            const icon = document.createElement('span');
            icon.className = 'info-card-day-desc';
            icon.textContent = day.description;
            const range = document.createElement('span');
            range.textContent = `${day.min}° / ${day.max}°`;
            cell.append(date, icon, range);
            strip.appendChild(cell);
        }

        const attribution = document.createElement('div');
        attribution.className = 'info-card-attribution';
        attribution.textContent = card.attribution;

        block.append(place, current, meta, strip, attribution);
    }

    function loadLeaflet() {
        if (window.L) return Promise.resolve();
        if (leafletLoading) return leafletLoading;
        leafletLoading = new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = LEAFLET_URL;
            script.onload = () => resolve();
            script.onerror = () => { leafletLoading = null; reject(new Error('Leaflet failed to load')); };
            document.head.appendChild(script);
        });
        return leafletLoading;
    }

    function renderMap(block, card) {
        block.replaceChildren();
        block.removeAttribute('data-card-pending');

        if (card.label) {
            const label = document.createElement('div');
            label.className = 'info-card-place';
            label.textContent = card.label;
            block.appendChild(label);
        }
        const mapHolder = document.createElement('div');
        mapHolder.className = 'info-card-map';
        block.appendChild(mapHolder);

        const attribution = document.createElement('div');
        attribution.className = 'info-card-attribution';
        attribution.textContent = card.attribution;
        block.appendChild(attribution);

        loadLeaflet().then(() => {
            if (!block.isConnected || !window.L) return;
            const map = window.L.map(mapHolder, { scrollWheelZoom: false, attributionControl: true });
            window.L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                maxZoom: 19,
                attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            }).addTo(map);
            const bounds = [];
            for (const marker of card.markers) {
                window.L.marker([marker.lat, marker.lon])
                    .addTo(map)
                    .bindTooltip(marker.title || `${marker.lat}, ${marker.lon}`);
                bounds.push([marker.lat, marker.lon]);
            }
            if (bounds.length > 1) map.fitBounds(bounds, { padding: [20, 20], maxZoom: 13 });
            else map.setView(bounds[0], 12);
        }).catch(() => failCard(block, 'Map could not load.'));
    }

    function hydrate() {
        for (const block of document.querySelectorAll('.info-card-block[data-card-pending]')) {
            const type = block.getAttribute('data-card-type');
            const source = block.getAttribute('data-card-src') || '';
            const card = parseCard(source);
            if (!card) { failCard(block, 'Card data could not be read.'); continue; }
            if (type === 'weathercard') renderWeather(block, card);
            else renderMap(block, card);
        }
    }

    let observer = null;
    function start() {
        if (observer) return;
        let frameQueued = false;
        observer = new MutationObserver(() => {
            if (frameQueued) return;
            frameQueued = true;
            requestAnimationFrame(() => {
                frameQueued = false;
                hydrate();
            });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        hydrate();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', start);
    } else {
        start();
    }

    window.InfoCards = { placeholder, hydrate, parseCard, _loadLeaflet: loadLeaflet };
})();
