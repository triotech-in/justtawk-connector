# Security

## Design

* **No access of its own.** Every JustTawk call uses the signed-in person's token. There is no service account or shared key.
* **Read-only is a choice at sign-in.** Read-only connections do not get the change tools.
* **Passwords** go to JustTawk's login once and are not stored or logged.
* **Sign-ins are sealed**, not stored (AES-256-GCM, a separate derived key for each purpose).
* **Nothing written to disk.**
* **No delete tools.** A reply to a customer needs an explicit flag.

## Controls

| Threat | Control |
|---|---|
| Stolen access token | 1-hour lifetime, bound to `<PUBLIC_URL>/mcp` |
| Stolen authorization code | PKCE S256, 2-minute lifetime, single use |
| Open redirect | Redirect addresses are parsed and checked against `ALLOWED_REDIRECT_URIS` |
| Password guessing | 20 attempts per IP and 8 per email per 15 minutes |
| Clickjacking | `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'` |
| Prompt injection in ticket text | Returned as plain text marked as data; changes stay within the person's permissions |

## Your part

* Keep `.env` private and out of git.
* Serve anything beyond your own computer over HTTPS only.
* Keep dependencies updated (`npm audit`).
* In `session` mode, disconnecting in Claude does not end the JustTawk login token early; it expires on its own.
