import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { askQuestions } from "../services/questions.service.js";

const idParam = z.object({ id: z.string().min(1) });

export function registerQuestionRoutes(app: FastifyInstance) {
  // Re-answer every turn of a dialog with the LLM, grounded in the meeting
  // transcript, and compare against the dataset's gold answers + attribution.
  app.get("/dialog/:id/questions", async (req) => {
    const { id } = idParam.parse(req.params);
    return askQuestions(id);
  });
}
