import { loadConfig } from "./config.js";
import { createApp } from "./app.js";
import { log, setLogLevel } from "./log.js";
import { VERSION } from "./tools/index.js";

const cfg = loadConfig();
setLogLevel(cfg.LOG_LEVEL);
const { app } = createApp(cfg);

const server = app.listen(cfg.PORT, cfg.HOST, () => {
  log.info("server.started", { host: cfg.HOST, port: cfg.PORT, version: VERSION, publicUrl: cfg.PUBLIC_URL, jtApi: cfg.JT_API_BASE, mode: cfg.JT_AUTH_MODE, modules: cfg.ENABLED_MODULES });
});

const stop = (signal: string) => {
  log.info("server.stopping", { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
