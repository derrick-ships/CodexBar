// Generic configurable credits provider. The user supplies the HTTPS endpoint, the auth header shape, and the JSON
// dot-paths that hold the remaining balance, optional limit, and optional reset date. CodexBar validates what it can,
// issues one GET, and reports USD credits without inventing quota windows it cannot measure.
//
// No manifest `auth` is declared on purpose: the host owns a single fixed auth header per plugin, while this provider
// must honor a user-chosen header and prefix. The secret is still declared as a secure setting and read with getSecret.
defineProvider({
  id: "customendpoint",
  name: "Custom Endpoint",
  endpoints: [{ setting: "CUSTOM_ENDPOINT_URL", policy: "https" }],
  settings: [
    { key: "CUSTOM_ENDPOINT_API_KEY", title: "API key", type: "secure" },
    { key: "CUSTOM_ENDPOINT_URL", title: "Endpoint URL", type: "plain" },
    { key: "CUSTOM_ENDPOINT_NAME", title: "Display name", type: "plain" },
    { key: "CUSTOM_ENDPOINT_AUTH_HEADER", title: "Auth header", type: "plain" },
    { key: "CUSTOM_ENDPOINT_AUTH_PREFIX", title: "Auth prefix", type: "plain" },
    { key: "CUSTOM_ENDPOINT_REMAINING_PATH", title: "Remaining path", type: "plain" },
    { key: "CUSTOM_ENDPOINT_LIMIT_PATH", title: "Limit path", type: "plain" },
    { key: "CUSTOM_ENDPOINT_RESET_AT_PATH", title: "Reset path", type: "plain" },
  ],
  capabilities: ["http-status"],
  async fetchUsage(ctx) {
    // The explicit `never` annotation on both declarations is what lets TypeScript narrow the values checked
    // below; an inferred arrow type does not participate in never-return control-flow analysis.
    const failParse: () => never = () => {
      throw ctx.fail.parseFailure(
        "Custom Endpoint returned an unrecognized response. Check the remaining path in Settings.",
      );
    };
    const missing: (message: string) => never = (message) => {
      throw ctx.fail.missingCredential(message);
    };

    // --- Settings ---------------------------------------------------------------------------------------------
    const plain = (key: string): string | undefined => {
      const value = ctx.settings.get(key);
      const trimmed = value === null ? "" : value.trim();
      return trimmed === "" ? undefined : trimmed;
    };
    const reservedHeaders = new Set([
      "host",
      "cookie",
      "content-length",
      "connection",
      "transfer-encoding",
      "upgrade",
    ]);

    const rawURL = plain("CUSTOM_ENDPOINT_URL");
    if (rawURL === undefined) {
      missing("Custom Endpoint needs an HTTPS URL in Settings.");
    }
    // The plugin engines do not expose the WHATWG URL class, so validate the authority textually and hand the host a
    // normalized string. The host still re-validates the origin against the declared HTTPS endpoint policy.
    const authority = /^https:\/\/([^/?#]+)(?:[/?#].*)?$/u.exec(rawURL);
    if (authority === null) {
      missing("Custom Endpoint needs a valid HTTPS URL in Settings.");
    }
    const rawAuthority: string = authority[1];
    if (rawAuthority.includes("@")) {
      missing("Custom Endpoint URL must not embed credentials.");
    }
    const hostPort = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/u.exec(rawAuthority);
    if (hostPort === null) {
      missing("Custom Endpoint URL must use a DNS hostname, not an IP literal or bracketed address.");
    }
    const host = (hostPort[1] ?? "").toLowerCase().replace(/\.$/u, "");
    const port = hostPort[2] === undefined ? undefined : Number(hostPort[2]);
    // Numeric hosts may be shorthand IPv4 (`127.1`), octal (`0177.0.0.1`), hex (`0x7f.0.0.1`), or a bare integer
    // (`2130706433`). Every one of those resolves to an address, so reject any host whose labels are all numeric
    // rather than trying to enumerate the forms.
    const numericLabel = /^(?:\d+|0[xX][0-9a-fA-F]+)$/u;
    const numericOnly = (value: string): boolean =>
      value.split(".").every((label) => label !== "" && numericLabel.test(label));
    const ipLiteral = numericOnly(host) || numericLabel.test(host);
    if (
      host === "" ||
      !host.includes(".") ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      ipLiteral ||
      (port !== undefined && !(port >= 1 && port <= 65535)) ||
      rawURL.includes("#")
    ) {
      missing(
        "Custom Endpoint requires a public HTTPS URL without credentials, IP literals, localhost, .local, or .internal hosts.",
      );
    }

    const authHeader = plain("CUSTOM_ENDPOINT_AUTH_HEADER") ?? "Authorization";
    if (!/^[A-Za-z0-9-]+$/u.test(authHeader) || authHeader.length > 64) {
      missing("Custom Endpoint auth header must use only letters, digits, or hyphens.");
    }
    if (reservedHeaders.has(authHeader.toLowerCase()) || authHeader.toLowerCase().startsWith("proxy-")) {
      missing("Custom Endpoint auth header may not be a reserved header like Host or Cookie.");
    }
    // An unset prefix defaults to "Bearer " on Authorization and to a bare token on any custom header, which is how
    // `X-API-Key: sk-…` style endpoints expect the secret delivered.
    const authPrefix = plain("CUSTOM_ENDPOINT_AUTH_PREFIX");
    const prefix = authPrefix ?? (authHeader.toLowerCase() === "authorization" ? "Bearer " : "");
    // A line break in either half of the auth value would let the request carry a second header.
    const hasLineBreak = (value: string): boolean => /[\r\n]/u.test(value);
    if (hasLineBreak(prefix)) {
      missing("Custom Endpoint auth prefix may not contain line breaks.");
    }

    const apiKey = ctx.settings.getSecret("CUSTOM_ENDPOINT_API_KEY");
    if (apiKey === null || apiKey.trim() === "") {
      missing("Custom Endpoint needs an API token in Settings.");
    }
    if (hasLineBreak(apiKey)) {
      missing("Custom Endpoint API token may not contain line breaks.");
    }

    const remainingPath = plain("CUSTOM_ENDPOINT_REMAINING_PATH");
    if (remainingPath === undefined) {
      missing("Custom Endpoint needs a remaining-balance path such as available or data.credits.remaining.");
    }
    const limitPath = plain("CUSTOM_ENDPOINT_LIMIT_PATH");
    const resetPath = plain("CUSTOM_ENDPOINT_RESET_AT_PATH");

    const blockedKeys = new Set(["__proto__", "constructor", "prototype"]);
    const segments = (path: string): string[] => {
      const parts = path.split(".").map((part) => part.trim());
      if (parts.some((part) => part === "" || part.length > 64)) {
        missing("Custom Endpoint paths must be dot-separated JSON keys.");
      }
      if (parts.some((part) => blockedKeys.has(part))) {
        missing("Custom Endpoint paths may not traverse prototype keys.");
      }
      return parts;
    };
    const remainingKeys = segments(remainingPath);
    const limitKeys = limitPath === undefined ? undefined : segments(limitPath);
    const resetKeys = resetPath === undefined ? undefined : segments(resetPath);

    // Own-property traversal only, so a declared path can never walk into Object.prototype.
    const lookup = (root: unknown, keys: string[]): unknown => {
      let current: unknown = root;
      for (const key of keys) {
        if (current === null || typeof current !== "object" || Array.isArray(current)) return undefined;
        if (!Object.prototype.hasOwnProperty.call(current, key)) return undefined;
        current = (current as Record<string, unknown>)[key];
      }
      return current;
    };

    // --- Request ----------------------------------------------------------------------------------------------
    let response: Awaited<ReturnType<typeof ctx.http.get>>;
    try {
      response = await ctx.http.get(rawURL, {
        headers: { [authHeader]: `${prefix}${apiKey.trim()}`, Accept: "application/json" },
        timeoutSeconds: 15,
      });
    } catch (error) {
      if ((error as CodexBarHTTPError).transportClass === "cancelled") throw error;
      throw ctx.fail.networkFailure("Custom Endpoint could not be reached. Check the URL and try again.");
    }
    if (response.status === 401 || response.status === 403) {
      throw ctx.fail.authenticationExpired("Custom Endpoint rejected the API token. Check it in Settings.");
    }
    if (response.status === 429) throw ctx.fail.rateLimited("Custom Endpoint is rate limiting requests.");
    if (response.status >= 500) {
      throw ctx.fail.providerUnavailable("Custom Endpoint returned a server error. Try refreshing later.");
    }
    if (response.status < 200 || response.status >= 300) {
      throw ctx.fail.apiFailure("Custom Endpoint request failed. Check the URL and try again.");
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(response.bodyText);
    } catch (error) {
      void error;
      return failParse();
    }
    if (decoded === null || typeof decoded !== "object" || Array.isArray(decoded)) return failParse();

    // --- Parse ------------------------------------------------------------------------------------------------
    const usd = (value: unknown, required: boolean): number | undefined => {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
      return required ? failParse() : undefined;
    };
    const remaining = usd(lookup(decoded, remainingKeys), true);
    if (remaining === undefined) return failParse();
    const limit = limitKeys === undefined ? undefined : usd(lookup(decoded, limitKeys), false);
    const resetRaw = resetKeys === undefined ? undefined : lookup(decoded, resetKeys);
    const resetsAt = ((): Date | undefined => {
      if (resetRaw === null || resetRaw === undefined) return undefined;
      if (typeof resetRaw === "number") {
        if (!Number.isFinite(resetRaw) || resetRaw < 0) return undefined;
        // Ten-digit epoch seconds and thirteen-digit epoch milliseconds are both common.
        return resetRaw > 1e12 ? ctx.date.unixMillis(resetRaw) : ctx.date.unixSeconds(resetRaw);
      }
      if (typeof resetRaw === "string" && resetRaw.trim() !== "") {
        try {
          return ctx.date.iso(resetRaw);
        } catch (error) {
          void error;
          return undefined;
        }
      }
      return undefined;
    })();

    // A zero or negative limit cannot measure progress, so the balance stands alone without a fabricated meter.
    const usableLimit = limit !== undefined && limit > 0 ? limit : undefined;
    const primary =
      usableLimit === undefined
        ? undefined
        : {
            usedPercent: ctx.pct(usableLimit - remaining, usableLimit),
            ...(resetsAt === undefined ? {} : { resetsAt }),
            resetDescription: `${ctx.format.usd(remaining)} / ${ctx.format.usd(usableLimit)}`,
          };

    return {
      primary,
      details: [
        {
          title: "Credits",
          rows: [
            { label: "Remaining", value: ctx.format.usd(remaining), usageValue: remaining },
            ...(usableLimit === undefined
              ? []
              : [{ label: "Limit", value: ctx.format.usd(usableLimit), usageValue: usableLimit }]),
            ...(resetsAt === undefined ? [] : [{ label: "Resets", value: ctx.format.monthDay(resetsAt) }]),
          ],
        },
      ],
      dataConfidence: "exact",
    };
  },
});
