'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoresForDay, standings, mapEvent, findLeague, scoresMarkdown } = require('../sports-core');

const dayFixture = { events: [
    { strEvent: 'Manchester United vs Nottingham Forest', strLeague: 'English Premier League', strSport: 'Soccer',
        dateEvent: '2026-12-27', strTimestamp: '2026-12-27T17:30:00', intHomeScore: '2', intAwayScore: '0', strVenue: 'Old Trafford', strStatus: 'Match Finished' },
    { strEvent: 'Arsenal vs Chelsea', strLeague: 'English Premier League', strSport: 'Soccer',
        dateEvent: '2026-12-28', strTimestamp: '2026-12-28T15:00:00', intHomeScore: null, intAwayScore: null, strStatus: 'Not Started', strVenue: 'Emirates Stadium' },
    { strEvent: 'Late game', strLeague: 'Cup', intHomeScore: '', intAwayScore: '', strStatus: 'Postponed' }
] };

const leaguesFixture = { countries: [
    { idLeague: '4570', strLeague: 'EFL Cup', strSport: 'Soccer' },
    { idLeague: '4328', strLeague: 'English Premier League', strSport: 'Soccer' },
    { idLeague: '4391', strLeague: 'NBA', strSport: 'Basketball' }
] };

const tableFixture = { table: [
    { intRank: '1', strTeam: 'Arsenal', intPlayed: '17', intWin: '12', intDraw: '2', intLoss: '3', intPoints: '38' },
    { intRank: '2', strTeam: 'Manchester City', intPlayed: '17', intWin: '11', intDraw: '1', intLoss: '5', intPoints: '34' }
] };

function fetchRoutes(routes) {
    return async url => {
        for (const [needle, payload] of routes) {
            if (String(url).includes(needle)) return { ok: true, json: async () => payload };
        }
        throw new Error('unexpected url ' + url);
    };
}

test('mapEvent never invents scores', () => {
    const [played, upcoming, postponed] = dayFixture.events.map(mapEvent);
    assert.equal(played.homeScore, 2);
    assert.equal(played.awayScore, 0);
    assert.equal(played.status, 'finished/live');
    assert.equal(upcoming.homeScore, null);
    assert.equal(upcoming.status, 'not started', 'null scores read as not started');
    assert.equal(postponed.status, 'postponed');
});

test('scoresForDay builds the markdown table with attribution', async () => {
    const result = await scoresForDay({ date: '2026-12-27', sport: 'Soccer',
        fetchImpl: fetchRoutes([['eventsday.php', dayFixture]]) });
    assert.equal(result.events.length, 3);
    assert.match(result.markdown, /Manchester United vs Nottingham Forest \| English Premier League \| 2–0/);
    assert.match(result.markdown, /Arsenal vs Chelsea \| English Premier League \| not started/);
    assert.match(result.markdown, /Data by TheSportsDB \(free API\)\./);
    assert.ok(!result.markdown.includes('Late game | Cup | 0'), 'postponed match shows as postponed');
    assert.match(result.markdown, /Late game \| Cup \| postponed/);
});

test('bad dates and API failures return errors', async () => {
    const bad = await scoresForDay({ date: 'tomorrow', fetchImpl: async () => ({ ok: true, json: async () => ({}) }) });
    assert.match(bad.error, /YYYY-MM-DD/);
    const down = await scoresForDay({ date: '2026-12-27', fetchImpl: async () => { throw new Error('503'); } });
    assert.match(down.error, /failed/);
});

test('findLeague matches exactly first, then by substring, honouring sport', () => {
    const list = leaguesFixture.countries;
    assert.equal(findLeague(list, 'english premier league', 'Soccer').idLeague, '4328');
    assert.equal(findLeague(list, 'Premier', 'Soccer').idLeague, '4328');
    assert.equal(findLeague(list, 'Premier', 'Basketball'), null, 'sport filter narrows');
    assert.equal(findLeague(list, 'NBA', null).idLeague, '4391');
});

test('standings resolves the league and formats the table', async () => {
    const result = await standings({ league: 'English Premier League', season: '2026-2027', country: 'England', sport: 'Soccer',
        fetchImpl: fetchRoutes([['search_all_leagues.php', leaguesFixture], ['lookuptable.php', tableFixture]]) });
    assert.equal(result.league, 'English Premier League');
    assert.equal(result.season, '2026-2027');
    assert.equal(result.rows[0].team, 'Arsenal');
    assert.equal(result.rows[0].points, 38);
    assert.match(result.markdown, /\| 1 \| Arsenal \| 17 \| 12 \| 2 \| 3 \| 38 \|/);
    assert.match(result.markdown, /Data by TheSportsDB \(free API\)\./);
});

test('unknown leagues and empty tables error instead of inventing', async () => {
    const missing = await standings({ league: 'Martian League', fetchImpl: fetchRoutes([['all_leagues.php', leaguesFixture]]) });
    assert.match(missing.error, /not found/);
    const empty = await standings({ league: 'English Premier League', season: '1990-1991',
        fetchImpl: fetchRoutes([['all_leagues.php', leaguesFixture], ['search_all_leagues.php', leaguesFixture], ['lookuptable.php', {}]]) });
    assert.match(empty.error, /No standings table found/);
    assert.equal(empty.rows, undefined);
});
