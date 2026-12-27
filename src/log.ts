// One JSON line per event on stdout, for the log collector.
// Never pass passwords, tokens or ticket content to these functions.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof LEVELS;

let min: number = LEVELS.info;
export const setLogLevel = (l: Level) => {
  min = LEVELS[l];
};

const write = (level: Level, event: string, fields: Record<string, unknown> = {}) => {
  if (LEVELS[level] < min || process.env.MCP_LOG_SILENT === "true") return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...fields });
  if (level === "error" || level === "warn") process.stderr.write(line + "\n");
  else process.stdout.write(line + "\n");
};

export const log = {
  debug: (e: string, f?: Record<string, unknown>) => write("debug", e, f),
  info: (e: string, f?: Record<string, unknown>) => write("info", e, f),
  warn: (e: string, f?: Record<string, unknown>) => write("warn", e, f),
  error: (e: string, f?: Record<string, unknown>) => write("error", e, f),
};
