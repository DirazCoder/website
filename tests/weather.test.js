'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { geocode, weather, mapGeocoding, mapForecast, weatherCardMarkdown, mapCardMarkdown, WMO } = require('../weather-core');

const geoFixture = { results: [
    { name: 'Berlin', country: 'Germany', admin1: 'Berlin', latitude: 52.52437, longitude: 13.41053, timezone: 'Europe/Berlin', population: 3426354 },
    { name: 'Nowhere', latitude: null, longitude: 'x' }   // dropped: bad coords
] };
const forecastFixture = {
    timezone: 'Europe/Berlin',
    current: { temperature_2m: 5.4, weather_code: 61, wind_speed_10m: 12.3, relative_humidity_2m: 82 },
    daily: {
        time: ['2026-12-28', '2026-12-29'],
        weather_code: [61, 2],
        temperature_2m_max: [6.2, 3.1],
        temperature_2m_min: [1.0, -2.4]
    }
};

test('mapGeocoding keeps only valid places and rounds coordinates', () => {
    const places = mapGeocoding(geoFixture);
    assert.equal(places.length, 1);
    assert.equal(places[0].name, 'Berlin');
    assert.equal(places[0].latitude, 52.5244);
    assert.equal(places[0].population, 3426354);
});

test('mapForecast maps WMO codes and rounds numbers', () => {
    const forecast = mapForecast(forecastFixture);
    assert.equal(forecast.current.temperature, 5);
    assert.equal(forecast.current.description, 'Slight rain', WMO[61]);
    assert.equal(forecast.current.wind, 12);
    assert.equal(forecast.current.humidity, 82);
    assert.equal(forecast.days.length, 2);
    assert.equal(forecast.days[1].description, 'Partly cloudy');
    assert.equal(forecast.days[1].min, -2);
});

test('weather tool chains geocode + forecast and builds card markdown', async () => {
    const fetchImpl = async url => {
        if (url.includes('geocoding-api')) return { ok: true, json: async () => geoFixture };
        return { ok: true, json: async () => forecastFixture };
    };
    const result = await weather({ place: 'berlin', days: 2, fetchImpl });
    assert.equal(result.place.name, 'Berlin');
    assert.ok(result.markdown.startsWith('```weathercard\n'));
    const block = JSON.parse(result.markdown.split('\n')[1]);
    assert.equal(block.type, 'weathercard');
    assert.equal(block.place, 'Berlin, Germany');
    assert.equal(block.current.description, 'Slight rain');
    assert.match(block.attribution, /Open-Meteo/);
    assert.ok(result.markdown.includes('| 2026-12-28 | Slight rain | 1° / 6° |'), 'forecast table present');
    assert.match(result.markdown, /Weather data by Open-Meteo\.com/);
});

test('unknown places and API failures return errors, never invented weather', async () => {
    const empty = await geocode({ query: 'zzzznotaplace', fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
    assert.match(empty.error, /No place found/);
    const failing = await weather({ place: 'berlin', fetchImpl: async () => { throw new Error('network down'); } });
    assert.match(failing.error, /failed/);
    assert.equal(failing.forecast, undefined);
});

test('mapCardMarkdown builds a mapcard block with attribution', () => {
    const place = mapGeocoding(geoFixture)[0];
    const markdown = mapCardMarkdown(place, 'Berlin');
    assert.ok(markdown.startsWith('```mapcard\n'));
    const block = JSON.parse(markdown.split('\n')[1]);
    assert.equal(block.type, 'mapcard');
    assert.equal(block.markers[0].lat, 52.5244);
    assert.equal(block.markers[0].lon, 13.4105);
    assert.match(block.attribution, /OpenStreetMap contributors/);
    assert.match(markdown, /Map data © OpenStreetMap contributors\./);
});
