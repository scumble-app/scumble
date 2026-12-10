# FLUX 3.1 Image on the other hosts (item 81)

The user, 2026-12-04: "ist flux 3.1 nur über bfl oder auch open router usw drin ? wenn nicht dann für nächstes update
vormerken"; 2026-12-10: "im nächsten update auch flux 3.1 über die anderen anbieter", then "ok, mach den Plan für Flux
3.1". This file holds the research of 2026-12-10 and the build steps. Nothing is built yet.

0.1.61 ships `recipes/flux3_1.json` with the `bfl` variant alone (`flux3.js`'s 3.1 branch: `isFlux31`, `maskGoes`,
`boxes.js` `rowsFlux31`, `hardMaskPng`). FLUX 3 Image (`recipes/flux3.json`) runs on BFL, fal, WaveSpeed, OpenRouter,
Comfy Router and Oxen, all without a mask (FLUX 3 has none); the stitch keeps the selection there.

## 1. What each host serves (read 2026-12-10)

All seven hosts below serve FLUX 3.1 Image already. Unlike FLUX 3, **five of them take the mask** and **six take
bounding boxes as a field**, each in its own shape.

| Host | Model id / endpoint | Mask | Boxes | Size | Mode | Grounding | Other |
| --- | --- | --- | --- | --- | --- | --- | --- |
| BFL (built) | `flux-3.1-image` | `mask`, white = edit, image 10 | `bounding_boxes`, BFL shape | `resolution` tier, `aspect_ratio` | yes | yes | no seed |
| Comfy Router | `bfl/flux-3.1-image` | `mask`, white = edit, 9 pictures with it | `bounding_boxes`, BFL shape (`BFLFlux31BoundingBox`) | `resolution` **required** (1MP..16MP, 1k/2k/4k, hd..uhd); `auto` and `match_first_image` refused with 400 "for now"; or `width` / `height` to 16 MP and 8:1 | yes | yes | BFL's schema, `version`, `user`; answer `result.sample` as for FLUX 3 |
| OpenRouter | `black-forest-labs/flux-3-1-image` on `POST /api/v1/images` | passthrough `mask` | passthrough `bounding_boxes` | `resolution` 1K / 1.5K / 2K / 2.5K / 3.5K / 4K, `aspect_ratio` 15 presets + auto | `quality` low / high (mode, to confirm) | passthrough `grounding` | Black Forest Labs the only endpoint; `input_references` 0-10, min edge 256, max 16.8 MP; passthrough also `safety_tolerance`, `version`; `n` 1 |
| Replicate | `black-forest-labs/flux-3.1-image` (one model for both) | `mask`, white = edit, grey blends | `bounding_boxes` as a JSON list, BFL shape (`id`, `bbox`, `desc`, `from`, `src_bbox`, `tgt_bbox`) | `resolution` (1MP..16MP, 1k/2k/4k, hd..uhd, `match_first_image`, `auto`), `aspect_ratio`, `width` / `height` (0.25-16.82 MP, 8:1, no 16 px rule) | yes | yes | 15.8K runs; field list from the README: read the schema with the token before building |
| WaveSpeedAI | `black-forest-labs/flux-3.1-image/edit`, `.../text-to-image` | `mask_image`, white = edit | `bounding_boxes`, **own shape**: `{id, description, box: {x_min, y_min, x_max, y_max}, source_image (from 1), source_box}`; a source without `box` means remove | `resolution` 1k / 2k / 4k; `aspect_ratio` **cannot be set with a mask** | yes | **no** | `images` 1-10 (1-9 with a mask), each 256 px up to **4 MP**; prices 1K $0.03 / $0.015, 2K $0.06 / $0.04, 4K $0.28 / $0.11 (quality / fast) |
| fal | `blackforestlabs/flux-3.1/edit-image`, `.../text-to-image`; fast mode as **separate endpoints** `blackforestlabs/flux-3.1/fast/edit-image`, `.../fast/text-to-image` | **none** | `bounding_boxes`, **fal's shape**: `{label, description, box \| source_box + target_box, source_image_index (from 0)}`, boxes `{x_min, y_min, x_max, y_max}`; the prompt names `<label>` | `resolution` 1k / 2k / 4k, `aspect_ratio` 14 presets + auto (no 9:21) | by endpoint | **no** | `image_urls` up to 10, each 256 px, downscaled to 4 MP; `enable_prompt_expansion`, `safety_tolerance` 0-4, `sync_mode` |
| Oxen | `flux-3-1-image` on `/images/generate` | `mask`, white = edit (`x-mask`); `aspect_ratio` locked to `match_first_image` with it; `lock_unmasked` is hub only | in the prompt (`x-bounding-boxes`, `format: "flux"`, as for FLUX 3 there) | `resolution` 1MP / 2MP / 4MP / 8MP / 12MP / 16MP, `aspect_ratio` 15 + auto + `match_first_image` | yes | yes | `input_image` up to 10 (URIs), `@Image1` in the prompt; prices quality 1MP $0.039 .. 16MP $0.364, fast $0.0195 .. $0.143 |
| Comfy Cloud | partner node `Flux31ImageNode` (core, `partner/image/BFL`) | optional `MASK`, white = edit | optional `ARRAY` from the core node `CreateBoundingBoxes` (its `editor_state`); the prompt names `<box_1>` .. | `resolution` 1K / 1.5K / 2K / 2.5K / 3.5K / 4K / "match image 1"; `aspect_ratio` 17 incl. "match image 1" | yes | yes (node default **auto**) | `images.image_1`..`image_10` (autogrow), `seed` (re-run only), `safety_tolerance` default **4** on the node |

OpenRouter's prices (per image, BFL's endpoint): low 1K $0.0075 .. 4K $0.055, high 1K $0.015 .. 4K $0.14. fal's and
Replicate's prices are to read at the build. Not looked at: ToAPIs, ModelArk, Magnific, Together (not Scumble's
hosts for FLUX).

Sources: https://docs.comfy.org/router-schemas/bfl/flux-3.1-image.json (copied to
`tools/refs/comfyrouter/bfl_flux-3.1-image.json`), https://openrouter.ai/api/v1/images/models/black-forest-labs/flux-3-1-image/endpoints,
https://replicate.com/black-forest-labs/flux-3.1-image, https://wavespeed.ai/models/black-forest-labs/flux-3.1-image/edit,
`https://fal.ai/api/openapi/queue/openapi.json?endpoint_id=blackforestlabs/flux-3.1/edit-image` (and the three
siblings), https://hub.oxen.ai/api/ai/models (`flux-3-1-image`), Comfy Cloud's live node list (`Flux31ImageNode`,
`CreateBoundingBoxes`, read through the Comfy Cloud MCP, 2026-12-10).

## 2. What it means for Scumble

- **One recipe**: new variants in `recipes/flux3_1.json`; `bfl` stays the default. 3.0's variants in
  `recipes/flux3.json` stay as they are.
- **The mask where the host takes it** (Router, OpenRouter, Replicate, WaveSpeed, Oxen, Comfy Cloud), behind the same
  *Send the mask* row as on BFL, black and white (`hardMaskPng`), 9 pictures with it. fal has no mask: the whole crop
  is edited and the stitch keeps the selection, as FLUX 3 there.
- **Boxes in each host's field**: BFL's shape (`rowsFlux31`) for Router, OpenRouter, Replicate; a mapping of the same
  rows to WaveSpeed's and fal's shapes (`x_min..`, source image index from 1 on WaveSpeed, from 0 on fal, `label` on
  fal, `id` on WaveSpeed); Oxen as prompt text (`captionFlux3`, as its FLUX 3 variant); Comfy Cloud open (question 3).
  The prompt names each box as `<id>` (`<label>` on fal, `<box_N>` on Comfy Cloud).
- **Size**: the tier picked from the crop's area as on BFL (`tierOf`); per host the spelling: `1k` (BFL, fal,
  WaveSpeed, Router, Replicate), `1K` .. with 1.5K / 2.5K / 3.5K (OpenRouter, Comfy Cloud), `1MP` .. `16MP` (Oxen;
  Router and Replicate take those too). The edit's aspect is `match_first_image` where the host has it; WaveSpeed
  sends none with a mask and follows the first image anyway.
- **Inputs capped at 4 MP** on WaveSpeed and fal: a crop above it goes scaled down (`flux3.js` scales pictures to
  `max_pixels` already for FLUX 3 there); a 4k answer then comes back from a 4 MP crop. Say it in the note.
- **Mode**: a row everywhere; on fal it picks the endpoint (`/fast/`), on OpenRouter it is `quality` low / high.
- **Grounding**: a row where the host takes it (not fal, not WaveSpeed); off by default everywhere, Comfy Cloud's
  node default of auto overridden.
- **Safety tolerance** 0-4, default 2 everywhere (Comfy Cloud's node default is 4: sent as 2).

## 3. Build steps (one per session, each with its own commit and tests)

Each step: the variant in `recipes/flux3_1.json`, the adapter's 3.1 path, a plain-Node test in the `recipes` gate
against the stored schema or the documented fields (mask white = edit, boxes shape, size spelling, mode, grounding,
no field the host does not list), the docs (RECIPES.md, MANUAL, CHANGELOG "Unreleased"), the comfyrouter / recipes
gates' lists. Built from docs, not run live.

- **F1 Comfy Router** (smallest): the Router takes BFL's schema, so `DIALECTS.bfl` sends `flux3.body` for
  `flux-3.1-image` too (as for `flux-3-image`); check the Router's 400 on `resolution` auto / `match_first_image`
  (Scumble sends a tier, never those), the mask and `bounding_boxes`, `read` the same. Variant `comfyrouter`.
- **F2 OpenRouter**: `/api/v1/images` with `input_references`, `resolution` in OpenRouter's spelling (the six
  tiers), `provider.options["black-forest-labs"]` with `grounding` and `safety_tolerance` (the settings rows through
  `options.passthrough`, as today) plus `mask` and `bounding_boxes` (built values, not rows: `passthrough()` only
  copies checked row values and needs a branch for them), `quality` low / high for Mode. The mask as a data URI; a
  "fill" run sends the mask as a second picture today, so the 3.1 variant stays `input: "edit"`.
- **F3 Replicate**: read the model's OpenAPI schema with the user's token first (the page's README is the only
  source so far); then `images`, `mask`, `bounding_boxes`, `resolution`, `aspect_ratio`, `mode`, `grounding`,
  `safety_tolerance`, png.
- **F4 WaveSpeedAI**: `.../flux-3.1-image/edit` and `/text-to-image`, `mask_image`, boxes mapped to WaveSpeed's shape,
  no `aspect_ratio` with a mask, pictures to 4 MP.
- **F5 fal**: four endpoints by Mode and kind, boxes mapped to fal's shape with `label`, no mask (`input: "edit"`, the
  stitch keeps the selection), pictures to 4 MP, `enable_prompt_expansion` off.
- **F6 Oxen**: `flux-3-1-image`, `mask` (white = edit) with `aspect_ratio: match_first_image`, `resolution` in MP,
  boxes in the prompt as its FLUX 3 variant, `mode`, `grounding`.
- **F7 Comfy Cloud**: `Flux31ImageNode` in `comfycloud.js`'s node tables (as `GeminiNanoBanana3`: pictures in
  `images.image_N`, a `MASK` from the selection as `FluxProFillNode` does), resolution and aspect rows, grounding off,
  safety 2; boxes per question 3.

Then close item 81 with the release; the CHANGELOG line names the hosts and says none ran live.

## 4. Questions for the user (defaults in brackets; the build goes on the defaults unless told otherwise)

1. **All seven hosts, in the order F1-F7?** (yes; F1 and F2 first, they are the most used beside BFL.)
2. **The mask on by default on every host that takes it**, as on BFL? (yes.)
3. **Boxes on Comfy Cloud**: through a `CreateBoundingBoxes` node in the graph (its `editor_state` filled from the
   document's boxes; the exact state format is not documented and would have to be read from ComfyUI's source), or
   as prompt text like Oxen? (prompt text first; the node later if the text does not hold.)
4. **The default host stays BFL?** (yes.)

## 5. As built

F1, F2, F4 and F6 built 2026-12-10 by a background agent on the section 4 defaults (F3, F5 and F7 by the main loop).
The variants stand after `bfl` in the hosts' usual order (`wavespeed`, `openrouter`, `comfyrouter`, `oxen`; fal,
Replicate and Comfy Cloud go where they stand in the other recipes). The test of all four is
`tools/flux31_hosts_test.js` (the `recipes` gate).

- **F1 Comfy Router.** As planned: `comfyrouter.js` `FLUX3_MODELS` (`flux-3-image`, `flux-3.1-image`) send
  `flux3.body` and read `result.sample` for both; the variant's options and rows are BFL's. **Differs from the plan:**
  the Router's `BFLFlux31BoundingBox` types `tgt_bbox` (and `bbox`, `src_bbox`) as arrays, not nullable, and the
  Router validates before it forwards, so a Remove box's `tgt_bbox: null` (BFL's docs) would likely answer 422 there:
  `routerBoxes` leaves null fields out of each box (a Remove box goes with `from` and `src_bbox` only; that BFL reads it
  as a removal is an assumption, not run live). The comfyrouter gates list `flux3_1`; the text-layout check compares
  against the edit's cap without the mask (nine beside the mask, ten for a new image).
- **F2 OpenRouter.** As planned, in `openrouter.js`: a passthrough key may be built from the request instead of a row
  (`BUILT`: `mask`, `bounding_boxes`; `builtOf`), `grounding` joins the checked passthrough rows, `max_with_mask`,
  `quality_from` and `edit_aspect: "preset"` are new options; `boxes.js` takes `options.box_field` ("bfl" here, the
  default for `schema: "flux31"`). **Differs from the plan:** the mask goes as plain base64, not a data URI (BFL's
  field says "an http(s) URL or a base64 string", and OpenRouter forwards the passthrough unread); every edit sends a
  preset aspect (the endpoint lists no `match_first_image`, and `auto` follows the prompt, not image 1), so the crop is
  widened to the 15 presets as on FLUX 3's OpenRouter variant. The Mode -> quality mapping is an assumption in the
  note. `tools/openrouter_test.js` lists `flux3_1` and lets the Mode and Send the mask rows stand outside `accepts`.
- **F4 WaveSpeedAI.** As planned: `wavespeed.js` `sizing: "flux31"` (`mask31`, the mask uploaded to `mask_image`,
  nine beside it), `boxes.js` `rowsWaveSpeed31` behind `options.box_field: "wavespeed"`. **Differs from the plan:**
  the crop is not scaled down in the adapter; the variant's `limits.pixels` (4 MP, as FLUX 3's WaveSpeed variant) has
  the stitch send it at 4 MP or less, with its mask at the same size, and the tier is picked from the selection's own
  size (`req.cropSize`, which Nano Banana 3 brought), so a 4k answer comes from a 4 MP crop. No Safety row (the route
  documents none, so the plan's Safety-everywhere default does not apply here).
- **F6 Oxen.ai.** As planned: `oxen.js` `sizing: "flux31"` (`mask31`, the mask as a data URL in `mask`, `grounding31`,
  the MP tier, `match_first_image` on every edit, png), `tools/refs/oxen/flux-3-1-image.json` from the model list of
  2026-12-10. Edits go to `/images/edit` and a bare text run to `/images/generate`, as on every Oxen variant, although
  the model list names `/images/generate` for the model (FLUX 3's variant does the same; neither ran live with
  pictures). The MP tiers count a megapixel as 1024 x 1024 (as BFL's "1k" tier is 1024 x 1024) with the 15 % slack of
  `flux3.js`; that Oxen means the same megapixel is an assumption. `tools/oxen_test.js` / `.py` list `flux3_1`, the note
  date 2026-12-10, and let the Send the mask row stand outside `accepts`.
- **F5 fal (main loop).** As planned: variant `fal` right after `bfl` (as in `recipes/flux3.json`), FLUX 3's sizing
  (`sizing: "flux3"`: the tier by area, the crop widened to fal's 14 presets, fit stretch; pictures 256 px to 4 MP),
  no mask (`input: "edit"`, the stitch keeps the selection). `fal.js` `fastRoute`: `options.mode_route` sends the Mode
  row's fast to `.../fast/edit-image` or `.../fast/text-to-image` and drops the field; `boxes.js` `rowsFal31` behind
  `options.box_field: "fal"` (`label` = the box id, so the prompt's `<id>` names it; `description` "" when a box has
  none; `source_image_index` 0-based in `image_urls`, the crop 0; a removal without `target_box`). Rows Mode, Safety 2,
  Prompt expansion (off, fal's default). Schemas in `tools/refs/fal/blackforestlabs_flux-3.1_*.json` (the four routes,
  2026-12-10). Tests: `tools/flux31_hosts_test.js` section 5 (every input held to the stored schema).
- **F3 Replicate (main loop).** **Differs from the plan:** no token was needed; the model's OpenAPI schema is embedded
  in its public page (`tools/refs/replicate/black-forest-labs_flux-3.1-image.json`, 2026-12-10). It is BFL's own body:
  `replicate.js` `flux31Input` (`options.schema: "flux31"`) takes `flux3.body` and sends its pictures through `fileUrl`
  (inline up to 256 kB, else the Files API) as `images` and `mask`, `bounding_boxes` as the JSON string the schema
  types, no seed (`omit`); `layout` / `textLayout` name `input.images[i]` and `input.mask`. Variant after `wavespeed`,
  BFL's rows. Tests: `tools/flux31_hosts_test.js` section 6 (each input held to the stored schema).
- **F7 Comfy Cloud (main loop).** As planned, with question 3's default (the boxes as prompt text, FLUX 3's rows; the
  node's `CreateBoundingBoxes` input is not wired). `comfycloud.js`: `SHAPES.Flux31ImageNode` (the crop as
  `images.image_1`, the references after it, `mask` through ImageToMask; an edit "match image 1" for aspect and size,
  a new image the nearest of the node's 15 presets and of its six tiers 1K .. 4K by the side of the same area;
  grounding off and safety 2 over the node's auto and 4), `LAYOUTS` (nine with the mask, ten without), `TEXT_NODES`,
  `NODE_PICTURES` 10; generic: `options.hard_mask` (the mask hardened before its upload), a *Send the mask* row
  (`use_mask`) off leaves the mask out on any node (`maskRowOff`), `KEEPS_AUTO` lets Grounding's "auto" through the
  params loop that otherwise drops "auto". Spec in `tools/refs/comfy_cloud/nodes/Flux31ImageNode.json`. Tests:
  `tools/flux31_hosts_test.js` section 7. **All seven hosts are built; item 81 closes with the release.**
