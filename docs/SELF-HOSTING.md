# Self-hosting

Each install has its own secret key, made by the setup script. Nothing is shared between installs.

## Own computer

For Claude Code on the same machine. Needs Node.js 22.

```bash
git clone https://github.com/triotech-in/justtawk-connector.git
cd justtawk-connector
npm ci
npm run build
node scripts/setup.mjs local
node --env-file=.env dist/index.js
```

Leave that running. In another terminal:

```bash
claude mcp add --transport http justtawk http://localhost:8080/mcp
```

Start Claude Code, run `/mcp`, choose `justtawk`, then **Authenticate** and sign in with your JustTawk email and password.

## Server

For claude.ai, the Claude apps, or several people. Needs:

* a Linux server (cloud or your own) with Docker, Docker Compose and Node.js 22 (for the setup script)
* a domain name pointing at the server
* ports 80 and 443 open from the internet (Claude's servers call the connector, so a private network is not enough)

```bash
git clone https://github.com/triotech-in/justtawk-connector.git
cd justtawk-connector
node scripts/setup.mjs server mcp.example.com
docker compose up -d --build
curl https://mcp.example.com/healthz
```

Then in Claude: **Settings → Connectors → Add custom connector**, URL `https://mcp.example.com/mcp`. Each person signs in with their own JustTawk login.

The sign-in page is then on the public internet. It limits attempts, but only share the address with people who should use it.

## Sign-in modes

| `JT_AUTH_MODE` | Behaviour |
|---|---|
| `session` (default) | Works with a standard JustTawk server. Sign in again about once a day. |
| `token` | A revocable per-person token lasting `TOKEN_DAYS`. Needs a JustTawk server that offers connector tokens. |

## Settings

See [`.env.example`](../.env.example). After a change, restart (`docker compose up -d`, or stop and start the node process).

## Look after it

| Task | How |
|---|---|
| Logs | `docker compose logs connector` (no passwords or tokens are logged) |
| Update | `git pull`, then `docker compose up -d --build` (own computer: `npm ci && npm run build`, restart) |
| Back up | `.env` (the secret key). |
| Sign everyone out | Replace `MCP_SECRET_KEYS` with the output of `npm run keygen`, restart |
| Remove | `docker compose down -v`, then delete the folder |
