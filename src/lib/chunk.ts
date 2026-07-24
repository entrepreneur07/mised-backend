import { getEncoding, type Tiktoken } from "js-tiktoken";

let enc: Tiktoken | null = null;

function encoder(): Tiktoken {
  // cl100k_base is a good general-purpose tokenizer for estimating budget.
  if (!enc) enc = getEncoding("cl100k_base");
  return enc;
}

export function countTokens(text: string): number {
  return encoder().encode(text).length;
}

// Pack ordered lines into chunks that each stay under `budgetTokens`.
// A single oversized line becomes its own chunk (best effort).
export function chunkLines(lines: string[], budgetTokens: number): string[] {
  const chunks: string[] = [];
  let current: string[] = [];
  let currentTokens = 0;

  for (const line of lines) {
    const lineTokens = countTokens(line);
    if (current.length > 0 && currentTokens + lineTokens > budgetTokens) {
      chunks.push(current.join("\n"));
      current = [];
      currentTokens = 0;
    }
    current.push(line);
    currentTokens += lineTokens;
  }
  if (current.length > 0) chunks.push(current.join("\n"));
  return chunks;
}
