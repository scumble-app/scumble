// Google Gemini image models through generateContent: parts = [text, crop, (mask), refs],
// generationConfig.responseModalities = ["IMAGE"], the answer's inlineData is the image.
// There is no mask input; the mask goes along as a second image and the prompt says what
// it means. The stitch keeps only the selection anyway (paste = selection), so a model
// that repaints a little outside the mask does no harm.
// layout(req) declares where each picture goes (docs/PLAN_REFS.md C3); the text part is
// refs.instruction, and with more than one picture a label part ("Image 2:") goes before
// each, numbered as the text and the resolved markers name them. `options.max_images` is
// the variant's cap (crop, mask picture, Original and references).
// Generate new (kind "text") sends the text alone; with reference layers (26f) the references follow it, numbered
// from 1 (textLayout), the text saying what they are, at the asked aspect.
// Nano Banana 3 (`options.api: "interactions"`, 2026-12-08) goes through Google's Interactions API instead
// (POST /v1beta/interactions, written from Google's image generation page of 2026-12-08, not run live): `input` is a list
// of text and image items; the mask goes as its own image item tagged `reference_type: "mask"` beside the crop tagged
// `base_image` (a hard mask: white > 127 is repainted, black kept), so the model repaints only the selection.
// `response_format` carries the size class (1K to 8K), the aspect and the background (auto / opaque / transparent),
// `generation_config.thinking_level` the Thinking row; the answer is the first image item of the `model_output` steps.
"use strict";

const { b64, readError, closestAspect, pngSize } = require("./util");
const { layoutOf, refRoles, countOf, instruction, labelParts } = require("./refs");
const { hardenMask } = require("./flux3");

const BASE = "https://generativelanguage.googleapis.com/v1beta/models/";
const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
/** The API revision Google's REST examples send (2026-12-08). */
const API_REVISION = "2026-05-20";
/** Nano Banana 3's size classes by area (Google's table: 1:1 at 1K is 1024 x 1024 ... 8K 8192 x 8192). */
const NB3_TIERS = [["1K", 1024 * 1024], ["2K", 2048 * 2048], ["4K", 4096 * 4096], ["8K", 8192 * 8192]];
/** A size class holds a picture up to this much larger than its area (as FLUX 3's tiers). */
const TIER_SLACK = 1.15;
/** The size class "auto" picks for an edit at most: 8K only when the Size row asks for it (it costs three times 4K). */
const AUTO_EDIT_MAX = "4K";
/** Nano Banana 3's backgrounds (response_format.background). */
const BACKGROUNDS = ["auto", "opaque", "transparent"];
/** The POST's own stall limit: 4K and 8K at high thinking "can take several minutes" (Google), undici's is 300 s. */
const LONG_POST_MS = 630000;

// the aspectRatio values the image models take besides the default; a text run with references and a free size gets
// the closest, since without one the answer takes the shape of a reference picture. A variant whose model takes more
// (Nano Banana 2.1: 1:4, 4:1, 1:8, 8:1) names its own in `options.ratios`.
const RATIOS = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];

/** Where each picture goes: part 0 is the text, then `seq` ([role, ref]) with a label part before each when more than one. */
function placed(seq, max) {
    const at = (k) => `contents[0].parts[${seq.length > 1 ? 2 * (k + 1) : 1}]`;
    return layoutOf({ seq: seq.map(([role, i], k) => [role, at(k), i]), max });
}

module.exports = {
    label: "Google Gemini",
    keyUrl: "https://aistudio.google.com/apikey",
    keyHint: "API key from Google AI Studio",
    generate(req, ctx) {
        return this.edit(req, ctx);   // edit() sends a text run's references alone (textLayout), or no image part
    },
    // edit() below: part 0 is the text, then the crop, the mask (a fill), the Original and the references; with more
    // than one picture each has its label part before it, so picture n sits at part 2n, else the one picture at part 1
    layout(req) {
        const o = req.options || {};
        if (isInteractions(req)) return interactionsLayout(req);
        const first = req.mask && req.kind !== "edit" ? [["crop"], ["mask"]] : [["crop"]];
        return placed([...first, ...refRoles(req).map(([role, i]) => [role, i])], +o.max_images > 0 ? +o.max_images : null);
    },
    // a text run (Generate new, 26f): the references alone after the text, numbered from 1, up to options.max_images,
    // the edit run's cap (the crop's slot becomes a reference slot)
    textLayout(req) {
        const o = req.options || {};
        if (isInteractions(req)) return layoutOf({ seq: refRoles(req).map(([role, i], k, all) => [role, `input[${all.length > 1 ? 2 * (k + 1) : 1}]`, i]), max: +o.max_images > 0 ? +o.max_images : null });
        return placed(refRoles(req).map(([role, i]) => [role, i]), +o.max_images > 0 ? +o.max_images : null);
    },
    async edit(req, ctx) {
        if (isInteractions(req)) return interactionsRun(req, ctx);
        const p = req.params, o = req.options || {};
        const model = String(p.model || req.model || "gemini-3.1-flash-lite-image");
        const parts = [];
        const text = req.kind === "text", withRefs = text && (req.references || []).length > 0;
        if (text && !withRefs) {
            // from the prompt alone: no image part at all, the shape comes from imageConfig
            parts.push({ text: req.prompt || "" });
        } else {
            const lay = text ? module.exports.textLayout(req) : module.exports.layout(req);
            // index.js refuses a run past the cap before this; the check keeps a direct call from sending one
            if (lay.max != null && countOf(lay) > lay.max) {
                throw new Error(text
                    ? `Gemini ${model} takes at most ${lay.max} reference picture${lay.max === 1 ? "" : "s"} for a new image; this run has ${countOf(lay)}: hide reference layers.`
                    : `Gemini ${model} takes at most ${lay.max} picture${lay.max === 1 ? "" : "s"}; this run has ${countOf(lay)}: hide reference layers or turn Original off.`);
            }
            parts.push({ text: instruction(req, lay, req.prompt) });
            const labels = labelParts(lay, req.refName);
            const bytesOf = (pic) => (pic.role === "crop" ? req.image : pic.role === "mask" ? req.mask : req.references[pic.ref]);
            lay.pictures.filter((pic) => pic.n != null).sort((a, b) => a.n - b.n).forEach((pic, k) => {
                if (labels.length) parts.push(labels[k]);
                parts.push({ inline_data: { mime_type: "image/png", data: b64(bytesOf(pic)) } });
            });
        }
        const generationConfig = { responseModalities: ["IMAGE"] };
        const imageConfig = {};
        // "auto" (the Aspect row's default) on a text run would send no aspect: the asked one goes
        if (req.kind === "text" && req.aspect && (!p.aspect_ratio || p.aspect_ratio === "auto")) imageConfig.aspectRatio = req.aspect;
        // with references "auto" (the Aspect row's default) takes a picture's shape: the asked one goes instead
        if (withRefs && (!p.aspect_ratio || p.aspect_ratio === "auto")) imageConfig.aspectRatio = req.aspect || closestAspect(req.width || 1, req.height || 1, Array.isArray(o.ratios) && o.ratios.length ? o.ratios : RATIOS);
        if (req.kind === "text" && !p.image_size) {
            // the model takes a class, not pixels: pick the one the request is closest to
            const long = Math.max(req.width || 0, req.height || 0);
            imageConfig.imageSize = long >= 3072 ? "4K" : long >= 1792 ? "2K" : "1K";
        }
        if (p.aspect_ratio && p.aspect_ratio !== "auto") imageConfig.aspectRatio = p.aspect_ratio;
        if (p.image_size && p.image_size !== "auto") imageConfig.imageSize = p.image_size;
        if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;
        // only a variant with a Thinking setting sends one (Nano Banana 2.1: minimal / medium / high), the others what they
        // sent before; spelled as Google's REST example ("High"). Thoughts stay hidden (no includeThoughts).
        if (p.thinking_level) {
            const level = String(p.thinking_level);
            generationConfig.thinkingConfig = { thinkingLevel: level.charAt(0).toUpperCase() + level.slice(1).toLowerCase() };
        }
        const body = { contents: [{ role: "user", parts }], generationConfig };
        const r = await ctx.fetch(`${BASE}${encodeURIComponent(model)}:generateContent`, {
            method: "POST", headers: { "x-goog-api-key": ctx.key, "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`Gemini ${model}: ${await readError(r, ctx.key)}`);
        const out = await r.json();
        const cand = out.candidates && out.candidates[0];
        const partsOut = (cand && cand.content && cand.content.parts) || [];
        // a thinking model may send interim pictures marked `thought`; the answer is the last one that is not
        const images = partsOut.filter((x) => x && x.inlineData && x.inlineData.data);
        const img = images.filter((x) => !x.thought).pop() || images.pop();
        if (!img) {
            const why = (cand && cand.finishReason) || (out.promptFeedback && out.promptFeedback.blockReason) || partsOut.filter((x) => !x.thought).map((x) => x.text).filter(Boolean).join(" ").slice(0, 200) || "no image part";
            throw new Error("Gemini: " + why);
        }
        return { bytes: Buffer.from(img.inlineData.data, "base64"), mime: img.inlineData.mimeType || "image/png", seed: undefined, info: { model } };   // generateContent is sent no seed
    },
};

// ---- Nano Banana 3 through the Interactions API (options.api "interactions") --------------------------------------

/** Whether this run goes through the Interactions API (Nano Banana 3's variant). */
function isInteractions(req) {
    return !!(req && req.options && req.options.api === "interactions");
}

/** A switch row as a boolean: a Settings checkbox gives one, an agent may give "on" / "no"; unset is `dflt`. */
function switchOf(v, label, dflt) {
    if (v === "" || v == null) return dflt;
    if (v === true || v === 1 || /^(true|1|yes|on)$/i.test(String(v).trim())) return true;
    if (v === false || v === 0 || /^(false|0|no|off)$/i.test(String(v).trim())) return false;
    throw new Error(`Nano Banana 3: ${label} is on or off, not "${String(v).slice(0, 40)}". Nothing was sent.`);
}

/** Whether an edit sends its mask as Google's hard mask: a mask is there (not on a text run) and the Mask row is not off. */
function maskGoes(req) {
    if (req.kind === "text" || !req.mask || !req.mask.length) return false;
    return switchOf((req.params || {}).use_mask, "Send the mask", true);
}

/**
 * Where an edit's pictures go: text at input[0], then each numbered picture (the crop first, then the Original and the
 * references) with a label item before it when there is more than one; the mask last, in an item of its own the prompt
 * does not number. Google names no rule whether the mask counts toward the fourteen pictures: one fewer while it goes.
 */
function interactionsLayout(req) {
    const o = req.options || {};
    const seq = [["crop"], ...refRoles(req).map(([role, i]) => [role, i])];
    const at = (k) => `input[${seq.length > 1 ? 2 * (k + 1) : 1}]`;
    const max = +o.max_images > 0 ? +o.max_images - (maskGoes(req) ? 1 : 0) : null;
    const own = maskGoes(req) ? [["mask", `input[${seq.length > 1 ? 2 * seq.length + 1 : 2}]`]] : [];
    return layoutOf({ seq: seq.map(([role, i], k) => [role, at(k), i]), own, max });
}

/** The size class for `w x h`: the smallest whose area holds it (with slack), up to `cap`. */
function tierOf(w, h, cap) {
    const area = Math.max(1, +w || 1024) * Math.max(1, +h || 1024);
    const last = NB3_TIERS.findIndex(([t]) => t === cap);
    const list = last >= 0 ? NB3_TIERS.slice(0, last + 1) : NB3_TIERS;
    const hit = list.find(([, px]) => area <= px * TIER_SLACK);
    return (hit || list[list.length - 1])[0];
}

/**
 * response_format.image_size: the Size row's class, or for "auto" the smallest class that holds the picture: a new
 * image's asked size (up to 8K), an edit's selection at its own size in the document (`cropSize`, the region before the
 * crop is scaled to what goes out; up to 4K, so a large selection comes back with its detail).
 */
function sizeOf(req) {
    const v = String((req.params || {}).image_size || "auto").trim();
    if (v !== "auto") {
        if (!NB3_TIERS.some(([t]) => t === v)) throw new Error(`Nano Banana 3: Size is auto, 1K, 2K, 4K or 8K, not "${v.slice(0, 40)}". Nothing was sent.`);
        return v;
    }
    if (req.kind === "text") return tierOf(req.width, req.height, "8K");
    const region = Array.isArray(req.cropSize) && req.cropSize.length === 2 ? req.cropSize : [req.width, req.height];
    return tierOf(region[0], region[1], AUTO_EDIT_MAX);
}

/**
 * The size class a hard-mask edit is rendered at. Google refuses image_size above 2K beside a mask ("Request contains
 * an invalid argument." for 4K, live 2026-12-09; its docs say only that the base image stays within the 2K patch budget,
 * and their one mask example asks 2K): such a run renders at 2K and its answer goes through the upsampler to the asked class.
 */
const MASK_RENDER_MAX = "2K";
const tierRank = (t) => NB3_TIERS.findIndex(([x]) => x === t);

/** What an edit asks of Google: `render`, the class of the edit call, and `upscaleTo`, the class its answer is upsampled to (or null). */
function editSizes(req) {
    const asked = sizeOf(req);
    if (req.kind === "text" || !maskGoes(req) || tierRank(asked) <= tierRank(MASK_RENDER_MAX)) return { render: asked, upscaleTo: null };
    return { render: MASK_RENDER_MAX, upscaleTo: asked };
}

/** The mask Google gets: black and white (white where the stitch's mask is at least 13 / 255), the crop's size. */
function hardMaskOf(req, ctx, model) {
    const a = pngSize(Buffer.from(req.image || [])), m = pngSize(Buffer.from(req.mask || []));
    if (a && m && (a[0] !== m[0] || a[1] !== m[1])) throw new Error(`Gemini ${model}: the mask is ${m[0]} × ${m[1]}, the crop ${a[0]} × ${a[1]}; the hard mask must match the crop. Nothing was sent.`);
    if (!ctx || typeof ctx.bitmap !== "function" || typeof ctx.fromBitmap !== "function") return req.mask;
    const b = ctx.bitmap(req.mask);
    if (!b) return req.mask;
    if (!hardenMask(b)) throw new Error(`Gemini ${model}: the mask has no white pixel, so there is nothing to repaint. Nothing was sent.`);
    return ctx.fromBitmap(b);
}

/** The POST's own limits: LONG_POST_MS in place of undici's 300 s (as minimax.js, a delegate of the global dispatcher). */
function longPostInit() {
    if (typeof globalThis.fetch !== "function") return {};   // reading `fetch` is what installs the symbol below
    const inner = Reflect.get(globalThis, Symbol.for("undici.globalDispatcher.1"));
    if (!inner || typeof inner.dispatch !== "function") return {};
    return { dispatcher: { headersTimeout: LONG_POST_MS, bodyTimeout: LONG_POST_MS, dispatch: (options, handler) => inner.dispatch({ ...options, headersTimeout: LONG_POST_MS, bodyTimeout: LONG_POST_MS }, handler) } };
}

/** The request body of a Nano Banana 3 run. */
function interactionsBody(req, ctx) {
    const p = req.params || {}, o = req.options || {};
    const model = String(p.model || req.model || "gemini-nano-banana-3");
    const text = req.kind === "text", withRefs = text && (req.references || []).length > 0;
    const input = [];
    if (text && !withRefs) {
        input.push({ type: "text", text: req.prompt || "" });
    } else {
        const lay = text ? module.exports.textLayout(req) : interactionsLayout(req);
        if (lay.max != null && countOf(lay) > lay.max) {
            throw new Error(text
                ? `Gemini ${model} takes at most ${lay.max} reference picture${lay.max === 1 ? "" : "s"} for a new image; this run has ${countOf(lay)}: hide reference layers.`
                : `Gemini ${model} takes at most ${lay.max} picture${lay.max === 1 ? "" : "s"}${maskGoes(req) ? " beside the mask" : ""}; this run has ${countOf(lay)}: hide reference layers or turn Original off.`);
        }
        const withMask = !text && maskGoes(req);
        input.push({ type: "text", text: instruction(req, lay, req.prompt) });
        const labels = labelParts(lay, req.refName);
        const bytesOf = (pic) => (pic.role === "crop" ? req.image : req.references[pic.ref]);
        lay.pictures.filter((pic) => pic.n != null).sort((a, b) => a.n - b.n).forEach((pic, k) => {
            if (labels.length) input.push({ type: "text", text: labels[k].text });
            const item = { type: "image", mime_type: "image/png", data: b64(bytesOf(pic)) };
            if (withMask && pic.role === "crop") item.annotations = [{ type: "image_metadata", reference_type: "base_image" }];
            input.push(item);
        });
        if (withMask) input.push({ type: "image", mime_type: "image/png", data: b64(hardMaskOf(req, ctx, model)), annotations: [{ type: "image_metadata", reference_type: "mask" }] });
    }
    // PNG always: the stitch wants it lossless, and a transparent answer must be PNG (JPEG with transparent is a 400)
    const format = { type: "image", mime_type: "image/png", image_size: editSizes(req).render };
    const asked = p.aspect_ratio && p.aspect_ratio !== "auto" ? String(p.aspect_ratio) : null;
    const ratios = Array.isArray(o.ratios) && o.ratios.length ? o.ratios : RATIOS;
    // an edit keeps the crop's shape by itself (the model matches its input); a new image goes at the asked aspect
    if (asked) format.aspect_ratio = asked;
    else if (text) format.aspect_ratio = req.aspect || closestAspect(req.width || 1, req.height || 1, ratios);
    const bg = String(p.background || "auto").trim().toLowerCase();
    if (!BACKGROUNDS.includes(bg)) throw new Error(`Nano Banana 3: Background is auto, opaque or transparent, not "${String(p.background).slice(0, 40)}". Nothing was sent.`);
    if (bg !== "auto") format.background = bg;
    const body = { model, input, response_format: format, store: false };
    if (p.thinking_level) body.generation_config = { thinking_level: String(p.thinking_level).trim().toLowerCase() };
    if (switchOf(p.search, "Google Search", false)) body.tools = [{ type: "google_search" }];
    return body;
}

/** Google's cap on a request with inline pictures (text and base64 bytes together): 20 MB (its image understanding page). */
const INLINE_MAX = 20 * 1000 * 1000;
/** The JPEG quality a picture is re-encoded at when the request would pass INLINE_MAX. */
const JPEG_QUALITY = 92;

/** Whether an input item is the hard mask (it stays PNG: Google refuses a JPEG mask). */
const isMaskItem = (x) => !!(x && Array.isArray(x.annotations) && x.annotations.some((a) => a && a.reference_type === "mask"));

/**
 * Holds a body under INLINE_MAX, in place: the largest opaque pictures (never the mask) go as JPEG until it fits.
 * Throws when it cannot (a picture with transparency stays PNG). Returns the notes of what was re-encoded.
 */
async function fitInline(body, ctx, model) {
    const size = () => Buffer.byteLength(JSON.stringify(body));
    if (size() <= INLINE_MAX) return [];
    const notes = [], kept = [];
    const pics = body.input.filter((x) => x && x.type === "image" && !isMaskItem(x) && x.mime_type === "image/png");
    for (const item of pics.sort((a, b) => b.data.length - a.data.length)) {
        if (size() <= INLINE_MAX) break;
        const png = Buffer.from(item.data, "base64");
        const opaque = typeof ctx.opaque === "function" && (await ctx.opaque(png));
        if (!opaque) { kept.push(item); continue; }
        const jpeg = typeof ctx.toJpeg === "function" ? await ctx.toJpeg(png, JPEG_QUALITY) : null;
        if (jpeg && jpeg.length && jpeg.length < png.length) {
            item.data = Buffer.from(jpeg).toString("base64");
            item.mime_type = "image/jpeg";
            notes.push(`a picture of ${(png.length / 1e6).toFixed(1)} MB went as JPEG (${(jpeg.length / 1e6).toFixed(1)} MB)`);
        }
    }
    const total = size();
    if (total > INLINE_MAX) {
        throw new Error(`Gemini ${model}: this request comes to ${(total / 1e6).toFixed(1)} MB with its pictures, more than the 20 MB Google takes${kept.length ? " (a picture with transparency stays PNG)" : " even as JPEG"}. Use a smaller selection or picture, set Highres fix lower or hide reference layers. Nothing was sent.`);
    }
    return notes;
}

/** One POST of a body to the Interactions API; the parsed answer. */
async function postInteraction(body, ctx) {
    const r = await ctx.fetch(INTERACTIONS_URL, {
        method: "POST",
        headers: { "x-goog-api-key": ctx.key, "Content-Type": "application/json", "Api-Revision": API_REVISION },
        body: JSON.stringify(body),
        ...longPostInit(),
    });
    if (!r.ok) throw new Error(`Gemini ${body.model}: ${await readError(r, ctx.key)}`);
    return r.json();
}

/** The first picture of an answer's model_output steps (Google's REST example) as { bytes, mime }; throws without one. */
function pictureOf(out, model) {
    const steps = Array.isArray(out && out.steps) ? out.steps : [];
    const content = steps.filter((s) => s && s.type === "model_output").flatMap((s) => (Array.isArray(s.content) ? s.content : []));
    // thought steps hold interim pictures; they are not model_output
    const img = content.find((c) => c && c.type === "image" && c.data);
    if (!img) {
        const said = content.filter((c) => c && c.type === "text" && c.text).map((c) => c.text).join(" ").slice(0, 200);
        const why = (out && out.error && (out.error.message || out.error.status)) || said || (out && out.status && out.status !== "completed" ? `status ${out.status}` : "") || "no image in the answer";
        throw new Error(`Gemini ${model}: ${why}`);
    }
    return { bytes: Buffer.from(img.data, "base64"), mime: img.mime_type || "image/png" };
}

/**
 * A Nano Banana 3 run: one POST, the answer inline (store false: Google keeps no copy of the interaction). A hard-mask
 * edit asked above 2K renders at 2K, then its answer goes through the upsampler to the asked class (a second call, billed).
 */
async function interactionsRun(req, ctx) {
    const body = interactionsBody(req, ctx);
    const { upscaleTo } = editSizes(req);
    const notes = await fitInline(body, ctx, body.model);
    let pic = pictureOf(await postInteraction(body, ctx), body.model);
    if (upscaleTo) {
        const up = upscaleBody(body.model, pic, upscaleTo);
        notes.push(...(await fitInline(up, ctx, body.model)));
        pic = pictureOf(await postInteraction(up, ctx), body.model);
        notes.push(`Google takes the mask up to 2K: the selection was repainted at 2K and that answer upscaled to ${upscaleTo} (two calls, both billed).`);
    }
    const info = { model: body.model, size: upscaleTo || body.response_format.image_size, ...(upscaleTo ? { rendered: body.response_format.image_size, passes: 2 } : {}) };
    return { ...pic, seed: undefined, info, ...(notes.length ? { notes } : {}) };
}

// ---- Nano Banana 3's direct upsampling (recipes/nano_banana_3_upscale.json) --------------------------------------

/** The upsampler's size classes (Google: 2K, 4K or 8K; 2K when left out). */
const UPSCALE_SIZES = ["2K", "4K", "8K"];
/** The upsampler's input rules (Google): 16 to 16,384 px a side, at most 8192 x 8192 px in all, no steeper than 8:1. */
const UPSCALE_MIN_SIDE = 16, UPSCALE_MAX_SIDE = 16384, UPSCALE_MAX_PIXELS = 8192 * 8192, UPSCALE_MAX_RATIO = 8;

/** Whether 8K takes a picture of w x h directly: a 2K-class input, more than 2,048 patches of 32 x 32 or a long side of 4096. */
function takes8K(w, h) {
    return Math.ceil(w / 32) * Math.ceil(h / 32) > 2048 || Math.max(w, h) >= 4096;
}

/** The body of one upsampling call: the picture alone (any text is a 400), task upscale, the size class, PNG back. */
function upscaleBody(model, picture, size) {
    return {
        model,
        input: [{ type: "image", mime_type: picture.mime || "image/png", data: b64(picture.bytes) }],
        generation_config: { image_config: { task: "upscale" } },
        response_format: { type: "image", mime_type: "image/png", image_size: size },
        store: false,
    };
}

/**
 * Nano Banana 3's upsampler on the crop or the whole picture: the Size row's class (2K, 4K or 8K), the model keeps the
 * shape and picks the factor. 8K takes only a 2K-class input: a smaller picture goes to 2K first and that answer to 8K
 * (two calls, as Google's page says to). No prompt, no thinking, no tools (Google refuses or ignores them here).
 */
async function upscaleRun(req, ctx) {
    const p = req.params || {};
    const model = String(p.model || req.model || "gemini-nano-banana-3");
    if (!req.image || !req.image.length) throw new Error(`Gemini ${model}: no picture to upscale.`);
    const size = String(p.image_size || "8K").trim();
    if (!UPSCALE_SIZES.includes(size)) throw new Error(`Nano Banana 3 upscale: Size is 2K, 4K or 8K, not "${size.slice(0, 40)}". Nothing was sent.`);
    const dims = pngSize(Buffer.from(req.image));
    if (dims) {
        const [w, h] = dims;
        if (Math.min(w, h) < UPSCALE_MIN_SIDE || Math.max(w, h) > UPSCALE_MAX_SIDE) throw new Error(`Gemini ${model}: the picture is ${w} × ${h}; the upscaler takes 16 to 16,384 px a side. Nothing was sent.`);
        if (w * h > UPSCALE_MAX_PIXELS) throw new Error(`Gemini ${model}: the picture is ${w} × ${h} (${(w * h / 1e6).toFixed(1)} MP); the upscaler takes at most 8192 × 8192 (67.1 MP). Nothing was sent.`);
        if (Math.max(w, h) > UPSCALE_MAX_RATIO * Math.min(w, h)) throw new Error(`Gemini ${model}: the picture is ${w} × ${h}; the upscaler takes pictures no steeper than 8:1. Nothing was sent.`);
    }
    // 8K from a smaller picture: through 2K first (no 1K-to-8K upsampler)
    const twoPass = size === "8K" && dims && !takes8K(dims[0], dims[1]);
    const notes = [];
    let picture = { bytes: Buffer.from(req.image), mime: "image/png" };
    for (const pass of twoPass ? ["2K", "8K"] : [size]) {
        const body = upscaleBody(model, picture, pass);
        notes.push(...(await fitInline(body, ctx, model)));
        picture = pictureOf(await postInteraction(body, ctx), model);
    }
    if (twoPass) notes.unshift(`The picture is ${dims[0]} × ${dims[1]}, under the 2K class 8K needs: it went to 2K first and that answer to 8K (two calls, both billed).`);
    return { ...picture, seed: undefined, info: { model, size, passes: twoPass ? 2 : 1 }, ...(notes.length ? { notes } : {}) };
}

/** The upscale entry: Nano Banana 3's variant only (the other Gemini models have no upsampler). */
function upscale(req, ctx) {
    if (!isInteractions(req)) throw new Error(`Google Gemini${req.model ? " " + req.model : ""}: this model has no upscaler; pick Nano Banana 3 Upscale.`);
    return upscaleRun(req, ctx);
}

Object.assign(module.exports, { upscale, _interactionsBody: interactionsBody, _upscaleBody: upscaleBody, _takes8K: takes8K, _tierOf: tierOf, _sizeOf: sizeOf, _editSizes: editSizes, isInteractions, INLINE_MAX });
