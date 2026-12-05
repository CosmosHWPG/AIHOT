// Buffered Responses requests share the normal receipt and business-schema checks in llm.ts.
import type { ContentPart } from "./llm.ts";
import { sha256 } from "../lib/ids.ts";

export interface ResponsesBodyOptions {
  model: string;
  system: string;
  user: string | ContentPart[];
  maxTokens: number;
  purpose: string;
  promptVersion: string;
  json: boolean;
}

export function buildResponsesBody(opts: ResponsesBodyOptions) {
  const content = typeof opts.user === "string" ? opts.user : opts.user.map(part => part.type === "text"
    ? { type: "input_text" as const, text: part.text }
    : { type: "input_image" as const, image_url: part.image_url.url });
  // A cache bucket describes the stable task prefix, not a reader or an article. A provider still
  // decides whether the exact prefix hits; only its returned usage can establish a cache hit.
  const cache = sha256(JSON.stringify({ model: opts.model, purpose: opts.purpose,
    promptVersion: opts.promptVersion, system: sha256(opts.system), json: opts.json }));
  return {
    model: opts.model,
    input: [
      ...(opts.system ? [{ role: "system" as const, content: opts.system }] : []),
      { role: "user" as const, content },
    ],
    max_output_tokens: opts.maxTokens,
    ...(opts.json ? { text: { format: { type: "json_object" as const } } } : {}),
    prompt_cache_key: `corescope:${cache.slice(0, 48)}`,
    stream: false,
    store: false,
  };
}

/** Unknown lifecycle states must not turn an HTTP 200 into a safe-to-repeat paid request. */
export class ResponsesOutputError extends Error {
  readonly reason: string;
  readonly unknown: boolean;
  constructor(reason: string, unknown = false) {
    super(`Responses response not accepted: ${reason}`);
    this.reason = reason;
    this.unknown = unknown;
  }
}

const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function parseResponsesOutput(response: unknown): string {
  if (!object(response)) throw new ResponsesOutputError("invalid_response", true);
  const status = response.status;
  if (status !== "completed") {
    const terminal = status === "failed" || status === "incomplete" || status === "cancelled";
    const reason = terminal || status === "queued" || status === "in_progress" ? status : "unproven_status";
    throw new ResponsesOutputError(reason, !terminal);
  }
  if (response.error != null || response.incomplete_details != null) {
    throw new ResponsesOutputError("inconsistent_terminal_response");
  }
  if (!Array.isArray(response.output)) throw new ResponsesOutputError("invalid_output");
  const messages: Array<{ phase: unknown; text: string }> = [];
  for (const item of response.output) {
    if (!object(item)) throw new ResponsesOutputError("invalid_output_item");
    if (item.type === "reasoning") continue;
    if (item.type !== "message") throw new ResponsesOutputError("unsupported_output_item");
    if (item.role !== "assistant" || item.status !== "completed") throw new ResponsesOutputError("unfinished_output_message");
    if (!Array.isArray(item.content)) throw new ResponsesOutputError("invalid_output_content");
    const parts: string[] = [];
    for (const part of item.content) {
      if (!object(part)) throw new ResponsesOutputError("invalid_output_content");
      if (part.type === "refusal") throw new ResponsesOutputError("refusal");
      if (part.type !== "output_text" || typeof part.text !== "string") throw new ResponsesOutputError("invalid_output_text");
      parts.push(part.text);
    }
    messages.push({ phase: item.phase, text: parts.join("") });
  }
  const final = messages.filter(message => message.phase === "final_answer");
  const text = (final.length ? final : messages.filter(message => message.phase !== "commentary"))
    .map(message => message.text).join("\n").trim();
  if (!text) throw new ResponsesOutputError("empty_output_text");
  return text;
}
