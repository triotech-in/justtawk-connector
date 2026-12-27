// OAuth 2.1 for the connector, built on the MCP SDK's auth router.
//
// Flow: Claude registers itself (dynamic client registration) → sends the
// person to /authorize → they sign in with their JustTawk email + password on
// our page → we get a JustTawk token for them → Claude swaps the code for an
// access token (1 hour) and a refresh token (until the JustTawk token ends).
//
// Nothing is stored server-side: every value handed out is a sealed blob
// (see crypto.ts). Revoking the JustTawk personal access token in JustTawk
// cuts the connector off immediately, whatever tokens Claude still holds.
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Response } from "express";
import type { AuthorizationParams, OAuthServerProvider } from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type { OAuthClientInformationFull, OAuthTokenRevocationRequest, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type { Config } from "../config.js";
import type { Sealer } from "../crypto.js";
import type { Grant } from "../jt/login.js";
import { JtClient } from "../jt/client.js";
import { OnceSet } from "./limits.js";
import { redirectAllowed } from "./redirect.js";
import { errorPage, loginPage } from "./login-page.js";
import { log } from "../log.js";

export const SCOPES = ["read", "write"];
const ACCESS_TTL = 3600;
const AUTHREQ_TTL = 15 * 60;
const CODE_TTL = 120;

/** A pending sign-in, carried through the login form. */
export type AuthRequest = {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  scopes: string[]; // the most this sign-in may grant
  resource?: string;
};

type CodePayload = { grant: Grant; redirectUri: string; codeChallenge: string; resource?: string; jti: string };
type TokenPayload = { grant: Grant; aud: string };

export class JustTawkOAuthProvider implements OAuthServerProvider {
  private readonly usedCodes = new OnceSet();
  readonly clientsStore: OAuthRegisteredClientsStore;

  constructor(
    private readonly cfg: Config,
    private readonly sealer: Sealer,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const ok = (u: unknown) => redirectAllowed(String(u), cfg.ALLOWED_REDIRECT_URIS);
    this.clientsStore = {
      getClient: (clientId: string) => {
        const c = sealer.open<OAuthClientInformationFull>("client", clientId);
        // checked again here, so an earlier registration cannot keep an address that is no longer allowed
        return c && c.redirect_uris.every(ok) ? { ...c, client_id: clientId } : undefined;
      },
      registerClient: (client) => {
        const bad = client.redirect_uris.filter((u) => !ok(u));
        if (bad.length) throw new InvalidClientMetadataError(`redirect_uri not allowed: ${bad.join(", ")}`);
        const issuedAt = Math.floor(Date.now() / 1000);
        const full = { ...client, client_id_issued_at: issuedAt } as OAuthClientInformationFull;
        const clientId = sealer.seal("client", full);
        log.info("oauth.client_registered", { clientName: client.client_name || null, redirectUris: client.redirect_uris });
        return { ...full, client_id: clientId };
      },
    };
  }

  get resourceUrl() {
    return `${this.cfg.PUBLIC_URL}/mcp`;
  }

  /** Show the JustTawk sign-in page. */
  async authorize(client: OAuthClientInformationFull, params: AuthorizationParams, res: Response): Promise<void> {
    if (params.resource && params.resource.href.replace(/\/+$/, "") !== this.resourceUrl) {
      res.status(400).type("html").send(errorPage("This sign-in link is for a different server."));
      return;
    }
    if (!redirectAllowed(params.redirectUri, this.cfg.ALLOWED_REDIRECT_URIS)) {
      res.status(400).type("html").send(errorPage("This sign-in link would return to an address that is not allowed."));
      return;
    }
    const requested = params.scopes?.length ? params.scopes : SCOPES;
    const unknown = requested.filter((s) => !SCOPES.includes(s));
    if (unknown.length) throw new InvalidScopeError(`Unknown scope: ${unknown.join(", ")}`);
    const req: AuthRequest = {
      clientId: client.client_id,
      clientName: client.client_name || "An app",
      redirectUri: params.redirectUri,
      state: params.state,
      codeChallenge: params.codeChallenge,
      scopes: requested,
      resource: params.resource?.href,
    };
    sendLoginPage(res, this.sealer.seal("authreq", req, AUTHREQ_TTL), req);
  }

  /** Called by the login form handler once JustTawk accepted the person. */
  issueCode(req: AuthRequest, grant: Grant): string {
    const payload: CodePayload = { grant, redirectUri: req.redirectUri, codeChallenge: req.codeChallenge, resource: req.resource, jti: randomUUID() };
    return this.sealer.seal("code", payload, CODE_TTL);
  }

  async challengeForAuthorizationCode(client: OAuthClientInformationFull, code: string): Promise<string> {
    return this.openCode(client, code).codeChallenge;
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    code: string,
    _verifier?: string, // checked by the SDK against challengeForAuthorizationCode (PKCE S256)
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const c = this.openCode(client, code);
    if (redirectUri !== undefined && redirectUri !== c.redirectUri) throw new InvalidGrantError("redirect_uri does not match");
    if (resource && c.resource && resource.href !== c.resource) throw new InvalidTargetError("resource does not match");
    if (!this.usedCodes.use(c.jti, c.exp ?? 0)) throw new InvalidGrantError("Authorization code already used");
    log.info("oauth.signed_in", { person: c.grant.person.id, userType: c.grant.person.userType, scopes: c.grant.scopes, mode: c.grant.mode });
    return this.tokensFor(c.grant, true);
  }

  async exchangeRefreshToken(client: OAuthClientInformationFull, refreshToken: string, scopes?: string[]): Promise<OAuthTokens> {
    const t = this.sealer.open<TokenPayload>("refresh", refreshToken);
    if (!t || !sameClient(t.grant.clientId, client.client_id)) throw new InvalidGrantError("Invalid or expired refresh token. Sign in again.");
    let grant = t.grant;
    if (scopes?.length) {
      if (scopes.some((s) => !grant.scopes.includes(s))) throw new InvalidScopeError("Cannot widen scopes on refresh");
      grant = { ...grant, scopes };
    }
    const out = this.tokensFor(grant, false);
    return { ...out, refresh_token: refreshToken };
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const t = this.sealer.open<TokenPayload>("access", token);
    if (!t) throw new InvalidTokenError("Invalid or expired access token");
    return {
      token,
      clientId: t.grant.clientId,
      scopes: t.grant.scopes,
      expiresAt: t.exp,
      resource: new URL(t.aud),
      extra: { grant: t.grant },
    };
  }

  /** Signing out in Claude revokes the JustTawk personal access token too. */
  async revokeToken(_client: OAuthClientInformationFull, request: OAuthTokenRevocationRequest): Promise<void> {
    const t = this.sealer.open<TokenPayload>("refresh", request.token) || this.sealer.open<TokenPayload>("access", request.token);
    if (!t || t.grant.mode !== "token") return;
    try {
      await new JtClient(this.cfg.JT_API_BASE, t.grant.jt, this.fetchImpl).delete("/api-tokens/current");
      log.info("oauth.revoked", { person: t.grant.person.id });
    } catch (e) {
      log.warn("oauth.revoke_failed", { person: t.grant.person.id, error: (e as Error).message });
    }
  }

  private openCode(client: OAuthClientInformationFull, code: string) {
    const c = this.sealer.open<CodePayload>("code", code);
    if (!c || !sameClient(c.grant.clientId, client.client_id)) throw new InvalidGrantError("Invalid or expired authorization code");
    return c;
  }

  private tokensFor(grant: Grant, withRefresh: boolean): OAuthTokens {
    const now = Math.floor(Date.now() / 1000);
    const left = grant.grantExp - now;
    if (left <= 0) throw new InvalidGrantError("Your JustTawk sign-in has ended. Sign in again.");
    const payload: TokenPayload = { grant, aud: this.resourceUrl };
    return {
      access_token: this.sealer.seal("access", payload, Math.min(ACCESS_TTL, left)),
      token_type: "bearer",
      expires_in: Math.min(ACCESS_TTL, left),
      scope: grant.scopes.join(" "),
      ...(withRefresh ? { refresh_token: this.sealer.seal("refresh", payload, left) } : {}),
    };
  }
}

export const sendLoginPage = (res: Response, sealedReq: string, req: AuthRequest, error?: string, email?: string, status = 200) => {
  // browsers apply form-action to the redirect after the form, so allow the client's callback origin
  let back = "";
  try {
    back = new URL(req.redirectUri).origin;
  } catch {
    back = "";
  }
  res
    .status(status)
    .set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${back}; frame-ancestors 'none'; base-uri 'none'`,
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    })
    .type("html")
    .send(loginPage({ req: sealedReq, clientName: req.clientName, error, email, canWrite: req.scopes.includes("write") }));
};

const sameClient = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
