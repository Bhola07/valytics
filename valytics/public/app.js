const state = { me: null, mockMode: false, cardType: 'daily' };
const browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const $ = (selector) => document.querySelector(selector);

// Builds elements with textContent, never innerHTML, so player-supplied text can't inject markup.
function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) {
    if (child) node.append(child);
  }
  return node;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function toast(message) {
  document.querySelectorAll('.toast').forEach((node) => node.remove());
  const node = el('div', { class: 'toast', text: message });
  document.body.append(node);
  setTimeout(() => node.remove(), 4000);
}

function formatDate(ms) {
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function formatSynced(ms) {
  return ms ? `Last synced ${new Date(ms).toLocaleString()}` : 'Not synced yet';
}

async function init() {
  const [me, status] = await Promise.all([api('/api/me'), api('/api/status').catch(() => null)]);
  state.me = me.user;
  state.mockMode = me.mockMode;

  // Recap periods follow the player's own time zone, so keep it in sync with the device.
  if (state.me && state.me.timezone !== browserTimezone) {
    try {
      const updated = await api('/api/settings', { method: 'POST', body: { timezone: browserTimezone } });
      state.me.timezone = updated.timezone;
    } catch {
      // Keep the stored zone if the browser zone is rejected.
    }
  }

  if (status && (status.incidents || status.maintenances)) {
    const banner = $('#banner');
    banner.textContent = 'VALORANT is reporting a maintenance or incident. Data may be delayed.';
    banner.hidden = false;
  }
  if (state.mockMode) {
    const banner = $('#banner');
    banner.textContent = 'Sample-data mode: Riot credentials are not configured, so this shows generated demo matches.';
    banner.hidden = false;
  }

  renderAccount();
  renderMain();
}

function renderAccount() {
  const box = $('#account');
  box.replaceChildren();
  if (state.me) {
    box.append(
      el('span', { class: 'riot-id', text: state.me.riotId }),
      el('button', { class: 'ghost', onclick: logout, text: 'Sign out' })
    );
  } else if (state.mockMode) {
    box.append(
      el('a', { class: 'button', href: '/auth/login?demo=player', text: 'Demo player' }),
      el('a', { class: 'button ghost', href: '/auth/login?demo=friend', text: 'Demo friend' })
    );
  } else {
    box.append(el('a', { class: 'button', href: '/auth/login', text: 'Sign in with Riot' }));
  }
}

async function logout() {
  await fetch('/auth/logout', { method: 'POST' });
  location.href = '/';
}

function renderMain() {
  const app = $('#app');
  app.replaceChildren();
  if (!state.me) {
    app.append(renderIntro());
    return;
  }
  app.append(renderDashboard());
  loadStats();
  loadCard();
  loadFriends();
}

function selectCardType(type) {
  state.cardType = type;
  document.querySelectorAll('[data-card-type]').forEach((button) => {
    button.className = button.dataset.cardType === type ? '' : 'ghost';
  });
  loadCard();
}

async function loadCard() {
  const view = $('#card-view');
  if (!view) return;
  const dateInput = $('#card-date');
  const params = new URLSearchParams();
  if (dateInput.value) params.set('date', dateInput.value);

  view.replaceChildren(el('p', { class: 'muted', text: 'Loading...' }));
  try {
    const card = await api(`/api/cards/${state.cardType}?${params}`);
    dateInput.value = card.anchor;
    params.set('date', card.anchor);

    const cardUrl = `/api/cards/${state.cardType}.svg?${params}`;
    const pngUrl = `/api/cards/${state.cardType}.png?${params}`;
    const rankLine = card.rank
      ? card.rank.first && card.rank.first !== card.rank.last
        ? `Rank: ${card.rank.last} (started at ${card.rank.first})`
        : `Rank: ${card.rank.last}`
      : 'Rank: no competitive games with rank data this period';
    const notes = [
      rankLine,
      `${card.label}: ${card.games} games, ${card.wins} wins, ${card.losses} losses`,
      card.bestAgent
        ? `Best agent: ${card.bestAgent.name} (${card.bestAgent.winRate}% in ${card.bestAgent.games} games)`
        : `Best agent: needs ${card.minGames} games per agent`,
      card.bestMap
        ? `Best map: ${card.bestMap.name} (${card.bestMap.winRate}% in ${card.bestMap.games} games)`
        : `Best map: needs ${card.minGames} games per map`,
      `Longest win streak: ${card.longestWinStreak}`,
    ];
    if (card.delta) {
      notes.push(`Compared with the previous ${card.periodNoun}: K/D ${card.delta.kd >= 0 ? '+' : ''}${card.delta.kd}, win rate ${card.delta.winRate >= 0 ? '+' : ''}${card.delta.winRate} points`);
    }
    if (card.notEnough) notes.push(`Early read: a fuller picture needs ${card.minGames} games in the period.`);

    view.replaceChildren(
      el('img', {
        src: cardUrl,
        alt: `${state.cardType} recap card for ${card.label}`,
        style: 'width:100%;max-width:720px;border-radius:12px;border:1px solid var(--border);',
      }),
      el('div', { class: 'row', style: 'margin-top:10px;' }, [
        el('a', {
          class: 'button ghost',
          href: cardUrl,
          download: `valytics-${state.cardType}-${card.anchor}.svg`,
          text: 'Download SVG',
        }),
        card.pngAvailable
          ? el('a', {
              class: 'button',
              href: pngUrl,
              download: `valytics-${state.cardType}-${card.anchor}.png`,
              text: 'Download PNG',
            })
          : el('span', { class: 'muted', text: 'PNG export is unavailable on this server.' }),
      ]),
      el('ul', { class: 'muted' }, notes.map((n) => el('li', { text: n })))
    );
  } catch (err) {
    view.replaceChildren(el('p', { class: 'error', text: err.message }));
  }
}

function renderIntro() {
  return el('section', { class: 'intro' }, [
    el('h1', { text: 'See how you really play.' }),
    el('p', {
      text: 'Valytics is a personal dashboard for VALORANT. Sign in with Riot to see your match history, win rates, and trends by agent and map, so you can decide what to work on next.',
    }),
    el('ul', {}, [
      el('li', { text: 'Only you can see your stats, unless you connect with a friend and you both opt in.' }),
      el('li', { text: 'No public profiles, no player search, and no ratings of other players.' }),
      el('li', { text: 'The core features are free.' }),
    ]),
  ]);
}

function renderDashboard() {
  const syncButton = el('button', { onclick: (e) => sync(e.currentTarget), text: 'Sync now' });
  const sharing = el('input', { type: 'checkbox', id: 'sharing' });
  sharing.checked = state.me.sharingEnabled;
  sharing.addEventListener('change', () => updateSharing(sharing));

  return el('div', {}, [
    el('div', { class: 'page-head' }, [
      el('div', {}, [
        el('h1', { text: 'Your performance' }),
        el('div', { id: 'synced', class: 'muted', text: '' }),
      ]),
      syncButton,
    ]),
    el('div', { id: 'stats', class: 'grid-stats' }),
    el('div', { class: 'card' }, [
      el('h3', { text: 'Recap cards' }),
      el('p', { class: 'muted', text: 'Daily, weekly, and monthly summaries in your time zone. Each card compares with the previous period.' }),
      el('div', { class: 'row' }, [
        ...['daily', 'weekly', 'monthly'].map((type) =>
          el('button', {
            class: type === state.cardType ? '' : 'ghost',
            'data-card-type': type,
            onclick: () => selectCardType(type),
            text: type[0].toUpperCase() + type.slice(1),
          })
        ),
        el('input', { type: 'date', id: 'card-date', onchange: () => loadCard() }),
      ]),
      el('div', { id: 'card-view' }),
    ]),
    el('div', { id: 'trend-card', class: 'card' }),
    el('div', { id: 'breakdowns', class: 'two-col' }),
    el('div', { class: 'card' }, [
      el('h3', { text: 'Sharing' }),
      el('label', { class: 'row' }, [
        sharing,
        el('span', { text: 'Let my connected friends compare my stats with theirs' }),
      ]),
      el('p', { class: 'muted', text: 'Off by default. Comparisons also require your friend to opt in.' }),
    ]),
    el('div', { class: 'card' }, [
      el('h3', { text: 'Friends' }),
      el('p', { class: 'muted', text: 'Create an invite code and share it with one friend. Codes work once and expire after 7 days.' }),
      el('div', { class: 'row' }, [
        el('button', { class: 'ghost', onclick: createInvite, text: 'Create invite code' }),
        el('span', { id: 'invite-out' }),
      ]),
      el('div', { class: 'row' }, [
        el('input', { type: 'text', id: 'invite-code', placeholder: 'Enter a friend\'s code', maxlength: '12' }),
        el('button', { onclick: acceptInvite, text: 'Connect' }),
      ]),
      el('div', { id: 'friends' }),
      el('div', { id: 'compare' }),
    ]),
    el('div', { class: 'card danger' }, [
      el('h3', { text: 'Delete account' }),
      el('p', { class: 'muted', text: 'Removes your account, stored matches, and friend connections. This cannot be undone.' }),
      el('button', { onclick: deleteAccount, text: 'Delete my account and data' }),
    ]),
  ]);
}

async function loadStats() {
  try {
    const stats = await api('/api/stats');
    $('#synced').textContent = formatSynced(stats.lastSyncedAt);
    renderStats(stats);
  } catch (err) {
    toast(err.message);
  }
}

function statCard(label, value) {
  return el('div', { class: 'stat' }, [
    el('div', { class: 'stat-value', text: String(value) }),
    el('div', { class: 'stat-label', text: label }),
  ]);
}

function renderStats(stats) {
  const grid = $('#stats');
  grid.replaceChildren();
  const trendCard = $('#trend-card');
  const breakdowns = $('#breakdowns');
  breakdowns.replaceChildren();

  if (stats.games === 0) {
    grid.append(el('p', { class: 'muted', text: 'No matches yet. Click "Sync now" to import your recent matches.' }));
    trendCard.replaceChildren();
    return;
  }

  grid.append(
    statCard('Matches', stats.games),
    statCard('Win rate', `${stats.winRate}%`),
    statCard('K/D', stats.kd),
    statCard('KDA', stats.kda),
    statCard('Headshot rate', `${stats.headshotRate}%`)
  );

  trendCard.replaceChildren(
    el('h3', { text: 'Recent matches (K/D per game)' }),
    el('div', { class: 'trend' }, stats.trend.map((t) =>
      el('div', {
        class: `bar ${t.won ? 'win' : 'loss'}`,
        style: `height:${Math.max(8, Math.min(t.kd, 3) / 3 * 100)}%`,
        title: `${formatDate(t.startedAt)} · K/D ${t.kd} · ${t.won ? 'Win' : 'Loss'}`,
      })
    )),
    el('div', { class: 'legend' }, [
      el('span', { text: 'Green: win' }),
      el('span', { text: 'Red: loss' }),
      el('span', { text: 'Bar height: K/D, capped at 3' }),
    ])
  );

  breakdowns.append(breakdownTable('By agent', stats.byAgent), breakdownTable('By map', stats.byMap));
}

function breakdownTable(title, rows) {
  const headers = ['Name', 'Games', 'Win rate', 'K/D'].map((h) => el('th', { text: h }));
  const body = rows.map((r) =>
    el('tr', {}, [
      el('td', { text: r.name }),
      el('td', { text: String(r.games) }),
      el('td', { text: `${r.winRate}%` }),
      el('td', { text: String(r.kd) }),
    ])
  );
  return el('div', { class: 'card' }, [
    el('h3', { text: title }),
    el('table', {}, [el('thead', {}, [el('tr', {}, headers)]), el('tbody', {}, body)]),
  ]);
}

async function sync(button) {
  button.disabled = true;
  button.textContent = 'Syncing...';
  try {
    const result = await api('/api/sync', { method: 'POST', body: {} });
    toast(result.skipped ? result.reason : `Imported ${result.added} new matches`);
    await Promise.all([loadStats(), loadCard()]);
  } catch (err) {
    toast(err.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Sync now';
  }
}

async function updateSharing(box) {
  try {
    await api('/api/settings', { method: 'POST', body: { sharingEnabled: box.checked } });
    state.me.sharingEnabled = box.checked;
    toast(box.checked ? 'Sharing with connected friends is on' : 'Sharing is off');
    loadFriends();
  } catch (err) {
    box.checked = !box.checked;
    toast(err.message);
  }
}

async function createInvite() {
  try {
    const invite = await api('/api/invites', { method: 'POST', body: {} });
    $('#invite-out').replaceChildren(
      el('span', { class: 'code', text: invite.code }),
      el('span', { class: 'muted', text: ` expires ${formatDate(invite.expiresAt)}` })
    );
  } catch (err) {
    toast(err.message);
  }
}

async function acceptInvite() {
  const input = $('#invite-code');
  const code = input.value.trim();
  if (!code) return toast('Enter a code first');
  try {
    await api('/api/invites/accept', { method: 'POST', body: { code } });
    input.value = '';
    toast('Connected');
    loadFriends();
  } catch (err) {
    toast(err.message);
  }
}

async function loadFriends() {
  const box = $('#friends');
  if (!box) return;
  try {
    const friends = await api('/api/friends');
    if (friends.length === 0) {
      box.replaceChildren(el('p', { class: 'muted', text: 'No friends connected yet.' }));
      return;
    }
    box.replaceChildren(...friends.map((f) =>
      el('div', { class: 'row' }, [
        el('span', { text: f.riotId }),
        el('span', { class: 'muted', text: f.sharingEnabled ? 'sharing on' : 'sharing off' }),
        el('button', { class: 'ghost', onclick: () => compare(f), text: 'Compare' }),
      ])
    ));
  } catch (err) {
    box.replaceChildren(el('p', { class: 'error', text: err.message }));
  }
}

async function compare(friend) {
  const out = $('#compare');
  out.replaceChildren(el('p', { class: 'muted', text: 'Loading...' }));
  try {
    const data = await api(`/api/friends/${encodeURIComponent(friend.puuid)}/compare`);
    out.replaceChildren(
      el('h3', { text: 'Side by side' }),
      el('div', { class: 'compare' }, [compareColumn(data.me.riotId, data.me.stats), compareColumn(data.friend.riotId, data.friend.stats)])
    );
  } catch (err) {
    out.replaceChildren(el('p', { class: 'error', text: err.message }));
  }
}

function compareColumn(name, stats) {
  return el('div', { class: 'card' }, [
    el('h3', { text: name }),
    el('p', { text: `Matches: ${stats.games}` }),
    el('p', { text: `Win rate: ${stats.winRate}%` }),
    el('p', { text: `K/D: ${stats.kd}` }),
    el('p', { text: `KDA: ${stats.kda}` }),
    el('p', { text: `Headshot rate: ${stats.headshotRate}%` }),
  ]);
}

async function deleteAccount() {
  if (!confirm('Delete your Valytics account and all stored match data? This cannot be undone.')) return;
  try {
    await api('/api/account', { method: 'DELETE' });
    location.href = '/';
  } catch (err) {
    toast(err.message);
  }
}

init().catch((err) => toast(err.message));
