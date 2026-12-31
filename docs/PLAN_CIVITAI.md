# Civitai as a provider (item 91)

The user, 2026-12-25: "können wir ... die civitai api zum gennerieren nutzen ?", then "ja" to an item and a plan.
Plans with Fable, builds with Opus (the user's rule). This plan builds nothing; every fact below was read from
Civitai's developer docs and their OpenAPI file on 2026-12-25, nothing was run, no key was used.

## 1. What Civitai's Orchestration API is (read 2026-12-25)

Not the read-only site API (`civitai.com/api/v1`) but the generation service at `https://orchestration.civitai.com`.
Work is a **workflow** of **steps** (`$type: "imageGen"` for pictures); the jobs of a step are claimed by racing
workers (Civitai's own, and partners: the Klein 9B runs on fal, "its license bars our own hardware").

**Key.** `Authorization: Bearer <token>`, a key made on the civitai.com account page. Nothing else (no OAuth for the
REST API).

**Submit, wait, poll.** `POST /v2/consumer/workflows?wait=<s>&whatif=<bool>&hideMatureContent=<bool>` with
`{ steps: [{ $type: "imageGen", input: {...} }], ...workflow fields }`. 200 when it ended inside `wait`, 202 while it
runs, 400 validation, 401, 403, 429 with `Retry-After`. Then `GET /v2/consumer/workflows/{id}`; the docs' polling
cadence is 2 s, 5 s, 10 s, 15 s, then every 30 s. Cancel is `DELETE /v2/consumer/workflows/{id}`, which refunds a job
that had not started. The per-recipe shortcut `POST /v2/consumer/recipes/imageGen` blocks, has no 202 and cancels the
workflow when the connection drops: not for Scumble. Webhooks need a public HTTPS endpoint: not for a desktop app.

**`externalId` is an idempotency key** (OpenAPI `WorkflowTemplate.externalId`): a workflow with the same (user,
externalId), *including one from an earlier `whatif=true` request*, is returned instead of a new one; at most 128
characters, `[A-Za-z0-9_-]+`. After a dropped submit the same body with the same id gives back the running workflow
(200), so a submit can be sent again without paying twice. A whatif and its real run need two different ids.

**Statuses.** `unassigned` -> `preparing` (models are downloading; a `preparation` object with `queuePosition`,
`etaSeconds`, `boostedEtaSeconds`) <-> `scheduled` -> `processing` -> `succeeded` | `failed` | `expired` | `canceled`.
`estimatedProgressRate` 0-1. Workflows are kept 30 days unless `ephemeral` (which needs a callback or `wait` > 0).
Steps carry `priority`, `timeout`, `retries`; `warnings` carry deprecations. Result caching and dedup are best effort,
and a cached step is not charged.

**Results.** An imageGen step's output is `{ images: [{ id, width, height, url, urlExpiresAt, previewUrl,
previewUrlExpiresAt, available, nsfwLevel, blockedReason, jobId }], errors }`. The URLs are signed and expire at
`urlExpiresAt`: never store one, download the bytes; for a fresh URL read the workflow again or
`GET /v2/consumer/blobs/{blobId}` (a 302; query `nsfwLevel`, `download`). `outputFormat` defaults to **jpeg** (enum
jpeg, png, webP, gif, svg): Scumble asks for png.

**Money: Buzz.** Three kinds: blue (earned) and green (bought) pay SFW only, yellow (bought) pays SFW and mature. The
default charge order is blue, green, yellow. `allowMatureContent: true` forces yellow; false means SFW only.
`upgradeMode` manual withholds mature output until a `PUT`/`PATCH` with `allowMatureContent: true`, automatic charges
yellow inline (default automatic); `currencies` limits what may pay. **`whatif=true`** returns the workflow with its
`cost` (`WorkflowCost { base, factors, fixed, tips, fees, variable, creatorShare, total }`, `fees` per resource keyed
by AIR, the licence fees of a LoRA's creator) and `transactions` (`TransactionSummary { list, insufficientBuzz }`)
without running it. A cold resource of 512 MB or more costs 500 Buzz per 4 GB on the fast download lane
(`downloadPriority`): never set it. Rate limit headers: `RateLimit-Policy: "buzz";q=1000;w=60` and
`RateLimit: "buzz";r=940;t=12`, so the limit is 1,000 Buzz a minute, not a request count.

**Moderation.** Civitai's rules apply; input pictures are checked and violating outputs withheld. A job's `reason`
`blocked` (with `blockedReason`) means "Don't retry the same input"; the CLI guide says a blocked prompt must never be
retried, repeated blocked prompts get the account muted, and any failure after the submit has spent the Buzz
(re-attach, do not resubmit). Other reasons: `no_provider_available`, `timeout` / `expired` (safe to resubmit),
`canceled` (also from a failed dependency or Buzz running out). `NSFWLevel` enum: pg, pg13, r, x, xxx, na; the
workflow's `nsfwLevel` is "an optional limit in what content is safe to return".

**Errors.** RFC 7807 `application/problem+json` `{ type, title, status, detail, errors }`. 400/401/403/404 never
retried; 409 maybe; 429 and 5xx with backoff capped near 30 s for about five tries.

**Pictures in.** Inline as an https URL, a data URL or base64, or uploaded first: `POST /v2/consumer/blobs`
(multipart, moderated on the fly, returns a `Blob` with `url` and `nsfwLevel`; 413 / 415 / 422), or a presigned upload
(`GET /v2/consumer/blobs/upload` -> `{ uploadUrl, expiresAt }`). No size limit is documented for either.

**No mask** on any Flux 2, Qwen, SDXL or Z-Image imageGen input (checked against the OpenAPI schemas: the only mask
properties are `ImageJobControlNet.mask` of the legacy `textToImage` step, SD1 by default, and the try-on / video
steps). The `openai` engine's gpt-image-2 has `maskImage` (alpha 0 = edit, the first picture only), gpt-image-1.5
`mask`. **A raw ComfyUI graph exists after all:** `customComfy` (`resources` as AIRs including `comfy:nodepack`, the
graph opaque, `minVramGb`, `useSageAttention`), "billed after execution on actual ComfyUI runtime"; the plain `comfy`
step allows "limited nodes" ("contact support"). Item 91's line said no raw graph; that was wrong.

**Free tier.** `GET /v2/consumer/free-tier` -> `{ enabled, models: [{ key, airs, remaining, windows }] }`; opt in per
workflow with `tier: "free"`. Free work runs behind paid work, may expire, uses quota on acceptance, and every step
must be a free model (else 400).

**MCP.** `https://orchestration.civitai.com/mcp/v2`, Streamable HTTP, Bearer only; service ids such as
`image/flux2/klein/createImage/9b` match `GET /v2/services`. Not used by Scumble (the adapter talks REST); worth
knowing for the assistant later.

**AIR** (Civitai's resource ids): `urn:air:{ecosystem}:{type}:{source}:{id}[@{version}][+{fileId}]`. The public
`GET https://civitai.com/api/v1/model-versions/{id}` answers with `air`, `baseModel`, `model.type`, `status`,
`availability` (and the version's trigger words); `GET /api/v1/models/{id}` lists `modelVersions`. So a page URL
`civitai.com/models/{modelId}?modelVersionId={v}` (or a bare `/models/{modelId}`, its first version) maps to an AIR.
`GET /v2/resources/{air}` gives availability on the orchestration side.

### The engines worth running (step `imageGen`)

| Scumble use | Input | Sizes | Pictures | LoRAs | Buzz (the docs' formulas; not a whatif) |
|---|---|---|---|---|---|
| FLUX.2 Klein, edit and new | `engine: "flux2", model: "klein"`, `operation` createImage / editImage, `modelVersion` 4b (default) / 4b-base / 9b / 9b-base | 512-2048, /16 | edit `images[]`: docs 2, schema maxItems 7 ("four for the 9B variants") | map `{ air: strength }` | `0.3` (4b) / `0.5` (9b) x steps x (refs+1) x (cfg 1 ? 1 : 2) x quantity: 4b new 12, 4b edit with one picture 24, 9b new 20, 9b edit 40 |
| Qwen 20B, edit and new | `engine: "sdcpp", ecosystem: "qwen", model: "20b"`, version latest / 2509 / 2512 (new, variant) or 2511 (edit) | 64-2048, /8; edit infers the size from the source | edit `images` up to 10 | map | new `30 x px/1328² x steps/20` (about 18 at 1024²); edit `40 x px/1024² x steps/20 x (1 + (n-1) x 0.1)`: 40 with one picture, 48 with three |
| SDXL, variant and new | `engine: "sdcpp", ecosystem: "sdxl"`, checkpoint by AIR (docs `model`, schema `checkpointModel`; default `urn:air:sdxl:checkpoint:civitai:101055@128078+92696`), createVariant with `image` + `strength` (0.7) | 64-2048, /16 | one (`image`) | map, plus embeddings | `8 x px/1024² x steps/20`, about 8 |
| Z-Image, new only | `engine: "sdcpp", ecosystem: "zImage"`, model turbo (cfg 1, steps 9) / base (cfg 4, steps 20) | 64-2048, /16 | none | map | turbo 8, base 20 |

Shared fields: `prompt` (Klein at most 1,000 characters, Qwen 10,000), `negativePrompt`, `cfgScale`, `steps`,
`sampleMethod`, `schedule`, `seed`, `quantity` (Klein 1-4, Qwen and SDXL 1-12), `outputFormat`. Prompt expansion is
`enablePromptExpansion` in the docs and `enhancePrompt` (default false) in the schema.

Other engines on the same API, not planned here (other hosts serve them directly; Civitai would only add Buzz as the
way to pay): flux2 dev (about 40 at 1024², LoRAs as an array) / flex / pro / max, flux1 and flux1-kontext, `qwen`
(Alibaba's 3.0-pro / 2.0-pro / 2.0, no LoRAs, 45.5 or 97.5), google nano-banana-2 / -2-lite / -pro and imagen4,
seedream v3-v5.0-lite (about 52-60), krea2 medium / large (39 / 78), grok (26 / 29), wan-image, openai gpt-image-2
(256-3840, /16, `maskImage`).

**What a Buzz is worth in money is not on the developer pages**; it depends on what the user bought (and blue Buzz is
earned). Scumble shows Buzz, never dollars.

Sources (all read 2026-12-25):
- https://developer.civitai.com/orchestration/guide/authentication
- https://developer.civitai.com/orchestration/guide/submitting-work (workflow fields, Buzz, whatif, wait, status codes)
- https://developer.civitai.com/orchestration/guide/workflows (statuses, preparation, retention, cost)
- https://developer.civitai.com/orchestration/guide/errors-and-retries
- https://developer.civitai.com/orchestration/guide/results-and-webhooks and `/orchestration/recipes.md#reading-results`
- https://developer.civitai.com/orchestration/recipes/flux2.md, `/qwen.md`, `/sdxl.md`, `/z-image.md`, `/flux1.md`,
  `/comfy.md`, `/inpaint.md` and the google, seedream, krea, grok, wan-image, openai pages (via `/llms-full.txt`)
- https://developer.civitai.com/orchestration/reference.md (rate limit headers, free tier, blobs)
- https://developer.civitai.com/openapi/v2-consumers.json (the schemas: `WorkflowTemplate`, the imageGen inputs,
  `Workflow`, `WorkflowCost`, `TransactionSummary`, `NSFWLevel`, `CustomComfyInput`, `FreeTierResponse`)
- https://developer.civitai.com/site/guide/air.md, `/site/guide/cli-generate.md`, `/site/safety.md`
- https://developer.civitai.com/orchestration/mcp.md

## 2. What it means for Scumble

**What Civitai adds that no host in Scumble has:** LoRAs on an API route (today `host.loraTakes` answers "runs
through an API provider: LoRAs go only to your ComfyUI and Comfy Cloud"), any of Civitai's LoRAs and SDXL checkpoints
by AIR without a download; a price **before** the run (`whatif`), the first provider with one; a free tier. What it
does not add: a mask on the models worth running.

**A new adapter `electron/main/providers/civitai.js`**, in the shape of `replicate.js`: `label: "Civitai"`, `keyUrl`
(the account page), `generate` = `edit` with the text kind, `layout` / `textLayout` through `refs.js` `layoutOf`
(`seq`, `max` per engine), `edit(req, ctx)` builds one workflow with one imageGen step, submits, polls with
`util.pollJob` (the docs' cadence as its `delay`), downloads with `util.downloadImage`, returns `{ bytes, mime, seed,
info }`. Its row in `PROVIDERS` after `ideogram` (the order of *Settings › API providers*); the key in the credential
store as every key (`keys.js`), never in `process.env`, scrubbed from every message (`util.scrub`). No `balance`
(no Buzz balance endpoint was found).

**The crop without a mask.** `input: "edit"` as on the other Klein hosts: the crop goes as the first picture, the
reference layers after it (`refRoles`), the whole crop is edited and the stitch keeps the selection; the variant's note
repeats the Fill-green advice of `flux2_klein.json`. SDXL's createVariant is an img2img of the crop at the Strength
row's value, stitched the same way. Sizes per variant in `limits`: Klein `{ max: 2048, step: 16, min: 512 }`, Qwen
`{ max: 2048, step: 8, min: 64 }` (width and height sent although the docs say an edit infers them, so the answer has
the crop's shape), SDXL `{ max: 2048, step: 16, min: 64, pixels: 1572864 }` (SDXL's own scale; inferred, a question).
`outputFormat: "png"` always. A prompt over the engine's cap is refused with a plain sentence, never cut.

**Pictures go up as blobs** (`POST /v2/consumer/blobs`, multipart): each answer brings Civitai's moderation verdict
before anything is paid, and the workflow body stays small. A blob refused there ends the run with Civitai's words.

**The recipes** (each "Written from Civitai's documentation (2026-12-25); not run against the live API yet"):
- `flux2_klein.json` gets a `civitai` variant (edit + `text`), Model row 9B (default, the recipe's model) / 4B
  (Civitai's own workers, cheaper), Steps, CFG; LoRA rows (C6). Not the recipe's default.
- `qwen_image_edit_2511.json`, new: *Qwen Image Edit 2511*, Civitai only (sdcpp `qwen` 20B, 2511 for an edit, latest
  for Generate new), up to 9 references beside the crop, Steps, CFG, Negative prompt, LoRA rows. A variant on
  `qwen_image_edit` would be the wrong model: that recipe runs Qwen Image 3.0 everywhere.
- `sdxl.json`, new: *SDXL (hosted)*, Civitai only: Generate = createVariant with Strength (0.7), Generate new =
  createImage; a Checkpoint row (an AIR or a civitai.com URL, the docs' default checkpoint), Steps, CFG, Sampler,
  Negative prompt; LoRA rows.
- `z_image_turbo.json` and `z_image.json` get a `civitai` variant for Generate new only (createImage; no `input`, as
  the `oxen` variant of `z_image_turbo` is today), with LoRA rows.

**The Buzz estimate.** Before every paid run the adapter sends the same body with `whatif=true` and its own
`externalId` (`<runId>-q`), reads `cost.total`, `cost.fees` and `transactions.insufficientBuzz`, and writes "Civitai:
about N Buzz" in the run's status line. Above `settings.civitai.askAbove` (default 100 Buzz) it asks in the app's own
dialog through a new hook `ctx.ask` (main -> IPC `provider:ask` to the window that started the run -> `dialogs.js`
`confirm` -> `provider:answer`; a 60 s timeout counts as No). Not enough Buzz: refused with Civitai's numbers and the
link to buy Buzz. A run with no window to ask (headless, MCP, the assistant without the panel open) runs below the
threshold and is refused above it, the estimate in the error, so the agent can tell the user.

**Submit, cancel, recovery.**
- The real run's `externalId` is `scumble-<runId>`; a submit whose answer was lost (a dropped connection, a timeout, a
  5xx, a 429) is sent again with the same id, at most three times, so it never pays twice.
- The workflow id goes into `<userData>/cloudjobs.json` at submit (`ctx.jobNote`, `provider: "civitai"`).
  `contextFor` gives `ctx.jobs` to civitai too, and `recoverCloudJobs` reads a remote note through
  `PROVIDERS[e.provider].recoverJobs` instead of comfycloud's alone. Civitai's `recoverJobs` reads the workflow:
  succeeded means download now (fresh URLs, since an old one may have expired), failed / canceled / expired means a
  log line and the note dropped, running means the note is kept.
- Cancel sends `DELETE /v2/consumer/workflows/{id}` through `util.askStop` and sets `ctx.cancelAsked`. The words say
  that Civitai refunds a job that had not started and bills one already running.
- `preparing` shows "Civitai is loading the model (place N, about M s)" through `provider:progress`. The stall limit
  is 15 minutes, since a cold LoRA can wait.

**Moderation and mature content.**
- Every workflow sends `allowMatureContent: false` and `upgradeMode: "manual"`: SFW only, never yellow Buzz, nothing
  charged without asking.
- A withheld picture (`available: false`, a `blockedReason`, or an `nsfwLevel` above pg13 with no bytes) ends the run
  with "Civitai withheld the result (rated r). Scumble asks for safe-for-work results only".
- `blocked` is a plain error, marked so that nothing retries it: not `pollJob`, not the resubmit, and not the
  assistant. The assistant's policy takes a Civitai block as a stop for the turn, not as a prompt to rephrase. The
  message says Civitai's reason and that repeating a refused prompt can get the account muted.
- `no_provider_available` reads "no Civitai worker is free for this model now". The step's `warnings` go to the log.

**LoRA rows by AIR.**
- A provider variant that declares `options.loras: "air"` takes rows. `loraTakes` answers yes for it, and the rows
  are stored per recipe *and* route, so a recipe's ComfyUI file names and its Civitai AIRs never mix.
- A row takes an AIR or a civitai.com model URL. Main resolves it with the public `model-versions` call (no key is
  sent to the site API) into `{ air, label, baseModel, type, words }`.
- The row is refused when its base model does not fit the recipe: FLUX.2 Klein 9B / 4B, Qwen, SDXL 1.0 / Pony /
  Illustrious, Z-Image, by a small table matched to `loras.js` `FAMILIES`.
- At most `MAX_LORAS` (5) rows, with strength as in `strengthRange`. The trigger words are shown as today, and the
  creator's licence fee from `cost.fees` goes into the estimate line.
- The SDXL Checkpoint row uses the same resolver, with type Checkpoint.

**Tests (light tier: providers built against docs).**
- `tools/civitai_test.js` is plain Node in the `recipes` gate. It drives the adapter through `ctx.fetch` against a
  loopback mock, and checks each body against the schema excerpt saved as
  `tools/refs/civitai/v2-consumers.excerpt.json` (required fields, enums, size ranges).
- Its cases:
  - one body per engine and operation, with png, the size grid and the prompt caps;
  - the whatif with its own id and the threshold ask;
  - a resubmit after a dropped answer with the same id, a 429 with `Retry-After`, and a `blocked` that is never
    sent again;
  - a withheld picture, `preparing` progress, a cancel before and after the start, recovery from a note, and an
    expired URL read again;
  - the URL-to-AIR resolver against a mocked site API, and a base model refused;
  - the key in no message.
- The LoRA UI change is normal tier: one editor gate step on the tiles backend (an AIR row on the Civitai variant, the
  rows of the local route untouched).

## 3. Build steps (one per session, each with its own commit and tests)

Each session writes its `docs/RECIPES.md` part (a section "Civitai (`civitai`)" after "Oxen.ai") and its CHANGELOG
"Unreleased" line; none is run live.

- **C1 The adapter and Klein.**
  - `providers/civitai.js`: workflow body, blob upload, submit with `externalId` and the resubmit, the poll at the
    docs' cadence, download, png.
  - Errors: problem+json through `util.jsonError`, `blocked` / withheld / `no_provider_available` as plain errors
    with no retry, `Retry-After`, and DELETE on Cancel.
  - The key row, and the `civitai` variant of `flux2_klein.json` (edit and Generate new, Model 9B / 4B, Steps, CFG).
  - `tools/civitai_test.js` and the schema excerpt; the `recipes` gate and the comfyrouter / provider-list gates that
    enumerate variants.
- **C2 The Buzz estimate.**
  - The whatif before each run, the status line, `settings.civitai.askAbove`, the `ctx.ask` hook (IPC `provider:ask` /
    `provider:answer`, `dialogs.js`), and the insufficient-Buzz refusal.
  - The headless rule (refused above the threshold), and the assistant's `policy.renders` counting the run.
  - Tests in `civitai_test.js`, plus one editor gate step for the dialog with the loopback provider faking an estimate.
- **C3 Job notes, recovery, cancel words.**
  - `contextFor` gives civitai `ctx.jobs`, `recoverCloudJobs` dispatches remote notes by provider, and
    `civitai.recoverJobs` reads with fresh URLs and settles each note.
  - The Cancel words, and the `preparing` progress text.
  - Tests in `civitai_test.js`, and the `cloudjobs` gate for the generalised dispatch.
- **C4 Qwen Image Edit 2511 and Z-Image.**
  - `recipes/qwen_image_edit_2511.json` (edit 2511 with up to 9 references, Generate new on latest, Negative prompt).
  - The `civitai` text-only variants on `z_image_turbo.json` and `z_image.json`.
  - Tests.
- **C5 SDXL (hosted).**
  - `recipes/sdxl.json`: createVariant with Strength, createImage, and the Checkpoint row as a plain AIR field with
    the docs' default (C6 adds the URL resolver to it), Sampler, Negative prompt.
  - Tests.
- **C6 LoRA rows by AIR or URL.**
  - Main's resolver (`civitai.resolveResource`, IPC `provider:civitaiResource`), the per-route row store,
    `loraTakes` for `options.loras: "air"`, the base-model table, and the trigger words.
  - The `cost.fees` line in the estimate, and the rows into every Civitai body (map form).
  - `list_loras` / `set_generation loras` take AIRs on a Civitai route (the commands' texts and `docs/MCP.md`).
  - The editor gate step, and the resolver cases in `civitai_test.js`.
- **C7 Docs and the look.**
  - The manual's chapter *Civitai* (the key, Buzz and the estimate, SFW only, LoRAs by link), the RECIPES.md section
    read through once, and `docs/BUGS.md` lines for what the docs left open.
  - One look in the app against the mock.
  - The user's live-run list: exact German steps and the expected Buzz per run, about 24 to 48 Buzz for the first
    three runs on Klein 4B.
- **C8 The LoRA search** (the user, 2026-12-29, after the first live runs: "ne browser artige search für die loras
  wäre nice", then "ja baue das").
  - The Civitai dialog's field searches Civitai's LoRAs for the recipe's base model: a grid of cards (a preview, the
    name, the base model, the downloads), a sort (most downloaded, highest rated, newest), More for the next page; a
    click makes the row as a pasted link does. An AIR or a civitai.com link in the field still works.
  - Main asks Civitai's public model list (`/api/v1/models?types=LORA&nsfw=false&baseModels=..`), no key; the
    family's base names come from the recipe (`options.lora_family`), Klein's size from the Model row.
  - SFW only, filtered by Scumble itself: `nsfw=false` still lists models made for mature results (read live
    2026-12-29), so a model whose `nsfwLevel` has a bit above PG-13 is not listed and a preview above PG-13 is never
    asked for. The previews are fetched by main (Civitai's picture hosts only, at 320 px, 2 MB at most) and handed to
    the window as data URLs.
  - Tests: the search's request and filter and the picture fetch in plain Node against stand-ins; one gate step
    against a stub of the search, tiles backend.
  - **The NSFW switch, split by build** (the user, 2026-12-29: "civitai red und nsfw kann über switch aktiviert
    werden bei den loras"; then "ne, dann lass es raus" after Store policy 11.7 was named; then "ja, noch besser" to
    the two-build proposal). Decided:
    - **The Store build** (the MSIX, `msix.isStore()`: `process.windowsStore`) has no switch: the search shows PG and
      PG-13 only, never civitai.red, runs keep `allowMatureContent: false`. Why: Microsoft Store policy 11.7 forbids
      sexually explicit content in a product, with no opt-in exception, and content the app loads from a server counts.
    - **The GitHub builds** (Windows installer and portable, Mac, Linux) have a switch *NSFW (civitai.red)* in the
      Civitai dialog of the LoRAs section, off in every new profile (`settings.civitai.mature: false`), asked with the
      app's own question each time it is turned on. It follows the user's Civitai account: it turns on only with a
      stored key and while the account shows mature content (Civitai does the age check); otherwise it stays off and
      says why. No PIN of Scumble's own. On, main's search asks `civitai.red/api/v1/models` with `nsfw=true` and lists
      every rating but "blocked" (32); the previews of those ratings load, still through main. Main decides
      (`civitai_air.js` `matureFor`: the build, the key, the setting, the account), never the window's request.
    - The SFW path is the default, and every gate checks it first.
  - **Open (the user's word):** (a) whether the switch should also set `allowMatureContent` on the run itself (today
    every run sends `false` with `upgradeMode: "manual"`, so a mature result is withheld and charged; on would also
    pay in yellow Buzz); (b) a lawyer's check under German youth-protection law (JMStV) before any sale: a switch is
    no age verification, and leaning on Civitai's own check is a reading, not advice.
  - **Unverified:** how the account is asked. Civitai documents no mature flag on `/api/v1/me` (read 2026-12-29:
    id, username, tier, status, isMember, subscriptions); its `/api/v1/images` reference says authenticated callers
    "see content up to their configured browsing level", so Scumble asks that endpoint with the key for
    `browsingLevel=28` (R, X, XXX) and reads the account as mature when any such picture comes back.
  - **Read live 2026-12-29** (the user's account shows mature content, and the switch refused it): `/api/v1/images`
    answers `nsfwLevel` as a word (`None`, `Soft`, `Mature`, `X`), not the bit mask of `/api/v1/models`, so the
    integer test never matched (fixed: `matureLevel` reads words and masks). The same ask **without any key** returned
    Mature and X pictures too (civitai.com and civitai.red; without a level only `None`): so the ask proves that the key
    works and that Civitai serves mature pictures, **not the account's own setting**. Civitai's site API documents no
    such setting (`/api/v1/me`: id, username, tier, status, isMember, subscriptions). **Open, the user's word:** keep
    the switch on "a working key" only, try OAuth (Civitai recommends it for third-party apps; whether a token carries
    the browsing level is unread), or something else.
  - **Decided 2026-12-30** (the user, asked before 0.1.66: "Mit ehrlichem Text"): the switch ships as built, its texts
    say what is checked (a working key that Civitai serves mature pictures to) and that Scumble cannot read the
    account's own setting; the manual calls turning it on the user's own statement of being an adult. OAuth stays open.
  - After the fix (`ad7f6f03`) the switch turned on for the user's account (the user, 2026-12-29: "geht hab nsfw
    loras"; read in the window: `settings.civitai.mature` true, 20 cards from civitai.red, the note "NSFW is on").

Not planned (each only on the user's word): a `customComfy` spike for a real mask through a graph of Scumble's own
(billed by runtime, its node packs as AIRs); a gpt-image-2 variant with `maskImage`; the other engines of §1; the free
tier switch (Q5); Civitai's MCP for the assistant.

## 4. Questions for the user (defaults in brackets; the build goes on the defaults unless told otherwise)

1. Variants or own recipes? [A `civitai` variant on `flux2_klein`, `z_image_turbo` and `z_image`; own recipes only
   where no recipe has the model: *Qwen Image Edit 2511* and *SDXL (hosted)*. No Civitai variant is a recipe's
   default.]
2. Klein on Civitai: 9B or 4B by default? [9B, the recipe's model, which Civitai runs on fal; 4B as the cheaper row.]
3. Mature content? [Off: `allowMatureContent: false`, `upgradeMode: "manual"`, never yellow Buzz, a withheld result
   is a plain message. No switch.]
4. When to ask before a run? [The estimate always in the status line; the app's dialog above 100 Buzz or when the run
   lacks Buzz; `settings.civitai.askAbove`, 0 to 10,000.]
5. The free tier? [Off; not built. The free models and their quota can be read, a switch comes on the user's word.]
6. Pictures up as blobs or inline? [Blobs: moderation answers before anything is paid, the body stays small. One
   extra request per picture.]
7. Runs with no window to ask (MCP, headless)? [They run up to the threshold and are refused above it with the
   estimate; the user raises the threshold in Settings.]
8. The workflow at Civitai after the picture is home? [Left there (Civitai keeps it 30 days, the user's own account);
   a `DELETE` after the download only once a live run shows it deletes a finished workflow rather than failing.]
9. SDXL's crop size? [The 1.5 MP class (`pixels: 1572864`), SDXL's own scale; a crop larger than that goes out
   scaled down and the stitch brings it back up.]

## 5. Risks

- **Built from docs, never run.** The docs and the OpenAPI file disagree in places: Klein's edit cap (2 or 7, four
  on 9B), prompt expansion (`enablePromptExpansion` or `enhancePrompt`), SDXL's checkpoint field (`model` or
  `checkpointModel`). The adapter follows the schema (the machine contract), caps Klein at 2 pictures until a live
  run, and says so in the variant's note.
- **The account can be muted** for repeated blocked prompts: no layer retries a block, and the assistant stops its
  turn on one.
- **Buzz spent on a lost answer:** covered by the `externalId` resubmit and the job note; a workflow lost before its
  id came back is found again by the same id.
- **Mature withholding of plain edits:** a skin-heavy SFW photo may be rated r and withheld on SFW Buzz. The message
  says so; no automatic upgrade.
- **Cold models and LoRAs** wait in `preparing` for minutes: 15 min stall limit, progress text, never the paid fast
  lane.
- **The 9B runs on fal** under Civitai's word ("its license bars our own hardware"); this can change without notice
  and would show as `no_provider_available` or a deprecation `warning`.
- **Rate limit in Buzz per minute** (1,000 / 60 s): a Count of 8 variants (item 60) at 48 Buzz each is 384; fine, but
  several documents at once can reach it. 429 with `Retry-After` is honoured.
- **Signed URLs expire:** never stored; recovery reads the workflow again.
- **Moderation of the input:** a photo of a real person or a brand can be refused on upload. That is a plain error
  before anything is paid.
- **The site API for the resolver** (`civitai.com/api/v1`) is public but may hide early-access or removed versions:
  the row says so and keeps the AIR the user typed, unchecked.
- **The user's pictures leave the machine** to Civitai (blobs, 30-day workflows), as with every API host; the manual
  chapter says it.

## 6. What the docs did not settle (a live run or Civitai's support answers them)

- The size limit of a data URL inline and of a blob upload.
- Whether a blob's signed URL works in a step input without the Bearer key (it is signed with `sig`, so probably yes).
- The real shape of a whatif answer (which of `cost`, `transactions`, per-currency rows are filled).
- Whether `allowMatureContent: false` with `upgradeMode: "manual"` withholds a mature result or fails the step, and how
  a withheld picture differs from a workflow-level `blocked`.
- Whether a 429 always carries `Retry-After`.
- Whether `DELETE` on a finished workflow deletes it or fails.
- Whether Klein 9B takes LoRAs on fal's workers, and Klein's real edit picture cap.
- A Buzz balance endpoint (none found).
- Whether sdcpp `sdxl` takes Pony and Illustrious checkpoints, whose AIR ecosystems are their own.

## 7. As built

(Filled by each session.)

**C1 built 2026-12-25** (the user: "ok, fang mit C1 an"; not run live):
- `electron/main/providers/civitai.js` builds one workflow with one imageGen step: submit with `?wait=0`, poll at the
  docs' cadence for at most 15 min, download, PNG. It answers `info.buzz` from `cost.total`.
- `externalId` is `scumble-<runId>`. A send that got no answer, or a 408 / 425 / 429 / 5xx, is sent again with the
  same body, at most four sends in all, honouring Retry-After.
- Every other 4xx ends the run. A 401 names the key. A refusal naming moderation is marked `blocked` and never sent
  again. A failed step is read from `output.errors` and a picture's `blockedReason`: the OpenAPI `WorkflowStep` has no
  `jobs` with a `reason`, so the docs' job-level `blocked` is matched in those words.
- A withheld picture (`available: false`) is a plain error. `expired`, `canceled` and `no_provider_available` each
  have their own words. A step's `warnings` go to the log.
- Cancel sends `DELETE` through `askStop`. An expired picture link triggers one more read of the workflow. The key goes
  to a picture link only over https on Civitai's host.
- Key row: *Civitai*, after Ideogram.
- `flux2_klein.json` has a `civitai` variant (not the default) with `limits` and `options` on 512-2048 by 16, two
  pictures, a prompt of at most 1,000 characters, and 8 MB per picture. Its rows: Model 9b / 4b, Steps 4 (4-50),
  CFG 1 (1-20).
- Tests: `tools/civitai_test.js` (64 checks, in `tools/recipes_test.py`) against `tools/refs/civitai/v2-consumers.excerpt.json`.
  Five mutations were all caught: mature content on, JPEG, one send, no block check, the key to any https host.
  `refs_layout_test.js` knows the endpoint, and `recipes_test.js` counts 158 text routes with references.

What differs from the plan:
- **Pictures go inline as data URLs, not blobs** (Q6). The OpenAPI file gives `POST /v2/consumer/blobs` no request
  body, so the upload's form field is unknown, while `images` documents "a URL, a DataURL or a Base64 string". The
  moderation answer before paying therefore waits for a live run that shows the upload.
- **Steps 4 and CFG 1 by default**, not the schema's 20 and 5 (inferred). `9b` and `4b` are the distilled Klein models
  (the `-base` ones are separate), which run at 4 steps without CFG, as the recipe's fal variant does. At the schema's
  defaults a 9B edit would cost 40 Buzz instead of about 4.
- `preparation` is an array of resources (`WorkflowStepPreparationResource`: queue position, progress, eta), not one
  object. C3's progress text reads the first.
- The schema gives Flux 2's prompt no `maxLength`. The 1,000 is the docs' number, kept until a live run.

**C2 built 2026-12-25** (the session's word: "Nächster Schritt ist C", read as C2; not run live):
- `providers/costgate.js` `costGate(est, ctx, who, o)` is the gate and is shared with the loopback provider. It
  refuses a run when Buzz is short. It sends the estimate to the bar as a progress frame `{ status: "estimate", note,
  urgent }`, and `host_generate.js` `providerProgress` puts the note after the run's label. A run at or below the
  threshold goes unasked. Above it, or without an estimate, it calls `ctx.ask`. With no `ctx.ask` it refuses, the
  estimate in the words. `limitOf` makes a stored threshold a whole number from 0 to 10,000 (default 100).
- `civitai.js` sends a whatif first, under `scumble-<runId>-q` (at most 128 characters), with the same body. It goes
  through `submit` with `{ whatif: true }`, which sends lost answers again but leaves `ctx.jobSent` false, so a Cancel
  or a failure says nothing was sent. `estimateOf` reads `cost.total`, `cost.variable` and
  `transactions.insufficientBuzz`. A 402 on either send reads as too little Buzz, with the link to buy Buzz. The run's
  notes say "Civitai charged N Buzz.", and `info.estimate` keeps the whatif's number.
- `ctx.ask`: `index.js` gives it from `hooks.ask(spec, ac.signal)` and sets `ctx.askAbove` for an adapter with
  `askField`.
- `main.js` `askForRun` asks in the window that started the run:
  - not that window, or no window shown: "nowindow";
  - otherwise `askWindow` with the new `opts` (`timeoutMs` 60 s, `signal`, `noNative`): "yes" / "no" / "timeout" /
    "cancelled";
  - buttons *Run (about N Buzz)* / *Don't run*, the focus on Don't run, `guardMs` 600.
  No new IPC pair: main's existing `dialog:ask` / `dialog:dismiss` carry it.
- *Ask above*: `settings.civitai.askAbove` (DEFAULTS `{ askAbove: 100 }`). `describeAll` gives a key row's
  `ask` field (`askFieldOf`), and `shell_settings.js` draws a number field in the Civitai row.
- Tests:
  - `tools/civitai_test.js` section 9: 27 checks, 92 in all.
  - Five mutations, all caught: no gate, the whatif under the real id, `<` for `<=`, a timeout taken as yes, the
    short-Buzz check off.
  - The editor gate step `a_paid_run_above_its_threshold_asks_in_the_window_first` (tiles), through loopback's
    `params.estimate`, answers the real dialog: Run, Don't run, the run's Cancel, at the threshold, short of Buzz. It
    fails with `main.js`'s hook taken out.

What differs from the plan:
- No `provider:ask` / `provider:answer` IPC: main's question channel already existed.
- A whatif that names no cost asks rather than runs (with no window it is refused). Every run may ask if Civitai's
  whatif answer has another shape: a live run settles it (§6).
- A run an agent starts while the window is shown asks in that window, since a person can answer there. With no window
  shown it is refused above the threshold, as Q7 says. The assistant's `policy.renders` already counts every
  `generate`, so nothing changed there.
- `cost.fees` (a LoRA creator's fee) waits for C6.

**C3 built 2026-12-25** (the session's word: "mach weiter mit C3"; not run live):
- The note: `civitai.js` `edit` notes the workflow at the submit (`{ jobId, provider: "civitai", model, recipe,
  started }`, `ctx.jobNote`) and holds it in `cloudjobs.flying` until the run ends; `contextFor` gives the notes file
  to every adapter with `recoverJobs` (Comfy Cloud and Civitai). The note goes with a picture, a workflow that ended
  without one, a refusal of the run itself and a stop Civitai confirmed. It stays, the words ending with
  `cloudjobs.keptWords("Civitai")`, when the status reads got no answer or were refused (a 401 / 403 / 5xx while the
  job may still run), when the run timed out and the stop was not confirmed, when the workflow succeeded but its
  picture did not come down, and when a Cancel's DELETE was not confirmed (`ctx.noteKept`, `ctx.keptWords`).
- `index.js` `recoverCloudJobs` sends each remote note to `PROVIDERS[e.provider].recoverJobs` (a note with no provider
  is Comfy Cloud's, as before); the answer sums them and names the hosts with kept notes (`hosts`), and a picture read
  back from a host other than Comfy Cloud carries `provider`, `providerLabel` and `remote: true`. `shell.js` words the
  counts by host ("1 Civitai job is still running ...", "Civitai did not answer about ...") and a remote picture as one
  "that came in after Scumble closed".
- `civitai.recoverJobs` reads each workflow by its id (20 s a read): succeeded downloads through the link the read
  names (a link is never stored), the note staying until the window's ack; queued, preparing, scheduled and processing
  stay (running); no answer, a 5xx, a 429, a 401 or 403 stay (unanswered); a picture that did not come down stays
  (unread); failed, canceled, expired, a 404, a withheld or blocked picture and a note older than a week go, each with
  a log line. Nothing is sent again. Without a key nothing is asked.
- The Cancel's words: a confirmed stop adds "It had not started, so Civitai refunds it." or, for a workflow that was
  `processing`, "It was already running, so Civitai charges it." (`ctx.cancelNote`, `index.js`); the time-out's words
  say the same.
- The stage in the bar (`stageOf`, a progress frame with `noteKey: "stage"`, sent when its words change):
  "waiting for a Civitai worker (N jobs ahead)" while `unassigned` / `scheduled`, "Civitai is loading the model
  (place N, P %, about M s)" while `preparing` (the first `preparation` resource), nothing once it runs.
  `host_generate.js` keeps one line per `noteKey` after the run's label, so the estimate stays beside the stage.
- Tests: `tools/civitai_test.js` section 10 (21 checks, 113 in all); `tools/cloudjobs_test.js` three checks of the
  dispatch (51 in all). Seven mutations, all caught after one check was added (the in-flight mark).

What differs from the plan:
- A Civitai note is read for a week, not Comfy's day (Civitai keeps a workflow 30 days); the notes file's push-out of
  aged remote notes still uses the day.
- The stall limit stayed the 15 minutes C1 set.

**C4 built 2026-12-25** (the user: "mach weiter bis der kontext zu voll wird"; not run live):
- `recipes/qwen_image_edit_2511.json`: Civitai alone, `sdcpp` / `qwen` / `20b`; an edit on 2511 with the crop and up
  to nine references, Generate new on latest at the asked size (with references: the 2511 edit on them); Steps 20,
  CFG 2.5 (the schema's defaults); 64-2048 on 8 px.
- `z_image_turbo.json` and `z_image.json` gain a `civitai` variant, Generate new only: `zImage` turbo (Steps 9, CFG 1)
  and base (Steps 20, CFG 4), 64-2048 on 16 px; reference layers are dropped with a note (`text_refs: false`).
- `civitai.js` `inputFor`: `options.ecosystem`, `version` / `text_version`, `edit_size: false` (no width or height on
  an editImage), `label` for the words; `textLayout` declares the drop for `text_refs: false`.
- The schema excerpt holds the Qwen 20B and Z-Image inputs now (from the same OpenAPI file, read again 2026-12-25);
  `problems()` skips a read-only property's required mark. `tools/civitai_test.js` section 11 (16 checks, 129 in all);
  five mutations, all caught.

What differs from the plan:
- An edit sends no `width` / `height`: the OpenAPI file marks them read-only on Qwen's editImage (the plan meant to
  send them so the answer has the crop's shape; the stitch fits an answer of another size anyway). A live run shows
  whether Civitai keeps the crop's size.
- No Negative prompt row: the editor's negative prompt already goes with every Civitai run.
- LoRA rows wait for C6, as planned.

**C5 built 2026-12-25** (not run live):
- `recipes/sdxl.json` *SDXL (hosted)*, Civitai alone: Generate = `createVariant` of the crop (`image`, at the crop's
  size, `limits.pixels` 1572864 as Q9's default), Strength 0.7; Generate new = createImage; rows Checkpoint (an AIR,
  default the schema's `urn:air:sdxl:checkpoint:civitai:101055@128078`), Strength, Steps 20, CFG 7, Sampler (euler)
  and Schedule (discrete), the schema's defaults.
- `civitai.js`: `options.edit_op: "createVariant"`, `variant_only` (Strength off a new image), `air_fields` (an AIR
  checked against the schema's pattern, a link refused), no `model` field when the recipe names none; `layout`
  declares the references dropped for a variant.
- The schema excerpt holds the SDXL inputs. `tools/civitai_test.js` section 12 (11 checks, 139 in all); five mutations,
  all caught.

What differs from the plan:
- The docs' default checkpoint carries `+92696`; the OpenAPI file's default has none, and the recipe takes the file's.
- A Schedule row beside the Sampler row (sdcpp's SDXL default schedule is `discrete`, not Qwen's `simple`).

**C6 built 2026-12-25** (the user: "mach weiter mit C6"; not run live):
- `providers/civitai_air.js`: `parseRef` (an AIR, a model page link, a page with `modelVersionId`, a download or
  model-versions link; any host but civitai.com / civitai.green refused before a request), `resolveResource` (the
  public site API, `models/{id}` then `model-versions/{id}`, 15 s a read, no key; a LoRA, LoCon or DoRA for a LoRA row,
  a Checkpoint for the Checkpoint row; an AIR the site API does not show kept as typed, `checked: false`; a version
  answer without `air` gets one from its base model), `baseFits` (the family table `klein`, `qwen`, `sdxl` with Pony /
  Illustrious / NoobAI, `zimage`; Klein's 4B / 9B against the Model row; an unknown side never refuses) and `lorasMap`.
- IPC `provider:civitaiResource` (`main.js`), preload `providers.civitaiResource(text, want)`.
- `civitai.js`: `inputFor` puts the switched-on rows in `input.loras` as Civitai's map when the variant declares
  `options.loras: "air"` (all five Civitai variants, each with `options.lora_family`), refusing a link, more than five
  and a base that does not fit, nothing sent; `withResolvedAirs` turns a civitai.com link in an `air_fields` row (SDXL's
  Checkpoint) into its AIR before the quote; `estimateOf` sums `cost.fees`, `costGate` names it ("about 12 Buzz (2 in
  LoRA fees)", and in its question), the notes name it; the answer carries `loras` (`loras_sent`).
- `index.js` `lorasOfRequest` keeps an AIR row's `base` and `label` and the `air` mark.
- The renderer: `host.loraKey` / `airRoute` (rows under `<id>@civitai`), `loraTakes` answers yes for such a route,
  `loraSource` "civitai", `airLoraRows` for both runs, `lorasNow`; the LoRAs section's `airRowEl` (the model's name or
  the AIR, "(unchecked)", the base in grey, trigger chips) and `openAirPicker` (a field, Enter or Use resolves in main,
  the answer's note to the status line); `set_generation loras` resolves AIRs and links on a Civitai route, `status`
  loras gives `label`, `base`, `triggers`, `checked`, `list_loras` answers with no list and a note. An API route's
  reason now names its provider and Civitai.
- Tests: `tools/civitai_test.js` section 13 (23 checks, 162 in all), section 12's link case now a link the site API
  does not answer; the reason's regex in `commands_test.py` and `loras_test.py`.

What differs from the plan:
- No editor gate step for the AIR row yet (the panel's dialog was not driven by a test); the next session's, or C7's
  look in the app, against a stub of `providers.civitaiResource`.
- The base-model check is in main's adapter only; the row shows the base in grey, never amber (the Model row can change
  after the row was set, so the run's own check decides).
- The ecosystem a version answer without `air` gets (flux2, qwen, pony, illustrious, sdxl, zimage) is inferred; a
  live read shows whether the site API always names `air`.

**C7 built 2026-12-26** (the user: "ok, mach mit entwicklung weiter"; not run live):
- `docs/MANUAL.md` has a chapter *Civitai: hosted models paid in Buzz* (slug `civitai`, after *LoRAs on your
  ComfyUI*): the key, the five recipes and what each takes, the estimate and *Ask above*, SFW only, LoRAs by link, the
  stage words and the Cancel, the kept notes, what leaves the machine; it says plainly that it was built from Civitai's
  docs and not run. The LoRAs chapter and *Where it renders* name Civitai.
- `docs/BUGS.md` "Civitai: what its documentation left open" lists §6's points as they stand in the code now.
- `docs/RECIPES.md`'s section was read through once: its Tests paragraph names sections 12 and 13 of
  `civitai_test.js` and the new gate step.
- `host.civitaiResource(text, want)` (`host_presets.js`): the renderer asks main's resolver through it (the LoRAs
  section's dialog and `set_generation`), so a gate can stand in for the site API, as `host.loraHeader` does.
- The gate step C6 left open: `tools/loras_test.py` `civitai_rows_by_air_through_the_dialog` (tiles): flux2_klein on
  its Civitai route, the section with source civitai, + opens the AIR dialog with its field focused, an empty Enter
  asks nothing, a refused link keeps its words in the dialog and the row empty, an answered link taken with Use stores
  the AIR, name, base and trigger words under `flux2_klein@civitai` (the recipe's ComfyUI rows untouched) and the row
  shows them (a chip appends its word), an AIR the site API does not show is kept "(unchecked)" with its note in the
  status line, Escape and a press outside ask nothing, strength and tick decide `airLoraRows`; `status`, `list_loras`
  and `set_generation` (a link resolved, a refused one changing nothing) on the route; the bfl route hides the section
  with the reason naming Civitai. One mutation (the dialog drops the base) caught.
- §8: the live-test list for the user's first run, in German.

What differs from the plan:
- The plan's "about 24 to 48 Buzz for the first three runs on Klein 4B" was reckoned at the schema's defaults (Steps
  20, CFG 5). The variant ships Steps 4 and CFG 1 (C1), so by the docs' formula the first three runs cost about 8 Buzz;
  the whole list of §8 comes to about 100.
- The look in the app was one screenshot of the section and the dialog against the stand-in (no key, no network).

**The first live runs 2026-12-29** (the user's key, typed in by the user in the test profile `dist/live-keys`; four
paid runs, 175 Buzz, all FLUX.2 [klein] 9B):
- What worked as built: the key row, "about N Buzz" from the whatif, the charge line ("Civitai charged N Buzz"), a new
  picture and an edit back as a layer, the empty-prompt refusal before anything is sent.
- The whatif's shape (§6): `cost.base`, `cost.factors`, `cost.fixed.format` (2 for PNG), `cost.tips`, `cost.total`,
  `transactions.list` with `accountType`. The quote is written to the log since (`civitai.js`, no key, no pictures).
- The prices are not the docs': 9B new 1024 x 1024 = 10, edit at 1 MP = 31, edit at 2048 x 2048 = 74 (the docs'
  formula gave about 1.2 and 4); an edit costs about three times a new picture of its size.
- Found and fixed (`b6c63cbe`): Highres fix *max* sent every Civitai edit at 2048 a side, whatever the selection
  (a small crop cost 60 Buzz). `limits.maxPixels` (stitch.js `planCrop`) caps *max* at 1 MP on Klein's and Qwen
  2511's Civitai variants; *x2* / *x4* still go to 2048. `civitai_test.js` section 14.
- §8's Buzz figures are low by the same factor; the list goes on from step 4 with the real prices in view.
- Step 4 (2026-12-30, 4B): an edit at 1024 x 1024 with one picture quoted and charged 5 Buzz (`cost.base` 3,
  `factors.base` 2.4, `fixed.format` 2), 30.7 s; the same edit on 9B is 31. 4B costs about a sixth of 9B.
- Step 5 (2026-12-30, 4B with a 4000 x 3000 reference of 5.7 MB as `@img1`): went through, quoted and charged 6 Buzz
  (two pictures, `factors.base` 3.6), 36.7 s, the reference sent as "image 2". Found on the way and fixed: the status
  line was red, since "Civitai charged N Buzz." counted as a note that something was left out (`host_util.js`
  `HINT_NOTE`); and the result's origin read "FLUX.2 [klein] 9B" on a 4B run, since it took the recipe's name
  (`options.names_by` on the Civitai variant, `runName`; `civitai_test.js` section 14b, two mutations caught).

**C8 built 2026-12-29** (the user: "ja baue das"; looked at once in a scratch profile against the live site API, no key: Klein 9B LoRAs with their previews; 5 of 24 survived the SFW filter on the first page, so a page asks 60):
- `civitai_air.js` `searchLoras` (`/api/v1/models?types=LORA&nsfw=false&limit=60&baseModels=..&query=..&sort=..&cursor=..`,
  no key) and `fetchPicture`; `SEARCH_BASES` per family, read live 2026-12-29: Klein `Flux.2 Klein 9B` / `4B` and
  their `-base`, `Qwen`, `SDXL 1.0` / `Pony` / `Illustrious` / `NoobAI`, `ZImageTurbo` / `ZImageBase`. The filter:
  `nsfw: true`, a model `nsfwLevel` with a bit above 3 (PG-13), a version of another base (Klein by the Model row's
  size), a type other than LoRA are dropped; the first preview at level 1 or 2 on Civitai's picture hosts is taken,
  as `width=320`. `fetchPicture` follows the CDN's 301 to `blobs-*.civitai.com` by hand (`redirect: "manual"`), only
  on `*.civitai.com`, an image type, 2 MB at most, the last 200 kept; the window gets a data URL.
- IPC `provider:civitaiSearch`, `provider:civitaiPicture`; preload `providers.civitaiSearch` / `civitaiPicture`;
  `host.civitaiSearch` / `host.civitaiPicture` as the renderer's seam.
- `lora_panel.js` `openAirPicker`: one field that searches (after 400 ms, or Enter) or takes a link or an AIR (Enter,
  Use); a sort; the grid of cards (`.ipc-civ-card`: preview, name, base · downloads, the trigger words in the title);
  More; the previews four at a time; a card's click resolves `https://civitai.com/models/{id}?modelVersionId={v}`
  through `civitaiResource` and stores the row as a link does. An empty row opens on the most downloaded.
- Tests: `civitai_test.js` section 15 (the request, the SFW filter, the version pick, the cursor check, the picture
  fetch, its redirect and refusals; three mutations caught); `loras_test.py` `civitai_search_grid_through_the_dialog`
  (cards, previews, More, a typed and an empty search, a link not searched, the sort, a card's row), and the C6 step
  stubs the search now (an empty row searches on open).
- The NSFW switch, split by build (the same day): `settings.js` `civitai.mature: false`; `civitai_air.js`
  `accountMature` (the key's account asked at `/api/v1/images?browsingLevel=28`), `matureFor({ store, key, on,
  fresh })` (not available in the Store build; off without a key or with the setting off; on while the account shows
  mature content, kept an hour per key, an unanswered ask not kept), `searchLoras(a, { mature })` (`SITE_MATURE`
  `https://civitai.red/api/v1`, `nsfw=true`, every level but 32; a card carries `mature`); civitai.red links resolve
  (`HOSTS`). Main: IPC `provider:civitaiMature` (the state), `provider:civitaiSetMature` (off at once; on asks the
  account afresh and writes the setting only when it says on), the search's `mature` is `matureFor`'s answer. Renderer:
  `host.civitaiMatureState` / `civitaiSetMature`, `host.shell.noteCivitaiMature` (the window's copy follows main, since
  the API providers dialog writes `civitai` from it) and `host.shell.confirm`; the dialog's `.ipc-civ-nsfw` hidden when
  main says not available, asks before it turns on, names the account's refusal in the note, a press in the question is
  no press outside (`pk.asking`). Read live 2026-12-29: civitai.red's site API answers like civitai.com's, the
  previews stay on image.civitai.com. Tests: `civitai_test.js` section 16 (the Store build, the key, the account each
  way, the cache, a refused key, no answer; mutations of the Store gate, the account test, the window's word and the
  blocked level caught), the gate step's switch part after the SFW part (Keep it off, the account's refusal, on, off,
  the Store build's dialog without the switch; mutations of the Store hiding, the refusal and the question guard
  caught).

**The open models and the ticks, built 2026-12-31 for 0.1.67** (the user: "lass uns auch die weiteren rezepte
aufnehmen", "evtl in settings eigenen punkt civitai models, user kann häckchen setzen"): 24 recipes on engine `comfy`
from the OpenAPI file (`docs/RECIPES.md` "The open models on engine `comfy`"), their LoRA families (base names and AIRs
read from Civitai's public site API the same day), `text_model` and `edit_resolution` in the adapter, Settings ›
Civitai models. `tools/civitai_test.js` section 16 holds an edit and a new image of each against its schema; the `loras`
gate ticks one. Not run live. Guesses the first run settles: that the schema's models are open to every key, that
`resolution` keeps the crop's shape, their prices (the estimate shows them).

## 8. The first live run (for the user; German, as the user reads it)

Kosten nach Civitais Formel mit Scumbles Voreinstellungen (Steps 4, CFG 1 bei Klein); was zählt, ist die Schätzung in
der Leiste. Die ganze Liste kostet etwa 100 Buzz; auf dem Konto sollten mindestens 150 blaue oder grüne Buzz sein (gelbe
werden nie benutzt). Claude richtet vorher alles über CDP ein und liest nach jedem Lauf das Log; du tippst nur den Key,
drückst Generate und schaust hin.

**Vorbereitung (Claude):** eine Testinstanz vom aktuellen `main` mit eigenem Profil starten (`dist/live-keys`,
`--no-comfy`, Port 9555), ein Testfoto laden, das Rezept wählen.

1. **Kontostand notieren.** Öffne civitai.com, notiere deinen Buzz-Stand (blau und grün getrennt).
2. **Key eintragen.** In der Testinstanz: Settings › API providers › Zeile *Civitai*: Key einfügen, Speichern. *Ask
   above* bleibt auf 100.
3. **Lauf 1, Klein 4B, Generate new (etwa 1-2 Buzz).** Rezept *FLUX.2 [klein]*, Anbieter Civitai, Model `4b`.
   Generate new, 1024 × 1024, Prompt "a red bicycle against a white wall". Schau: Steht "about N Buzz" in der Leiste,
   bevor das Bild kommt? Dann "waiting for a Civitai worker" oder "loading the model"? Kommt ein Bild, und nennt die
   Statuszeile "Civitai charged N Buzz"? Notiere N. (Fehlt die Schätzung oder fragt Scumble bei 1-2 Buzz nach, hat
   Civitais Kostenantwort eine andere Form: Lauf abbrechen, Claude liest das Log.)
4. **Lauf 2, Klein 4B, Generate auf einer Auswahl (etwa 2-3 Buzz).** Auf dem Foto ein Objekt auswählen, Prompt "make
   it blue", Generate. Schau: Landet das Ergebnis passend in der Auswahl?
5. **Lauf 3, Klein 4B mit einer Referenz (etwa 3-4 Buzz).** Claude legt eine große Referenzebene an (ein Foto um
   4000 × 3000). Gleiche Auswahl, Prompt "make it look like @img1", Generate. Schau: Geht es durch oder kommt ein Fehler
   zur Bildgröße? (Das klärt die Grenze für Bilder im Request.)
6. **Abbrechen (0-2 Buzz).** Lauf 2 noch einmal, und sofort *Cancel*, solange "waiting" oder "loading" dasteht. Schau:
   Sagt die Statuszeile "Civitai refunds it" oder "charges it"?
7. **Lauf 4, Klein 9B mit LoRA (etwa 4-6 Buzz).** Model `9b`. Auf civitai.com eine LoRA mit Basis "Flux.2 Klein 9B"
   suchen, ihren Link kopieren. Im LoRAs-Bereich **+**, Link einfügen, Enter. Schau: Name, graue Zeile "for Flux.2 Klein
   9B", Trigger-Chips? Dann Generate auf der Auswahl. Schau: Steht "LoRA fees" neben der Schätzung (falls die LoRA eine
   Gebühr hat)? Sieht das Ergebnis nach der LoRA aus? (Das klärt, ob 9B auf fal LoRAs nimmt.)
8. **Falsche Basis (0 Buzz).** Im LoRAs-Bereich eine Klein-4B-LoRA dazunehmen (Link), Model bleibt `9b`, Generate.
   Schau: Lehnt Scumble ab, bevor die Schätzung kommt? Danach die Zeile wieder löschen.
9. **Lauf 5, Qwen Image Edit 2511 mit Rückfrage (etwa 40-48 Buzz).** In der Civitai-Zeile *Ask above* auf 10 setzen.
   Rezept *Qwen Image Edit 2511*, Auswahl, zwei Referenzebenen, Prompt "put the object from @img1 on the table",
   Generate. Schau: Fragt der Dialog "Run (about N Buzz)" / "Don't run"? *Run*. Hat das Ergebnis die Größe der
   Auswahl? Danach *Ask above* zurück auf 100.
10. **Lauf 6, Z-Image Turbo (etwa 8 Buzz).** Rezept *Z-Image Turbo*, Anbieter Civitai, Generate new 1024 × 1024,
    Prompt "a lighthouse at dusk". Schau: kommt ein Bild?
11. **Lauf 7, SDXL (hosted) (etwa 8 Buzz).** Rezept *SDXL (hosted)*, Checkpoint so lassen, Auswahl, Prompt "a wooden
    chair", Strength 0.7, Generate.
12. **Lauf 8, SDXL mit einem Pony-Checkpoint (etwa 8 Buzz).** Auf civitai.com einen Pony-Checkpoint suchen, seinen
    Link in die Zeile *Checkpoint* einfügen, Generate wie in Schritt 11. Schau: läuft er, oder lehnt Civitai ab?
13. **Wiederaufnahme (etwa 2 Buzz).** Lauf 1 noch einmal starten und Scumble schließen, solange "waiting" oder
    "loading" dasteht. Claude startet es wieder. Schau: Öffnet sich das Bild nach höchstens zwei Minuten als eigenes
    Dokument?
14. **Kontostand vergleichen.** civitai.com: neuer Buzz-Stand. Passt die Differenz zur Summe der "Civitai charged"-Zahlen?

Danach liest Claude das Log der Testinstanz (die Kostenantworten, die Warnungen, die Fehltexte) und trägt in §6 und
`docs/BUGS.md` ein, was der Lauf geklärt hat. Ein Prompt, den Civitais Moderation ablehnt, wird nicht wiederholt
(wiederholte Ablehnungen können das Konto sperren); ein solches Ergebnis notieren und weitermachen.
