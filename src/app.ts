import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";
import { config } from "./config.js";
import { AppError, toEnvelope } from "./lib/errors.js";
import { registerMeetingRoutes } from "./routes/meetings.js";
import { registerDialogRoutes } from "./routes/dialogs.js";
import { registerStatsRoutes } from "./routes/stats.js";
import { registerSummaryRoutes } from "./routes/summaries.js";
import { registerQuestionRoutes } from "./routes/questions.js";


export function buildApp(): FastifyInstance {
  const app = Fastify({
    logger: { level: config.LOG_LEVEL },
  });

  app.get("/health", async () => ({ status: "ok" }));

  const api = "/api/v1";
  app.register(
    async (instance) => {
      registerMeetingRoutes(instance);
      registerDialogRoutes(instance);
      registerStatsRoutes(instance);
      registerSummaryRoutes(instance);
      registerQuestionRoutes(instance);

    },
    { prefix: api },
  );

  app.setNotFoundHandler((_req, reply) => {
    reply.code(404).send(toEnvelope("NOT_FOUND", "route not found"));
  });

  app.setErrorHandler((error, req, reply) => {
    if (error instanceof AppError) {
      reply.code(error.statusCode).send(toEnvelope(error.code, error.message));
      return;
    }
    if (error instanceof ZodError) {
      const message = error.issues
        .map((i) => `${i.path.join(".") || "value"}: ${i.message}`)
        .join("; ");
      reply.code(422).send(toEnvelope("VALIDATION_ERROR", message));
      return;
    }
    // Fastify's own validation errors carry a statusCode of 400.
    const e = error as Error & { statusCode?: number };
    if (typeof e.statusCode === "number" && e.statusCode < 500) {
      reply.code(e.statusCode).send(toEnvelope("BAD_REQUEST", e.message));
      return;
    }
    req.log.error(error);
    reply.code(500).send(toEnvelope("INTERNAL_ERROR", "internal server error"));
  });

  return app;
}
