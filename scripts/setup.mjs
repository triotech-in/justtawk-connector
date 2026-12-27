// Writes a .env for a new install, with a secret key made on this machine.
//   node scripts/setup.mjs local
//   node scripts/setup.mjs server mcp.example.com
import { randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";

const [kind, domain] = process.argv.slice(2);
const validDomain = /^(?=.{4,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/i;
if (!(kind === "local" && !domain) && !(kind === "server" && validDomain.test(domain || ""))) {
  console.error("Usage: node scripts/setup.mjs local\n       node scripts/setup.mjs server <your-domain>");
  process.exit(1);
}

const where =
  kind === "local"
    ? { PUBLIC_URL: "http://localhost:8080", HOST: "127.0.0.1", TRUST_PROXY: "0" }
    : { PUBLIC_URL: `https://${domain}`, DOMAIN: domain, HOST: "0.0.0.0", TRUST_PROXY: "1" };
const settings = {
  ...where,
  PORT: "8080",
  JT_API_BASE: "https://app.justtawk.ae/apis",
  JT_AUTH_MODE: "session",
  ENABLED_MODULES: "pm",
  MCP_SECRET_KEYS: randomBytes(32).toString("base64url"),
};

try {
  const text = Object.entries(settings).map(([k, v]) => `${k}=${v}`).join("\n") + "\n";
  writeFileSync(".env", text, { mode: 0o600, flag: "wx" });
} catch (e) {
  if (e.code !== "EEXIST") throw e;
  console.error(".env already exists. Nothing was changed.");
  process.exit(1);
}
console.log("Wrote .env with a new secret key. Keep that file private.");
