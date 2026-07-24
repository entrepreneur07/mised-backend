import type { FastifyInstance } from "fastify";
import { getStats } from "../services/stats.service.js";

export function registerStatsRoutes(app: FastifyInstance) {
  app.get("/stats", async () => getStats());
}
