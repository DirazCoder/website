'use strict';

// Sports scores and standings from TheSportsDB's free API (test key 123,
// free for personal/non-commercial use with attribution). Scores are NEVER
// invented: events without a score read as "not started", failures return
// errors, and the attribution line must travel with the data.

const API = 'https://www.thesportsdb.com/api/v1/json/123';
const ATTRIBUTION = 'Data by TheSportsDB (free API)';
const SPORTS = ['Soccer', 'Basketball', 'Ice Hockey', 'American Football',
    'Baseball', 'Motorsport', 'Fighting', 'Tennis', 'Rugby', 'Golf', 'Aussie Rules', 'Cycling'];

function cleanText(value, max) {
    return String(value ?? '').replace(/[<>"'`\[\](){}]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function safeDate(value) {
    const match = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return match ? match[0] : null;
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

function intOrNull(value) {
    if (value === null || value === undefined || value === '') return null;
    const num = Number(value);
    return Number.isInteger(num) && num >= 0 ? num : null;
}

// One event, mapped defensively. No score in the API -> null -> "not started".
function mapEvent(item) {
    const home = intOrNull(item?.intHomeScore);
    const away = intOrNull(item?.intAwayScore);
    const status = cleanText(item?.strStatus, 40).toLowerCase();
    const postponed = status.includes('postponed') || status.includes('canceled') || status.includes('cancelled');
    return {
        event: cleanText(item?.strEvent, 120) || 'Match',
        league: cleanText(item?.strLeague, 80),
        sport: cleanText(item?.strSport, 40),
        date: cleanText(item?.dateEvent, 10),
        timeUTC: cleanText(item?.strTimestamp, 30),
        homeScore: home,
        awayScore: away,
        status: postponed ? 'postponed' : (home !== null && away !== null ? 'finished/live' : 'not started'),
        venue: cleanText(item?.strVenue, 100)
    };
}

function scoreLine(event) {
    if (event.status === 'postponed') return 'postponed';
    if (event.homeScore === null || event.awayScore === null) return 'not started';
    return `${event.homeScore}–${event.awayScore}`;
}

function scoresMarkdown(events, date) {
    if (!events.length) return '';
    const rows = events.map(event =>
        `| ${event.event} | ${event.league} | ${scoreLine(event)} |`).join('\n');
    return `### ${date}\n\n| Match | League | Score |\n|---|---|---|\n${rows}\n\n${ATTRIBUTION}.`;
}

// Find a league id by name (optionally narrowed by sport/country).
function findLeague(list, league, sport) {
    const needle = league.toLowerCase();
    const candidates = (list || []).filter(Boolean);
    const filtered = sport ? candidates.filter(item =>
        !sport || String(item.strSport || '').toLowerCase() === String(sport).toLowerCase()) : candidates;
    return filtered.find(item => String(item.strLeague || '').toLowerCase() === needle)
        || filtered.find(item => String(item.strLeague || '').toLowerCase().includes(needle))
        || null;
}

async function scoresForDay({ date, sport = 'Soccer', fetchImpl = null, timeoutMs = 10000 }) {
    const clean = safeDate(date);
    if (!clean) return { error: 'Date must be YYYY-MM-DD.' };
    const cleanSport = cleanText(sport, 40) || 'Soccer';
    const fetcher = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) return { error: 'Sports data is not available (no fetch).' };
    try {
        const url = `${API}/eventsday.php?d=${clean}&s=${encodeURIComponent(cleanSport)}`;
        const data = await fetchJson(url, fetcher, timeoutMs);
        const events = (Array.isArray(data?.events) ? data.events : []).map(mapEvent)
            .filter(event => event.event);
        return {
            date: clean,
            sport: cleanSport,
            events,
            markdown: events.length ? scoresMarkdown(events, clean) : '',
            attribution: ATTRIBUTION
        };
    } catch (error) {
        return { error: `Sports lookup failed: ${error.message}` };
    }
}

async function standings({ league, season = null, sport = null, country = null, fetchImpl = null, timeoutMs = 10000 }) {
    const cleanLeague = cleanText(league, 80);
    if (!cleanLeague) return { error: 'Standings need a league name.' };
    const fetcher = fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!fetcher) return { error: 'Sports data is not available (no fetch).' };
    try {
        // Resolve the league id by name, narrowing by country and sport.
        const searchUrl = country
            ? `${API}/search_all_leagues.php?c=${encodeURIComponent(cleanText(country, 60))}&s=${encodeURIComponent(cleanText(sport, 40))}`
            : `${API}/all_leagues.php`;
        const searchData = await fetchJson(searchUrl, fetcher, timeoutMs);
        const list = searchData?.countries || searchData?.countrys || searchData?.leagues || [];
        let found = findLeague(list, cleanLeague, sport);
        if (!found) {
            // The free key trims country searches; the all-leagues list fills the gap.
            const allData = await fetchJson(`${API}/all_leagues.php`, fetcher, timeoutMs);
            const allList = allData?.leagues || allData?.countrys || [];
            found = findLeague(allList, cleanLeague, sport);
        }
        if (!found) return { error: `League "${cleanLeague}" not found.` };

        // Season: explicit, else try the two common formats for the current year.
        const year = new Date().getFullYear();
        const candidates = season ? [cleanText(season, 20)] : [`${year}-${year + 1}`, String(year)];
        let table = null, usedSeason = null;
        for (const candidate of candidates) {
            const data = await fetchJson(`${API}/lookuptable.php?l=${found.idLeague}&s=${encodeURIComponent(candidate)}`, fetcher, timeoutMs);
            if (Array.isArray(data?.table) && data.table.length) {
                table = data.table;
                usedSeason = candidate;
                break;
            }
        }
        if (!table) return { error: `No standings table found for ${found.strLeague} (tried ${candidates.join(', ')}).` };

        const rows = table.map(row => ({
            rank: intOrNull(row?.intRank),
            team: cleanText(row?.strTeam, 80) || 'Team',
            played: intOrNull(row?.intPlayed),
            win: intOrNull(row?.intWin),
            draw: intOrNull(row?.intDraw),
            loss: intOrNull(row?.intLoss),
            points: intOrNull(row?.intPoints)
        })).slice(0, 30);
        const markdown = `### ${cleanText(found.strLeague, 80)} — ${usedSeason}\n\n`
            + '| # | Team | P | W | D | L | Pts |\n|---|---|---|---|---|---|---|\n'
            + rows.map(row => `| ${row.rank ?? ''} | ${row.team} | ${row.played ?? ''} | ${row.win ?? ''} | ${row.draw ?? ''} | ${row.loss ?? ''} | ${row.points ?? ''} |`).join('\n')
            + `\n\n${ATTRIBUTION}.`;
        return { league: cleanText(found.strLeague, 80), season: usedSeason, rows, markdown, attribution: ATTRIBUTION };
    } catch (error) {
        return { error: `Standings lookup failed: ${error.message}` };
    }
}

module.exports = { scoresForDay, standings, mapEvent, findLeague, scoresMarkdown, ATTRIBUTION, SPORTS, cleanText };
