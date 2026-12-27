// Sealed tokens: AES-256-GCM encrypted, authenticated JSON with an expiry.
// The server keeps no database: OAuth clients, sign-in requests, codes and
// access/refresh tokens are all sealed blobs that only this server can open.
// Each kind of blob uses its own derived key, so one kind can never be
// passed off as another (e.g. a refresh token used as an access token).
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

export type Purpose = "client" | "authreq" | "code" | "access" | "refresh";

const PREFIX: Record<Purpose, string> = { client: "jtc_", authreq: "jtr_", code: "jta_", access: "jto_", refresh: "jtf_" };

export class Sealer {
  private readonly keys: Map<Purpose, Buffer>[];

  constructor(secrets: string[]) {
    if (!secrets.length) throw new Error("At least one secret key is required");
    this.keys = secrets.map((s) => {
      const master = Buffer.from(s, "base64url");
      if (master.length !== 32) throw new Error("Secret keys must be 32 bytes");
      const m = new Map<Purpose, Buffer>();
      for (const p of Object.keys(PREFIX) as Purpose[]) {
        m.set(p, Buffer.from(hkdfSync("sha256", master, "justtawk-mcp", `seal:${p}`, 32)));
      }
      return m;
    });
  }

  /** ttlSeconds: undefined = never expires (client registrations only). */
  seal(purpose: Purpose, payload: object, ttlSeconds?: number): string {
    const body = { ...payload, ...(ttlSeconds ? { exp: Math.floor(Date.now() / 1000) + ttlSeconds } : {}) };
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.keys[0].get(purpose)!, iv);
    c.setAAD(Buffer.from(purpose));
    const ct = Buffer.concat([c.update(JSON.stringify(body), "utf8"), c.final()]);
    return PREFIX[purpose] + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64url");
  }

  /** Returns the payload, or null if the blob is forged, of another kind, or expired. */
  open<T = Record<string, unknown>>(purpose: Purpose, sealed: unknown): (T & { exp?: number }) | null {
    if (typeof sealed !== "string" || !sealed.startsWith(PREFIX[purpose]) || sealed.length > 8192) return null;
    const raw = Buffer.from(sealed.slice(PREFIX[purpose].length), "base64url");
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const ct = raw.subarray(28);
    for (const k of this.keys) {
      try {
        const d = createDecipheriv("aes-256-gcm", k.get(purpose)!, iv);
        d.setAAD(Buffer.from(purpose));
        d.setAuthTag(tag);
        const body = JSON.parse(Buffer.concat([d.update(ct), d.final()]).toString("utf8"));
        if (typeof body.exp === "number" && body.exp <= Math.floor(Date.now() / 1000)) return null;
        return body;
      } catch {
        // try the next (older) key
      }
    }
    return null;
  }
}
