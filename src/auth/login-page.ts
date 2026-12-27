// The sign-in page people see when they connect JustTawk to Claude.
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export const loginPage = ({
  req,
  clientName,
  error,
  email,
  canWrite,
}: {
  req: string;
  clientName: string;
  error?: string;
  email?: string;
  canWrite: boolean;
}) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Connect JustTawk</title>
<style>
  :root { --navy: #0b1f3a; --accent: #1e6bff; --bg: #f4f6fa; --card: #fff; --text: #0b1f3a; --muted: #5b6b82; --line: #dfe5ee; --err: #b42318; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0a1322; --card: #111d31; --text: #e8eef8; --muted: #9aabc4; --line: #22324d; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--text);
         font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; padding: 16px; }
  main { width: 100%; max-width: 400px; background: var(--card); border: 1px solid var(--line); border-radius: 14px; padding: 28px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  p.sub { color: var(--muted); margin: 0 0 20px; }
  label { display: block; font-weight: 600; margin: 14px 0 6px; }
  input[type=email], input[type=password] { width: 100%; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px;
         background: transparent; color: var(--text); font: inherit; }
  input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
  .check { display: flex; gap: 10px; align-items: flex-start; margin: 18px 0 4px; font-weight: 400; }
  .check input { margin-top: 4px; }
  .hint { color: var(--muted); font-size: 13px; }
  button { width: 100%; margin-top: 20px; padding: 11px; border: 0; border-radius: 8px; background: var(--accent); color: #fff;
         font: inherit; font-weight: 600; cursor: pointer; }
  .err { background: color-mix(in srgb, var(--err) 12%, transparent); color: var(--err); border-radius: 8px; padding: 10px 12px; margin-bottom: 8px; }
  footer { margin-top: 18px; color: var(--muted); font-size: 12.5px; }
</style>
</head>
<body>
<main>
  <h1>Connect JustTawk</h1>
  <p class="sub"><strong>${esc(clientName)}</strong> wants to use JustTawk as you. It can only see and change what your JustTawk role allows.</p>
  ${error ? `<div class="err" role="alert">${esc(error)}</div>` : ""}
  <form method="post" action="login" autocomplete="on">
    <input type="hidden" name="req" value="${esc(req)}">
    <label for="email">JustTawk email</label>
    <input id="email" name="email" type="email" required autocomplete="username" value="${esc(email)}">
    <label for="password">Password</label>
    <input id="password" name="password" type="password" required autocomplete="current-password">
    ${
      canWrite
        ? `<label class="check"><input type="checkbox" name="allow_write" value="1" checked>
      <span>Allow changes<br><span class="hint">Create and update tickets, comments and work logs. Untick for read-only access.</span></span></label>`
        : `<p class="hint">Read-only access was requested.</p>`
    }
    <button type="submit">Sign in and connect</button>
  </form>
  <footer>Your password is sent to JustTawk to sign you in and is not stored. You can disconnect at any time from Claude's connector settings.</footer>
</main>
</body>
</html>`;

export const errorPage = (message: string) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>JustTawk connector</title>
<style>body{font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:16px;background:#f4f6fa;color:#0b1f3a}
@media (prefers-color-scheme: dark){body{background:#0a1322;color:#e8eef8}}main{max-width:420px}</style></head>
<body><main><h1>Can't connect</h1><p>${esc(message)}</p><p>Close this window and start the connection again from Claude.</p></main></body></html>`;
