const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Store } = require('./lib/store');
const {
  RiotClient,
  RiotError,
  authorizeUrl,
  exchangeCode,
  getAccountByAccessToken,
} = require('./lib/riot');
const { MockRiot, DEMO } = require('./lib/mock');
const svc = require('./lib/service');
const cards = require('./lib/cards');
const png = require('./lib/png');

const config = {
  port: Number(process.env.PORT) || 3000,
  region: process.env.RIOT_REGION || 'americas',
  apiKey: process.env.RIOT_API_KEY || '',
  clientId: process.env.RIOT_CLIENT_ID || '',
  clientSecret: process.env.RIOT_CLIENT_SECRET || '',
  redirectUri: process.env.RIOT_REDIRECT_URI || `http://localhost:${Number(process.env.PORT) || 3000}/auth/callback`,
};

const mockMode = !config.apiKey || !config.clientId || !config.clientSecret;
const store = new Store(path.join(__dirname, 'data', 'db.json'));
const riot = mockMode ? new MockRiot() : new RiotClient({ apiKey: config.apiKey, region: config.region });

const SESSION_MS = 30 * 24 * 3600 * 1000;
const OAUTH_STATE_MS = 10 * 60 * 1000;
const secureCookie = config.redirectUri.startsWith('https://');
const STATIC_FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
};

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string';
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

function redirect(res, location) {
  res.writeHead(302, { Location: location });
  res.end();
}

function parseCookies(header = '') {
  return Object.fromEntries(
    header
      .split(';')
      .map((part) => part.trim().split('='))
      .filter(([key]) => key)
      .map(([key, ...value]) => [key, decodeURIComponent(value.join('='))])
  );
}

// Requiring JSON content type makes cross-site form posts fail, a simple CSRF defense.
async function readJson(req) {
  if (!String(req.headers['content-type'] || '').startsWith('application/json')) {
    throw httpError(415, 'Expected application/json');
  }
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10000) throw httpError(413, 'Request body too large');
  }
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw httpError(400, 'Invalid JSON');
  }
}

function sessionCookie(value, maxAgeSeconds) {
  return `valytics_sid=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${secureCookie ? '; Secure' : ''}`;
}

function currentUser(req) {
  const sid = parseCookies(req.headers.cookie).valytics_sid;
  const session = sid && store.data.sessions[sid];
  if (!session || session.expiresAt < Date.now()) return null;
  return store.data.users[session.puuid] || null;
}

function startSession(res, puuid) {
  const sid = crypto.randomBytes(32).toString('hex');
  store.data.sessions[sid] = { puuid, expiresAt: Date.now() + SESSION_MS };
  store.save();
  res.setHeader('Set-Cookie', sessionCookie(sid, SESSION_MS / 1000));
}

function endSession(req, res) {
  const sid = parseCookies(req.headers.cookie).valytics_sid;
  if (sid) {
    delete store.data.sessions[sid];
    store.save();
  }
  res.setHeader('Set-Cookie', sessionCookie('', 0));
}

function publicUser(user) {
  return {
    riotId: user.riotId,
    sharingEnabled: user.sharingEnabled,
    timezone: user.timezone,
    lastSyncedAt: user.lastSyncedAt,
  };
}

function handleLogin(url, res) {
  if (mockMode) {
    const demo = url.searchParams.get('demo') === 'friend' ? DEMO.friend : DEMO.player;
    svc.upsertUser(store, demo.puuid, demo.riotId);
    startSession(res, demo.puuid);
    return redirect(res, '/');
  }

  const now = Date.now();
  for (const [state, createdAt] of Object.entries(store.data.oauthStates)) {
    if (now - createdAt > OAUTH_STATE_MS) delete store.data.oauthStates[state];
  }
  const state = crypto.randomBytes(16).toString('hex');
  store.data.oauthStates[state] = now;
  store.save();
  return redirect(res, authorizeUrl(config, state));
}

async function handleCallback(url, res) {
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (!state || !code || !store.data.oauthStates[state]) {
    return send(res, 400, 'Sign-in could not be verified. Please try again.');
  }
  delete store.data.oauthStates[state];
  store.save();

  const tokens = await exchangeCode(config, code);
  const account = await getAccountByAccessToken(tokens.access_token, config.region);
  svc.upsertUser(store, account.puuid, `${account.gameName}#${account.tagLine}`);
  startSession(res, account.puuid);
  return redirect(res, '/');
}

async function handleApi(req, res, url) {
  const { pathname } = url;
  const method = req.method;

  if (method === 'GET' && pathname === '/api/status') {
    try {
      const status = await riot.getStatus();
      return send(res, 200, {
        incidents: (status.incidents || []).length,
        maintenances: (status.maintenances || []).length,
      });
    } catch {
      return send(res, 200, { incidents: 0, maintenances: 0, unavailable: true });
    }
  }

  const user = currentUser(req);

  if (method === 'GET' && pathname === '/api/me') {
    return send(res, 200, { mockMode, user: user ? publicUser(user) : null });
  }

  if (!user) return send(res, 401, { error: 'Sign in required' });
  const puuid = user.puuid;

  if (method === 'POST' && pathname === '/api/sync') {
    return send(res, 200, await svc.syncMatches(store, riot, puuid));
  }

  if (method === 'GET' && pathname === '/api/stats') {
    const stats = svc.buildStats(store.data.matches[puuid] || {});
    return send(res, 200, { ...stats, lastSyncedAt: user.lastSyncedAt });
  }

  if (method === 'POST' && pathname === '/api/settings') {
    const body = await readJson(req);
    if ('sharingEnabled' in body) user.sharingEnabled = Boolean(body.sharingEnabled);
    if ('timezone' in body) {
      if (!cards.validTimezone(body.timezone)) throw httpError(400, 'Unknown time zone');
      user.timezone = body.timezone;
    }
    store.save();
    return send(res, 200, publicUser(user));
  }

  const cardMatch = pathname.match(/^\/api\/cards\/(daily|weekly|monthly)(\.svg|\.png)?$/);
  if (method === 'GET' && cardMatch) {
    const [, type, ext] = cardMatch;
    const dateParam = url.searchParams.get('date');
    if (dateParam) {
      const valid =
        /^\d{4}-\d{2}-\d{2}$/.test(dateParam) &&
        !Number.isNaN(Date.parse(`${dateParam}T00:00:00Z`)) &&
        new Date(`${dateParam}T00:00:00Z`).toISOString().slice(0, 10) === dateParam;
      if (!valid) throw httpError(400, 'Date must be a valid YYYY-MM-DD');
    }
    const anchor = dateParam || cards.dateKeyInZone(Date.now(), user.timezone);
    const records = Object.values(store.data.matches[puuid] || {});
    const card = cards.computeCard({ records, type, anchor, timezone: user.timezone });

    if (ext === '.svg') {
      return send(res, 200, cards.renderCardSvg(card, user.riotId), {
        'Content-Type': 'image/svg+xml; charset=utf-8',
      });
    }
    if (ext === '.png') {
      if (!png.pngAvailable()) return send(res, 501, { error: 'PNG export is not installed on this server' });
      const image = png.svgToPng(cards.renderCardSvg(card, user.riotId));
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      return res.end(image);
    }
    return send(res, 200, { ...card, pngAvailable: png.pngAvailable() });
  }

  if (method === 'POST' && pathname === '/api/invites') {
    return send(res, 200, svc.createInvite(store, puuid));
  }

  if (method === 'POST' && pathname === '/api/invites/accept') {
    const body = await readJson(req);
    const result = svc.acceptInvite(store, puuid, body.code);
    if (result.error) return send(res, result.status, { error: result.error });
    return send(res, 200, { ok: true, friendPuuid: result.friendPuuid });
  }

  if (method === 'GET' && pathname === '/api/friends') {
    return send(res, 200, svc.listFriends(store, puuid));
  }

  const compareMatch = pathname.match(/^\/api\/friends\/([^/]+)\/compare$/);
  if (method === 'GET' && compareMatch) {
    const friendPuuid = decodeURIComponent(compareMatch[1]);
    if (!svc.canCompare(store, puuid, friendPuuid)) {
      return send(res, 403, { error: 'Both players must opt in and be connected to compare' });
    }
    const friend = store.data.users[friendPuuid];
    return send(res, 200, {
      me: { riotId: user.riotId, stats: svc.buildStats(store.data.matches[puuid] || {}) },
      friend: { riotId: friend.riotId, stats: svc.buildStats(store.data.matches[friendPuuid] || {}) },
    });
  }

  if (method === 'DELETE' && pathname === '/api/account') {
    svc.deleteAccount(store, puuid);
    res.setHeader('Set-Cookie', sessionCookie('', 0));
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'Not found' });
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const { pathname } = url;

  if (req.method === 'GET' && STATIC_FILES[pathname]) {
    const [file, type] = STATIC_FILES[pathname];
    return send(res, 200, fs.readFileSync(path.join(__dirname, 'public', file), 'utf8'), {
      'Content-Type': type,
    });
  }
  if (req.method === 'GET' && pathname === '/auth/login') return handleLogin(url, res);
  if (req.method === 'GET' && pathname === '/auth/callback') return handleCallback(url, res);
  if (req.method === 'POST' && pathname === '/auth/logout') {
    endSession(req, res);
    return send(res, 200, { ok: true });
  }
  if (pathname.startsWith('/api/')) return handleApi(req, res, url);
  return send(res, 404, 'Not found');
}

const server = http.createServer(async (req, res) => {
  try {
    await handle(req, res);
  } catch (err) {
    if (err instanceof RiotError) {
      console.error('Riot API error:', err.status, err.message);
      return send(res, 502, { error: 'Riot API is unavailable right now. Please try again later.' });
    }
    if (err.status) return send(res, err.status, { error: err.message });
    console.error(err);
    return send(res, 500, { error: 'Something went wrong' });
  }
});

server.listen(config.port, () => {
  const note = mockMode
    ? ' (sample-data mode: add RIOT_API_KEY and RSO credentials for live data)'
    : '';
  console.log(`Valytics running at http://localhost:${config.port}${note}`);
});
