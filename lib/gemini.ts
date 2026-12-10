import type Anthropic from "@anthropic-ai/sdk";
import { getVercelOidcToken } from "@vercel/functions/oidc";
import { isReviewPreview, MAX_REPLY_TOKENS } from "./config";

export const GEMINI_MODEL = "gemini-3.1-flash-lite";
export const GEMINI_25_MODEL = "gemini-2.5-flash-lite";

export function isGeminiModel(model: string) {
  return model === GEMINI_MODEL || model === GEMINI_25_MODEL;
}

interface GeminiReply {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
}

export async function generateGemini(model: string, history: Anthropic.MessageParam[], system: string[]) {
  const apiKey = process.env.GEMINI_API_KEY;
  const useGateway = isReviewPreview() || (process.env.VERCEL === "1" && process.env.AI_GATEWAY_USE_OIDC === "1");
  if (!apiKey && useGateway) return generateGeminiThroughGateway(model, history, system);
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        systemInstruction: { parts: system.map((text) => ({ text })) },
        contents: history.map(({ role, content }) => ({
          role: role === "assistant" ? "model" : "user",
          parts: [{ text: String(content) }],
        })),
        generationConfig: { maxOutputTokens: MAX_REPLY_TOKENS, thinkingConfig: model === GEMINI_25_MODEL ? { thinkingBudget: 0 } : { thinkingLevel: "minimal" } },
      }),
    },
  );
  if (!response.ok) throw new Error(`Gemini returned HTTP ${response.status}`);
  const result: GeminiReply = await response.json();
  const text = result.candidates?.[0]?.content?.parts?.filter(({ thought }) => !thought).map((part) => part.text ?? "").join("");
  const tokens = result.usageMetadata;
  return {
    text: text?.trim() ?? "",
    usage: {
      input_tokens: tokens?.promptTokenCount ?? 0,
      output_tokens: (tokens?.candidatesTokenCount ?? 0) + (tokens?.thoughtsTokenCount ?? 0),
    },
  };
}

async function generateGeminiThroughGateway(model: string, history: Anthropic.MessageParam[], system: string[]) {
  const token = await getVercelOidcToken();
  const response = await fetch("https://ai-gateway.vercel.sh/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
    body: JSON.stringify({
      model: `google/${model}`,
      messages: [{ role: "system", content: system.join("\n\n") }, ...history],
      max_completion_tokens: MAX_REPLY_TOKENS,
    }),
  });
  if (!response.ok) throw new Error(`Gemini gateway returned HTTP ${response.status}`);
  const result: {
    choices?: { message?: { content?: string } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  } = await response.json();
  return {
    text: result.choices?.[0]?.message?.content?.trim() ?? "",
    usage: { input_tokens: result.usage?.prompt_tokens ?? 0, output_tokens: result.usage?.completion_tokens ?? 0 },
  };
}
