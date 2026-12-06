// Riot API and Riot Sign On (RSO) client.
// Endpoint paths follow Riot's VALORANT API documentation. Verify field names against a live response before launch.

const ROUTES = {
  americas: 'https://americas.api.riotgames.com',
  asia: 'https://asia.api.riotgames.com',
  europe: 'https://europe.api.riotgames.com',
};
const AUTH_BASE = 'https://auth.riotgames.com';
const CONTENT_TTL_MS = 24 * 60 * 60 * 1000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class RiotError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Riot omits empty values, so every lookup here falls back to a safe default.
function normalizeContent(raw) {
  const agents = {};
  for (const c of raw.characters || []) {
    if (c.id) agents[c.id.toLowerCase()] = c.name;
  }
  const maps = {};
  for (const m of raw.maps || []) {
    if (m.mapUrl) maps[m.mapUrl] = m.name;
  }
  return { agents, maps };
}

class RiotClient {
  constructor({ apiKey, region = 'americas', minIntervalMs = 120 }) {
    if (!ROUTES[region]) throw new Error(`Unknown region: ${region}`);
    this.apiKey = apiKey;
    this.host = ROUTES[region];
    this.minIntervalMs = minIntervalMs;
    this.lastCall = 0;
    this.queue = Promise.resolve();
    this.content = null;
    this.contentAt = 0;
  }

  // Requests run one at a time with a minimum gap between them.
  throttle() {
    const turn = this.queue.then(async () => {
      const wait = this.lastCall + this.minIntervalMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.lastCall = Date.now();
    });
    this.queue = turn.catch(() => {});
    return turn;
  }

  async request(url, headers) {
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.throttle();
      const res = await fetch(url, { headers });
      if (res.status === 429) {
        // Honor Retry-After, as Riot's documentation requires.
        const retryAfter = Math.min(Number(res.headers.get('retry-after')) || 1, 60);
        await sleep(retryAfter * 1000);
        continue;
      }
      if (res.status >= 500 && attempt < 3) {
        await sleep(500 * 2 ** attempt);
        continue;
      }
      if (!res.ok) throw new RiotError(res.status, `Riot API responded with ${res.status}`);
      return res.json();
    }
    throw new RiotError(429, 'Riot API rate limit retries exhausted');
  }

  get(path) {
    return this.request(this.host + path, { 'X-Riot-Token': this.apiKey });
  }

  async getMatchlist(puuid) {
    const data = await this.get(`/val/match/v1/matchlists/by-puuid/${encodeURIComponent(puuid)}`);
    return data.history || [];
  }

  getMatch(matchId) {
    return this.get(`/val/match/v1/matches/${encodeURIComponent(matchId)}`);
  }

  getStatus() {
    return this.get('/val/status/v1/platform-data');
  }

  async getContent() {
    if (this.content && Date.now() - this.contentAt < CONTENT_TTL_MS) return this.content;
    const raw = await this.get('/val/content/v1/contents?locale=en-US');
    this.content = normalizeContent(raw);
    this.contentAt = Date.now();
    return this.content;
  }
}

function authorizeUrl({ clientId, redirectUri }, state) {
  const url = new URL(`${AUTH_BASE}/authorize`);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid');
  url.searchParams.set('state', state);
  return url.toString();
}

async function exchangeCode({ clientId, clientSecret, redirectUri }, code) {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const res = await fetch(`${AUTH_BASE}/token`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    }),
  });
  if (!res.ok) throw new RiotError(res.status, 'Riot sign-in failed');
  return res.json();
}

// Reads the signed-in player's identity. The access token is used once and never stored.
async function getAccountByAccessToken(accessToken, region = 'americas') {
  const res = await fetch(`${ROUTES[region]}/riot/account/v1/accounts/me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new RiotError(res.status, 'Could not read Riot account');
  return res.json(); // { puuid, gameName, tagLine }
}

module.exports = {
  RiotClient,
  RiotError,
  normalizeContent,
  authorizeUrl,
  exchangeCode,
  getAccountByAccessToken,
};
