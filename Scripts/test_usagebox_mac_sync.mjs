import { strict as assert } from "node:assert";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  antigravitySnapshot,
  claudePlatformSnapshot,
  claudeSnapshot,
  codexSnapshot,
  geminiSnapshot,
  syncOnce,
} from "./usagebox-mac-sync.mjs";

test("an exhausted short quota wins over a permissive weekly quota", () => {
  const reset = "2030-01-02T00:00:00.000Z";
  const codex = codexSnapshot({
    rate_limit: {
      primary_window: { used_percent: 100, reset_at: reset },
      secondary_window: { used_percent: 10 },
    },
  });
  const claude = claudeSnapshot({ five_hour: { utilization: 100, resets_at: reset }, seven_day: { utilization: 10 } });
  for (const row of [codex, claude]) {
    assert.equal(row.remaining_percent, 0);
    assert.equal(row.reset_at, reset);
    assert.equal(JSON.parse(row.details_json).window, "5h limit");
  }
});

test("missing utilization stays unknown and an invalid optional window does not hide a valid one", () => {
  for (const used of [null, undefined, "", false]) {
    assert.throws(() => codexSnapshot({ rate_limit: { primary_window: { used_percent: used } } }), /no numeric quota/);
    assert.equal(
      claudeSnapshot({ five_hour: { utilization: used }, seven_day: { utilization: 25 } }).remaining_percent,
      75,
    );
  }
});

test("Gemini accepts fraction and count formats, keeping the reset on the most constrained bucket", () => {
  const reset = "2030-01-02T00:00:00.000Z";
  const row = geminiSnapshot({
    buckets: [
      { modelId: "a", remainingFraction: 0.6, resetTime: reset },
      { modelId: "b", remaining: 3, limit: 4 },
      { modelId: "c", remaining: null, limit: 100 },
    ],
  });
  assert.equal(row.remaining_percent, 60);
  assert.equal(row.reset_at, reset);
  assert.equal(geminiSnapshot({ buckets: [{ remainingFraction: 0 }] }).remaining_percent, 0);
  assert.throws(() => geminiSnapshot({ buckets: [{ remaining: null, limit: 10 }] }), /no usable bucket/);
});

test("every Antigravity bucket influences the gauge even when optional details run out of space", () => {
  const buckets = Array.from({ length: 100 }, (_, index) => ({
    window: "日".repeat(60),
    remainingFraction: index === 99 ? 0 : 0.8,
  }));
  const row = antigravitySnapshot({ command: { data: { groups: [{ name: "Group", buckets }] } } });
  const details = JSON.parse(row.details_json);
  assert.ok(row.details_json.length <= 2048);
  assert.equal(details.groups.length + details.omitted, 100);
  assert.equal(details.groups[0].remaining_percent, 80);
  assert.equal(row.remaining_percent, 0);
});

const config = { workerUrl: "https://worker.invalid", token: "test" };
function recordUploads(requests) {
  return async (_, init) => {
    requests.push(JSON.parse(init.body));
    return new Response(null, { status: 200 });
  };
}

test("per-collector deadlines preserve successful readings and record failed attempts", async () => {
  const requests = [];
  const collectors = [
    ["codex", async () => codexSnapshot({ rate_limit: { primary_window: { used_percent: 7 } } })],
    [
      "claude",
      async (signal) => {
        await delay(2000, null, { signal });
      },
    ],
  ];
  const { updated } = await syncOnce(config, collectors, recordUploads(requests), 30);
  assert.equal(updated, 1);
  assert.equal(requests.length, 1);
  const [success, failure] = requests[0];
  assert.equal(success.remaining_percent, 93);
  assert.equal(success.measurement_kind, "quota");
  assert.ok(Number.isFinite(Date.parse(success.observed_at)));
  assert.equal(failure.status, "error");
  assert.equal(JSON.parse(failure.details_json).error, "Timed out");
  assert.equal(failure.remaining_percent, undefined);
});

test("a fully failed cycle still uploads its heartbeat and omits arbitrary exception output", async () => {
  const requests = [];
  const result = await syncOnce(
    config,
    [
      [
        "grok",
        async () => {
          throw new Error("private-fixture-value");
        },
      ],
    ],
    recordUploads(requests),
  );
  assert.equal(result.updated, 0);
  assert.equal(requests[0][0].status, "error");
  assert.doesNotMatch(JSON.stringify([requests, result]), /private-fixture-value/);
});

test("a rejected upload propagates independently from provider outcomes", async () => {
  await assert.rejects(() => syncOnce(config, [], async () => new Response(null, { status: 401 })), /HTTP 401/);
});

test("explicit bindings target a named account on success and failure, with provider isolation", async () => {
  const requests = [];
  const bindings = { ...config, accountIds: { codex: "codex:work", grok: "grok:personal" } };
  const collects = [
    ["codex", async () => codexSnapshot({ rate_limit: { primary_window: { used_percent: 4 } } })],
    [
      "grok",
      async () => {
        throw Error();
      },
    ],
  ];
  await syncOnce(bindings, collects, recordUploads(requests));
  assert.deepEqual(
    requests[0].map((row) => row.provider_id),
    ["codex:work", "grok:personal"],
  );
  assert.equal(requests[0][0].display_name, "ChatGPT Plan · work");
  for (const invalid of ["claude:work", "codex:", "codex:work/other", "codex:work:other"]) {
    await assert.rejects(
      () => syncOnce({ ...config, accountIds: { codex: invalid } }, collects, recordUploads(requests)),
      /must match/,
    );
  }
  assert.equal(requests.length, 1);
});

test("Anthropic Console prepaid credits parse exact balance, promo limit, and expiry", async () => {
  const row = claudePlatformSnapshot(
    {
      amount: 12227,
      currency: "USD",
      balance: { credits: { amount_minor: 12227, exponent: 2 } },
      promo_tranches: [{ remaining_amount_minor_units: 12226, granted_amount_minor_units: 20000, expires_at: "2026-12-24T00:00:00Z" }],
    },
    { amount: 2864, resets_at: "2027-01-01T00:00:00Z" },
    "Personal Org",
  );
  assert.equal(row.provider_id, "claudeplatform");
  assert.equal(row.display_name, "Anthropic");
  assert.equal(row.remaining_usd, 122.27);
  assert.equal(row.limit_usd, 200);
  assert.equal(row.reset_at, "2026-12-24T00:00:00.000Z");
  assert.equal(row.measurement_kind, "balance");
  assert.equal(row.currency, "USD");
  const requests = [];
  await syncOnce(config, [["claudeplatform", async () => row]], recordUploads(requests));
  assert.equal(requests[0][0].measurement_kind, "balance");
  assert.equal(requests[0][0].remaining_usd, 122.27);
});
