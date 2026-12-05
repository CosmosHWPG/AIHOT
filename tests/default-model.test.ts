// The engine's own model: one OpenAI-compatible model (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL) runs every
// step of the analysis when nothing picks another one for a step.
import { gate, Reply, stub, tag } from "./setup.ts";
import { analysisStep, SELECTING_SCORE, type AnalysisStep } from "./analysis-steps.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { closeDb, sql } from "@aihot/backend/db";
import { config } from "@aihot/backend/config";
import { z } from "zod";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { analyzeArticle } from "@aihot/backend/editorial/analyze";
import { CAPABILITIES, type Capability } from "@aihot/backend/editorial/models";
import { stopBoss } from "@aihot/backend/jobs/queue";
import { chatJson, MODELS, type ChatJsonOptions } from "@aihot/backend/providers/llm";
import { BudgetExceededError, completeReceipt, ModelOutputError, ModelUnavailableError, ProviderRejectedError, ReceiptBusyError, ReceiptUnknownError } from "@aihot/backend/providers/receipts";
import { autoReleaseUnknownReceipts } from "@aihot/backend/operations/recover";

// Nothing chosen per step: every capability falls back to the `default` model (a step the site
// gives a model of its own is sent back to it by its environment variable).
for (const c of Object.values(CAPABILITIES) as Capability[]) {
  if (c.default === "default") delete process.env[c.env];
  else process.env[c.env] = "default";
}

const T = tag();
const SOURCE = `test-default-model-${T}`;
const seen: Array<{ model: string; step: AnalysisStep }> = [];
const provider = await stub((_hit, req) => {
  const step = analysisStep(req.body);
  seen.push({ model: (JSON.parse(req.body) as { model: string }).model, step });
  const content =
    step === "prefilter" ? { label: "PASS", reason: "测试" }
    : step === "score" ? { attentionScore: SELECTING_SCORE }
    : step === "understand" ? { itemType: "product_launch", authorRole: "principal", tags: ["产品更新"], editorialJudgment: "理由", titleZh: "一个模型的标题", summaryZh: "一个模型写的摘要。第二句。" }
    : step === "structure" ? { category: "ai-products", tags: ["产品更新"], subjects: [], fact: null }
    : "title_zh: 标题\nsummary_zh: 摘要。";
  return { id: `stub-${seen.length}`, choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
});
Object.assign(process.env, { LLM_BASE_URL: `${provider.url}/v1`, LLM_API_KEY: "test-key", LLM_MODEL: "one-model", MODEL_CALLS_ENABLED: "true" });

const RESPONSES_MODEL = "volcengine-deepseek-v4.1-flash";
const summarySchema = z.object({ summary: z.string() });
const responseRequests: Array<{ url: string; body: Record<string, any> }> = [];
const completedResponse = (text = '{"summary":"Responses 摘要"}', usage?: Record<string, unknown>) => ({
  id: "response-local-stub", status: "completed",
  output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text }] }],
  ...(usage ? { usage } : {}),
});
let responseAnswer: () => unknown | Promise<unknown> = () => completedResponse();
const responses = await stub((_hit, req) => {
  responseRequests.push({ url: req.url, body: JSON.parse(req.body) });
  return responseAnswer();
});
Object.assign(process.env, { VOLCENGINE_BASE_URL: `${responses.url}/v1`, VOLCENGINE_API_KEY: "local-responses-key" });
const askResponse = (subject: string, changes: Partial<ChatJsonOptions<typeof summarySchema>> = {}) => chatJson({
  model: RESPONSES_MODEL, purpose: "responses_test", subject: `${T}:${subject}`, promptVersion: "summary@v1",
  system: "请仅输出含 summary 字符串的 JSON 对象。", user: `当前待处理材料 ${subject}`, schema: summarySchema,
  maxTokens: 2048, ...changes,
});
type BudgetFixture = { enabled: boolean; per_minute: number; per_hour: number; per_day: number };
let originalBudget: BudgetFixture | undefined;

before(async () => {
  await sql`INSERT INTO sources (id, name, kind, tier, participation_mode, next_fetch_at) VALUES (${SOURCE}, 'Test default model', 'rss', 'T1', 'editorial', '2100-01-01')`;
  [originalBudget] = await sql<BudgetFixture[]>`SELECT enabled,per_minute,per_hour,per_day FROM budgets WHERE service='llm'`;
  await sql`UPDATE budgets SET enabled=false WHERE service='llm'`;
});
after(async () => {
  await provider.close();
  await responses.close();
  if (originalBudget) await sql`UPDATE budgets SET enabled=${originalBudget.enabled},per_minute=${originalBudget.per_minute},
    per_hour=${originalBudget.per_hour},per_day=${originalBudget.per_day} WHERE service='llm'`;
  await stopBoss();
  await closeDb();
});

test("one model runs the prefilter, both scores, the writing and the structure", async () => {
  const { articleId } = await upsertMaterial({
    sourceId: SOURCE, url: `https://example.com/${T}`, title: `A product launch ${T}`, bodyText: `A company launched a product with pricing and availability. ${T} `.repeat(6),
    bodyStatus: "ok", via: "fetch", publishedAt: new Date(Date.now() - 60_000),
  } as never);
  const res = await analyzeArticle(articleId);
  assert.equal(res!.output!.selected, true);
  assert.equal(res!.output!.titleZh, "一个模型的标题");
  assert.deepEqual(seen.map((r) => r.step).sort(), ["prefilter", "score", "score", "structure", "understand"]);
  assert.ok(seen.every((r) => r.model === "one-model"), "every request names the configured model");
  const services = await sql<{ service: string }[]>`SELECT DISTINCT service FROM receipts WHERE subject LIKE ${`article:${articleId}%`}`;
  assert.deepEqual(services.map((s) => s.service), ["llm"]);
});

test("choosing Responses per article capability preserves the normal five-call selection chain", async () => {
  const keys = ["PREFILTER_MODEL", "SCORE_MODEL", "UNDERSTAND_MODEL", "STRUCTURE_MODEL", "SUMMARIZE_MODEL"];
  const prior = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  const steps: AnalysisStep[] = [];
  responseAnswer = () => {
    const input = responseRequests.at(-1)!.body.input as Array<{ role: string; content: string | Array<{ text?: string }> }>;
    const step = analysisStep(JSON.stringify({ messages: input.map(part => ({ ...part,
      content: typeof part.content === "string" ? part.content : part.content.map(text => text.text ?? "").join(""),
    })) }));
    steps.push(step);
    const content = step === "prefilter" ? { label: "PASS", reason: "领域相关" }
      : step === "score" ? { attentionScore: SELECTING_SCORE }
      : step === "understand" ? { itemType: "product_launch", authorRole: "principal", tags: ["产品更新"], editorialJudgment: "理由", titleZh: "Responses 路由标题", summaryZh: "新路由生成摘要。保留正常规则。" }
      : step === "structure" ? { category: "ai-products", tags: ["产品更新"], subjects: [], fact: null }
      : {};
    return completedResponse(JSON.stringify(content));
  };
  try {
    for (const key of keys) process.env[key] = RESPONSES_MODEL;
    const { articleId } = await upsertMaterial({ sourceId: SOURCE, url: `https://example.com/${T}/responses`, title: `A model launch through Responses ${T}`,
      bodyText: `A company launched a model with pricing and availability. ${T} `.repeat(6),
      bodyStatus: "ok", via: "fetch", publishedAt: new Date(Date.now() - 60_000) } as never);
    const result = await analyzeArticle(articleId);
    assert.equal(result!.output!.selected, true);
    assert.equal(result!.output!.titleZh, "Responses 路由标题");
    assert.deepEqual(steps.sort(), ["prefilter", "score", "score", "structure", "understand"]);
    const receipts = await sql`SELECT service,model,status FROM receipts WHERE subject LIKE ${`article:${articleId}%`}`;
    assert.equal(receipts.length, 5);
    assert.ok(receipts.every(row => row.service === "llm" && row.model === "volcengine/deepseek-v4.1-flash" && row.status === "completed"));
  } finally {
    for (const key of keys) if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key];
    responseAnswer = () => completedResponse();
  }
});

test("a Responses model sends native JSON and plain-text requests, reads final output parts and reuses its paid answer", async () => {
  responseAnswer = () => ({
    ...completedResponse(),
    output: [
      { type: "reasoning", summary: [] },
      { type: "message", role: "assistant", status: "completed", phase: "commentary", content: [{ type: "output_text", text: "处理中" }] },
      { type: "message", role: "assistant", status: "completed", phase: "final_answer", content: [
        { type: "output_text", text: '{"summary":' }, { type: "output_text", text: '"最终摘要"}' },
      ] },
    ],
    choices: [{ message: { content: '{"summary":"wrong chat branch"}' } }],
    usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 64 } },
  });
  const start = responses.hits();
  const first = await askResponse("native-json");
  assert.deepEqual(first.data, { summary: "最终摘要" });
  assert.equal(first.usage!.input_tokens, 100);
  assert.equal(first.usage!.output_tokens, 20);
  assert.equal((first.usage!.input_tokens_details as Record<string, unknown>).cached_tokens, 64);
  const [storedUsage] = await sql`SELECT usage FROM receipts WHERE id=${first.receiptId}`;
  assert.equal(storedUsage!.usage.prompt_tokens, 100);
  assert.equal(storedUsage!.usage.completion_tokens, 20);
  assert.equal(storedUsage!.usage.input_tokens_details.cached_tokens, 64);
  const sent = responseRequests.at(-1)!;
  assert.equal(sent.url, "/v1/responses");
  assert.equal(sent.body.model, "volcengine/deepseek-v4.1-flash");
  assert.equal(sent.body.stream, false);
  assert.equal(sent.body.store, false);
  assert.equal(sent.body.max_output_tokens, 16384, "the reviewed Responses route leaves room for reasoning and the final answer");
  assert.deepEqual(sent.body.text, { format: { type: "json_object" } });
  assert.deepEqual(sent.body.input.map((part: { role: string }) => part.role), ["system", "user"]);
  for (const field of ["messages", "max_tokens", "response_format", "user_id", "temperature"]) assert.ok(!(field in sent.body), `Responses cannot send ${field}`);
  const again = await askResponse("native-json");
  assert.equal(again.receiptId, first.receiptId);
  assert.equal(again.reused, true);
  assert.equal(responses.hits() - start, 1);
  responseAnswer = () => completedResponse("普通文本输出", { input_tokens: 50, output_tokens: 8, input_tokens_details: {} });
  const plain = await askResponse("native-text", { system: "", json: false, parse: content => ({ summary: content }) });
  assert.deepEqual(plain.data, { summary: "普通文本输出" });
  assert.equal(responseRequests.at(-1)!.body.text, undefined);
  assert.deepEqual(responseRequests.at(-1)!.body.input.map((part: { role: string }) => part.role), ["user"]);
  assert.ok(!("cached_tokens" in (plain.usage!.input_tokens_details as Record<string, unknown>)), "an absent cache counter stays unknown, not a reported zero");
});

test("Responses cache identity groups the same task and stable prefix while preserving input-specific receipts", async () => {
  responseAnswer = () => completedResponse();
  const a = await askResponse("cache-a");
  const first = responseRequests.at(-1)!.body.prompt_cache_key;
  const b = await askResponse("cache-b");
  assert.equal(responseRequests.at(-1)!.body.prompt_cache_key, first, "different materials share the task's stable prompt prefix");
  assert.notEqual(a.receiptId, b.receiptId, "provider prompt caching is separate from exact paid-answer reuse");
  assert.equal(typeof first, "string");
  assert.ok(first.length > 0 && first.length <= 64);
  await askResponse("cache-version", { promptVersion: "summary@v2" });
  assert.notEqual(responseRequests.at(-1)!.body.prompt_cache_key, first);
  await askResponse("cache-purpose", { purpose: "another_responses_task" });
  assert.notEqual(responseRequests.at(-1)!.body.prompt_cache_key, first);
  await askResponse("cache-system", { system: "另一个稳定系统规则" });
  assert.notEqual(responseRequests.at(-1)!.body.prompt_cache_key, first);
  const spec = MODELS[RESPONSES_MODEL]!;
  const original = spec.model;
  try {
    spec.model = "volcengine/another-reviewed-model";
    await askResponse("cache-model");
    assert.notEqual(responseRequests.at(-1)!.body.prompt_cache_key, first);
  } finally { spec.model = original; }
});

test("raising the Responses output allowance reuses a valid earlier answer without a second paid request", async () => {
  const spec = MODELS[RESPONSES_MODEL]!;
  const floor = spec.outputTokenFloor;
  responseAnswer = () => completedResponse();
  try {
    for (const state of ["received", "completed"] as const) {
      delete spec.outputTokenFloor;
      const start = responses.hits();
      const old = await askResponse(`floor-valid-${state}`, { maxTokens: 512 });
      assert.equal(responseRequests.at(-1)!.body.max_output_tokens, 512);
      if (state === "completed") await completeReceipt(sql, old.receiptId);
      spec.outputTokenFloor = floor;
      const reused = await askResponse(`floor-valid-${state}`, { maxTokens: 512 });
      assert.equal(reused.receiptId, old.receiptId);
      assert.equal(reused.reused, true);
      assert.deepEqual(reused.data, old.data);
      assert.equal(responses.hits() - start, 1, "a larger allowance cannot buy the same usable answer again");
      const [stored] = await sql`SELECT status,attempts FROM receipts WHERE id=${old.receiptId}`;
      assert.deepEqual({ ...stored }, { status: state, attempts: 1 });
    }
  } finally {
    if (floor === undefined) delete spec.outputTokenFloor; else spec.outputTokenFloor = floor;
  }
});

test("a truncated small Responses answer gets a separate larger allowance while retaining its failed receipt", async () => {
  const spec = MODELS[RESPONSES_MODEL]!;
  const floor = spec.outputTokenFloor;
  responseAnswer = () => responseRequests.at(-1)!.body.max_output_tokens < 16384
    ? { ...completedResponse(), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }
    : completedResponse();
  const start = responses.hits();
  try {
    delete spec.outputTokenFloor;
    await assert.rejects(askResponse("floor-truncated", { maxTokens: 512 }), ModelOutputError);
    const [old] = await sql`SELECT id,status,attempts,request->>'maxTokens' AS max_tokens,response FROM receipts WHERE subject=${`${T}:floor-truncated`}`;
    assert.equal(old!.status, "failed");
    assert.equal(old!.attempts, 1);
    assert.equal(old!.max_tokens, "512");
    spec.outputTokenFloor = floor;
    const result = await askResponse("floor-truncated", { maxTokens: 512 });
    assert.notEqual(result.receiptId, old!.id);
    assert.equal(result.reused, false);
    assert.equal(responseRequests.at(-1)!.body.max_output_tokens, 16384);
    const [unchanged] = await sql`SELECT id,status,attempts,request->>'maxTokens' AS max_tokens,response FROM receipts WHERE id=${old!.id}`;
    assert.deepEqual({ ...unchanged }, { ...old }, "the old failure remains its original one-attempt evidence");
    const [newReceipt] = await sql`SELECT status,attempts FROM receipts WHERE id=${result.receiptId}`;
    assert.deepEqual({ ...newReceipt }, { status: "received", attempts: 1 });
    const again = await askResponse("floor-truncated", { maxTokens: 512 });
    assert.equal(again.receiptId, result.receiptId);
    assert.equal(again.reused, true);
    assert.equal(responses.hits() - start, 2, "the new successful generation is reused on the next attempt");
  } finally {
    if (floor === undefined) delete spec.outputTokenFloor; else spec.outputTokenFloor = floor;
    responseAnswer = () => completedResponse();
  }
});

test("raising the Responses output allowance cannot resend an earlier call that is still pending", async () => {
  const spec = MODELS[RESPONSES_MODEL]!;
  const floor = spec.outputTokenFloor;
  const entered = gate(), release = gate();
  responseAnswer = async () => { entered.open(); await release.promise; return completedResponse(); };
  delete spec.outputTokenFloor;
  const start = responses.hits();
  const active = askResponse("floor-pending", { maxTokens: 512 });
  try {
    await entered.promise;
    spec.outputTokenFloor = floor;
    await assert.rejects(askResponse("floor-pending", { maxTokens: 512 }), ReceiptBusyError);
    assert.equal(responses.hits() - start, 1);
    const [receipt] = await sql`SELECT status,attempts FROM receipts WHERE subject=${`${T}:floor-pending`}`;
    assert.deepEqual({ ...receipt }, { status: "pending", attempts: 1 });
  } finally {
    release.open();
    try { await active; }
    finally {
      if (floor === undefined) delete spec.outputTokenFloor; else spec.outputTokenFloor = floor;
      responseAnswer = () => completedResponse();
    }
  }
});

test("raising the Responses output allowance cannot resend an earlier unknown result", async () => {
  const spec = MODELS[RESPONSES_MODEL]!;
  const floor = spec.outputTokenFloor;
  responseAnswer = () => ({ ...completedResponse(), status: "in_progress" });
  const start = responses.hits();
  try {
    delete spec.outputTokenFloor;
    await assert.rejects(askResponse("floor-unknown", { maxTokens: 512 }), ReceiptUnknownError);
    const [old] = await sql`SELECT id,status,attempts FROM receipts WHERE subject=${`${T}:floor-unknown`}`;
    spec.outputTokenFloor = floor;
    await assert.rejects(askResponse("floor-unknown", { maxTokens: 512 }), ReceiptUnknownError);
    const rows = await sql`SELECT id,status,attempts FROM receipts WHERE subject=${`${T}:floor-unknown`}`;
    assert.equal(rows.length, 1);
    assert.deepEqual({ ...rows[0] }, { ...old });
    assert.equal(responses.hits() - start, 1, "an unproven prior result cannot be hidden by a new output allowance");
  } finally {
    if (floor === undefined) delete spec.outputTokenFloor; else spec.outputTokenFloor = floor;
    responseAnswer = () => completedResponse();
  }
});

test("a Responses task requesting more output than the floor keeps its own larger allowance", async () => {
  responseAnswer = () => completedResponse();
  const result = await askResponse("floor-higher-request", { maxTokens: 20000 });
  assert.equal(result.reused, false);
  assert.equal(responseRequests.at(-1)!.body.max_output_tokens, 20000);
  const [receipt] = await sql`SELECT request FROM receipts WHERE id=${result.receiptId}`;
  assert.equal(receipt!.request.maxTokens, 20000);
});

test("Responses answer reuse distinguishes output formats and endpoints for otherwise identical tasks", async () => {
  responseAnswer = () => completedResponse();
  const start = responses.hits();
  const json = await askResponse("format-and-route");
  const plain = await askResponse("format-and-route", { json: false });
  assert.notEqual(plain.receiptId, json.receiptId, "a text-mode answer cannot replace a JSON-mode request");
  assert.equal(responses.hits() - start, 2);
  const jsonAgain = await askResponse("format-and-route");
  const plainAgain = await askResponse("format-and-route", { json: false });
  assert.equal(jsonAgain.receiptId, json.receiptId);
  assert.equal(plainAgain.receiptId, plain.receiptId);
  assert.ok(jsonAgain.reused && plainAgain.reused);
  assert.equal(responses.hits() - start, 2, "each format reuses only its own paid answer");
  const original = process.env.VOLCENGINE_BASE_URL;
  try {
    process.env.VOLCENGINE_BASE_URL = `${responses.url}/another-v1`;
    const other = await askResponse("format-and-route");
    assert.notEqual(other.receiptId, json.receiptId, "a changed endpoint is a separately configured request");
    assert.equal(responseRequests.at(-1)!.url, "/another-v1/responses");
    assert.equal(responses.hits() - start, 3);
    assert.equal((await askResponse("format-and-route")).receiptId, other.receiptId);
    assert.equal(responses.hits() - start, 3);
  } finally {
    if (original === undefined) delete process.env.VOLCENGINE_BASE_URL; else process.env.VOLCENGINE_BASE_URL = original;
  }
  assert.equal((await askResponse("format-and-route")).receiptId, json.receiptId);
  assert.equal(responses.hits() - start, 3);
});

test("Responses preserves native usage while refusing invalid token counters as accounting aliases", async () => {
  for (const tokens of [1.5, -1]) {
    responseAnswer = () => completedResponse('{"summary":"已完成"}', { input_tokens: tokens, output_tokens: tokens, input_tokens_details: {} });
    const result = await askResponse(`usage-${tokens}`);
    assert.equal(result.data.summary, "已完成");
    const [receipt] = await sql`SELECT usage FROM receipts WHERE id=${result.receiptId}`;
    const [attempt] = await sql`SELECT usage FROM receipt_attempts WHERE receipt_id=${result.receiptId}`;
    for (const usage of [receipt!.usage, attempt!.usage]) {
      assert.equal(usage.input_tokens, tokens, "retain the provider's native metadata for inspection");
      assert.equal(usage.output_tokens, tokens);
      assert.ok(!("prompt_tokens" in usage), "fractional or negative input tokens are not usable accounting evidence");
      assert.ok(!("completion_tokens" in usage));
      assert.ok(!("cached_tokens" in usage.input_tokens_details), "an absent cache counter does not become zero");
    }
  }
});

test("HTTP 200 needs a terminal usable Responses answer and schema-valid business content", async () => {
  const cases = [
    ["schema", completedResponse('{"summary":42}')],
    ["truncated", { ...completedResponse(), status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }],
    ["refused", { ...completedResponse(), output: [{ type: "message", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: "not available" }] }] }],
    ["empty", completedResponse("   ")],
  ] as const;
  for (const [subject, response] of cases) {
    responseAnswer = () => response;
    await assert.rejects(askResponse(subject));
    const [receipt] = await sql`SELECT status FROM receipts WHERE subject=${`${T}:${subject}`}`;
    assert.equal(receipt!.status, "failed", `a terminal ${subject} answer is retained as failed rather than accepted`);
  }
});

test("unfinished or unproven Responses outcomes remain unknown and are not automatically bought again", async () => {
  for (const status of ["queued", "in_progress", undefined]) {
    const subject = `unknown-${status ?? "missing"}`;
    responseAnswer = () => { const value: Record<string, unknown> = completedResponse(); if (status) value.status = status; else delete value.status; return value; };
    const start = responses.hits();
    await assert.rejects(askResponse(subject), ReceiptUnknownError);
    await autoReleaseUnknownReceipts(Date.now() + 31 * 60_000);
    await assert.rejects(askResponse(subject), ReceiptUnknownError);
    assert.equal(responses.hits() - start, 1);
    const [receipt] = await sql`SELECT status,attempts FROM receipts WHERE subject=${`${T}:${subject}`}`;
    assert.deepEqual({ ...receipt }, { status: "unknown", attempts: 1 });
  }
});

test("Responses preserves provider failure, timeout, model valve and enabled budget gates", async () => {
  responseAnswer = () => new Reply(503, { error: { message: "temporary outage" } });
  await assert.rejects(askResponse("http-503"), ProviderRejectedError);
  assert.equal((await sql`SELECT status FROM receipts WHERE subject=${`${T}:http-503`}`)[0]!.status, "failed");
  const release = gate();
  responseAnswer = async () => { await release.promise; return completedResponse(); };
  const spec = MODELS[RESPONSES_MODEL]!;
  const timeout = spec.timeoutMs;
  try {
    spec.timeoutMs = 150;
    await assert.rejects(askResponse("timeout"), ReceiptUnknownError);
    await assert.rejects(askResponse("timeout"), ReceiptUnknownError);
    assert.equal((await sql`SELECT attempts FROM receipts WHERE subject=${`${T}:timeout`}`)[0]!.attempts, 1);
  } finally { if (timeout === undefined) delete spec.timeoutMs; else spec.timeoutMs = timeout; release.open(); }
  responseAnswer = () => completedResponse();
  const start = responses.hits();
  const enabled = config.modelCallsEnabled;
  try {
    config.modelCallsEnabled = false;
    await assert.rejects(askResponse("model-disabled"), ModelUnavailableError);
  } finally { config.modelCallsEnabled = enabled; }
  assert.equal(responses.hits(), start);
  try {
    await sql`UPDATE budgets SET enabled=true,per_minute=0,per_hour=0,per_day=0 WHERE service='llm'`;
    await assert.rejects(askResponse("budget-disabled"), BudgetExceededError);
    assert.equal(responses.hits(), start);
    await sql`UPDATE budgets SET enabled=false WHERE service='llm'`;
    assert.equal((await askResponse("budget-open")).data.summary, "Responses 摘要", "closing the budget switch ignores retained zero limits");
  } finally {
    if (originalBudget) await sql`UPDATE budgets SET enabled=false,per_minute=${originalBudget.per_minute},per_hour=${originalBudget.per_hour},per_day=${originalBudget.per_day} WHERE service='llm'`;
  }
});
