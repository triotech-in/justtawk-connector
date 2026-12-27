# Architecture

## Components

| Component | Where | Notes |
|---|---|---|
| MCP connector (this repo) | Your own computer or server | One instance. It writes nothing to disk. |
| JustTawk API | `https://app.justtawk.ae/apis` | `token` mode needs a JustTawk server that offers connector tokens; `session` mode does not. |
| Claude | claude.ai / Claude apps / Claude Code | Each person signs in with their own JustTawk login. |

## Endpoints

| Path | Purpose |
|---|---|
| `POST /mcp` | MCP Streamable HTTP endpoint (JSON responses, stateless). Requires a Bearer access token. |
| `GET /.well-known/oauth-protected-resource/mcp` | RFC 9728 resource metadata; tells Claude where to sign in. |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 authorization server metadata. |
| `POST /register` | RFC 7591 dynamic client registration (Claude registers itself). |
| `GET /authorize` | Shows the JustTawk sign-in page. |
| `POST /login` | Sign-in form target; redirects back to Claude with a one-time code. |
| `POST /token` | Code → tokens (PKCE S256 required), refresh. |
| `POST /revoke` | Disconnect; also revokes the JustTawk personal access token. |
| `GET /healthz` | Health check for the load balancer. |

## Sign-in sequence

```
Claude                    Connector                         JustTawk API
  │ POST /register ─────────►│ seal(client metadata) = client_id
  │ GET /authorize ─────────►│ check redirect URI + PKCE, show sign-in page
  │        person types email + password, ticks/unticks "Allow changes"
  │                          │ POST /idpass-login ─────────────►│ 1-day JWT
  │                          │ POST /api-tokens (with JWT) ─────►│ jtp_… token, scopes read[/write]
  │                          │ (JWT and password discarded)
  │◄── 302 callback?code ────│ code = seal(grant, PKCE challenge), 2 min, single use
  │ POST /token ────────────►│ verify PKCE, issue:
  │◄── access (1 h) + refresh (until the JustTawk token expires)
  │ POST /mcp (Bearer) ─────►│ open access token → grant → call JustTawk as the person
```

## Sealed tokens

The connector keeps no database of sign-ins. Everything it hands out is AES-256-GCM encrypted JSON with an expiry, using a key derived (HKDF) per purpose from `MCP_SECRET_KEYS`:

| Blob | Prefix | Lifetime | Contains |
|---|---|---|---|
| Client registration | `jtc_` | none | Claude's registration metadata |
| Pending sign-in | `jtr_` | 15 min | client, redirect URI, state, PKCE challenge |
| Authorization code | `jta_` | 2 min, single use | grant + PKCE challenge |
| Access token | `jto_` | 1 hour | grant, audience = `<PUBLIC_URL>/mcp` |
| Refresh token | `jtf_` | until the JustTawk token expires | grant |

A grant holds the JustTawk personal access token, the person's id/name/email/type, scopes, and the OAuth client id. Because purposes use different keys, one kind of blob can never be accepted as another.

**Revocation.** Revoking the person's token in JustTawk (`DELETE /apis/api-tokens/:id`), deactivating the team member, or disconnecting in Claude ends access at once, whatever tokens Claude still holds. Rotating `MCP_SECRET_KEYS` without keeping the old key ends every connection.

## Limits

* Sign-in: 20 attempts per IP and 8 per email address per 15 minutes (in memory, per instance).
* Authorization codes: single use (in memory, per instance; PKCE also prevents use of a stolen code).
* SDK defaults on `/register`, `/token`, `/revoke`.
* JustTawk itself: 300 requests per minute per personal access token, plus its existing per-route limits.

Run a single instance: the sign-in limits, one-time codes, and upload links all assume it.

In `session` mode the connector holds the person's JustTawk login token (sealed) instead of a connector token, sign-ins end after about a day, and `/revoke` does not end the JustTawk session.
