// HTTP server: OAuth endpoints, the sign-in form, and the MCP endpoint.
import express, { type NextFunction, type Request, type Response } from "express";
import { getOAuthProtectedResourceMetadataUrl, mcpAuthRouter } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { requireBearerAuth } from "@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Config } from "./config.js";
import { Sealer } from "./crypto.js";
import { type AuthRequest, JustTawkOAuthProvider, SCOPES, sendLoginPage } from "./auth/provider.js";
import { WindowCounter } from "./auth/limits.js";
import { errorPage } from "./auth/login-page.js";
import { LoginError, signIn, type Grant } from "./jt/login.js";
import { JtClient, JtError } from "./jt/client.js";
import { importCards } from "./tools/pm-fields.js";
import { UPLOAD_MAX_MB, takeUpload, type Upload } from "./uploads.js";
import { VERSION, buildServer } from "./tools/index.js";
import { log } from "./log.js";

export const createApp = (cfg: Config, fetchImpl: typeof fetch = fetch) => {
  const app = express();
  app.set("trust proxy", cfg.TRUST_PROXY);
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "Strict-Transport-Security": "max-age=31536000" });
    next();
  });

  const sealer = new Sealer(cfg.MCP_SECRET_KEYS);
  const provider = new JustTawkOAuthProvider(cfg, sealer, fetchImpl);
  const mcpUrl = new URL(`${cfg.PUBLIC_URL}/mcp`);

  app.get("/healthz", (_req, res) => res.json({ ok: true, version: VERSION, mode: cfg.JT_AUTH_MODE }));

  // /.well-known/*, /authorize, /token, /register, /revoke
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: new URL(cfg.PUBLIC_URL),
      resourceServerUrl: mcpUrl,
      scopesSupported: SCOPES,
      resourceName: "JustTawk",
      clientRegistrationOptions: { clientIdGeneration: false },
    }),
  );

  // The sign-in form posts here (see auth/login-page.ts)
  const perIp = new WindowCounter(20, 15 * 60 * 1000);
  const perEmail = new WindowCounter(8, 15 * 60 * 1000);
  app.post("/login", express.urlencoded({ extended: false, limit: "20kb" }), async (req: Request, res: Response) => {
    const sealed = String(req.body?.req || "");
    const ar = sealer.open<AuthRequest>("authreq", sealed);
    if (!ar) {
      res.status(400).type("html").send(errorPage("This sign-in page has expired."));
      return;
    }
    const email = String(req.body?.email || "").trim().slice(0, 200);
    const password = String(req.body?.password || "");
    if (!email || !password) return sendLoginPage(res, sealed, ar, "Enter your email and password.", email, 400);
    if (!perIp.take(String(req.ip)) || !perEmail.take(email.toLowerCase())) {
      log.warn("login.rate_limited", { ip: req.ip });
      return sendLoginPage(res, sealed, ar, "Too many sign-in attempts. Wait 15 minutes and try again.", email, 429);
    }
    const scopes = req.body?.allow_write === "1" && ar.scopes.includes("write") ? ["read", "write"] : ["read"];
    let grant: Grant;
    try {
      grant = await signIn(cfg, { email, password, scopes, oauthClientId: ar.clientId }, fetchImpl);
    } catch (e) {
      if (e instanceof LoginError) {
        log.info("login.refused", { ip: req.ip, reason: e.message.slice(0, 80) });
        return sendLoginPage(res, sealed, ar, e.message, email, 401);
      }
      log.error("login.failed", { error: (e as Error)?.message });
      return sendLoginPage(res, sealed, ar, "Something went wrong. Try again.", email, 500);
    }
    const back = new URL(ar.redirectUri);
    back.searchParams.set("code", provider.issueCode(ar, grant));
    if (ar.state) back.searchParams.set("state", ar.state);
    log.info("login.ok", { person: grant.person.id, userType: grant.person.userType, scopes, client: ar.clientName });
    res.set("Cache-Control", "no-store").redirect(302, back.href);
  });

  // MCP over Streamable HTTP, stateless: every request carries its own access token
  const bearer = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
    expectedResource: mcpUrl,
  });
  app.post("/mcp", bearer, express.json({ limit: "1mb" }), async (req: Request, res: Response) => {
    const grant = req.auth?.extra?.grant as Grant | undefined;
    if (!grant) {
      res.status(401).json({ error: "invalid_token" });
      return;
    }
    const server = buildServer(cfg, grant, fetchImpl);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      log.error("mcp.failed", { error: (e as Error)?.message });
      if (!res.headersSent) res.status(500).json({ jsonrpc: "2.0", error: { code: -32603, message: "Internal error" }, id: null });
    }
  });
  const notAllowed = (_req: Request, res: Response) => {
    res.status(405).set("Allow", "POST").json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null });
  };
  app.get("/mcp", notAllowed);
  app.delete("/mcp", notAllowed);

  // One-time upload links made by pm_attach_file. The unguessable id is the permission;
  // the file then goes to JustTawk with that person's own sign-in.
  app.post(
    "/upload/:id",
    (req: Request, res: Response, next: NextFunction) => {
      const upload = takeUpload(String(req.params.id));
      if (!upload) {
        res.status(404).json({ error: "This upload link has expired or was already used." });
        return;
      }
      res.locals.upload = upload;
      next();
    },
    express.raw({ type: () => true, limit: `${UPLOAD_MAX_MB}mb` }),
    async (req: Request, res: Response) => {
      const { grant, key, fileName, kind } = res.locals.upload as Upload;
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || !bytes.length) {
        res.status(400).json({ error: "No file data received." });
        return;
      }
      try {
        const jt = new JtClient(cfg.JT_API_BASE, grant.jt, fetchImpl);
        if (kind === "cards") {
          let payload: unknown;
          try {
            payload = JSON.parse(bytes.toString("utf8"));
          } catch {
            res.status(400).json({ error: "The file is not valid JSON." });
            return;
          }
          const out = await importCards(jt, key, payload);
          log.info("tool.write", { tool: "pm_import_cards.upload", person: grant.person.id, target: key, cards: out.results.length });
          res.json(out);
          return;
        }
        await jt.upload(`/pm/issues/${encodeURIComponent(key)}/attachments`, fileName, bytes);
      } catch (e) {
        if (!(e instanceof JtError)) throw e;
        res.status(e.status).json({ error: e.message });
        return;
      }
      log.info("tool.write", { tool: "pm_attach_file.upload", person: grant.person.id, target: key, bytes: bytes.length });
      res.json({ attached: true, issue: key, file: fileName, bytes: bytes.length });
    },
  );

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if ((err as { type?: string })?.type === "entity.too.large") {
      res.status(413).json({ error: `The file is larger than ${UPLOAD_MAX_MB} MB.` });
      return;
    }
    log.error("http.error", { error: (err as Error)?.message });
    if (!res.headersSent) res.status(500).json({ error: "server_error" });
  });

  return { app, provider, sealer };
};
