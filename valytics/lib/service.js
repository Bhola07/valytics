const crypto = require('crypto');
const { RiotError } = require('./riot');

// Keeps enough history for full monthly recaps. Older matches are dropped.
const MAX_MATCHES_PER_USER = 2000;
const SYNC_BATCH = 20;            // New matches fetched per sync.
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;

const ratio = (a, b) => (b ? Math.round((a / b) * 100) / 100 : a);
const percent = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const lastSegment = (s) => String(s || '').split('/').filter(Boolean).pop() || 'Unknown map';

// Store only the fields the dashboard uses. The full match payload is not kept.
function summarizeMatch(match, puuid, content) {
  const info = match.matchInfo || {};
  const me = (match.players || []).find((p) => (p.puuid || p.subject) === puuid);
  if (!me) return null;

  const team = (match.teams || []).find((t) => t.teamId === me.teamId);
  const stats = me.stats || {};
  const agentKey = String(me.characterId || '').toLowerCase();

  return {
    matchId: info.matchId,
    startedAt: info.gameStartMillis || 0,
    queueId: info.queueId || 'unknown',
    // Read from the player's own match data. Riot's field name is unverified, so this may be null.
    competitiveTier: Number.isInteger(me.competitiveTier) ? me.competitiveTier : null,
    mapName: content.maps[info.mapId] || lastSegment(info.mapId),
    agentName: content.agents[agentKey] || 'Unknown agent',
    won: Boolean(team && team.won),
    kills: stats.kills || 0,
    deaths: stats.deaths || 0,
    assists: stats.assists || 0,
    headshots: stats.headshots || 0,
    bodyshots: stats.bodyshots || 0,
    legshots: stats.legshots || 0,
  };
}

function prune(records) {
  const ids = Object.keys(records);
  if (ids.length <= MAX_MATCHES_PER_USER) return;
  ids
    .sort((a, b) => records[b].startedAt - records[a].startedAt)
    .slice(MAX_MATCHES_PER_USER)
    .forEach((id) => delete records[id]);
}

async function syncMatches(store, riot, puuid) {
  const status = await riot.getStatus();
  if ((status.incidents || []).length > 0) {
    return { added: 0, skipped: true, reason: 'VALORANT is reporting an incident. Try again later.' };
  }

  const content = await riot.getContent();
  const history = await riot.getMatchlist(puuid);
  const records = (store.data.matches[puuid] ||= {});
  const fresh = history.filter((h) => !records[h.matchId]).slice(0, SYNC_BATCH);

  let added = 0;
  for (const entry of fresh) {
    try {
      const match = await riot.getMatch(entry.matchId);
      const record = summarizeMatch(match, puuid, content);
      if (record) {
        records[record.matchId] = record;
        added++;
      }
    } catch (err) {
      if (!(err instanceof RiotError) || err.status !== 404) throw err;
    }
  }

  prune(records);
  store.data.users[puuid].lastSyncedAt = Date.now();
  store.save();
  return { added, total: Object.keys(records).length };
}

function groupBy(records, keyOf) {
  const groups = {};
  for (const r of records) {
    const key = keyOf(r);
    const g = (groups[key] ||= { name: key, games: 0, wins: 0, kills: 0, deaths: 0 });
    g.games++;
    if (r.won) g.wins++;
    g.kills += r.kills;
    g.deaths += r.deaths;
  }
  return Object.values(groups)
    .map((g) => ({
      name: g.name,
      games: g.games,
      winRate: percent(g.wins, g.games),
      kd: ratio(g.kills, g.deaths),
    }))
    .sort((a, b) => b.games - a.games);
}

function buildStats(recordMap) {
  const records = Object.values(recordMap).sort((a, b) => a.startedAt - b.startedAt);
  const sum = (key) => records.reduce((total, r) => total + r[key], 0);

  const games = records.length;
  const wins = records.filter((r) => r.won).length;
  const kills = sum('kills');
  const deaths = sum('deaths');
  const assists = sum('assists');
  const headshots = sum('headshots');
  const shots = headshots + sum('bodyshots') + sum('legshots');

  return {
    games,
    wins,
    winRate: percent(wins, games),
    kd: ratio(kills, deaths),
    kda: ratio(kills + assists, deaths),
    headshotRate: percent(headshots, shots),
    byAgent: groupBy(records, (r) => r.agentName),
    byMap: groupBy(records, (r) => r.mapName),
    trend: records.slice(-20).map((r) => ({
      startedAt: r.startedAt,
      won: r.won,
      kd: ratio(r.kills, r.deaths),
    })),
  };
}

function upsertUser(store, puuid, riotId) {
  const user = (store.data.users[puuid] ||= {
    puuid,
    riotId,
    sharingEnabled: false,
    timezone: 'UTC',
    createdAt: Date.now(),
    lastSyncedAt: null,
  });
  if (!user.timezone) user.timezone = 'UTC';
  user.riotId = riotId;
  store.save();
  return user;
}

function areConnected(store, a, b) {
  return store.data.connections.some(
    (c) => (c.a === a && c.b === b) || (c.a === b && c.b === a)
  );
}

function canCompare(store, viewer, friend) {
  const v = store.data.users[viewer];
  const f = store.data.users[friend];
  return Boolean(v && f && v.sharingEnabled && f.sharingEnabled && areConnected(store, viewer, friend));
}

function createInvite(store, puuid) {
  for (const [code, inv] of Object.entries(store.data.invites)) {
    if (inv.fromPuuid === puuid) delete store.data.invites[code];
  }
  const code = crypto.randomBytes(4).toString('hex').toUpperCase();
  const expiresAt = Date.now() + INVITE_TTL_MS;
  store.data.invites[code] = { fromPuuid: puuid, expiresAt };
  store.save();
  return { code, expiresAt };
}

// Invites are single-use. Both players must still opt in before any comparison happens.
function acceptInvite(store, puuid, rawCode) {
  const code = String(rawCode || '').trim().toUpperCase();
  const invite = store.data.invites[code];
  if (!invite || invite.expiresAt < Date.now()) {
    return { error: 'Invite not found or expired', status: 404 };
  }
  if (invite.fromPuuid === puuid) {
    return { error: 'You cannot accept your own invite', status: 400 };
  }
  delete store.data.invites[code];
  if (!areConnected(store, puuid, invite.fromPuuid)) {
    store.data.connections.push({ a: invite.fromPuuid, b: puuid, createdAt: Date.now() });
  }
  store.save();
  return { friendPuuid: invite.fromPuuid };
}

function listFriends(store, puuid) {
  return store.data.connections
    .filter((c) => c.a === puuid || c.b === puuid)
    .map((c) => {
      const otherPuuid = c.a === puuid ? c.b : c.a;
      const other = store.data.users[otherPuuid];
      return {
        puuid: otherPuuid,
        riotId: other ? other.riotId : 'Unknown player',
        sharingEnabled: Boolean(other && other.sharingEnabled),
      };
    });
}

// Removes everything tied to the player. Sessions are removed too.
function deleteAccount(store, puuid) {
  delete store.data.users[puuid];
  delete store.data.matches[puuid];
  for (const [sid, s] of Object.entries(store.data.sessions)) {
    if (s.puuid === puuid) delete store.data.sessions[sid];
  }
  for (const [code, inv] of Object.entries(store.data.invites)) {
    if (inv.fromPuuid === puuid) delete store.data.invites[code];
  }
  store.data.connections = store.data.connections.filter((c) => c.a !== puuid && c.b !== puuid);
  store.save();
}

module.exports = {
  summarizeMatch,
  syncMatches,
  buildStats,
  upsertUser,
  canCompare,
  createInvite,
  acceptInvite,
  listFriends,
  deleteAccount,
};
