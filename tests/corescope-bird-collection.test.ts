// Throwaway PostgreSQL and a local fake CLI only; no real session, X or model call.
import { tag } from "./setup.ts";
import { pollFor } from "./poll.ts";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { closeDb, sql } from "@aihot/backend/db";
import { getBoss, stopBoss } from "@aihot/backend/jobs/queue";
import { collectSource, adaptIntervals, scheduleDueSources } from "@aihot/backend/sources/collect";
import { extractArticleBody } from "@aihot/backend/content/extract";
import { upsertMaterial } from "@aihot/backend/content/materials";
import { birdCredentialFingerprint } from "@aihot/backend/providers/bird-runtime";
import { registerSourceJobs } from "@aihot/backend/jobs/sources";
import { enqueue, QUEUES } from "@aihot/backend/jobs/queue";
import { scheduleBirdSource } from "@aihot/backend/sources/collect";
import { updateSource } from "@aihot/backend/admin/sources";
import type { PgBoss } from "pg-boss";

const T = tag();
const handle = `bd${T.slice(-10)}`;
const sourceId = `test-bird-${T}`;
const profile = `offline-bird-${T}`;
const root = mkdtempSync(path.join(tmpdir(), "corescope-bird-collection-"));
const fixtureFile = path.join(root, "fixture.json");
const startedFile = path.join(root, "started.json");
const releaseFile = path.join(root, "release");
const names = ["BIRD_ENABLED", "BIRD_CLI_PATH", "BIRD_NODE_PATH", "BIRD_CREDENTIAL_MODE", "BIRD_ACCOUNT_PROFILE", "BIRD_AUTH_TOKEN", "BIRD_CT0", "BIRD_CLI_SHA256", "BIRD_EXPECTED_USER_ID", "BIRD_EXPECTED_USERNAME", "COLLECT_KINDS"];
const original = Object.fromEntries(names.map(name => [name, process.env[name]]));
const sourceConfig = { provider: "bird", query: `from:${handle} -filter:replies`, searchType: "Latest",
  bird: { accountProfile: profile, strategy: "user_tweets", initialLookbackHours: 48, maxPagesPerRound: 1 }, _aihot: { initialBackfillLimit: 20 } };
let budget: Array<{ enabled: boolean; per_minute: number; per_hour: number; per_day: number; note: string | null }> = [];
let sequence = 0;
const id = () => String((BigInt(Date.now() - 1288834974657) << 22n) + BigInt(++sequence));
const raw = (tweetId = id()) => ({ id: tweetId, createdAt: new Date(Date.now() - 60_000).toISOString(), text: `Original evidence ${T}`,
  author: { username: handle, name: "Offline Author" }, authorId: "991122" });
function fixture(data: Record<string, unknown>) { writeFileSync(fixtureFile, JSON.stringify(data)); }
const cursor = async () => (await sql<{ cursor: Record<string, any> | null }[]>`SELECT cursor FROM sources WHERE id=${sourceId}`)[0]!.cursor;

before(async () => {
  await getBoss(); // Each file now has an independent database; initialize the queue before fixture cleanup.
  mkdirSync(path.join(root, "dist"));
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "@steipete/bird", version: "0.8.0", type: "module" }));
  writeFileSync(path.join(root, "dist/cli.js"), `import {existsSync,readFileSync,writeFileSync} from 'node:fs';
import {pollFor} from ${JSON.stringify(new URL('./poll.ts', import.meta.url).href)};
const data=JSON.parse(readFileSync(new URL('../fixture.json',import.meta.url),'utf8'));
const command=process.argv.slice(2)[4];
if(data.hold){
  writeFileSync(new URL('../started.json',import.meta.url),'started');
  await pollFor(() => existsSync(new URL('../release',import.meta.url)), 'Bird fixture release', 15000);
}
if(command==='user-tweets')process.stdout.write(JSON.stringify(data.timeline));
else if(command==='read')process.stdout.write(JSON.stringify(data.read));
else {process.stderr.write('offline unsupported command');process.exit(1);}`);
  Object.assign(process.env, { BIRD_ENABLED: "true", BIRD_CLI_PATH: path.join(root, "dist/cli.js"), BIRD_NODE_PATH: process.execPath,
    BIRD_CREDENTIAL_MODE: "process-env", BIRD_ACCOUNT_PROFILE: profile, BIRD_AUTH_TOKEN: "offline_cookie", BIRD_CT0: "offline_csrf" });
  delete process.env.BIRD_CLI_SHA256; delete process.env.BIRD_EXPECTED_USER_ID; delete process.env.BIRD_EXPECTED_USERNAME;
  budget = await sql`SELECT enabled,per_minute,per_hour,per_day,note FROM budgets WHERE service='bird'`;
  await sql`INSERT INTO budgets(service,enabled,per_minute,per_hour,per_day) VALUES('bird',true,10000,10000,10000)
    ON CONFLICT(service) DO UPDATE SET enabled=true,per_minute=10000,per_hour=10000,per_day=10000`;
  await sql`INSERT INTO bird_profile_gate(profile,verified_user_id,verified_username,credential_fingerprint,verified_at)
    VALUES(${profile},'991122','offline',${birdCredentialFingerprint({ authToken: "offline_cookie", ct0: "offline_csrf" })},now())`;
  await sql`INSERT INTO sources(id,name,kind,config,tier,participation_mode,enabled,interval_minutes,next_fetch_at)
    VALUES(${sourceId},'Offline Bird','x_search',${sql.json(sourceConfig)},'T1','editorial',true,120,'2100-01-01')`;
});
beforeEach(async () => {
  if (existsSync(startedFile)) rmSync(startedFile);
  if (existsSync(releaseFile)) rmSync(releaseFile);
  await sql`DELETE FROM receipts WHERE service='bird' AND subject LIKE ${`%${T}%`}`;
  await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`;
  await sql`UPDATE bird_profile_gate SET cooldown_until=NULL,lease_until=NULL,lease_owner=NULL WHERE profile=${profile}`;
  await sql`UPDATE budgets SET enabled=true,per_minute=10000,per_hour=10000,per_day=10000 WHERE service='bird'`;
  await sql`UPDATE sources SET config=${sql.json(sourceConfig)},cursor=NULL,enabled=true,health='unknown',fail_count=0,interval_minutes=120,next_fetch_at='2100-01-01' WHERE id=${sourceId}`;
  fixture({ timeline: { tweets: [raw()], nextCursor: null } });
});
after(async () => {
  const previous = budget[0];
  if (previous) await sql`UPDATE budgets SET enabled=${previous.enabled},per_minute=${previous.per_minute},per_hour=${previous.per_hour},per_day=${previous.per_day},note=${previous.note} WHERE service='bird'`;
  else await sql`DELETE FROM budgets WHERE service='bird'`;
  await sql`DELETE FROM bird_profile_gate WHERE profile=${profile}`;
  await sql`UPDATE sources SET enabled=false WHERE id=${sourceId}`;
  for (const name of names) { if (original[name] === undefined) delete process.env[name]; else process.env[name] = original[name]; }
  await stopBoss(); await closeDb();
  // The only recursive target is the exact OS-created private fixture directory.
  assert.ok(path.resolve(root).startsWith(path.resolve(tmpdir()) + path.sep));
  rmSync(root, { recursive: true, force: true });
});

test("Bird collection commits all confirmed first-page materials, coverage and completed receipt together", async () => {
  const tweets = Array.from({ length: 20 }, () => raw()); fixture({ timeline: { tweets, nextCursor: "older-page" } });
  const result = await collectSource(sourceId);
  assert.equal(result.status, "ok"); assert.equal(result.created, 20);
  const state = (await cursor())!;
  assert.ok(state.initializedAt); assert.equal(state.bird.coverage, "partial"); assert.equal(state.bird.backlog[0].next, "older-page");
  const [receipt] = await sql`SELECT status,cost FROM receipts WHERE service='bird' AND subject=${`source:${sourceId}`}`;
  assert.equal(receipt!.status, "completed"); assert.equal(receipt!.cost, null);
  const stored = await sql`SELECT x_post,identity_key,backfill FROM articles WHERE identity_key IN ${sql(tweets.map(t => `x:${t.id}`))}`;
  assert.equal(stored.length, 20); assert.ok(stored.every(a => a.x_post.provider === "bird" && a.backfill));
});

test("a replay reuses the CLI receipt and neither duplicates nor invents a revision", async () => {
  const first = await collectSource(sourceId); const second = await collectSource(sourceId);
  assert.equal(first.created, 1); assert.equal(second.status, "ok"); assert.equal(second.created, 0); assert.equal(second.revised, 0);
  const attempts = await sql`SELECT id FROM receipt_attempts WHERE service='bird' AND receipt_id IN
    (SELECT id FROM receipts WHERE subject=${`source:${sourceId}`})`;
  assert.equal(attempts.length, 1);
});

test("a Bird-specific operation cannot switch to a paid provider while waiting for capacity", async () => {
  // The operator had already reviewed a Bird route; the source changes before collectSource loads
  // its authoritative snapshot, as can happen during the CLI's minute-budget wait.
  const moved = { provider: "xquik", query: sourceConfig.query, searchType: "Latest" };
  const oldCursor = { lastTweetId: "111", initializedAt: "2026-10-01T00:00:00Z" };
  await sql`UPDATE sources SET config=${sql.json(moved)},cursor=${sql.json(oldCursor)},health='degraded',fail_count=3 WHERE id=${sourceId}`;
  const [before] = await sql`SELECT updated_at,next_fetch_at FROM sources WHERE id=${sourceId}`;
  const runCount = (await sql`SELECT count(*)::int AS n FROM fetch_runs WHERE source_id=${sourceId}`)[0]!.n;
  const receiptCount = (await sql`SELECT count(*)::int AS n FROM receipts WHERE subject=${`source:${sourceId}`}`)[0]!.n;
  const result = await collectSource(sourceId, { force: true, expectedProvider: "bird" });
  assert.equal(result.status, "skipped"); assert.equal(result.error, "provider_changed");
  assert.equal((await sql`SELECT count(*)::int AS n FROM fetch_runs WHERE source_id=${sourceId}`)[0]!.n, runCount);
  assert.equal((await sql`SELECT count(*)::int AS n FROM receipts WHERE subject=${`source:${sourceId}`}`)[0]!.n, receiptCount);
  const [after] = await sql`SELECT health,fail_count,cursor,updated_at,next_fetch_at FROM sources WHERE id=${sourceId}`;
  assert.equal(after!.health, "degraded"); assert.equal(after!.fail_count, 3); assert.deepEqual(after!.cursor, oldCursor);
  assert.equal(after!.updated_at.getTime(), before!.updated_at.getTime());
  assert.equal(after!.next_fetch_at.getTime(), before!.next_fetch_at.getTime());
});

test("a changed source route cannot acknowledge an old in-flight Bird page or overwrite its cursor", async () => {
  const t = raw(); fixture({ timeline: { tweets: [t], nextCursor: null }, hold: true });
  const running = collectSource(sourceId);
  try {
    await pollFor(() => existsSync(startedFile), "Bird fixture to start");
    const moved = { provider: "xquik", query: sourceConfig.query, searchType: "Latest" };
    await sql`UPDATE sources SET config=${sql.json(moved)},cursor=${sql.json({ lastTweetId: "111", initializedAt: "2026-10-01T00:00:00Z" })} WHERE id=${sourceId}`;
  } finally { writeFileSync(releaseFile, "release"); }
  const result = await running;
  assert.equal(result.status, "skipped"); assert.equal((await cursor())!.lastTweetId, "111");
  assert.equal((await sql`SELECT id FROM articles WHERE identity_key=${`x:${t.id}`}`).length, 0);
  assert.equal((await sql`SELECT status FROM receipts WHERE service='bird' AND subject=${`source:${sourceId}`}`)[0]!.status, "received");
});

test("a failed Bird material write rolls back queue, cursor and receipt acknowledgment", async () => {
  const t = raw(); fixture({ timeline: { tweets: [t], nextCursor: null } });
  const functionName = `test_bird_reject_${T}`; const triggerName = `test_bird_trigger_${T}`;
  await sql.unsafe(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.source_id='${sourceId}' THEN RAISE EXCEPTION 'offline material failure'; END IF; RETURN NEW; END $$`);
  await sql.unsafe(`CREATE TRIGGER ${triggerName} BEFORE INSERT ON articles FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
  try {
    const result = await collectSource(sourceId);
    assert.equal(result.status, "failed"); assert.equal(await cursor(), null);
    const [run] = await sql`SELECT detail FROM fetch_runs WHERE source_id=${sourceId} ORDER BY id DESC LIMIT 1`;
    const { owner, ...attribution } = run!.detail;
    assert.deepEqual(attribution, { provider: "bird" }, "failed attribution must not persist the source config or credentials");
    assert.equal(owner.pid, process.pid, "the run retains upstream process ownership for crash recovery");
    assert.equal((await sql`SELECT id FROM articles WHERE identity_key=${`x:${t.id}`}`).length, 0);
    assert.equal((await sql`SELECT status FROM receipts WHERE service='bird' AND subject=${`source:${sourceId}`}`)[0]!.status, "received");
  } finally {
    await sql.unsafe(`DROP TRIGGER ${triggerName} ON articles`); await sql.unsafe(`DROP FUNCTION ${functionName}()`);
  }
});

test("an in-flight Bird page cannot overwrite a newly reviewed head interval or next due date", async () => {
  const t = raw(); fixture({ timeline: { tweets: [t], nextCursor: null }, hold: true });
  const running = collectSource(sourceId);
  const next = new Date(Date.now() + 60_000);
  try {
    await pollFor(() => existsSync(startedFile), "Bird fixture to start");
    const [s] = await sql`SELECT updated_at FROM sources WHERE id=${sourceId}`;
    await updateSource(sourceId, { version: s!.updated_at.toISOString(), patch: { interval_minutes: 180 }, reason: "Review head cadence" },
      "admin:fixture", { nextFetchAt: next });
  } finally { writeFileSync(releaseFile, "release"); }
  const result = await running;
  assert.equal(result.status, "skipped");
  const [s] = await sql`SELECT interval_minutes,next_fetch_at,cursor FROM sources WHERE id=${sourceId}`;
  assert.equal(s!.interval_minutes, 180); assert.equal(s!.next_fetch_at.toISOString(), next.toISOString());
  assert.equal(s!.cursor, null);
  assert.equal((await sql`SELECT status FROM receipts WHERE service='bird' AND subject=${`source:${sourceId}`}`)[0]!.status, "received");
});

test("metadata-only Article follows Bird read, confirms body and receipt without a paid fallback", async () => {
  const t = raw();
  fixture({ timeline: { tweets: [{ ...t, text: "Article preview", article: { title: "Confirmed article", previewText: "Preview only" } }], nextCursor: null },
    read: { ...t, text: "Confirmed article\n\nOriginal complete Article body", article: { title: "Confirmed article", previewText: "Preview only" },
      _raw: { article: { article_results: { result: { title: "Confirmed article", content_state: {
        blocks: [{ type: "unstyled", text: "Original complete Article body" }],
      } } } } } } });
  assert.equal((await collectSource(sourceId)).status, "ok");
  const [a] = await sql`SELECT id,body_status FROM articles WHERE identity_key=${`x:${t.id}`}`;
  assert.equal(a!.body_status, "pending"); assert.equal(await extractArticleBody(a!.id), "ok");
  const [body] = await sql`SELECT title,x_article,x_post FROM articles WHERE id=${a!.id}`;
  assert.equal(body!.title, "Confirmed article"); assert.equal(body!.x_post.bird.bodyLevel, "full");
  assert.equal(body!.x_article.provider, "bird"); assert.match(body!.x_article.text, /Original complete/);
  const [receipt] = await sql`SELECT status,service FROM receipts WHERE id=${body!.x_article.receiptId}`;
  assert.equal(receipt!.service, "bird"); assert.equal(receipt!.status, "completed");
});

test("an Article read containing only commentary and a link remains unconfirmed and acknowledges its non-full result", async () => {
  const t = raw(); const article = { title: "Unconfirmed Article", previewText: "Preview only" };
  fixture({ timeline: { tweets: [{ ...t, text: "Article preview", article }], nextCursor: null },
    read: { ...t, text: "My commentary about the article https://x.com/i/article/888", article } });
  assert.equal((await collectSource(sourceId)).status, "ok");
  const [a] = await sql`SELECT id FROM articles WHERE identity_key=${`x:${t.id}`}`;
  assert.equal(await extractArticleBody(a!.id), "unconfirmed");
  const [body] = await sql`SELECT body_status,x_article,x_post FROM articles WHERE id=${a!.id}`;
  assert.equal(body!.body_status, "unconfirmed"); assert.equal(body!.x_article, null); assert.equal(body!.x_post.bird.bodyLevel, "preview");
  const [receipt] = await sql`SELECT status FROM receipts WHERE service='bird' AND subject=${`article:${a!.id}`}`;
  assert.equal(receipt!.status, "completed");
});

test("legacy providerless material is unconfirmed without consulting the source's new Bird route", async () => {
  const tweetId = id();
  const old = await upsertMaterial({ sourceId, url: `https://x.com/${handle}/status/${tweetId}`, title: "Legacy Article", via: "fetch", bodyStatus: "pending",
    bodyText: "https://x.com/i/article/777", xPost: { tweetId, handle, authorName: handle, text: "https://x.com/i/article/777" } });
  assert.equal(await extractArticleBody(old.articleId), "unconfirmed");
  assert.equal((await sql`SELECT id FROM receipts WHERE service='bird' AND subject=${`article:${old.articleId}`}`).length, 0);
});

test("Bird sources keep their explicit polling plan and schedule through the ordinary fetch queue", async () => {
  await sql`UPDATE sources SET cursor=${sql.json({ lastTweetId: id(), initializedAt: new Date().toISOString() })},next_fetch_at=NULL,interval_minutes=180 WHERE id=${sourceId}`;
  await adaptIntervals();
  assert.equal((await sql`SELECT interval_minutes FROM sources WHERE id=${sourceId}`)[0]!.interval_minutes, 180);
  process.env.COLLECT_KINDS = "x_search"; await scheduleDueSources(10000);
  const direct = await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`;
  assert.ok(direct.length > 0);
  const sharded = await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch-x' AND data->'sourceIds' ? ${sourceId}`;
  assert.equal(sharded.length, 0);
});

test("Bird scheduler queues one oldest successful author and defers remaining due authors without failed runs", async () => {
  const extra = [`${sourceId}-old`, `${sourceId}-recent`]; const all = [sourceId, ...extra];
  for (const [index, source] of extra.entries()) await sql`INSERT INTO sources(id,name,kind,config,tier,participation_mode,enabled,interval_minutes,next_fetch_at,last_ok_at)
    VALUES(${source},'Offline fair queue','x_search',${sql.json({ ...sourceConfig, query: `from:${handle}${index} -filter:replies` })},
      'T1','editorial',true,1440,NULL,${index === 0 ? null : new Date()})`;
  await sql`UPDATE sources SET next_fetch_at=NULL,last_ok_at=now()-interval '1 hour' WHERE id=${sourceId}`;
  process.env.COLLECT_KINDS = 'x_search';
  const before = (await sql`SELECT count(*)::int AS n FROM fetch_runs WHERE source_id IN ${sql(all)}`)[0]!.n;
  try {
    await scheduleDueSources(10000); await scheduleDueSources(10000);
    let jobs = await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId' IN ${sql(all)}`;
    assert.equal(jobs.length, 1); assert.equal(jobs[0]!.data.sourceId, extra[0]);
    await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${extra[0]!}`;
    await sql`UPDATE sources SET last_ok_at=now(),next_fetch_at='2100-01-01' WHERE id=${extra[0]!}`;
    await scheduleDueSources(10000);
    jobs = await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId' IN ${sql(all)}`;
    assert.equal(jobs.length, 1); assert.equal(jobs[0]!.data.sourceId, sourceId);
    assert.equal((await sql`SELECT count(*)::int AS n FROM fetch_runs WHERE source_id IN ${sql(all)}`)[0]!.n, before);
  } finally {
    await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId' IN ${sql(all)}`;
    await sql`UPDATE sources SET enabled=false WHERE id IN ${sql(extra)}`;
  }
});

test("known local budget and profile deferrals do not enqueue work or damage source health", async () => {
  process.env.COLLECT_KINDS = 'x_search';
  await sql`UPDATE sources SET next_fetch_at=NULL WHERE id=${sourceId}`;
  const before = (await sql`SELECT count(*)::int AS n FROM fetch_runs WHERE source_id=${sourceId}`)[0]!.n;
  await sql`UPDATE budgets SET per_minute=0 WHERE service='bird'`;
  try {
    await scheduleDueSources(10000);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`).length, 0);
    assert.equal((await sql`SELECT count(*)::int AS n FROM fetch_runs WHERE source_id=${sourceId}`)[0]!.n, before);
  } finally { await sql`UPDATE budgets SET per_minute=10000 WHERE service='bird'`; }
  await sql`UPDATE bird_profile_gate SET cooldown_until=now()+interval '1 hour' WHERE profile=${profile}`;
  await scheduleDueSources(10000);
  assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`).length, 0);
  assert.equal((await collectSource(sourceId)).status, 'skipped');
  const [latest] = await sql`SELECT status,detail FROM fetch_runs WHERE source_id=${sourceId} ORDER BY id DESC LIMIT 1`;
  assert.equal(latest!.status, 'skipped'); assert.equal(latest!.detail.deferred, true);
  assert.equal(latest!.detail.provider, 'bird');
  const [health] = await sql`SELECT fail_count,health FROM sources WHERE id=${sourceId}`;
  assert.equal(health!.fail_count, 0); assert.equal(health!.health, 'unknown');
});

test("disabled Bird numeric budget allows fair scheduling and collection while keeping receipt accounting", async () => {
  process.env.COLLECT_KINDS = 'x_search';
  await sql`UPDATE sources SET next_fetch_at=NULL WHERE id=${sourceId}`;
  await sql`UPDATE budgets SET enabled=false,per_minute=0,per_hour=0,per_day=0 WHERE service='bird'`;
  try {
    await scheduleDueSources(10000); await scheduleDueSources(10000);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`).length, 1,
      "disabling the numeric budget preserves the ordinary one-author singleton scheduler");
    assert.equal((await collectSource(sourceId)).status, 'ok');
    const [receipt] = await sql`SELECT status,attempts FROM receipts WHERE service='bird' AND subject=${`source:${sourceId}`}`;
    assert.equal(receipt!.status, 'completed'); assert.equal(receipt!.attempts, 1);
    assert.equal((await sql`SELECT id FROM receipt_attempts WHERE service='bird' AND receipt_id IN
      (SELECT id FROM receipts WHERE subject=${`source:${sourceId}`})`).length, 1,
      "an uncapped request is still recorded through the formal provider receipt");
  } finally { await sql`UPDATE budgets SET enabled=true,per_minute=10000,per_hour=10000,per_day=10000 WHERE service='bird'`; }
});

test("disabled Bird numeric budget does not bypass profile cooldown, lease or authenticated identity", async () => {
  process.env.COLLECT_KINDS = 'x_search';
  await sql`UPDATE sources SET next_fetch_at=NULL WHERE id=${sourceId}`;
  await sql`UPDATE budgets SET enabled=false,per_minute=0,per_hour=0,per_day=0 WHERE service='bird'`;
  try {
    await sql`UPDATE bird_profile_gate SET cooldown_until=now()+interval '1 hour' WHERE profile=${profile}`;
    await scheduleDueSources(10000);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`).length, 0);
    assert.equal((await collectSource(sourceId)).status, 'skipped');
    await sql`UPDATE bird_profile_gate SET cooldown_until=NULL,lease_until=now()+interval '1 hour' WHERE profile=${profile}`;
    await scheduleDueSources(10000);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`).length, 0);
    assert.equal((await collectSource(sourceId)).status, 'skipped');
    await sql`UPDATE bird_profile_gate SET lease_until=NULL,verified_at=NULL WHERE profile=${profile}`;
    await scheduleDueSources(10000);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${sourceId}`).length, 0);
    assert.notEqual((await collectSource(sourceId)).status, 'ok');
    assert.equal((await sql`SELECT id FROM receipt_attempts WHERE service='bird' AND receipt_id IN
      (SELECT id FROM receipts WHERE subject=${`source:${sourceId}`})`).length, 0,
      "no CLI request is reserved before the account gate accepts the session");
  } finally {
    await sql`UPDATE bird_profile_gate SET cooldown_until=NULL,lease_until=NULL,verified_at=now() WHERE profile=${profile}`;
    await sql`UPDATE budgets SET enabled=true,per_minute=10000,per_hour=10000,per_day=10000 WHERE service='bird'`;
  }
});

test("an overdue head is queued ahead of an older successful history reader", async () => {
  const extra = `${sourceId}-head`;
  const time = new Date().toISOString();
  await sql`UPDATE sources SET cursor=${sql.json({ bird: { lastTopAt: time, backlog: [{ next: "history", since: time }] } })},
    next_fetch_at=NULL,last_ok_at=now()-interval '1 day',interval_minutes=180 WHERE id=${sourceId}`;
  await sql`INSERT INTO sources(id,name,kind,config,tier,enabled,interval_minutes,next_fetch_at,last_ok_at,cursor)
    VALUES(${extra},'Overdue head','x_search',${sql.json(sourceConfig)},'T1',true,180,NULL,now(),
      ${sql.json({ bird: { lastTopAt: new Date(Date.now()-4*3_600_000).toISOString(), backlog: [] } })})`;
  try {
    await scheduleBirdSource();
    const jobs = await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND state='created' AND data->>'sourceId' IN ${sql([sourceId,extra])}`;
    assert.equal(jobs.length, 1); assert.equal(jobs[0]!.data.sourceId, extra);
  } finally {
    await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${extra}`;
    await sql`UPDATE sources SET enabled=false WHERE id=${extra}`;
  }
});

test("history readers with different head times advance by last successful read rather than oldest head", async () => {
  const extra = `${sourceId}-history`;
  const olderHead = new Date(Date.now()-2*3_600_000).toISOString();
  const newerHead = new Date(Date.now()-3_600_000).toISOString();
  const history = (lastTopAt: string) => ({ bird: { lastTopAt, backlog: [{ next: "history", since: lastTopAt }] } });
  await sql`UPDATE sources SET cursor=${sql.json(history(olderHead))},next_fetch_at=NULL,last_ok_at=now(),interval_minutes=180 WHERE id=${sourceId}`;
  await sql`INSERT INTO sources(id,name,kind,config,tier,enabled,interval_minutes,next_fetch_at,last_ok_at,cursor)
    VALUES(${extra},'Waiting history','x_search',${sql.json(sourceConfig)},'T1',true,180,NULL,now()-interval '1 hour',${sql.json(history(newerHead))})`;
  try {
    await scheduleBirdSource();
    let jobs = await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND state='created' AND data->>'sourceId' IN ${sql([sourceId,extra])}`;
    assert.equal(jobs.length, 1); assert.equal(jobs[0]!.data.sourceId, extra);
    await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${extra}`;
    await sql`UPDATE sources SET next_fetch_at=NULL,last_ok_at=now() WHERE id=${extra}`;
    await sql`UPDATE sources SET last_ok_at=now()-interval '30 minutes' WHERE id=${sourceId}`;
    await scheduleBirdSource();
    jobs = await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND state='created' AND data->>'sourceId' IN ${sql([sourceId,extra])}`;
    assert.equal(jobs.length, 1); assert.equal(jobs[0]!.data.sourceId, sourceId);
  } finally {
    await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId' IN ${sql([sourceId,extra])}`;
    await sql`UPDATE sources SET enabled=false WHERE id=${extra}`;
  }
});

test("scheduled Bird work hands off one serialized job without a minute wait, while a skip does not self-chain", async () => {
  const collecting = process.env.COLLECT_ENABLED;
  const kinds = process.env.COLLECT_KINDS;
  const handlers = new Map<string, (jobs: unknown[]) => Promise<unknown>>();
  const fakeBoss = { work: async (name: string, _options: unknown, handler: (jobs: unknown[])=>Promise<unknown>) => { handlers.set(name, handler); } } as unknown as PgBoss;
  await registerSourceJobs(fakeBoss);
  const extra = `${sourceId}-handoff`;
  await sql`INSERT INTO sources(id,name,kind,config,tier,enabled,interval_minutes,next_fetch_at)
    VALUES(${extra},'Next head','x_search',${sql.json(sourceConfig)},'T1',true,180,NULL)`;
  await sql`UPDATE budgets SET enabled=false,per_minute=0,per_hour=0,per_day=0 WHERE service='bird'`;
  try {
    const job = await enqueue(QUEUES.fetchSource, { sourceId, birdScheduled: true }, { singletonKey: sourceId });
    await sql`UPDATE pgboss.job SET state='active',started_on=now() WHERE id=${job}`;
    await handlers.get(QUEUES.fetchSource)!([{ id: job, data: { sourceId, birdScheduled: true } }]);
    const next = await sql`SELECT data FROM pgboss.job WHERE name='sources.fetch' AND state='created' AND data->>'sourceId'=${extra}`;
    assert.equal(next.length, 1); assert.equal(next[0]!.data.birdScheduled, true);
    assert.equal(await scheduleBirdSource(job!), 0, "the ready successor prevents a second queued Bird job");
    await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId'=${extra}`;
    process.env.COLLECT_KINDS = "rss";
    await handlers.get(QUEUES.fetchSource)!([{ id: job, data: { sourceId, birdScheduled: true } }]);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND state='created' AND data->>'sourceId'=${extra}`).length, 0,
      "a completed old scheduled job cannot restart a collection kind that was removed");
    process.env.COLLECT_KINDS = "x_search";
    process.env.COLLECT_ENABLED = "false";
    await handlers.get(QUEUES.fetchSource)!([{ id: job, data: { sourceId, birdScheduled: true } }]);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND state='created' AND data->>'sourceId'=${extra}`).length, 0,
      "a completed old scheduled job cannot bypass the collection valve");
    process.env.COLLECT_ENABLED = "true";
    await sql`UPDATE sources SET enabled=false WHERE id=${sourceId}`;
    await handlers.get(QUEUES.fetchSource)!([{ id: job, data: { sourceId, birdScheduled: true } }]);
    assert.equal((await sql`SELECT id FROM pgboss.job WHERE name='sources.fetch' AND state='created' AND data->>'sourceId'=${extra}`).length, 0);
  } finally {
    if (collecting === undefined) delete process.env.COLLECT_ENABLED; else process.env.COLLECT_ENABLED = collecting;
    if (kinds === undefined) delete process.env.COLLECT_KINDS; else process.env.COLLECT_KINDS = kinds;
    await sql`DELETE FROM pgboss.job WHERE name='sources.fetch' AND data->>'sourceId' IN ${sql([sourceId,extra])}`;
    await sql`UPDATE sources SET enabled=false WHERE id=${extra}`;
  }
});
