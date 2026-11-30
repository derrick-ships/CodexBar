---
summary: "Point CodexBar at any HTTPS credits endpoint and map its JSON with dot-paths."
provider_id: customendpoint
provider_name: Custom Endpoint
provider_source: API key plus a user-configured HTTPS URL, auth header, and JSON dot-paths.
plugin_scope: One validated HTTPS GET per refresh, a safe dot-path read of the JSON body, and USD credits without inferred quotas, on both engines.
read_when:
  - Configuring a custom credits or usage endpoint
  - Debugging a custom endpoint's remaining or limit path
---

# Custom Endpoint

Custom Endpoint turns any HTTPS JSON credits API into a CodexBar provider without writing a plugin. Enable it in
Settings → Providers, then fill in the URL, the path to the remaining USD amount, and an API token. The provider is
disabled by default and stores everything in the existing local provider configuration.

The bundled plugin sends exactly one read-only request per refresh:

```text
GET <CUSTOM_ENDPOINT_URL>
<CUSTOM_ENDPOINT_AUTH_HEADER>: <CUSTOM_ENDPOINT_AUTH_PREFIX><CUSTOM_ENDPOINT_API_KEY>
Accept: application/json
```

| Setting | Default | Notes |
|---|---|---|
| `CUSTOM_ENDPOINT_NAME` | `Custom Endpoint` | Display label. |
| `CUSTOM_ENDPOINT_URL` | — | Required. Public HTTPS URL with a DNS hostname. |
| `CUSTOM_ENDPOINT_AUTH_HEADER` | `Authorization` | Letters, digits, or hyphens only; reserved headers such as `Host` and `Cookie` are rejected. |
| `CUSTOM_ENDPOINT_AUTH_PREFIX` | `Bearer ` | Defaults to `Bearer ` on `Authorization` and to a bare token on any other header. |
| `CUSTOM_ENDPOINT_API_KEY` | — | Required secret. |
| `CUSTOM_ENDPOINT_REMAINING_PATH` | — | Required dot-path to the remaining USD amount, e.g. `available` or `data.credits.remaining`. |
| `CUSTOM_ENDPOINT_LIMIT_PATH` | — | Optional dot-path to the total cap, e.g. `key_limit`. |
| `CUSTOM_ENDPOINT_RESET_AT_PATH` | — | Optional dot-path to an ISO 8601 string or Unix seconds/milliseconds timestamp. |

**Remaining** is always shown. When a limit path resolves to a positive number the primary meter measures remaining
against that cap; a zero or negative limit reports the balance alone instead of inventing a percentage. A reset path
adds a reset date and countdown when it parses.

## Safety

Only the declared HTTPS origin is authorized, and the host enforces that per request. The URL must be HTTPS with a
public DNS hostname: IP literals, `localhost`, `.localhost`, `.local`, and `.internal` hosts, embedded credentials, and
fragments are rejected before anything leaves the process. Dot-paths are read with own-property traversal only, so
`__proto__`, `constructor`, and `prototype` segments cannot reach the prototype chain.

HTTP 401 and 403 are reported as an expired credential, 429 as rate limiting, 5xx as provider unavailable, and other
non-2xx statuses as an API failure; none of them display the response body. Malformed JSON or a missing remaining path
fails closed with a parse error that names the remaining path rather than echoing the payload.

This provider was checked against synthetic fixtures on both plugin engines; it has not been verified against a live
third-party account.
