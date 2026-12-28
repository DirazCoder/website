'use strict';

// Weather + places via Open-Meteo (geocoding + forecast). Pure mapping plus a
// fetch-injectable orchestrator; card markdown uses fenced blocks the chat's
// renderer turns into cards. All text from the APIs is untrusted: cleaned
// before it reaches the model or the card renderer.

// WMO weather interpretation codes used by Open-Meteo.
const WMO = {
    0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
    45: 'Fog', 48: 'Depositing rime fog',
    51: 'Light drizzle', 53: 'Moderate drizzle', 55: 'Dense drizzle',
    56: 'Light freezing drizzle', 57: 'Dense freezing drizzle',
    61: 'Slight rain', 63: 'Moderate rain', 65: 'Heavy rain',
    66: 'Light freezing rain', 67: 'Heavy freezing rain',
    71: 'Slight snowfall', 73: 'Moderate snowfall', 75: 'Heavy snowfall', 77: 'Snow grains',
    80: 'Slight rain showers', 81: 'Moderate rain showers', 82: 'Violent rain showers',
    85: 'Slight snow showers', 86: 'Heavy snow showers',
    95: 'Thunderstorm', 96: 'Thunderstorm with slight hail', 99: 'Thunderstorm with heavy hail'
};

const ATTRIBUTION = {
    weather: 'Weather data by Open-Meteo.com',
    map: 'Map data © OpenStreetMap contributors',
    tiles: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
};

function cleanText(value, max) {
    return String(value ?? '').replace(/[<>"'`\[\](){}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeLatitude(value) {
    const num = Number(value);
    return Number.isFinite(num) && Math.abs(num) <= 90 ? Math.round(num * 10000) / 10000 : null;
}

function safeLongitude(value) {
    const num = Number(value);
    return Number.isFinite(num) && Math.abs(num) <= 180 ? Math.round(num * 10000) / 10000 : null;
}

async function fetchJson(url, fetchImpl, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl(url, { signal: controller.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

// Geocoding search: place name -> candidates with coordinates.
function mapGeocoding(data) {
    const results = Array.isArray(data?.results) ? data.results : [];
    return results.map(item => ({
        name: cleanText(item?.name, 80),
        country: cleanText(item?.country, 60),
        admin1: cleanText(item?.admin1, 60),
        latitude: safeLatitude(item?.latitude),
        longitude: safeLongitude(item?.longitude),
        timezone: cleanText(item?.timezone, 60),
        population: Number.isFinite(Number(item?.population)) && Number(item?.population) > 0
            ? Math.round(Number(item.population)) : null
    })).filter(item => item.name && item.latitude !== null && item.longitude !== null);
}

// Forecast for one place -> current + daily strip.
function mapForecast(data) {
    const current = data?.current || {};
    const daily = data?.daily || {};
    const days = [];
    const count = Array.isArray(daily?.time) ? daily.time.length : 0;
    for (let i = 0; i < count; i++) {
        const code = Number(daily.weather_code?.[i]);
        days.push({
            date: String(daily.time[i] || '').slice(0, 10),
            max: Math.round(Number(daily.temperature_2m_max?.[i])),
            min: Math.round(Number(daily.temperature_2m_min?.[i])),
            description: WMO[code] || 'Unknown'
        });
    }
    return {
        timezone: cleanText(data?.timezone, 60),
        current: {
            temperature: Math.round(Number(current.temperature_2m)),
            description: WMO[Number(current.weather_code)] || 'Unknown',
            wind: Math.round(Number(current.wind_speed_10m)),
            humidity: Math.round(Number(current.relative_humidity_2m))
        },
        days
    };
}

// Card markdown for the chat: fenced blocks the renderer knows; the model is
// told to paste this verbatim into its reply.
function weatherCardMarkdown(place, forecast) {
    const block = {
        type: 'weathercard',
        place: `${place.name}${place.country ? ', ' + place.country : ''}`,
        attribution: ATTRIBUTION.weather,
        current: forecast.current,
        days: forecast.days.slice(0, 5)
    };
    const table = forecast.days.slice(0, 5)
        .map(day => `| ${day.date} | ${day.description} | ${day.min}° / ${day.max}° |`)
        .join('\n');
    return '```weathercard\n' + JSON.stringify(block) + '\n```\n\n'
        + `**${block.place}** — ${forecast.current.description}, ${forecast.current.temperature}°C`
        + ` (wind ${forecast.current.wind} km/h, humidity ${forecast.current.humidity}%).\n\n`
        + '| Date | Weather | Low / High |\n|---|---|---|\n' + table + '\n\n'
        + ATTRIBUTION.weather + '.';
}

function mapCardMarkdown(place, label) {
    const block = {
        type: 'mapcard',
        label: cleanText(label || place.name, 80),
        attribution: ATTRIBUTION.map,
        markers: [{ lat: place.latitude, lon: place.longitude, title: place.name }]
    };
    return '```mapcard\n' + JSON.stringify(block) + '\n```\n\n'
        + `**${place.name}**${place.country ? ', ' + place.country : ''}`
        + `${place.admin1 ? ' (' + place.admin1 + ')' : ''} — ${place.latitude}, ${place.longitude}`
        + `${place.timezone ? ', ' + place.timezone : ''}`
        + `${place.population ? ', population ~' + place.population.toLocaleString('en-US') : ''}.\n\n`
        + ATTRIBUTION.map + '.';
}

// ── Orchestration ────────────────────────────────────────────────────────────

async function geocode({ query, count = 5, fetchImpl = null, timeoutMs = 8000 }) {
    const clean = cleanText(query, 80);
    if (!clean) return { error: 'Place search needs a query.' };
    const fetcher = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) return { error: 'Place search is not available (no fetch).' };
    try {
        const url = 'https://geocoding-api.open-meteo.com/v1/search?count=' + Math.min(10, Math.max(1, count))
            + '&language=en&format=json&name=' + encodeURIComponent(clean);
        const data = await fetchJson(url, fetcher, timeoutMs);
        const places = mapGeocoding(data);
        if (!places.length) return { error: `No place found for "${clean}".` };
        return { places };
    } catch (error) {
        return { error: `Place search failed: ${error.message}` };
    }
}

async function weather({ place, days = 3, fetchImpl = null, timeoutMs = 10000 }) {
    const geo = await geocode({ query: place, count: 1, fetchImpl, timeoutMs });
    if (geo.error) return geo;
    const first = geo.places[0];
    const fetcher = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    try {
        const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + first.latitude
            + '&longitude=' + first.longitude
            + '&current=temperature_2m,weather_code,wind_speed_10m,relative_humidity_2m'
            + '&daily=temperature_2m_max,temperature_2m_min,weather_code'
            + '&timezone=auto&forecast_days=' + Math.min(7, Math.max(1, days));
        const data = await fetchJson(url, fetcher, timeoutMs);
        const forecast = mapForecast(data);
        return {
            place: first,
            forecast,
            markdown: weatherCardMarkdown(first, forecast),
            attribution: ATTRIBUTION.weather
        };
    } catch (error) {
        return { error: `Weather lookup failed: ${error.message}` };
    }
}

module.exports = { geocode, weather, mapGeocoding, mapForecast, weatherCardMarkdown, mapCardMarkdown, WMO, ATTRIBUTION, cleanText };
