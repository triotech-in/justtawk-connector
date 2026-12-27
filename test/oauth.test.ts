import request from "supertest";
import { describe, expect, test } from "vitest";
import { CLAUDE_CALLBACK, ME, PAT, connect, mcp, pkce, register, setup, startSignIn } from "./helpers.js";

process.env.MCP_LOG_SILENT = "true";

describe("discovery", () => {
  test("publishes OAuth and protected-resource metadata", async () => {
    const { app } = setup();
    const as = await request(app).get("/.well-known/oauth-authorization-server");
    expect(as.status).toBe(200);
    expect(as.body).toMatchObject({ authorization_endpoint: "http://localhost:3999/authorize", registration_endpoint: "http://localhost:3999/register", code_challenge_methods_supported: ["S256"] });
    const pr = await request(app).get("/.well-known/oauth-protected-resource/mcp");
    expect(pr.body.resource).toBe("http://localhost:3999/mcp");
  });

  test("/mcp without a token asks the client to sign in", async () => {
    const { app } = setup();
    const r = await request(app).post("/mcp").send({});
    expect(r.status).toBe(401);
    expect(r.headers["www-authenticate"]).toContain("resource_metadata=");
  });
});

describe("client registration", () => {
  test("Claude's callback is accepted, other redirect targets are refused", async () => {
    const { app } = setup();
    expect((await register(app)).status).toBe(201);
    expect((await register(app, "http://localhost:6274/oauth/callback")).status).toBe(201);
    const bad = await register(app, "https://evil.example/callback");
    expect(bad.status).toBe(400);
  });

  test("loopback addresses may use any port and path", async () => {
    const { app } = setup();
    for (const ok of ["http://localhost:53112/callback", "http://127.0.0.1:8788/cb", "https://claude.com/api/mcp/auth_callback"]) {
      expect((await register(app, ok)).status, ok).toBe(201);
    }
  });

  test("look-alike addresses are refused", async () => {
    const { app } = setup();
    for (const bad of [
      "http://localhost:@attacker.invalid/cb",
      "http://127.0.0.1:@attacker.invalid/cb",
      "http://localhost:80@attacker.invalid/cb",
      "http://user:pw@localhost/cb",
      "http://localhost.attacker.invalid/cb",
      "https://localhost/cb",
      "https://claude.ai.attacker.invalid/api/mcp/auth_callback",
      "https://claude.ai/api/mcp/auth_callbackx",
      "https://claude.ai/api/mcp/auth_callback/../x",
      "https://claude.ai/api/mcp/auth_callback?next=x",
      "https://claude.ai/api/mcp/auth_callback#x",
    ]) {
      expect((await register(app, bad)).status, bad).toBe(400);
    }
  });

  test("removing the loopback entries turns loopback off", async () => {
    const { app } = setup({ ALLOWED_REDIRECT_URIS: CLAUDE_CALLBACK });
    expect((await register(app)).status).toBe(201);
    expect((await register(app, "http://localhost:6274/cb")).status).toBe(400);
  });

  test("a loopback entry that names a port and path matches only that address", async () => {
    const { app } = setup({ ALLOWED_REDIRECT_URIS: "http://localhost:8790/callback" });
    expect((await register(app, "http://localhost:8790/callback")).status).toBe(201);
    for (const bad of ["http://localhost:8791/callback", "http://localhost:8790/other", "http://127.0.0.1:8790/callback"]) {
      expect((await register(app, bad)).status, bad).toBe(400);
    }
  });

  test("a registration made before the fix can no longer start a sign-in", async () => {
    const { app, sealer } = setup();
    const redirect = "http://localhost:@attacker.invalid/cb";
    const clientId = sealer.seal("client", { client_name: "Old", redirect_uris: [redirect], token_endpoint_auth_method: "none" });
    const { res, req } = await startSignIn(app, clientId, pkce().challenge, { redirect_uri: redirect });
    expect(res.status).toBe(400);
    expect(req).toBeUndefined();
  });
});

describe("sign-in", () => {
  test("full flow: JustTawk login → personal access token → Claude gets tokens", async () => {
    const { app, jt } = setup();
    const c = await connect(app);
    expect(c.login.status).toBe(302);
    expect(c.loc!.origin + c.loc!.pathname).toBe(CLAUDE_CALLBACK);
    expect(c.loc!.searchParams.get("state")).toBe("st8");
    expect(c.tok!.status).toBe(200);
    expect(c.tok!.body).toMatchObject({ token_type: "bearer", scope: "read write" });
    expect(c.accessToken.startsWith("jto_")).toBe(true);
    expect(c.refreshToken.startsWith("jtf_")).toBe(true);
    // the JustTawk token was minted with the person's login, not stored anywhere readable
    const mint = jt.calls.find((x) => x.path === "/api-tokens")!;
    expect(mint.body).toMatchObject({ name: "Claude connector (MCP)", scopes: ["read", "write"], expiresInDays: 90 });
    expect(c.accessToken).not.toContain(PAT);
  });

  test("the login page cannot be framed and is not cached", async () => {
    const { app } = setup();
    const reg = await register(app);
    const { res } = await startSignIn(app, reg.body.client_id, pkce().challenge);
    expect(res.status).toBe(200);
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  test("wrong password shows the error and issues nothing", async () => {
    const { app, jt } = setup();
    const c = await connect(app, { password: "wrong" });
    expect(c.login.status).toBe(401);
    expect(c.login.text).toContain("Email or password is incorrect.");
    expect(c.code).toBeFalsy();
    expect(jt.calls.some((x) => x.path === "/api-tokens")).toBe(false);
  });

  test("unticking 'Allow changes' gives a read-only connection", async () => {
    const { app, jt } = setup();
    const c = await connect(app, { allowWrite: false });
    expect(c.tok!.body.scope).toBe("read");
    expect(jt.calls.find((x) => x.path === "/api-tokens")!.body.scopes).toEqual(["read"]);
  });

  test("a code works once, only with the right PKCE verifier", async () => {
    const { app } = setup();
    const reg = await register(app);
    const clientId = reg.body.client_id;
    const { verifier, challenge } = pkce();
    const { req } = await startSignIn(app, clientId, challenge);
    const login = await request(app).post("/login").type("form").send({ req, email: ME.email, password: "right-password", allow_write: "1" });
    const code = new URL(login.headers.location).searchParams.get("code");
    const swap = (v: string) => request(app).post("/token").type("form").send({ grant_type: "authorization_code", code, code_verifier: v, client_id: clientId, redirect_uri: CLAUDE_CALLBACK });
    expect((await swap(pkce().verifier)).status).toBe(400);
    expect((await swap(verifier)).status).toBe(200);
    expect((await swap(verifier)).status).toBe(400); // replay
  });

  test("a forged or expired sign-in form is refused", async () => {
    const { app } = setup();
    const r = await request(app).post("/login").type("form").send({ req: "jtr_forged", email: ME.email, password: "right-password" });
    expect(r.status).toBe(400);
  });

  test("password guessing is slowed down", async () => {
    const { app } = setup();
    const reg = await register(app);
    const { req } = await startSignIn(app, reg.body.client_id, pkce().challenge);
    let last = 0;
    for (let i = 0; i < 9; i++) last = (await request(app).post("/login").type("form").send({ req, email: "x@y.z", password: "wrong" })).status;
    expect(last).toBe(429);
  });

  test("session mode keeps the login token and skips the personal access token", async () => {
    const { app, jt } = setup({ JT_AUTH_MODE: "session" });
    const c = await connect(app);
    expect(c.tok!.status).toBe(200);
    expect(jt.calls.some((x) => x.path === "/api-tokens")).toBe(false);
  });
});

describe("tokens", () => {
  test("refresh gives a new access token that works", async () => {
    const { app } = setup();
    const c = await connect(app);
    const r = await request(app).post("/token").type("form").send({ grant_type: "refresh_token", refresh_token: c.refreshToken, client_id: c.clientId });
    expect(r.status).toBe(200);
    expect((await mcp(app, r.body.access_token, "tools/list")).status).toBe(200);
  });

  test("a refresh token cannot be used as an access token", async () => {
    const { app } = setup();
    const c = await connect(app);
    expect((await mcp(app, c.refreshToken, "tools/list")).status).toBe(401);
  });

  test("revoking in Claude revokes the JustTawk token", async () => {
    const { app, jt } = setup();
    const c = await connect(app);
    await request(app).post("/revoke").type("form").send({ token: c.refreshToken, client_id: c.clientId });
    const del = jt.calls.find((x) => x.method === "DELETE" && x.path === "/api-tokens/current");
    expect(del?.auth).toBe(`Bearer ${PAT}`);
  });
});
