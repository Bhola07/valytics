// Sample-data mode. Generates deterministic fake matches shaped like Riot's match responses.
// Used only when RIOT_API_KEY or RSO credentials are missing. Nothing here calls Riot.

const { RiotError, normalizeContent } = require('./riot');

const DEMO = {
  player: { puuid: 'demo-player-puuid', riotId: 'Demo#NA1' },
  friend: { puuid: 'demo-friend-puuid', riotId: 'Friend#NA1' },
};

const RAW_CONTENT = {
  characters: [
    { id: '11111111-0000-4000-8000-000000000001', name: 'Jett' },
    { id: '11111111-0000-4000-8000-000000000002', name: 'Sova' },
    { id: '11111111-0000-4000-8000-000000000003', name: 'Sage' },
    { id: '11111111-0000-4000-8000-000000000004', name: 'Phoenix' },
  ],
  maps: [
    { id: 'map-ascent', mapUrl: '/Game/Maps/Ascent/Ascent', name: 'Ascent' },
    { id: 'map-bind', mapUrl: '/Game/Maps/Bind/Bind', name: 'Bind' },
    { id: 'map-haven', mapUrl: '/Game/Maps/Haven/Haven', name: 'Haven' },
  ],
};

const AGENT_IDS = RAW_CONTENT.characters.map((c) => c.id);
const MAP_URLS = RAW_CONTENT.maps.map((m) => m.mapUrl);
// Anchor sample matches to the current time so the recent periods have data.
const BASE_TIME = Date.now();
const HOUR = 3600 * 1000;

function hash(str) {
  let h = 2166136261;
  for (const ch of str) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeMatch(puuid, index) {
  const r = rng(hash(puuid) + index * 7919);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const myAgent = pick(AGENT_IDS);
  const mapId = pick(MAP_URLS);
  const won = r() > 0.45;
  const matchId = `mock-${hash(puuid).toString(16)}-${index}`;

  // Sample tier drifts slowly over time between Gold 1 (12) and Diamond 3 (20).
  const tierSeed = hash(puuid) % 5;
  const competitiveTier = Math.min(20, Math.max(12, 12 + tierSeed + Math.floor((120 - index) / 30)));

  const players = [];
  for (let i = 0; i < 10; i++) {
    const isMe = i === 0;
    players.push({
      puuid: isMe ? puuid : `mock-${hash(puuid)}-${index}-${i}`,
      teamId: i < 5 ? 'Blue' : 'Red',
      characterId: isMe ? myAgent : pick(AGENT_IDS),
      competitiveTier: isMe ? competitiveTier : 0,
      stats: {
        kills: Math.floor(r() * 25),
        deaths: Math.floor(r() * 20) + 1,
        assists: Math.floor(r() * 12),
        headshots: Math.floor(r() * 12),
        bodyshots: Math.floor(r() * 30),
        legshots: Math.floor(r() * 8),
        score: Math.floor(r() * 5000),
      },
    });
  }

  return {
    matchInfo: {
      matchId,
      mapId,
      queueId: 'competitive',
      gameStartMillis: BASE_TIME - index * 12 * HOUR,
    },
    players,
    teams: [
      { teamId: 'Blue', won },
      { teamId: 'Red', won: !won },
    ],
  };
}

class MockRiot {
  constructor() {
    this.matchCache = new Map();
  }

  async getMatchlist(puuid) {
    const history = [];
    for (let i = 0; i < 120; i++) {
      const match = makeMatch(puuid, i);
      this.matchCache.set(match.matchInfo.matchId, match);
      history.push({
        matchId: match.matchInfo.matchId,
        gameStartTimeMillis: match.matchInfo.gameStartMillis,
        queueId: 'competitive',
      });
    }
    return history;
  }

  async getMatch(matchId) {
    const match = this.matchCache.get(matchId);
    if (!match) throw new RiotError(404, 'Match not found');
    return match;
  }

  async getStatus() {
    return { maintenances: [], incidents: [] };
  }

  async getContent() {
    return normalizeContent(RAW_CONTENT);
  }
}

module.exports = { MockRiot, DEMO };
