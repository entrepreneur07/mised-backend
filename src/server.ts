import { buildApp } from "./app.js";
import { config } from "./config.js";
import { pool } from "./db/pool.js";

const app = buildApp();

async function main() {
  await app.listen({ host: config.HOST, port: config.PORT });
}

async function shutdown(signal: string) {
  app.log.info(`Received ${signal}, shutting down...`);
  try {
    await app.close();
    await pool.end();
    process.exit(0);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => void shutdown(sig));
}

main().catch((err) => {
  app.log.error(err);
  process.exit(1);
});
