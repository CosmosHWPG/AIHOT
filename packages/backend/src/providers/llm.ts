// OpenAI-compatible chat calls, always through receipts. One model is enough: `default` is whatever the
// deployment names in LLM_BASE_URL / LLM_API_KEY / LLM_MODEL, and every capability uses it unless the
// site, an environment variable or the admin's model page picks one of the site's named presets
// (site/models.ts).
import type { z } from "zod";
import type { ModelPreset } from "@aihot/contracts/site-config";
import { PRESETS } from "@aihot/site/models";
import { config, credential } from "../config.ts";
import { sha256 } from "../lib/ids.ts";
import { assertAccepted, failureKind, logicalKeyFor, ModelOutputError, ModelUnavailableError, paidRequest, ProviderRejectedError, receiptState, ReceiptBusyError, ReceiptUnknownError, rejectReceivedResponse, type ReceiptRequest } from "./receipts.ts";
export { ModelOutputError } from "./receipts.ts";
import { enterModelCircuit, recordModelHealth, type CircuitPermit } from "./circuit.ts";
import { sql } from "../db.ts";
import { buildResponsesBody, parseResponsesOutput, ResponsesOutputError } from "./responses.ts";

export interface ModelSpec extends ModelPreset {
  key: string;
}

function extraFromEnv(value: string | undefined): Record<string, unknown> | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value) as Record<string, unknown>;
  } catch {
    throw new Error("LLM_EXTRA_JSON must be a JSON object, e.g. {\"enable_thinking\": false}");
  }
}

function reasoningTokensFromEnv(value: string | undefined): number | undefined {
  if (!value) return undefined;
  if (!/^\d+$/.test(value)) throw new Error("LLM_REASONING_TOKENS must be a non-negative integer, e.g. 4000");
  return Number(value);
}

export const MODELS: Record<string, ModelSpec> = {
  // Read from the environment at call time.
  default: {
    key: "default", service: "llm", baseUrlEnv: "LLM_BASE_URL", apiKeyEnv: "LLM_API_KEY",
    get model() { return process.env.LLM_MODEL ?? ""; },
    get extra() { return extraFromEnv(process.env.LLM_EXTRA_JSON); },
    get reasoningTokens() { return reasoningTokensFromEnv(process.env.LLM_REASONING_TOKENS); },
    get jsonMode() { return process.env.LLM_JSON_MODE !== "false"; },
    get vision() { return process.env.LLM_VISION === "true"; },
  },
  // The pack's named presets, each with its own address and key.
  ...Object.fromEntries(Object.entries(PRESETS).map(([key, preset]) => [key, { key, ...preset }])),
};

export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface ChatJsonOptions<S extends z.ZodType> {
  model: string;
  /** One independently operated, evaluated backup. Only availability failures switch providers. */
  fallbackModel?: string;
  purpose: string;
  subject: string;
  promptVersion: string;
  system: string;
  user: string | ContentPart[];
  schema: S;
  temperature?: number;
  maxTokens?: number;
  /** Reuse an exact, schema-valid earlier generation before increasing its output budget. Never re-send it. */
  reusePreviousMaxTokens?: number;
  attemptTag?: string;
  timeoutMs?: number;
  /** false: the model answers in its own text format (no JSON mode); `parse` turns it into the schema's input. */
  json?: boolean;
  parse?: (content: string) => unknown;
}

export interface ChatJsonResult<T> {
  data: T;
  receiptId: number;
  reused: boolean;
  model: string;
  usage: Record<string, unknown> | null;
}

function extractJson(text: string): unknown {
  let t = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fence) t = fence[1]!;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start === -1 || end === -1) throw new ModelOutputError("No JSON object in model output");
  const body = t.slice(start, end + 1);
  try {
    return JSON.parse(body);
  } catch {
    return JSON.parse(escapeControlCharsInStrings(body));
  }
}

/** Models sometimes emit raw newlines or tabs inside JSON strings (multi-line posts); escape only those. */
export function escapeControlCharsInStrings(json: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (const ch of json) {
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      else if (ch < " ") {
        out += ch === "\n" ? "\\n" : ch === "\r" ? "\\r" : ch === "\t" ? "\\t" : `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`;
        continue;
      }
    } else if (ch === '"') inString = true;
    out += ch;
  }
  return out;
}

function isConnectFailure(error: unknown): boolean {
  const code = (error as { cause?: { code?: string } })?.cause?.code ?? (error as { code?: string })?.code;
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT", "CERT_HAS_EXPIRED"].includes(code ?? "");
}

function requestFor<S extends z.ZodType>(opts: ChatJsonOptions<S>, spec: ModelSpec, applyFloor = true) {
  const temperature = opts.temperature ?? 0.2;
  // Never below 512: a smaller cap cut short structured answers down to an empty response (production, 2026-06-19).
  const requestedTokens = Math.max(opts.maxTokens ?? 1500, 512) + (spec.reasoningTokens ?? 0);
  const maxTokens = applyFloor ? Math.max(requestedTokens, spec.outputTokenFloor ?? 0) : requestedTokens;
  const userText = typeof opts.user === "string" ? opts.user : JSON.stringify(opts.user);
  const responses = spec.protocol === "responses";
  const wire = responses ? { protocol: "responses", format: spec.jsonMode && opts.json !== false ? "json_object" : "text",
    endpoint: sha256((credential("models", spec.baseUrlEnv) ?? "").replace(/\/+$/, "")) } : {};
  const request: ReceiptRequest = {
    service: spec.service, model: spec.model, purpose: opts.purpose, subject: opts.subject,
    identity: { model: spec.model, promptVersion: opts.promptVersion, system: sha256(opts.system), user: sha256(userText),
      ...(responses ? wire : { temperature }), maxTokens, extra: spec.extra ?? null },
    requestSummary: { promptVersion: opts.promptVersion, systemHash: sha256(opts.system), userHash: sha256(userText), userChars: userText.length,
      ...(responses ? { ...wire, unknownRecovery: "manual" } : { temperature }), maxTokens },
    attemptTag: opts.attemptTag,
  };
  return { request, temperature, maxTokens, userText };
}

/** A call without a backup waits this long for its answer. */
const TIMEOUT_MS = 120_000;
/**
 * A call with an evaluated backup gives up sooner: the backup takes over at once, and the primary's
 * receipt stays unknown (it may be billed as well). On the steps that have a backup, 6 of about 14,000
 * answers took longer than this (99.9% came within it, the slowest in 77 s), while in an outage every
 * call held its work for the full wait before failing.
 */
const FAILOVER_TIMEOUT_MS = 30_000;

/**
 * With a backup (fallbackModel: editorial/models.ts picks one at another provider), a primary whose
 * outcome is unknown, or that the provider turns away for now, is continued by the backup at once:
 * besides the one release in operations/recover.ts, the other place where an unknown outcome is
 * followed by a second paid request.
 */
export async function chatJson<S extends z.ZodType>(opts: ChatJsonOptions<S>): Promise<ChatJsonResult<z.infer<S>>> {
  if (!opts.fallbackModel) return chatOnce(opts);
  const backupOpts = { ...opts, model: opts.fallbackModel };
  const fallbackFor = logicalKeyFor(requestFor(opts, MODELS[opts.model]!).request);
  const saved = await receiptState(requestFor(backupOpts, MODELS[opts.fallbackModel]!).request);
  // Finish an existing backup attempt before choosing a provider again, even after recovery/restart.
  if (saved && saved !== "failed") return chatOnce(backupOpts, true, fallbackFor);
  try {
    return await chatOnce(opts, true);
  } catch (error) {
    const kind = failureKind(error);
    if (kind !== "unknown" && kind !== "outage") throw error;
    return chatOnce(backupOpts, true, fallbackFor);
  }
}

async function chatOnce<S extends z.ZodType>(opts: ChatJsonOptions<S>, circuit = false, fallbackFor?: string): Promise<ChatJsonResult<z.infer<S>>> {
  const spec = MODELS[opts.model];
  if (!spec) throw new Error(`Unknown model ${opts.model}`);
  if (!config.modelCallsEnabled) throw new ModelUnavailableError("Model calls are disabled (MODEL_CALLS_ENABLED=false)");
  const baseUrl = credential("models", spec.baseUrlEnv);
  const apiKey = credential("models", spec.apiKeyEnv);
  if (!baseUrl || !apiKey || !spec.model) throw new ModelUnavailableError(`Model ${opts.model} is not configured (${spec.baseUrlEnv}, ${spec.apiKeyEnv}${spec.key === "default" ? ", LLM_MODEL" : ""})`);

  const { request, temperature, maxTokens, userText } = requestFor(opts, spec);
  if (fallbackFor) request.fallbackFor = fallbackFor;
  const extra = spec.extra ?? null;
  const responses = spec.protocol === "responses";
  const timeoutMs = spec.timeoutMs ?? opts.timeoutMs ?? (circuit ? FAILOVER_TIMEOUT_MS : TIMEOUT_MS);
  let permit: CircuitPermit;
  const parse = (response: unknown) => {
    const saved = response as { choices?: Array<{ message?: { content?: string } }>; usage?: Record<string, unknown> };
    const content = responses ? parseResponsesOutput(response) : saved?.choices?.[0]?.message?.content ?? "";
    return { data: opts.schema.parse(opts.parse ? opts.parse(content) : extractJson(content)), usage: saved?.usage ?? null };
  };
  const currentKey = logicalKeyFor(request);
  const previous = new Map<string, ReturnType<typeof requestFor<S>>>();
  // An output floor changes the request identity. Reconstruct the old step allowance without the
  // floor; applying it here would hide a usable or unresolved earlier answer behind the new key.
  for (const generation of [requestFor(opts, spec, false),
    ...(opts.reusePreviousMaxTokens === undefined ? [] : [requestFor({ ...opts, maxTokens: opts.reusePreviousMaxTokens }, spec, false)])]) {
    const key = logicalKeyFor(generation.request);
    if (key !== currentKey) previous.set(key, generation);
  }
  if (previous.size) {
    // Full identity, including independent score tag, must match. Subject alone is never enough.
    const keys = [...previous.keys(), currentKey];
    const generations = await sql<{ id: number; logical_key: string; status: string; response: unknown }[]>`
      SELECT id, logical_key, status, response FROM receipts WHERE logical_key = ANY(${keys}::text[])
        AND service = ${spec.service} AND model = ${spec.model} AND purpose = ${opts.purpose} AND subject = ${opts.subject}`;
    // A usable old answer must not hide a pending/unknown request at any applicable allowance.
    for (const generation of generations) {
      if (generation.status === "pending") throw new ReceiptBusyError(`Receipt ${generation.id} is in flight`);
      if (generation.status === "unknown") throw new ReceiptUnknownError(generation.id, `Receipt ${generation.id} has an unknown outcome; generation changes cannot re-send it`);
    }
    for (const [key, generation] of previous) {
      const saved = generations.find(row => row.logical_key === key);
      if (!saved) continue;
      request.requestSummary = { ...request.requestSummary, previousReceiptId: saved.id, previousMaxTokens: generation.maxTokens };
      if (saved.status === "received" || saved.status === "completed") {
        try {
          const valid = parse(saved.response);
          return { ...valid, receiptId: saved.id, reused: true, model: spec.key };
        } catch {
          // Preserve the old evidence; only a new, separately metered identity may replace unusable output.
        }
      }
    }
  }
  const body: Record<string, unknown> = responses ? buildResponsesBody({ model: spec.model, system: opts.system, user: opts.user,
    maxTokens, purpose: opts.purpose, promptVersion: opts.promptVersion, json: spec.jsonMode && opts.json !== false }) : {
    model: spec.model,
    messages: [
      // A prompt given as one user message (the title/summary prompts) has no system message.
      ...(opts.system ? [{ role: "system", content: opts.system }] : []),
      // Multimodal parts go through as parts; plain objects are sent as JSON text.
      { role: "user", content: typeof opts.user === "string" || Array.isArray(opts.user) ? opts.user : userText },
    ],
    temperature,
    max_tokens: maxTokens,
    ...(spec.jsonMode && opts.json !== false ? { response_format: { type: "json_object" } } : {}),
    ...(extra ?? {}),
  };

  const receipt = await paidRequest(
    request,
    async () => {
      const started = performance.now();
      let res: Response;
      let text: string;
      try {
        res = await fetch(`${baseUrl.replace(/\/+$/, "")}/${responses ? "responses" : "chat/completions"}`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        text = await res.text();
        assertAccepted(spec.service, res.status, text);
      } catch (error) {
        const failure = isConnectFailure(error) ? new ProviderRejectedError(`connect failed: ${String(error)}`, null, true) : error;
        // A refusal is the provider answering; any other failure counts against its availability.
        if (circuit) await recordModelHealth(spec.service, permit!, failureKind(failure) !== "refused");
        throw failure;
      }
      if (circuit) await recordModelHealth(spec.service, permit!, false);
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(text);
        if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("Expected a response object");
      } catch {
        json = { unparsable: text.slice(0, 20000) };
      }
      if (responses) {
        try { parseResponsesOutput(json); }
        catch (error) {
          // Nonterminal or unproven HTTP 200 answers may still be running/billed. A transport
          // timeout uses the same unknown receipt path. Terminal unusable answers are saved below
          // with usage and provider identity, then rejected by the common business parsing step.
          if (error instanceof ResponsesOutputError && error.unknown) throw error;
        }
      }
      const finishReason = (json.choices as Array<{ finish_reason?: string }> | undefined)?.[0]?.finish_reason;
      if (finishReason === "content_filter" || finishReason === "sensitive") {
        throw new ProviderRejectedError(`${spec.service} finish_reason=${finishReason}: content_filter`, 200, false, false);
      }
      const nativeUsage = (json.usage && typeof json.usage === "object" && !Array.isArray(json.usage)
        ? json.usage : null) as Record<string, unknown> | null;
      // Keep Responses usage intact; aliases let the existing token accounting read both protocols.
      // A missing cache count stays missing, including when the whole usage object is absent.
      const usage = responses && nativeUsage ? { ...nativeUsage,
        ...(typeof nativeUsage.input_tokens === "number" && Number.isSafeInteger(nativeUsage.input_tokens) && nativeUsage.input_tokens >= 0
          ? { prompt_tokens: nativeUsage.input_tokens } : {}),
        ...(typeof nativeUsage.output_tokens === "number" && Number.isSafeInteger(nativeUsage.output_tokens) && nativeUsage.output_tokens >= 0
          ? { completion_tokens: nativeUsage.output_tokens } : {}),
        ...(nativeUsage.input_tokens_details && typeof nativeUsage.input_tokens_details === "object"
          ? { prompt_tokens_details: nativeUsage.input_tokens_details } : {}) } : nativeUsage;
      return {
        response: { ...json, _latencyMs: Math.round(performance.now() - started) },
        requestId: (json.id as string | undefined) ?? res.headers.get("x-request-id"),
        usage,
        cost: null,
      };
    },
    circuit ? async tx => { permit = await enterModelCircuit(tx, spec.service, timeoutMs); } : undefined,
  );

  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(receipt.response);
  } catch (error) {
    // Unusable output: record it and let a later attempt pay for a fresh answer. A reasoning model that
    // reasoned up to the output limit leaves an empty or cut-off answer; say so, and where to give it room.
    const detail = responses ? error instanceof ResponsesOutputError ? error.message : "Responses output does not match the task schema or text format"
      : (receipt.response as { choices?: Array<{ finish_reason?: string }> }).choices?.[0]?.finish_reason === "length"
      ? `output token limit reached (finish_reason=length): a reasoning model may have spent it reasoning; give it room with ${spec.key === "default" ? "LLM_REASONING_TOKENS" : `reasoningTokens on preset ${spec.key}`}. ${String(error)}`
      : String(error);
    await rejectReceivedResponse(receipt.receiptId, `unusable output: ${detail.slice(0, 500)}`);
    throw new ModelOutputError(`Model ${opts.model} returned unusable output for ${opts.subject}: ${detail.slice(0, 300)}`, receipt.receiptId);
  }
  return { ...parsed, receiptId: receipt.receiptId, reused: receipt.reused, model: spec.key };
}
