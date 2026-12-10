# Ideogram 4.6 (item 86)

Issue #18 (hwatik, 2026-12-10). The user answered on the issue that it comes with the next update; here (2026-12-10):
"mit dem ideogram umbau starten". This file holds the research of 2026-12-10 and the build steps. Nothing is built yet.

## 1. What 4.6 is (read 2026-12-10)

Released 2026-11-19 by Ideogram, with API access from day one: two endpoints, **Generate** and **Precise Edit**,
output up to **4K**, four quality tiers. An open-weight **Ideogram 4.6 Dev** followed on 2026-12-09 (Hugging Face
`ideogram-ai/Ideogram-4.6-dev`, a ComfyUI node pack `ideogram-oss/ComfyUI-Ideogram4`), under a **non-commercial**
licence.

Sources: https://ideogram.ai/models/4.6/, https://developer.ideogram.ai/v2/api-reference/images/generate/ideogram-4-6.md,
https://developer.ideogram.ai/v2/api-reference/images/precise-edit/ideogram-4-6.md, https://fal.ai/models/ideogram/v4.6/api,
https://fal.ai/models/ideogram/v4.6/edit/api, https://replicate.com/ideogram-ai/ideogram-4-6,
https://replicate.com/ideogram-ai/ideogram-4-6-precise-edit, Comfy Cloud's live node list (2026-12-10).

### Ideogram's own API (v2)
- Base `https://api.ideogram.ai`, header `Api-Key`, synchronous by default (`async` / `webhook_url` give a
  `generation_id` to poll at `GET /v2/generations/{id}`); `?dry_run=true` returns a price quote and bills nothing.
- Answer: `data[]` of `{url, prompt, resolution "WxH", is_image_safe, seed}`; `url` empty when not safe; URLs only
  (v2 says they expire after 24 h).
- **Precise Edit** `POST /v2/image/precise-edit/ideogram-4-6`, multipart: `prompt`, `image` (up to 50 MB and
  8192 x 8192), `reference_images` (4, or 3 with a mask), `mask` (black = edit, white = keep, the image's size, both
  colours present, greys round), `context_window` (`none` | `auto` | `"y_min,x_min,y_max,x_max"`; `auto` edits around
  the mask and returns the whole image at its size; a whole-image edit is held to 4096 x 4096 and scaled down above),
  `quality` (`very_low` | `low` | `medium` | `high`; `very_low` caps the region at 4 MP and 4608 per side), `seed`,
  `num_images`. No size field: the output is the input's size.
- **Generate** `POST /v2/image/generate/ideogram-4-6`: `prompt` (plain or Ideogram 4.0 structured JSON), `images`
  (up to 5, the first is edited), `mask`, `size` (`auto` | `auto_2k` | `auto_4k` | `source` | `"WxH"`: multiples of 32,
  at least 256, no side above 8192, at most 4096 x 4096 pixels, ratio up to 6:1; `very_low` at most 2048 x 2048),
  `background` (`transparent` | `opaque` | `auto`), `quality`, `magic_prompt` (`auto` | `on` | `off`), `seed`,
  `num_images`. No `aspect_ratio`, no style.
- Prices per image (ideogram.ai): Generate 2K / 4K: very low $0.008 / -, low $0.03 / $0.06, medium $0.06 / $0.12,
  high $0.10 / $0.20. Edit 2K / 4K: very low $0.008 / -, low $0.03 / $0.06, medium $0.06 / $0.20, high $0.22 / $0.60.
  Above 2048 x 2048 output pixels bills as 4K.

### Hosts
| Host | Edit | New image | Mask | References | Notes |
| --- | --- | --- | --- | --- | --- |
| Ideogram direct | `precise-edit/ideogram-4-6` | `generate/ideogram-4-6` | yes, black = edit | 4 (3 with mask) | **no adapter yet** (item 30's idea), a new key |
| fal | `ideogram/v4.6/edit` (`edit_precision: "high"` = Precise Edit) | `ideogram/v4.6` | `mask_url`, black = edit | `reference_image_urls` 4 / 3 | `context_window` `none`/`auto`, `context_window_box {x_min,y_min,x_max,y_max}`; `image_size` presets or `{width,height}` up to 4096 per side; `enable_prompt_expansion`; no `magic_prompt` in 4.6 |
| Replicate | `ideogram-ai/ideogram-4-6-precise-edit` | `ideogram-ai/ideogram-4-6` | yes, black = edit | 4 / 3 | schema tab did not render: field names from the README (`images`, `size`, `mask`, `context_window`); read the schema with the token before building |
| Comfy Cloud | partner node `IdeogramPreciseEditApi`, `model: ideogram-4.6` | `IdeogramTextToImageApi` | `model.mask`, **white = edit** | `model.images.image_2..5`, named `@Image2`... in the prompt | `context_window` `none`/`auto`/`custom` |
| Comfy Router | `ideogram/ideogram-4-6` with `image` (Precise Edit) | the same id without images, `size` `WxH` up to 16.7 MP, sides to 8192, 6:1 | `mask` (Precise Edit only; Ideogram's black = edit passed through, to confirm) | `reference_images` 4 / 3 | schema in `tools/refs/comfyrouter/ideogram_ideogram-4-6.json` (docs.comfy.org/router-schemas, read 2026-12-10); `context_window` auto / none / region; `background` and `magic_prompt` Generate only; images as `data:` URIs as for 4.5 |
| WaveSpeedAI, OpenRouter | nothing found 2026-12-10 | | | | |
| Local | Ideogram 4.6 Dev (open weights, non-commercial) | | | | `ideogram-oss/ComfyUI-Ideogram4`; not looked at further |

## 2. What changes against 4.5

- A **new recipe** `recipes/ideogram_4_6.json`; 4.5 stays as it is (`recipes/ideogram_4_5.json`).
- **Bigger crops.** 4.5's Replicate variant sends a crop and gets it back at its size, new images at seven fixed sizes
  around 1K. 4.6 edits up to 4096 x 4096 whole (16.7 MP), larger with `context_window: auto` around the mask. The recipe's
  `limits` become `{ ratio: 6, pixels: 16777216 }` (check against `stitch.js`'s limits handling).
- **New images up to 4K**: exact `WxH` (multiples of 32, ratio up to 6:1) instead of the fixed list; a Size row
  `auto` / 2K / 4K; Very low refuses 4K.
- **Boxes**: 4.6 reads Ideogram 4.0's structured JSON caption, so `options.boxes: "ideogram4"` (`boxes.js`
  `captionIdeogram4`, item 28) applies on every host that passes the prompt through unchanged.
- **Quality** keeps very low / low / medium / high (4.6 has `very_low` on the text route too, so no
  `text_values` mapping). The note gives the 2K / 4K prices.

## 3. Build steps

Decided by the user (2026-12-10): **the default is Comfy Router or Comfy Cloud** ("comfy router oder cloud"); the
Router variant is the default (its schema has the mask, references and 4K, like Cloud's node), Cloud second. **The direct
Ideogram API is built** (I4) and **a local recipe on Ideogram 4.6 Dev** (I6), both in this update.

- **I0 - Comfy Router** (the default): the variant on `ideogram/ideogram-4-6` like 4.5's (`comfyrouter.js`'s ideogram
  dialect): `image` + `mask` (black = edit) + `reference_images` for Generate, `context_window: "auto"` with a mask,
  `size` `WxH` for Generate new; hold the body to the saved schema in `tools/ideogram46_test.js`.
- **I1 - fal** (the adapter exists): the variant on `ideogram/v4.6/edit` with `edit_precision: "high"`, `mask_url`
  inverted to black = edit (as 4.5 on Replicate does), `reference_image_urls`, `context_window: "auto"` when a mask
  goes; the text route `ideogram/v4.6` with `image_size {width, height}`, `enable_prompt_expansion` off when boxes go.
  `tools/ideogram46_test.js` in the `recipes` gate, held to fal's published schema.
- **I2 - Replicate**: read both schemas first (`replicate.com/.../api/schema` or the API with the user's token), then
  the variant like 4.5's with the 4.6 fields.
- **I3 - Comfy Cloud**: `IdeogramPreciseEditApi` (mask white = edit, the crop as `image_1`, references as
  `image_2..`, tokens `@Image2`), `IdeogramTextToImageApi` for Generate new. Check the Cloud recipe shape against
  `cloud_ideogram_4.json` and `comfypartner.js`.
- **I4 - Ideogram direct** (optional, on the user's word): `electron/main/providers/ideogram.js`, a key slot
  "Ideogram" in Settings › API providers, multipart, the URL fetched before it expires, `is_image_safe` false as a
  refusal with its own words. This is also what item 30 wanted for Ideogram 4.
- **I6 - Ideogram 4.6 Dev on the user's ComfyUI**: read `ideogram-oss/ComfyUI-Ideogram4` (its nodes, a mask or only
  image to image, the model files and their size) and the weights' licence text first; a local recipe with an Inpaint
  Canvas node like the other local recipes; the recipe and the docs say the licence is non-commercial. The user's
  ComfyUI is a production machine: installing the pack and the weights is the user's step.
- Docs: `docs/RECIPES.md` "Ideogram 4.6", CHANGELOG, the manual's model list if it names Ideogram; close #18 with the
  release. Never run live until the user runs it on a key (say so in public texts).

## 4. Questions answered (2026-12-10)

1. Default host: "comfy router oder cloud" -> Comfy Router, Cloud second.
2. The direct Ideogram adapter (I4): yes.
3. A local recipe on Ideogram 4.6 Dev (I6): yes.

Order: I0, I3, I1, I2, I4, I6, one step per session with its commit.

## 5. As built

**I0, Comfy Router (2026-12-10).** `recipes/ideogram_4_6.json` with the `comfyrouter` variant alone, the default.
`comfyrouter.js`: `IDEOGRAM_46`, `IDEOGRAM_EDITS` (4.5 and 4.6 edit), `ideogram45Edit` adds `context_window: "auto"`
beside a mask for 4.6, `ideogram46Text` (the asked size as an exact WxH on a 32 px grid, 16.7 MP, 6:1, sides 256..8192,
very_low at 2048 x 2048; `background` and `magic_prompt` when set). Rows: Quality, Background. `text.sizes` 1K / 2K /
4K, `text.fixed` magic_prompt off, `options.boxes` ideogram4.
- **Changed against section 2:** the edit's `limits` are `{ max: 4096, step: 32, pixels: 4194304, ratio: 6 }`, not
  16.7 MP. `stitch.js` `emitTarget` pushes every crop to `limits.max` on Highres fix *Max* (the default), and an edit
  whose output is above 2048 x 2048 bills as 4K (High $0.60 instead of $0.22): with 16.7 MP every edit would have been
  a 4K edit. 4K edits are one number in the recipe (`pixels: 16777216`), on the user's word.
- Tests: `tools/ideogram46_test.js` (46 checks, the `recipes` gate), the Router's saved schema plus the rules its
  descriptions give in words. `tools/comfyrouter_test.js` / `.py`: `ROUTER_DEFAULT` (the Router first and the default
  for this recipe), and the "Also on Comfy Router." check now takes a longer list that ends with it (Nano Banana 3's
  description names the Router at the end of a list and failed it). `tools/recipes_test.js`: ideogram_4_6 takes no reference on a
  new image.
- Not run live.

**I3, Comfy Cloud (2026-12-10).** The `comfycloud` variant, second after the Router: `IdeogramPreciseEditApi` for an
edit, `IdeogramTextToImageApi` for Generate new through the new `options.text_node` (`comfycloud.js` `nodeName`; the
edit node keeps `options.node`). The mask goes white = edit through `ImageToMask` (the node's convention, unlike the
Router's black = edit), `context_window` auto, 4 pictures with a mask and 5 without. New images: `size` custom with an
exact width and height from `electron/main/providers/ideogram46.js` (the size rule moved there from `comfyrouter.js`,
shared by every 4.6 host), very_low held to 2K after the rows (`AFTER_PARAMS`). Rows: Quality on an edit, Quality and
Background on a new image (Background is a text-node input only). Same limits as the Router (the 2K edit class).
Tests: section 8 of `tools/ideogram46_test.js` (63 checks in all), the node specs transcribed in
`tools/refs/comfy_cloud/nodes/`. Not run live.

**I1, fal (2026-12-10).** The `fal` variant on `ideogram/v4.6/edit` (Precise Edit through `edit_precision: "high"`)
and `ideogram/v4.6` for Generate new. New in `fal.js`: `fields.references` on a fill (a reference list beside
`image_url`, unnumbered), `options.mask: "black"` (the inverted mask, as Replicate's), `options.with_mask` (fields that
go only beside a mask: `context_window: "auto"`), `options.sizing: "ideogram46"` (no size on an edit, an exact
`image_size` on a new image; `ideogram46.size` got a `maxSide` for fal's 4096), Background "auto" left out.
**Differs from section 1:** fal's text route takes at most 4096 a side, not 8192, and wants `enable_prompt_expansion`
false sent (its default is true); 4.6 on fal has no `magic_prompt`. Tests: section 9 of `tools/ideogram46_test.js`
against the saved schemas. Found on the way: `tools/refs_layout_test.js` failed on `main` for Ideogram 4.6 on the Router
(its fixture did not know a 4.6 mask is inverted) and for Nano Banana 3 on fal (no count; now on the undocumented
list); both fixed. Not run live.

**I2, Replicate (2026-12-10).** The schemas were readable without a token after all (the model page's API tab embeds
`openapi_schema`); saved under `tools/refs/replicate/`. The precise-edit model is 4.5's shape with 4.6's id
(`image`, `mask` black = edit, `reference_images` 4 / 3 with a mask, `context_window` default auto, `quality`, `seed`).
**Differs from section 1:** the text model takes no free size, only 43 exact sizes plus auto / auto_2k / auto_4k /
source, and no Background; `replicate.js` `tieredSize` (`options.size_tiers`) picks the closest shape, then the closest
class by area, at most 2K on Very low. The text model's `images` (up to 5, an edit of source images) is not used for
Generate new (no references there, as on the other hosts). Tests: section 10 of `tools/ideogram46_test.js` (83 checks).
Not run live.

**I4, Ideogram direct (2026-12-10).** A provider of its own, `electron/main/providers/ideogram.js` (in `PROVIDERS` after
Magnific, so its key row stands there in Settings › API providers; `TEXT_PROVIDERS`; the `select_recipe` docs), and the
fifth variant `ideogram` (`ideogram-4-6`, Magic Prompt off on a new image, Background a text row). Synchronous
multipart, no `async` / polling: the docs describe the synchronous answer fully, the polled one not. Ideogram has no
idempotency key, so the POST is never retried; a dropped answer says it may be billed. `is_image_safe` false is a
refusal. Tests: section 11 of `tools/ideogram46_test.js` (99 checks), held to the field lists of the two reference
pages; `tools/refs_layout_test.js` reads `reference_images` as a list even with one entry (`FORM_LISTS`). This is also
the adapter item 30 asked for; Ideogram 4 / 4.5 on it is not built (their v1 / v3 endpoints differ). Not run live.

**I6, Ideogram 4.6 Dev on the user's ComfyUI (2026-12-10).** **Differs from section 1:** the pack
`ideogram-oss/ComfyUI-Ideogram4` is Ideogram 4.0's only; 4.6 Dev runs on ComfyUI 0.48 core nodes (Comfy's docs
tutorial `ideogram-4-6` and two templates), weights from the gated `ideogram-ai/Ideogram-4.6-dev-Comfy`. Two recipes,
`ideogram_4_6_local` (Generate new) and `ideogram_4_6_edit_local` (instruction edit, no mask, Snapback), as in
docs/RECIPES.md. `renderer/editor/comfyrefs.js`: `ReferenceMultiLatent` and `Ideogram46MagicPrompt` in `ENCODERS`,
`byRank` for `images.imageN`, and the identity rule now allows several encoder classes when they name pictures alike
(the edit wires the same pictures into both). `loras: false`. Tests: `tools/comfyrefs_test.js` (four checks),
`tools/recipes_test.js` (detach table, text-only list), `tools/loras_test.js`. The user's ComfyUI is v0.45.2: the
recipes need 0.48 and the four files (about 19 GB in int8), the user's step. Not run.
