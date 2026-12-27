// Signing a person in to JustTawk on the connector's sign-in page.
// The password goes straight to JustTawk's own login and is never stored or logged.
import type { Config } from "../config.js";
import { JtClient, JtError, USER_AGENT } from "./client.js";
import { log } from "../log.js";

export type Person = {
  id: string;
  email: string;
  name: string;
  userType: "user" | "teamMember";
  clientId: string; // workspace (owner) id
  role?: string; // team member role in JustTawk; owners have none
};

/** What the connector keeps (sealed) to call JustTawk as this person. */
export type Grant = {
  jt: string; // JustTawk token: a jtp_ personal access token (token mode) or the 1-day login JWT (session mode)
  jtTokenId?: string; // id of the personal access token, used to revoke it
  mode: "token" | "session";
  person: Person;
  scopes: string[]; // "read" and optionally "write"
  clientId: string; // OAuth client (e.g. Claude) this grant was issued to
  grantExp: number; // unix seconds when the JustTawk token stops working
};

const decodeJwt = (jwt: string): Record<string, any> => {
  try {
    return JSON.parse(Buffer.from(jwt.split(".")[1] || "", "base64url").toString("utf8"));
  } catch {
    return {};
  }
};

export class LoginError extends Error {}

export const signIn = async (
  cfg: Config,
  { email, password, scopes, oauthClientId }: { email: string; password: string; scopes: string[]; oauthClientId: string },
  fetchImpl: typeof fetch = fetch,
): Promise<Grant> => {
  let res: Response;
  try {
    res = await fetchImpl(`${cfg.JT_API_BASE}/idpass-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify({ email, password }),
      signal: AbortSignal.timeout(30_000),
      redirect: "error",
    });
  } catch (e) {
    const err = e as Error & { cause?: { code?: string; message?: string } };
    log.warn("jt.login_unreachable", { error: err?.name, message: err?.message?.slice(0, 120), cause: err?.cause?.code || err?.cause?.message?.slice(0, 120) });
    throw new LoginError(err?.name === "TimeoutError" ? "JustTawk took too long to answer. Try again." : "Could not reach JustTawk. Try again in a moment.");
  }
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body?.token) {
    if (res.status === 400 || res.status === 401) throw new LoginError("Email or password is incorrect.");
    throw new LoginError("JustTawk could not sign you in right now. Try again in a moment.");
  }
  const claims = decodeJwt(body.token);
  const userType = claims.userType === "teamMember" ? "teamMember" : "user";
  const person: Person = {
    id: String(claims.id || body.memberId || body.userId),
    email: String(claims.email || email),
    name: String(body.name || claims.email || email),
    userType,
    clientId: String(userType === "teamMember" ? claims.clientId || body.userId : claims.id || body.userId),
    ...(userType === "teamMember" && claims.role ? { role: String(claims.role) } : {}),
  };

  if (cfg.JT_AUTH_MODE === "session") {
    return { jt: body.token, mode: "session", person, scopes, clientId: oauthClientId, grantExp: Number(claims.exp) || Math.floor(Date.now() / 1000) + 3600 };
  }

  // token mode: swap the short login for a revocable personal access token
  const jt = new JtClient(cfg.JT_API_BASE, body.token, fetchImpl);
  try {
    const r = await jt.post<{ data: { token: string; id: string; expiresAt: string } }>("/api-tokens", {
      name: "Claude connector (MCP)",
      scopes,
      expiresInDays: cfg.TOKEN_DAYS,
    });
    return {
      jt: r.data.token,
      jtTokenId: r.data.id,
      mode: "token",
      person,
      scopes,
      clientId: oauthClientId,
      grantExp: Math.floor(new Date(r.data.expiresAt).getTime() / 1000),
    };
  } catch (e) {
    if (e instanceof JtError && e.status === 404) {
      throw new LoginError("This JustTawk server does not support connector tokens yet. Ask IT to deploy the api-tokens update (or run the connector with JT_AUTH_MODE=session).");
    }
    if (e instanceof JtError && e.status === 409) throw new LoginError(e.message);
    throw new LoginError("Signed in, but JustTawk could not create a connector token. Try again in a moment.");
  }
};
