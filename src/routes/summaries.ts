import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { getJob, summarizeDialog, summarizeMeeting } from "../services/summarization.service.js";

const bodySchema = z
  .object({
    model: z.string().min(1).optional(),
    promptVersion: z.string().min(1).optional(),
    force: z.boolean().optional(),
  })
  .default({});

const idParam = z.object({ id: z.string().min(1) });

export function registerSummaryRoutes(app: FastifyInstance) {
  app.post("/meeting/:id/summary", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const opts = bodySchema.parse(req.body ?? {});
    const result = await summarizeMeeting(id, opts);

    if (result.kind === "summary") {
      return reply.code(200).send(result.data);
    }
    return reply.code(202).send({
      jobId: result.jobId,
      status: result.status,
      pollUrl: `/api/v1/summaries/${result.jobId}`,
    });
  });

  app.post("/dialog/:id/summary", async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const opts = bodySchema.parse(req.body ?? {});
    const result = await summarizeDialog(id, opts);
    return reply.code(200).send(result);
  });

  app.get("/summaries/:jobId", async (req) => {
    const { jobId } = z.object({ jobId: z.string().min(1) }).parse(req.params);
    return getJob(jobId);
  });
}
