// Which addresses a sign-in may return to. Addresses are parsed and compared
// part by part: comparing the start of the text lets another host through.
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

const parse = (raw: string): URL | undefined => {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
};

const isLoopback = (u: URL) => u.protocol === "http:" && LOOPBACK.has(u.hostname);

/** A loopback entry with no port or path, such as "http://localhost:". */
const isAnyPort = (u: URL) => isLoopback(u) && !u.port && u.pathname === "/" && !u.search;

/**
 * `allowed` comes from ALLOWED_REDIRECT_URIS. A loopback entry with no port or
 * path allows any port and path on that host, because desktop clients pick them
 * at run time. Every other entry, loopback ones included, must match exactly.
 */
export const redirectAllowed = (raw: string, allowed: string[]): boolean => {
  const u = parse(raw);
  if (!u || u.username || u.password || raw.includes("#")) return false;
  return allowed.some((entry) => {
    const a = parse(entry);
    if (!a) return false;
    return isAnyPort(a) ? isLoopback(u) && u.hostname === a.hostname : u.href === a.href;
  });
};
