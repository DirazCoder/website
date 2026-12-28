'use strict';

// Image search: Openverse first, Wikimedia Commons as fallback. Results are
// untrusted data: every field is sanitized before it reaches the model or
// the chat's markdown renderer (which only accepts http(s) image URLs).

function cleanText(value, max) {
    return String(value ?? '').replace(/[\[\]()<>`\n\r]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeHttpUrl(value) {
    const url = String(value ?? '').trim();
    return /^https:\/\/[^\s"'<>]+$/.test(url) ? url : null;
}

function mapOpenverse(data) {
    const results = Array.isArray(data?.results) ? data.results : [];
    return results.map(item => {
        const url = safeHttpUrl(item?.url);
        if (!url) return null;
        return {
            title: cleanText(item?.title, 120) || 'Untitled image',
            url,
            thumbnail: safeHttpUrl(item?.thumbnail) || url,
            source: safeHttpUrl(item?.foreign_landing_url) || url,
            creator: cleanText(item?.creator, 80) || 'unknown',
            license: cleanText(item?.license, 40) + (item?.license_version ? ' ' + String(item.license_version).slice(0, 8) : ''),
            provider: cleanText(item?.provider, 40) || 'openverse'
        };
    }).filter(Boolean);
}

function mapWikimedia(data) {
    const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
    return pages.map(page => {
        const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
        const url = safeHttpUrl(info?.url);
        if (!url) return null;
        const title = cleanText(String(page?.title || '').replace(/^File:/, ''), 120) || 'Untitled image';
        const pageUrl = 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(String(page?.title || ''));
        const artist = info?.extmetadata?.Artist?.value || '';
        return {
            title,
            url,
            thumbnail: safeHttpUrl(info?.thumburl) || url,
            source: pageUrl,
            creator: cleanText(artist.replace(/<[^>]+>/g, ''), 80) || 'unknown',
            license: cleanText(info?.extmetadata?.LicenseShortName?.value, 40) || 'see file page',
            provider: 'wikimedia-commons'
        };
    }).filter(Boolean);
}

async function fetchJson(url, fetchImpl, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchImpl(url, {
            signal: controller.signal,
            headers: { 'User-Agent': 'Aether/1.0 (educational sandbox)' }
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return await response.json();
    } finally {
        clearTimeout(timer);
    }
}

// Orchestration: Openverse first; on any failure or empty result, Wikimedia.
// Both failing yields an error object the model can tell the user about.
async function imageSearch({ query, count = 8, fetchImpl = null, timeoutMs = 10000 }) {
    const cleanQuery = cleanText(query, 200);
    if (!cleanQuery) return { error: 'Image search needs a query.' };
    const fetcher = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) return { error: 'Image search is not available (no fetch).' };
    const limit = Math.min(12, Math.max(1, Number(count) || 8));

    try {
        const openverseUrl = 'https://api.openverse.org/v1/images/?page_size=' + limit
            + '&mature=false&q=' + encodeURIComponent(cleanQuery);
        const data = await fetchJson(openverseUrl, fetcher, timeoutMs);
        const results = mapOpenverse(data).slice(0, limit);
        if (results.length) return packageResults('openverse', cleanQuery, results);
    } catch { /* fall through to Wikimedia */ }

    try {
        const wikiUrl = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*'
            + '&generator=search&gsrnamespace=6&gsrlimit=' + limit
            + '&gsrsearch=' + encodeURIComponent('filetype:bitmap ' + cleanQuery)
            + '&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=640';
        const data = await fetchJson(wikiUrl, fetcher, timeoutMs);
        const results = mapWikimedia(data).slice(0, limit);
        if (results.length) return packageResults('wikimedia-commons', cleanQuery, results);
    } catch { /* both failed */ }

    return { error: `No images found for "${cleanQuery}" (Openverse and Wikimedia Commons both failed).` };
}

function packageResults(provider, query, results) {
    const markdown = results.map(item =>
        `![${item.title}](${item.thumbnail})\n[Source: ${item.provider} — ${item.title} by ${item.creator} (${item.license})](${item.source})`
    ).join('\n\n');
    return { provider, query, results, markdown };
}

module.exports = { imageSearch, mapOpenverse, mapWikimedia, cleanText, safeHttpUrl };
