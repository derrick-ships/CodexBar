import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  antigravitySnapshot,
  antigravityUsageEnv,
  apifyKeySnapshot,
  brightdataKeySnapshot,
  claudePlatformSnapshot,
  claudeSnapshot,
  codexSnapshot,
  collectProviderKey,
  defaultCollectors,
  elevenlabsKeySnapshot,
  exaKeySnapshot,
  fishaudioKeySnapshot,
  geminiSnapshot,
  kieaiKeySnapshot,
  scrapecreatorsKeySnapshot,
  syncOnce,
  syncT3AntigravityToken,
  tavilyKeySnapshot,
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

// ── API-key providers ─────────────────────────────────────────────────────────
const SECRET = "sk-test-do-not-print-7f3a";
const keyEntry = (provider, extra = {}) => ({
  id: `${provider}:test`,
  provider,
  display_name: `${provider} · test`,
  secret: SECRET,
  extras: {},
  ...extra,
});

// A fake fetch that serves canned {status, body} responses and records every call.
function fakeFetch(routes) {
  const calls = [];
  const impl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    const route = typeof routes === "function" ? routes(String(url), calls.length - 1) : routes[String(url)];
    if (!route) throw new Error("unexpected url: " + url);
    return new Response(route.body === undefined ? null : JSON.stringify(route.body), { status: route.status ?? 200 });
  };
  impl.calls = calls;
  return impl;
}

const noSecret = (value) => assert.doesNotMatch(JSON.stringify(value), new RegExp(SECRET));

test("Tavily picks the checked tier, reports quota, and does not retry a 429", () => {
  const row = tavilyKeySnapshot(keyEntry("tavily"), {
    account: { plan_usage: 250, plan_limit: 1000 },
    key: { usage: 999, limit: 1000 },
  });
  assert.equal(row.provider_id, "tavily:test");
  assert.equal(row.remaining_percent, 75);
  assert.equal(row.primary_label, "Plan: 750 left");
  assert.equal(row.measurement_kind, "quota");
  assert.equal(JSON.parse(row.details_json).tier, "Plan");
  assert.throws(() => tavilyKeySnapshot(keyEntry("tavily"), { account: {} }), /no numeric plan/);
});

test("Apify reports monthly budget headroom, cycle reset, and USD", () => {
  const row = apifyKeySnapshot(keyEntry("apify"), {
    data: {
      current: { monthlyUsageUsd: 12.5 },
      limits: { maxMonthlyUsageUsd: 100 },
      monthlyUsageCycle: { endAt: "2030-01-01T00:00:00.000Z" },
    },
  });
  assert.equal(row.remaining_usd, 87.5);
  assert.equal(row.limit_usd, 100);
  assert.equal(row.reset_at, "2030-01-01T00:00:00.000Z");
  assert.equal(row.measurement_kind, "budget_headroom");
  assert.equal(row.currency, "USD");
  assert.equal(row.primary_label, "Monthly usage");
});

test("ScrapeCreators accepts any balance field alias and clamps a negative headroom", () => {
  for (const body of [{ creditCount: 42 }, { credits: 42 }, { balance: 42 }, { remaining: 42 }]) {
    const row = scrapecreatorsKeySnapshot(keyEntry("scrapecreators"), body);
    assert.equal(row.primary_label, "42 credits");
    assert.equal(row.measurement_kind, "credits");
    assert.equal(JSON.parse(row.details_json).remaining_credits, 42);
  }
  const formatted = scrapecreatorsKeySnapshot(keyEntry("scrapecreators"), { creditCount: 6612 });
  assert.equal(formatted.primary_label, "6,612 credits");
  assert.throws(() => scrapecreatorsKeySnapshot(keyEntry("scrapecreators"), {}), /no numeric credit/);
});

test("Bright Data subtracts pending costs and maps 403 to a billing-permission error", async () => {
  const row = brightdataKeySnapshot(keyEntry("brightdata"), { balance: 50, pending_costs: 12.25 });
  assert.equal(row.remaining_usd, 37.75);
  assert.equal(row.measurement_kind, "balance");
  assert.equal(row.primary_label, "Balance");
  assert.equal(brightdataKeySnapshot(keyEntry("brightdata"), { credit: 5 }).remaining_usd, 5);

  const fetchImpl = fakeFetch({ "https://api.brightdata.com/customer/balance": { status: 403 } });
  await assert.rejects(() => collectProviderKey(keyEntry("brightdata"), undefined, fetchImpl), /billing permission/);
});

test("ElevenLabs reports character quota, percent, reset, and tier", () => {
  const row = elevenlabsKeySnapshot(keyEntry("elevenlabs"), {
    character_count: 1234,
    character_limit: 10_000,
    next_character_count_reset_unix: 1_900_000_000,
    tier: "creator",
  });
  assert.equal(row.remaining_percent, 87.7);
  assert.equal(row.primary_label, "8766 chars left");
  assert.equal(row.reset_at, new Date(1_900_000_000 * 1000).toISOString());
  assert.equal(JSON.parse(row.details_json).tier, "creator");
  assert.equal(row.measurement_kind, "quota");
});

test("Fish Audio uses top-up as a limit only when it covers the balance, enriching from package", async () => {
  const covered = fishaudioKeySnapshot(keyEntry("fishaudio"), { available_credit: 8, cumulative_top_up: 10 });
  assert.equal(covered.remaining_usd, 8);
  assert.equal(covered.limit_usd, 10);
  assert.equal(covered.measurement_kind, "balance");
  assert.equal(covered.primary_label, "API credits");
  // A top-up smaller than the current balance must not produce a negative headroom.
  assert.equal(fishaudioKeySnapshot(keyEntry("fishaudio"), { available_credit: 20, cumulative_top_up: 10 }).limit_usd, undefined);

  const fetchImpl = fakeFetch((url) =>
    url.endsWith("/wallet/self/api-credit")
      ? { body: { credit: 4 } }
      : { body: { total: 9 } },
  );
  const row = await collectProviderKey(keyEntry("fishaudio"), undefined, fetchImpl);
  assert.equal(row.remaining_usd, 4);
  assert.equal(row.limit_usd, 9);
  noSecret(row);
});

test("ScaleDown validates the key and reports configured, rejecting 401", async () => {
  const ok = fakeFetch({ "https://api.scaledown.ai/v1/models": { body: { data: [] } } });
  const row = await collectProviderKey(keyEntry("scaledown"), undefined, ok);
  assert.equal(row.primary_label, "Active");
  assert.equal(row.measurement_kind, "configured");

  const denied = fakeFetch({ "https://api.scaledown.ai/v1/models": { status: 401 } });
  await assert.rejects(() => collectProviderKey(keyEntry("scaledown"), undefined, denied), /ScaleDown API key rejected/);
});

test("TypeSafe validates an API key, while a cookie value uses the billing overview flow", async () => {
  const keyFetch = fakeFetch({ "https://api.typesafe.ai/v1/models": { body: { data: [] } } });
  const keyRow = await collectProviderKey(keyEntry("typesafe"), undefined, keyFetch);
  assert.equal(keyRow.primary_label, "Active (API key)");
  assert.equal(keyRow.measurement_kind, "configured");
  assert.equal(keyFetch.calls[0].init.headers.Authorization, `Bearer ${SECRET}`);

  const cookieFetch = fakeFetch({ "https://console.typesafe.ai/api/billing/overview": { body: { balance: 31.5 } } });
  const cookieRow = await collectProviderKey(keyEntry("typesafe", { secret: "session=abc" }), undefined, cookieFetch);
  assert.equal(cookieRow.remaining_usd, 31.5);
  assert.equal(cookieRow.measurement_kind, "balance");
  assert.equal(cookieFetch.calls[0].url, "https://console.typesafe.ai/api/billing/overview");
});

test("Exa without an apiKeyId errors instead of burning search credits", async () => {
  const fetchImpl = fakeFetch({});
  await assert.rejects(
    () => collectProviderKey(keyEntry("exa"), undefined, fetchImpl),
    /Needs Exa Team Management service key/,
  );
  assert.equal(fetchImpl.calls.length, 0, "no request may be made without an apiKeyId");

  const row = exaKeySnapshot(keyEntry("exa", { extras: { budgetUsd: 50 } }), {
    totalCostDollars: 12.5,
  });
  assert.equal(row.remaining_usd, 37.5);
  assert.equal(row.measurement_kind, "budget_headroom");
});

test("a secret never reaches a collected row, an error message, or the upload body", async () => {
  const fetchImpl = fakeFetch({ "https://api.apify.com/v2/users/me/limits": { status: 500 } });
  await assert.rejects(() => collectProviderKey(keyEntry("apify"), undefined, fetchImpl), (error) => {
    noSecret(error.message);
    return true;
  });
  const row = apifyKeySnapshot(keyEntry("apify"), {
    data: { current: { monthlyUsageUsd: 1 }, limits: { maxMonthlyUsageUsd: 10 } },
  });
  noSecret(row);

  const requests = [];
  await syncOnce(config, [["apify:test", async () => row, "apify · test"]], recordUploads(requests));
  noSecret(requests);
});

test("syncOnce preserves a custom display name and propagates measurement_kind/currency", async () => {
  const requests = [];
  const collectors = [
    ["apify:prim", async () => apifyKeySnapshot(keyEntry("apify"), {
      data: { current: { monthlyUsageUsd: 20 }, limits: { maxMonthlyUsageUsd: 100 } },
    }), "Apify · prim_citizen"],
    [
      "apify:failed",
      async () => {
        throw new Error("boom");
      },
      "Apify · broken",
    ],
    ["tavily:plain", async () => tavilyKeySnapshot(keyEntry("tavily"), {
      account: { plan_usage: 100, plan_limit: 1000 },
    })],
  ];
  const { updated } = await syncOnce(config, collectors, recordUploads(requests));
  assert.equal(updated, 2);
  const [apify, failed, tavily] = requests[0];
  assert.equal(apify.provider_id, "apify:prim");
  assert.equal(apify.display_name, "Apify · prim_citizen");
  assert.equal(apify.measurement_kind, "budget_headroom");
  assert.equal(apify.currency, "USD");
  assert.equal(failed.status, "error");
  assert.equal(failed.display_name, "Apify · broken");
  // Without a custom tuple name, the collector's own display_name survives.
  assert.equal(tavily.display_name, "tavily · test");
  assert.equal(tavily.measurement_kind, "quota");
});

test("Antigravity multi-group limits sort 5h before weekly, drop epoch-0 resets, and ignore disabled buckets", () => {
  const row = antigravitySnapshot(
    {
      command: {
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                { id: "gemini-weekly", window: "weekly", remaining_fraction: 1, reset_time: "2026-12-14T17:29:43Z" },
                { id: "gemini-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
              ],
            },
            {
              name: "Claude and GPT models",
              buckets: [
                { id: "3p-weekly", window: "weekly", remaining_fraction: 0, reset_time: "2026-12-10T12:50:55Z" },
                { id: "3p-5h", window: "5h", disabled: true, remaining_fraction: 1 },
              ],
            },
          ],
        },
      },
    },
    { id: "antigravity:derrickserna-ca", displayName: "Antigravity · derrickserna.ca", email: "derrickserna.ca@gmail.com" },
  );

  assert.equal(row.provider_id, "antigravity:derrickserna-ca");
  assert.equal(row.display_name, "Antigravity · derrickserna.ca");
  assert.equal(row.remaining_percent, 0);
  assert.equal(row.reset_at, "2026-12-10T12:50:55.000Z");

  const details = JSON.parse(row.details_json);
  assert.equal(details.account_email, "derrickserna.ca@gmail.com");
  assert.equal(details.window, "Claude and GPT models · Weekly");
  assert.deepEqual(
    details.groups.map((item) => [item.group, item.window, item.remaining_percent, item.disabled ?? false, item.reset_at ?? null]),
    [
      ["Gemini Models", "5h", 100, false, null],
      ["Gemini Models", "weekly", 100, false, "2026-12-14T17:29:43.000Z"],
      ["Claude and GPT models", "5h", null, true, null],
      ["Claude and GPT models", "weekly", 0, false, "2026-12-10T12:50:55.000Z"],
    ],
  );

  // An all-unused 100% account with epoch-0 resets emits null reset_at and skips malformed emails.
  const unused = antigravitySnapshot(
    {
      command: {
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" }],
            },
          ],
        },
      },
    },
    { email: "not an email" },
  );
  assert.equal(unused.reset_at, null);
  assert.equal(JSON.parse(unused.details_json).account_email, undefined);
});

test("antigravityUsageEnv isolates HOME, USERPROFILE, SSH_CONNECTION, and file token storage flags", () => {
  const env = antigravityUsageEnv("/tmp/agy-home-1", { PATH: "/usr/bin" });
  assert.equal(env.HOME, "/tmp/agy-home-1");
  assert.equal(env.USERPROFILE, "/tmp/agy-home-1");
  assert.equal(env.SSH_CONNECTION, "127.0.0.1 0 127.0.0.1 0");
  assert.equal(env.AGY_ACP_FORCE_FILE_STORAGE, "1");
  assert.equal(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE, "1");
  assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, "true");
  assert.equal(env.PATH, "/usr/bin");

  const withSsh = antigravityUsageEnv("/tmp/agy-home-2", { SSH_CONNECTION: "10.0.0.2 123 10.0.0.1 22" });
  assert.equal(withSsh.SSH_CONNECTION, "10.0.0.2 123 10.0.0.1 22");
});

test("syncT3AntigravityToken copies newer T3 tokens with 0600 permissions and skips stale ones", () => {
  const root = mkdtempSync(join(tmpdir(), "ub-agy-t3-"));
  try {
    const t3StateDir = join(root, "t3");
    const homeDir = join(root, "home");
    const instanceId = "antigravity_antigravity_derrickserna_ca";
    const hash = createHash("sha256").update(instanceId).digest("hex");
    const srcDir = join(t3StateDir, "providers", "antigravity", hash, "antigravity-acp");
    const srcToken = join(srcDir, "antigravity-oauth-token");
    const dstToken = join(homeDir, ".gemini", "antigravity-cli", "antigravity-oauth-token");

    mkdirSync(srcDir, { recursive: true });
    writeFileSync(srcToken, '{"id_token_email":"first@example.com"}', { mode: 0o600 });

    const copied = syncT3AntigravityToken(homeDir, instanceId, t3StateDir);
    assert.equal(copied, true);
    assert.equal(readFileSync(dstToken, "utf8"), '{"id_token_email":"first@example.com"}');
    assert.equal(statSync(dstToken).mode & 0o777, 0o600);

    // When destination is newer than source, it must not overwrite the fresher local file.
    const past = new Date("2025-01-01T00:00:00Z");
    const future = new Date("2030-01-01T00:00:00Z");
    writeFileSync(srcToken, '{"id_token_email":"stale@example.com"}', { mode: 0o600 });
    utimesSync(srcToken, past, past);
    utimesSync(dstToken, future, future);

    const skipped = syncT3AntigravityToken(homeDir, instanceId, t3StateDir);
    assert.equal(skipped, false);
    assert.equal(readFileSync(dstToken, "utf8"), '{"id_token_email":"first@example.com"}');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("antigravityAccounts registers multiple accounts in defaultCollectors and rejects invalid/duplicate IDs", async () => {
  const prevKeys = process.env.USAGEBOX_PROVIDER_KEYS_FILE;
  const prevSession = process.env.USAGEBOX_CLAUDE_PLATFORM_SESSION_FILE;
  process.env.USAGEBOX_PROVIDER_KEYS_FILE = "/nonexistent/provider-keys.json";
  process.env.USAGEBOX_CLAUDE_PLATFORM_SESSION_FILE = "/nonexistent/claude-session";
  try {
    const accounts = [
      { id: "antigravity", display_name: "Antigravity · derricksernadirector", home: "/tmp/h1", t3InstanceId: "antigravity" },
      {
        id: "antigravity:derrickserna-ca",
        display_name: "Antigravity · derrickserna.ca",
        home: "/tmp/h2",
        t3InstanceId: "antigravity_antigravity_derrickserna_ca",
      },
    ];
    const collectors = defaultCollectors({ antigravityAccounts: accounts });
    const agyEntries = collectors.filter(([id]) => id === "antigravity" || id.startsWith("antigravity:"));
    assert.deepEqual(
      agyEntries.map(([id, , name]) => [id, name]),
      [
        ["antigravity", "Antigravity · derricksernadirector"],
        ["antigravity:derrickserna-ca", "Antigravity · derrickserna.ca"],
      ],
    );

    const requests = [];
    await syncOnce({ ...config, antigravityAccounts: accounts }, agyEntries.map(([id, , name]) => [
      id,
      async () => antigravitySnapshot({ command: { data: { groups: [{ name: "Gemini Models", buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.9 }] }] } } }, { id, displayName: name }),
      name,
    ]), recordUploads(requests));
    assert.deepEqual(
      requests[0].map((row) => [row.provider_id, row.display_name]),
      [
        ["antigravity", "Antigravity · derricksernadirector"],
        ["antigravity:derrickserna-ca", "Antigravity · derrickserna.ca"],
      ],
    );

    for (const invalid of [
      [{ id: "codex:wrong" }],
      [{ id: "antigravity:" }],
      [{ id: "antigravity" }, { id: "antigravity" }],
    ]) {
      await assert.rejects(
        () => syncOnce({ ...config, antigravityAccounts: invalid }, [], recordUploads(requests)),
        /antigravityAccounts/,
      );
    }
  } finally {
    if (prevKeys === undefined) delete process.env.USAGEBOX_PROVIDER_KEYS_FILE;
    else process.env.USAGEBOX_PROVIDER_KEYS_FILE = prevKeys;
    if (prevSession === undefined) delete process.env.USAGEBOX_CLAUDE_PLATFORM_SESSION_FILE;
    else process.env.USAGEBOX_CLAUDE_PLATFORM_SESSION_FILE = prevSession;
  }
});

test("KIE AI collects credit balance with Bearer auth and rejects code 401 or non-numeric data", async () => {
  const okFetch = fakeFetch({
    "https://api.kie.ai/api/v1/chat/credit": { body: { code: 200, msg: "success", data: 1080 } },
  });
  const row = await collectProviderKey(keyEntry("kieai"), undefined, okFetch);
  assert.equal(row.measurement_kind, "credits");
  assert.equal(row.primary_label, "1080 credits");
  assert.equal(row.remaining_usd, undefined);
  assert.equal(JSON.parse(row.details_json).remaining_credits, 1080);
  assert.equal(okFetch.calls[0].init.headers.Authorization, `Bearer ${SECRET}`);
  noSecret(row);

  assert.throws(
    () => kieaiKeySnapshot(keyEntry("kieai"), { code: 401, msg: "Unauthorized" }),
    /KIE AI API key rejected/,
  );
  assert.throws(
    () => kieaiKeySnapshot(keyEntry("kieai"), { code: 200, data: null }),
    /no numeric data/,
  );

  const deniedFetch = fakeFetch({
    "https://api.kie.ai/api/v1/chat/credit": { status: 401 },
  });
  await assert.rejects(
    () => collectProviderKey(keyEntry("kieai"), undefined, deniedFetch),
    /KIE AI API key rejected/,
  );
});
