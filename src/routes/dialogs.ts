import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { paginationSchema } from "../lib/pagination.js";
import { getDialog, listDialogs } from "../services/dialogs.service.js";

const listQuery = paginationSchema.extend({
  meetingId: z.string().min(1).optional(),
  queryType: z
    .enum(["QUERY_TYPE_SPECIFIC", "QUERY_TYPE_GENERAL", "QUERY_TYPE_YES_NO"])
    .optional(),
  unanswerable: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
});

const detailQuery = z.object({
  resolveAttribution: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export function registerDialogRoutes(app: FastifyInstance) {
  app.get("/dialogs", async (req) => {
    const q = listQuery.parse(req.query);
    return listDialogs(q);
  });

  app.get("/dialog/:id", async (req) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(req.params);
    const { resolveAttribution } = detailQuery.parse(req.query);
    return getDialog(id, resolveAttribution);
  });
}
