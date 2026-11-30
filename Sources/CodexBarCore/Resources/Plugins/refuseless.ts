defineProvider({
  id: "refuseless",
  name: "Refuseless",
  endpoints: ["https://api.refuseless.com"],
  auth: { type: "bearer", secret: "REFUSELESS_API_KEY" },
  settings: [
    { key: "REFUSELESS_API_KEY", title: "API key", type: "secure" },
    { key: "MESSAGES", title: "Refuseless", type: "plain" },
  ],
  capabilities: ["http-status"],
  async fetchUsage(ctx) {
    const messages: Record<string, string> = JSON.parse(ctx.settings.get("MESSAGES") || "{}");
    const message = (key: string): string => messages[key] || key;
    const response = await ctx.http.get("https://api.refuseless.com/v1/credits");
    if (response.status === 401) throw ctx.fail.authenticationExpired(message("Check your API key in Settings."));
    if (response.status === 403) throw ctx.fail.permissionDenied(message("Check your API key in Settings."));
    if (response.status === 429)
      throw ctx.fail.rateLimited(message("Refuseless is rate limiting requests. Try again later."));
    if (response.status >= 500)
      throw ctx.fail.providerUnavailable(message("Refuseless request failed. Try refreshing later."));
    if (response.status !== 200)
      throw ctx.fail.apiFailure(message("Refuseless request failed. Try refreshing later."));
    const fail = (): never => {
      throw ctx.fail.parseFailure(
        message("Refuseless returned an unrecognized response. Update CodexBar and try again."),
      );
    };
    const record = (value: unknown): Record<string, unknown> | undefined => {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
      return value as Record<string, unknown>;
    };
    let decoded: unknown;
    try {
      decoded = JSON.parse(response.bodyText);
    } catch (error) {
      void error;
      return fail();
    }
    const body = record(decoded);
    if (!body || body.object !== "credits" || body.unit !== "usd") return fail();
    // USD amounts are finite floats. `key_limit` and `key_spent_since` are nullable; `key_spent` is not.
    // A `key_limit` of exactly 0 is a valid, already-exhausted cap, not a malformed response.
    const amount = (value: unknown): number =>
      typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fail();
    let keyLimit: number | undefined;
    if (body.key_limit !== null) {
      keyLimit = amount(body.key_limit);
    }
    if (body.key_spent_since !== null) amount(body.key_spent_since);
    const balance = amount(body.balance);
    const reserved = amount(body.reserved);
    const available = amount(body.available);
    const keySpent = amount(body.key_spent);
    const updatedAt = body.updated_at;
    if (typeof updatedAt !== "number" || !Number.isSafeInteger(updatedAt) || updatedAt < 0) return fail();
    // The key limit caps this key's spend, but the wallet still has to cover it: whichever is lower wins.
    // `available` already excludes reservations, so it is reported as-is and never reduced again.
    const keyRemaining = keyLimit === undefined ? undefined : Math.max(0, keyLimit - keySpent);
    const remaining = keyRemaining === undefined ? undefined : Math.min(available, keyRemaining);
    return {
      primary:
        keyLimit !== undefined && remaining !== undefined
          ? {
              usedPercent: ctx.pct(keyLimit - remaining, keyLimit),
              resetDescription: `${ctx.format.usd(keyLimit - remaining)} / ${ctx.format.usd(keyLimit)}`,
            }
          : undefined,
      details: [
        {
          title: "Credits",
          rows: [
            { label: "Balance", value: ctx.format.usd(available), usageValue: available },
            ...(keyLimit !== undefined && remaining !== undefined
              ? [
                  { label: "Remaining", value: ctx.format.usd(remaining) },
                  { label: "Limit", value: ctx.format.usd(keyLimit) },
                  { label: "Total usage", value: ctx.format.usd(keySpent) },
                ]
              : []),
            { label: "Total", value: ctx.format.usd(balance) },
            { label: "Reserved", value: ctx.format.usd(reserved) },
            { label: "Updated", value: ctx.format.monthDay(ctx.date.unixSeconds(updatedAt)) },
          ],
        },
      ],
      dataConfidence: "exact",
    };
  },
});
