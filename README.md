# n8n-nodes-pinin

An [n8n](https://n8n.io) community node for **Pinin** — restore, colorize, deblur and upscale historical photographs from any workflow.

It talks to the public API at `https://pinin.ai/api/v1`, the same one the Pinin product runs on. There is no private endpoint and no second engine behind it.

---

## Before you install: it needs an Enterprise plan and credits

API access requires **an active Enterprise plan and a positive credit balance**. Both doors are enforced by the API itself on every request that touches a restoration:

- a key can only be minted by an Enterprise account, and
- every restored image costs **one credit**, charged when the job settles and refunded automatically if the job fails.

This node does not try to reproduce that check — a second copy of the entitlement rule is a second thing that can disagree with the API. It simply forwards the answer: a blocked account gets `403 api_requires_enterprise`, an empty balance gets `402 insufficient_credits`, surfaced verbatim as the node's error message.

`GET /account` and `GET /usage` stay readable on an empty balance on purpose, so the **Account → Get Account** operation still works when everything else is blocked.

---

## Install

### From the n8n UI (published package)

1. Open your n8n instance → **Settings → Community nodes → Install**.
2. Enter `n8n-nodes-pinin` and confirm.
3. Restart n8n if your instance asks you to.
4. The node appears as **Pinin** in the node panel.

Self-hosted instances need community nodes enabled (`N8N_COMMUNITY_PACKAGES_ENABLED=true`, the default).

### From this repository (local development)

```bash
cd integrations/n8n
npm install
npm run build

# register the package with your local n8n
npm link

# link it into the custom extensions folder n8n scans
mkdir -p ~/.n8n/custom
cd ~/.n8n/custom
npm link n8n-nodes-pinin
```

Restart n8n. Running in Docker, mount the folder instead:

```bash
docker run -it --rm \
  --name n8n \
  -p 5678:5678 \
  -v ~/.n8n:/home/node/.n8n \
  -v ~/.n8n/custom:/home/node/.n8n/custom \
  docker.n8n.io/n8nio/n8n
```

After changing the TypeScript, run `npm run build` again and restart n8n — n8n loads `dist/`, never the sources.

---

## Credential setup

Create the credential once and reuse it in every Pinin node.

| Field | Required | Default | What it is |
|---|---|---|---|
| **API Key** | yes | — | A `pnn_live_…` key from the Pinin dashboard. Stored as a password field, never echoed back. |
| **Base URL** | no | `https://pinin.ai/api/v1` | Change only if you are pointed at a proxy or a staging deployment. |

Every request carries `Authorization: Bearer <your key>`; the key is never placed in a URL, a body, or an error message.

Click **Test** and the credential calls `GET /account`. A working key answers with the plan and the balance, e.g.:

> Connected to the Pinin API. Plan: enterprise (active). Credits available: 998.

---

## Operations

### Restoration

| Operation | What it calls | Notes |
|---|---|---|
| **Create** | `POST /restorations` | Takes an image URL, one of the five modes and an optional metadata object. Costs one credit per image. |
| **Get** | `GET /restorations/:id` | Reads one job: `pending` → `processing` → `completed` / `failed`. |
| **List** | `GET /restorations` | One item per job, newest first. Filters: limit (1–100), status, mode, updated since. |
| **Cancel** | `POST /restorations/:id/cancel` | Only works while the job is `pending`, where nothing has been charged yet. `409 too_late_to_cancel` once the pipeline picks it up. |
| **Download Link** | `GET /restorations/:id/download` | Resolves the 302 into a short-lived signed URL (valid ≥ 1 hour) for the restored file or the original. |

The five modes, exactly as the API defines them:

- `all-in-one` — Full restoration
- `dust-scratch` — Dust and scratch removal
- `colorize` — Colorization
- `deblur-upscale` — Deblur and upscale
- `upscale-only` — Upscale

### Account

| Operation | What it calls |
|---|---|
| **Get Account** | `GET /account` — plan, credit balance, batch cap, concurrency and key limits. |
| **Get Usage** | `GET /usage?days=` — requests, restorations and credits per day for a 1–90 day window. |

---

## Retries never charge twice

n8n retries. A retried `POST /restorations` without an idempotency key is a second charge for the same photograph, so **Create** always sends:

```
Idempotency-Key: pinin-<executionId>-<itemIndex>
```

The execution id is stable for the life of one execution and the item index makes the key unique per item, so re-running a failed request returns the first job instead of paying for it again. A duplicate that arrives while the first is still in flight answers `409 idempotency_in_progress` — retry shortly.

---

## Polling

A submitted job is never finished in the same call. The usual shape is:

```
Pinin (Create) → Wait → Pinin (Get) → IF status = completed → Pinin (Download Link)
```

Poll no faster than the `Retry-After` header suggests; polling faster does not make a photograph restore sooner and counts against the key's per-minute limit.

---

## Errors

The API answers `{ "error": { "type", "code", "message", "param"?, "request_id" } }`. The node surfaces that as one readable line and keeps the code verbatim, because the code is the stable identifier:

```
Pinin API error 402: insufficient_credits — Your credit balance cannot cover this request.
Top up to continue. [request_id: req_…]
```

Branch on `code`, never on the prose. The common ones:

| Code | Meaning |
|---|---|
| `402 insufficient_credits` | The balance cannot cover this request. |
| `403 api_requires_enterprise` | The account is not on an active Enterprise plan. |
| `400 invalid_url` | The image URL is not public https, or was refused. |
| `400 invalid_mode` | The mode is not one of the five. |
| `404 restoration_not_found` | No job with that id on this account. |
| `409 too_late_to_cancel` | The job is already processing. |
| `410 restoration_expired` | The 30-day retention window passed; submit the image again. |
| `429 rate_limit_exceeded` | The key is over its requests-per-minute limit. |

Turn on **Continue On Fail** to turn an error into an item (`{ "error": "…" }`) instead of stopping the workflow.

Images are retained for **30 days** from submission; a signed URL from `Download Link` is valid for at least an hour, so download rather than storing the link.

---

## Development

```bash
npm install
npm run build    # tsc → dist/ + the codex file and the icons
npm test         # builds, then runs tests/run.mjs
npm run lint     # n8n-node lint — the gate the Creator Portal applies
```

All three are clean on this tree: `n8n-node lint` exits 0 with **no errors and no
warnings**, and `npm test` passes **31/31**.

The lint gate needs an ESLint 9 flat config (`eslint.config.mjs`, one line: the
`@n8n/node-cli` preset) and `@n8n/node-cli` as a devDependency — without them the
linter dies with a misleading "couldn't find an eslint.config" error. `n8n.strict`
is on in `package.json` so the stricter ruleset runs rather than the permissive one.

Two things that look cosmetic but are not: the node and the credential each carry
a `light`/`dark` icon pair (n8n resolves a `file:` icon relative to the source file,
so the SVGs exist in both `nodes/Pinin/` and `credentials/` and are copied into
`dist/`), and `Metadata` stays a `json` field because the API accepts any object
there — flattening it into typed parameters would lose nested values a caller may
legitimately send.

The test suite runs the **compiled** node against a hand-built `IExecuteFunctions` stub and a local `node:http` server that answers like `api-v1`. No n8n install, no network, no Pinin account, no credits spent. It checks that the Authorization header is forwarded, that each operation builds the right method, path and query, that `Idempotency-Key` is sent on create, that a `402` comes back as a readable node error carrying `insufficient_credits`, and that the key never appears in an error message.

| Path | What it is |
|---|---|
| `credentials/PininApi.credentials.ts` | The `Pinin API` credential: key, base URL, auth header, `GET /account` test. |
| `nodes/Pinin/Pinin.node.ts` | The node: resource/operation UI and the calls behind it. |
| `nodes/Pinin/Pinin.node.json` | Codex file: documentation links, category. |
| `eslint.config.mjs` | The flat config `n8n-node lint` needs. |
| `tests/run.mjs` | The suite described above. |

`n8n-workflow` is imported for `NodeConnectionTypes` and the error classes, and
declared as a peer dependency — the n8n runtime provides it. It is the only
runtime import; the packaging test fails if any other package is pulled in.

---

## Links

- API documentation: <https://pinin.ai/developers/docs>
- Pinin: <https://pinin.ai>
- Licence: MIT
