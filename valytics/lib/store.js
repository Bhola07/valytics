const fs = require('fs');
const path = require('path');

// Prototype storage. Replace with a real database (for example Postgres) before launch.
const EMPTY = {
  users: {},        // puuid -> { puuid, riotId, sharingEnabled, createdAt, lastSyncedAt }
  sessions: {},     // session id -> { puuid, expiresAt }
  matches: {},      // puuid -> { matchId -> match summary }
  invites: {},      // code -> { fromPuuid, expiresAt }
  connections: [],  // [{ a, b, createdAt }] both players have accepted
  oauthStates: {},  // state -> createdAt
};

class Store {
  constructor(file) {
    this.file = file;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.data = fs.existsSync(file)
      ? JSON.parse(fs.readFileSync(file, 'utf8'))
      : JSON.parse(JSON.stringify(EMPTY));
  }

  save() {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
