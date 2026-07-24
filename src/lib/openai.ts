import OpenAI from "openai";
import { config } from "../config.js";
import { upstream } from "./errors.js";

let client: OpenAI | null = null;

function getClient(): OpenAI {
  if (!config.OPENAI_API_KEY) {
    throw upstream("OPENAI_API_KEY is not configured");
  }
  if (!client) {
    client = new OpenAI({ apiKey: config.OPENAI_API_KEY });
  }
  return client;
}

export interface CompletionResult {
  text: string;
  usage: { prompt: number; completion: number; total: number } | null;
}

// Single chat completion wrapped with a friendly error + usage extraction.
export async function complete(
  system: string,
  user: string,
  maxTokens = 800,
): Promise<CompletionResult> {
  try {
    const res = await getClient().chat.completions.create({
      model: config.OPENAI_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.2,
      max_tokens: maxTokens,
    });

    const text = res.choices[0]?.message?.content?.trim() ?? "";
    const u = res.usage;
    return {
      text,
      usage: u
        ? { prompt: u.prompt_tokens, completion: u.completion_tokens, total: u.total_tokens }
        : null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "OpenAI request failed";
    throw upstream(message);
  }
}
