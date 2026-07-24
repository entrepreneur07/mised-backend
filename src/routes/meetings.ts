import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { paginationSchema } from "../lib/pagination.js";
import { getMeeting, getSpeakers, listMeetings } from "../services/meetings.service.js";

const listQuery = paginationSchema.extend({
  sort: z.enum(["meeting_id", "segment_count", "speaker_count"]).default("meeting_id"),
  order: z.enum(["asc", "desc"]).default("asc"),
});

const detailQuery = z.object({
  segLimit: z.coerce.number().int().min(1).max(500).default(100),
  segOffset: z.coerce.number().int().min(0).default(0),
  includeSegments: z
    .enum(["true", "false"])
    .default("true")
    .transform((v) => v === "true"),
});

export function registerMeetingRoutes(app: FastifyInstance) {
  app.get("/meetings", async (req) => {
    const q = listQuery.parse(req.query);
    return listMeetings(q);
  });

  app.get("/meeting/:id", async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const q = detailQuery.parse(req.query);
    return getMeeting(id, q);
  });

  app.get("/meeting/:id/speakers", async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    return getSpeakers(id);
  });
}
