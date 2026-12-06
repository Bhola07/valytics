# Valytics

A personal VALORANT performance dashboard. Players sign in with Riot Sign On, import their own match history, and see win rates, K/D, headshot rate, and trends by agent and map. Players can optionally connect with friends and compare stats when both have opted in.

Valytics is an independent project and is not affiliated with, endorsed by, or sponsored by Riot Games.

## Requirements

- Node.js 18 or newer. There are no npm dependencies.

## Run it (sample-data mode)

```bash
npm start
```

Open http://localhost:3000. With no Riot credentials set, the app runs in sample-data mode. The header shows "Demo player" and "Demo friend" buttons. To test friend comparison, open the app in two browsers or private windows, sign in as each demo account in a separate window, create an invite in one, and accept it in the other.

## Run it with live data

1. Register the product on the Riot Developer Portal and get approved for a production key.
2. Set up Riot Sign On (RSO) for the product and note the client ID and secret.
3. Copy `.env.example` to `.env` and fill in the values, or export them in your shell.
4. Register `RIOT_REDIRECT_URI` exactly as configured in RSO.
5. Run `npm start`.

Live mode is used only when `RIOT_API_KEY`, `RIOT_CLIENT_ID`, and `RIOT_CLIENT_SECRET` are all set.

## Recap cards

Players get daily, weekly, and monthly recap cards in the dashboard. Each card shows matches, wins and losses, win rate, K/D, KDA, headshot rate, best agent and map (with at least 3 games), longest win streak, and change from the previous period.

- **Time zone:** The browser's time zone is saved to the account on sign-in, and all periods use it. Weeks run Monday to Sunday.
- **Storage:** Up to 2,000 matches are kept per player, which covers a full month for heavy players. Older matches are dropped.
- **Endpoints:** `GET /api/cards/{daily|weekly|monthly}` returns the data as JSON. Add `.svg` to the path for the shareable image. Use `?date=YYYY-MM-DD` to pick a day within the period.
- **Rank:** Cards show the player's competitive rank from their own match data, using the tier at their first and last competitive match in the period. Tier numbers map to rank names (3 = Iron 1, 12 = Gold 1, 24 = Immortal 1, 27 = Radiant). Rank is never estimated or calculated, and no rank RR or MMR is shown.
- **Rank field is unverified:** The code reads `competitiveTier` from each player's entry in the match response. Riot's documentation didn't confirm this field, so check a live match response first. If the field is missing, cards show "no competitive games with rank data" instead of a rank. Don't use third-party trackers as a source for rank, since that would break Riot's undocumented-data rule.
- **PNG export:** `GET /api/cards/{type}.png` renders the same card as a 1200×700 PNG using `@resvg/resvg-js`. Run `npm install` to get it. If the library isn't installed, the endpoint returns 501 and the dashboard hides the PNG button. Font rendering depends on fonts installed on the server, so install a sans-serif font on production servers for consistent output.

## Before going live: verify these

The code follows Riot's documentation, but I could not test it against Riot's servers. Check each item against a real response:

- **RSO endpoints:** The authorize URL, token exchange (`lib/riot.js`), and the `accounts/me` response (`puuid`, `gameName`, `tagLine`). Confirm the exact auth endpoints and scopes in Riot's RSO documentation.
- **Match fields:** The matchlist `history` array and the match payload (`matchInfo`, `players`, `teams`, and `stats`). Confirm player identifiers (`puuid` vs. `subject`) and the stat field names.
- **Content fields:** The `characters` and `maps` arrays from `val-content-v1`, including the `mapUrl` used to match map names.
- **Platform status:** The `incidents` and `maintenances` arrays from `val-status-v1`.
- **Rate limits:** The throttling in `RiotClient` is conservative (one call every 120 ms). Confirm limits on your approved key.

## Policy mapping

| Policy requirement | Where it's handled |
| --- | --- |
| Players opt in through RSO before any data is pulled | `/auth/login`, `/auth/callback` in `server.js` |
| Only the signed-in player's matches are imported | `syncMatches` in `lib/service.js` uses the session's PUUID only |
| No public profiles or player search | No route exposes another player's data except through a connected, opted-in friend |
| Friend comparison requires both players to opt in and be connected | `canCompare` in `lib/service.js` |
| No ratings or rankings that compete with Riot's systems | Not implemented. The app shows only computed statistics |
| No shaming or labeling of players | Stats are shown neutrally, and the UI has no labels for good or bad players |
| No reporting or evaluating other players | Not implemented |
| API key stays on the server | Key is read from environment variables in `server.js`, and never sent to the browser |
| HTTPS in production | Cookies are marked `Secure` when the redirect URI uses HTTPS |
| Rate limits respected, including `Retry-After` | `RiotClient.request` in `lib/riot.js` |
| Only documented endpoints | Only the endpoints listed in the application description are called |
| No Riot logos or branding | Neutral styling, and the footer includes the required non-affiliation statement |
| Data minimization and deletion | Only summary fields are stored, matches are capped at 2,000 per player, and `DELETE /api/account` removes all data |
| Recap cards use only the player's own data | `lib/cards.js` reads only the signed-in player's stored matches. Cards show the player's own competitive tier and no ratings of others |
| Free tier | Core features are free. Paid features are not implemented |

## Known gaps

- **Rank depends on an unverified match field.** The application description lists "Official rank (val-ranked-v1)," but that endpoint only provides the competitive leaderboard. The app reads the tier from the match data instead. Before you submit, confirm that the field exists in Riot's match response, and update the description to name that source. If it doesn't exist, remove rank from the application and the cards.
- **Storage is a JSON file.** That's fine for a prototype, but use a real database before launch.
- **Access tokens are not stored.** The RSO access token is used once to read the PUUID and then discarded. Matches are fetched by PUUID using the production key, so no refresh tokens are needed.
- **No automatic background sync.** Players sync manually. Add a scheduled job if you need automatic refreshes.
- **CSRF protection is basic.** POST routes require `Content-Type: application/json`, which blocks cross-site form posts. Add a token if you add HTML forms.

## Project layout

```
server.js            HTTP server, RSO login, sessions, API routes
lib/riot.js          Riot API client, throttling, retries, RSO helpers
lib/service.js       Match import, statistics, invites, connections, deletion
lib/store.js         JSON file storage
lib/mock.js          Sample-data client for running without credentials
public/              Frontend (HTML, CSS, vanilla JS, no build step)
```
