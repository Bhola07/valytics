// Daily, weekly, and monthly recap cards.
// All periods use the player's own time zone. Weeks start on Monday.

const { buildStats } = require('./service');

const MIN_GAMES = 3; // Below this, best agent and map are hidden to avoid misleading picks.
const PERIODS = ['daily', 'weekly', 'monthly'];
const PERIOD_NOUN = { daily: 'day', weekly: 'week', monthly: 'month' };

const pad = (n) => String(n).padStart(2, '0');

function validTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return typeof tz === 'string' && tz.length <= 64;
  } catch {
    return false;
  }
}

// Returns the calendar date (YYYY-MM-DD) that a timestamp falls on in the given time zone.
function dateKeyInZone(ms, timezone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (type) => parts.find((p) => p.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function shiftKey(key, days) {
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// Monday = 0 ... Sunday = 6
function weekdayIndex(key) {
  return (new Date(`${key}T00:00:00Z`).getUTCDay() + 6) % 7;
}

function prettyDay(key) {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

function periodFor(type, anchor) {
  if (type === 'daily') {
    const prev = shiftKey(anchor, -1);
    return { start: anchor, end: anchor, prev: { start: prev, end: prev }, label: prettyDay(anchor) };
  }

  if (type === 'weekly') {
    const start = shiftKey(anchor, -weekdayIndex(anchor));
    const end = shiftKey(start, 6);
    return {
      start,
      end,
      prev: { start: shiftKey(start, -7), end: shiftKey(start, -1) },
      label: `${prettyDay(start)} to ${prettyDay(end)}`,
    };
  }

  // monthly
  const [year, month] = anchor.split('-').map(Number);
  const start = `${year}-${pad(month)}-01`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const end = `${year}-${pad(month)}-${pad(lastDay)}`;
  const prevEnd = shiftKey(start, -1);
  const prevStart = `${prevEnd.slice(0, 8)}01`;
  return {
    start,
    end,
    prev: { start: prevStart, end: prevEnd },
    label: new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-US', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }),
  };
}

// Tier numbers: 3-5 Iron, 6-8 Bronze, 9-11 Silver, 12-14 Gold, 15-17 Platinum,
// 18-20 Diamond, 21-23 Ascendant, 24-26 Immortal, 27 Radiant. Tiers 0-2 are unranked.
const RANK_NAMES = ['Iron', 'Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Ascendant', 'Immortal'];

function tierName(tier) {
  if (!Number.isInteger(tier) || tier < 3) return null;
  if (tier >= 27) return 'Radiant';
  const division = ((tier - 3) % 3) + 1;
  return `${RANK_NAMES[Math.floor((tier - 3) / 3)]} ${division}`;
}

// Rank for the period: the tier at the first and last competitive match that has tier data.
function periodRank(records) {
  const ranked = records
    .filter((r) => r.queueId === 'competitive' && Number.isInteger(r.competitiveTier) && r.competitiveTier >= 3)
    .sort((a, b) => a.startedAt - b.startedAt);
  if (ranked.length === 0) return null;
  const first = ranked[0];
  const last = ranked[ranked.length - 1];
  return {
    first: tierName(first.competitiveTier),
    last: tierName(last.competitiveTier),
    lastTier: last.competitiveTier,
    matches: ranked.length,
  };
}

function toMap(records) {
  return Object.fromEntries(records.map((r) => [r.matchId, r]));
}

function longestWinStreak(records) {
  const sorted = [...records].sort((a, b) => a.startedAt - b.startedAt);
  let best = 0;
  let run = 0;
  for (const r of sorted) {
    run = r.won ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}

function bestOf(groups) {
  const eligible = groups.filter((g) => g.games >= MIN_GAMES);
  if (eligible.length === 0) return null;
  eligible.sort((a, b) => b.winRate - a.winRate || b.games - a.games);
  const top = eligible[0];
  return { name: top.name, winRate: top.winRate, games: top.games, kd: top.kd };
}

function computeCard({ records, type, anchor, timezone }) {
  const period = periodFor(type, anchor);
  const inRange = (range) => (r) => {
    const key = dateKeyInZone(r.startedAt, timezone);
    return key >= range.start && key <= range.end;
  };

  const current = records.filter(inRange(period));
  const previous = records.filter(inRange(period.prev));
  const cur = buildStats(toMap(current));
  const prev = buildStats(toMap(previous));

  const delta =
    prev.games === 0
      ? null
      : {
          games: cur.games - prev.games,
          winRate: Math.round((cur.winRate - prev.winRate) * 10) / 10,
          kd: Math.round((cur.kd - prev.kd) * 100) / 100,
        };

  return {
    type,
    anchor,
    timezone,
    label: period.label,
    range: { start: period.start, end: period.end },
    games: cur.games,
    wins: cur.wins,
    losses: cur.games - cur.wins,
    winRate: cur.winRate,
    kd: cur.kd,
    kda: cur.kda,
    headshotRate: cur.headshotRate,
    longestWinStreak: longestWinStreak(current),
    rank: periodRank(current),
    bestAgent: bestOf(cur.byAgent),
    bestMap: bestOf(cur.byMap),
    delta,
    previousGames: prev.games,
    notEnough: cur.games < MIN_GAMES,
    minGames: MIN_GAMES,
    periodNoun: PERIOD_NOUN[type],
  };
}

const esc = (value) =>
  String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderCardSvg(card, riotId) {
  const W = 1200;
  const H = 700;
  const titles = { daily: 'Daily recap', weekly: 'Weekly recap', monthly: 'Monthly recap' };

  const tile = (x, label, value) => `
    <g transform="translate(${x},250)">
      <rect width="250" height="130" rx="16" fill="#171c25" stroke="#262e3b"/>
      <text x="24" y="66" font-size="46" font-weight="700" fill="#e6e9ef">${esc(value)}</text>
      <text x="24" y="104" font-size="20" fill="#8a94a6">${esc(label)}</text>
    </g>`;

  const bestAgent = card.bestAgent
    ? `Best agent: ${card.bestAgent.name}, ${card.bestAgent.winRate}% win rate in ${card.bestAgent.games} games`
    : `Best agent: needs ${card.minGames} games per agent`;
  const bestMap = card.bestMap
    ? `Best map: ${card.bestMap.name}, ${card.bestMap.winRate}% win rate in ${card.bestMap.games} games`
    : `Best map: needs ${card.minGames} games per map`;
  const streak = `Longest win streak: ${card.longestWinStreak}`;
  const rank = card.rank
    ? card.rank.first && card.rank.first !== card.rank.last
      ? `Rank: ${card.rank.last} (started at ${card.rank.first}, ${card.rank.matches} competitive games)`
      : `Rank: ${card.rank.last} (${card.rank.matches} competitive games)`
    : 'Rank: no competitive games with rank data this period';
  const change = card.delta
    ? `vs. previous ${card.periodNoun}: K/D ${card.delta.kd >= 0 ? '+' : ''}${card.delta.kd}, win rate ${card.delta.winRate >= 0 ? '+' : ''}${card.delta.winRate} pts`
    : `No games last ${card.periodNoun} to compare`;

  const note =
    card.games === 0
      ? 'No matches in this period yet.'
      : card.notEnough
        ? `Early read: ${card.minGames} games or more give a fuller picture.`
        : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, -apple-system, Segoe UI, Roboto, sans-serif">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0f1218"/>
      <stop offset="1" stop-color="#1b2433"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <text x="60" y="80" font-size="28" font-weight="700" fill="#e6e9ef" letter-spacing="2">VALYTICS</text>
  <text x="60" y="128" font-size="22" fill="#8a94a6">${esc(titles[card.type])}</text>
  <text x="60" y="172" font-size="36" font-weight="700" fill="#e6e9ef">${esc(card.label)}</text>
  <text x="60" y="206" font-size="20" fill="#8a94a6">${esc(riotId)}</text>
  ${tile(60, `Matches (${card.wins}W ${card.losses}L)`, String(card.games))}
  ${tile(340, 'Win rate', `${card.winRate}%`)}
  ${tile(620, 'K/D', String(card.kd))}
  ${tile(900, 'Headshot rate', `${card.headshotRate}%`)}
  <text x="60" y="430" font-size="24" font-weight="700" fill="#e6e9ef">${esc(rank)}</text>
  <text x="60" y="470" font-size="22" fill="#e6e9ef">${esc(bestAgent)}</text>
  <text x="60" y="508" font-size="22" fill="#e6e9ef">${esc(bestMap)}</text>
  <text x="60" y="546" font-size="22" fill="#e6e9ef">${esc(streak)}</text>
  <text x="60" y="584" font-size="20" fill="#8a94a6">${esc(change)}</text>
  ${note ? `<text x="60" y="622" font-size="18" fill="#f1d58a">${esc(note)}</text>` : ''}
  <text x="1140" y="672" font-size="16" fill="#5d6678" text-anchor="end">Independent project, not affiliated with Riot Games</text>
</svg>`;
}

module.exports = { PERIODS, validTimezone, dateKeyInZone, computeCard, renderCardSvg, tierName };
