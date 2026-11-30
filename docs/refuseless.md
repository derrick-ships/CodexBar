---
summary: "Refuseless API credit balance, reservations, and optional key limit."
provider_id: refuseless
provider_name: Refuseless
provider_source: API key for available USD credits, reservations, and the key's optional spend limit.
plugin_scope: Fixed-origin bearer GET of the account credit balance in USD, without inferred quotas or reset dates, on both engines.
read_when:
  - Configuring Refuseless credits
  - Debugging Refuseless credit responses
---

# Refuseless

[Refuseless](https://refuseless.com) is an OpenAI-compatible model gateway. Enable Refuseless in
Settings → Providers and save an API key, or set `REFUSELESS_API_KEY` for the CLI. The provider is disabled by
default. The key uses CodexBar's existing local provider configuration.

The bundled plugin sends one read-only bearer-authenticated request per refresh:

```text
GET https://api.refuseless.com/v1/credits
Authorization: Bearer <REFUSELESS_API_KEY>
```

The contract requires `object: "credits"` and `unit: "usd"`, with `balance`, `reserved`, `available`,
`key_spent`, and an integer `updated_at` epoch. **Balance** is the wallet total, **Reserved** is held for
requests in progress, and **Available** is the spendable remainder; CodexBar reports all three without
subtracting reservations a second time.

When the key carries `key_limit`, the primary meter reflects the smaller of the key's own headroom and the
wallet's available balance, because a key limit cannot exceed the funds behind it; the meter is measured
against `key_limit`. `key_limit`, `key_spent_since`, and other nullable fields follow the documented `null`
form, and a `key_limit` of `0` is a valid exhausted cap rather than a malformed response. Malformed,
negative, or nonfinite amounts fail instead of showing a zero balance, and HTTP failures never display the
response body. Only `api.refuseless.com` is authorized.

This integration was checked against the published response shape and synthetic fixtures on both plugin
engines; it has not been verified against a live Refuseless account.
