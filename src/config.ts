// All settings come from environment variables (see .env.example).
import { z } from "zod";

const list = (v: string) => v.split(",").map((s) => s.trim()).filter(Boolean);

const schema = z.object({
  PORT: z.coerce.number().int().positive().default(8080),
  // Address to listen on: 0.0.0.0 = all interfaces (containers); 127.0.0.1 = only this machine (behind a local proxy)
  HOST: z.string().default("0.0.0.0"),
  // Public HTTPS address of this server, e.g. https://mcp.justtawk.ae (no trailing slash)
  PUBLIC_URL: z.string().url().transform((v) => v.replace(/\/+$/, "")),
  // JustTawk API base, e.g. https://app.justtawk.ae/apis
  JT_API_BASE: z.string().url().default("https://app.justtawk.ae/apis").transform((v) => v.replace(/\/+$/, "")),
  // token   = mint a revocable personal access token per person (needs the api-tokens backend change)
  // session = keep the 1-day login token (works with today's backend; people sign in again daily)
  JT_AUTH_MODE: z.enum(["token", "session"]).default("token"),
  // Days a connector token lasts before the person has to sign in again (token mode)
  TOKEN_DAYS: z.coerce.number().int().min(1).max(365).default(90),
  // One or more 32-byte keys, base64url, comma separated. First one signs; the rest still open old tokens (rotation).
  MCP_SECRET_KEYS: z.string().min(1).transform(list),
  // Where OAuth clients may send people back to after sign-in. Exact addresses, except
  // loopback entries with no port or path, which allow any (see auth/redirect.ts)
  ALLOWED_REDIRECT_URIS: z
    .string()
    .default("https://claude.ai/api/mcp/auth_callback,https://claude.com/api/mcp/auth_callback,http://localhost:,http://127.0.0.1:")
    .transform(list),
  // Which JustTawk areas to expose
  ENABLED_MODULES: z.string().default("pm,helpdesk").transform(list),
  // Number of reverse proxies in front of this server (for client IPs in rate limits and logs)
  TRUST_PROXY: z.coerce.number().int().min(0).default(1),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Config = z.infer<typeof schema>;

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const r = schema.safeParse(env);
  if (!r.success) {
    const problems = r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  for (const k of r.data.MCP_SECRET_KEYS) {
    if (Buffer.from(k, "base64url").length !== 32) throw new Error("Each MCP_SECRET_KEYS entry must be 32 bytes, base64url (run: npm run keygen)");
  }
  const pub = new URL(r.data.PUBLIC_URL);
  if (pub.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(pub.hostname)) {
    throw new Error("PUBLIC_URL must be https (except localhost for development)");
  }
  return r.data;
};
