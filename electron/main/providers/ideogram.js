// Ideogram's own API (v2, developer.ideogram.ai, read 2026-12-10; docs/PLAN_IDEOGRAM_46.md I4). One key (`Api-Key`
// header, ideogram.ai/platform), multipart bodies, synchronous answers: the request waits until the picture is ready
// and answers { data: [{ url, prompt, resolution, is_image_safe, seed }], seed }. The URL is fetched at once (v2 keeps it
// 24 h). Ideogram takes no idempotency key, so a POST is never sent twice: a dropped answer is a failure that may still
// be billed, and the message says so.
//
// Generate (a fill or an edit): POST /v2/image/precise-edit/<model> with `image` (the crop), `mask` (Ideogram's black =
// edit, util.ideogramMask; none for a selection over the whole crop, so the whole crop is edited), `reference_images`
// (unnumbered: the prompt cannot name one; 4, or 3 beside a mask), `quality`, `seed` (held under 2^31), num_images 1.
// `context_window` is left to Ideogram's default, auto: with a mask it edits a region around it and returns the whole
// crop at its size. The answer has the crop's size.
//
// Generate new (kind "text"): POST /v2/image/generate/<model> with the prompt alone and `size` "WxH" by
// ideogram46.size (32 px grid, 16.7 MP, 6:1, Very low at 2048 x 2048), the variant's rows (quality, background,
// magic_prompt). No reference images: Ideogram's `images` there are pictures to edit, not references.
//
// A picture that fails Ideogram's safety check comes back with is_image_safe false and no URL: that is a refusal in its
// own words. A 422 is the prompt's safety check.
"use strict";

const { downloadImage, isAbort, scrub, readError, num, seedOf, checkRatio, withinBytes, ideogramMask } = require("./util");
const { layoutOf, refRoles, countOf } = require("./refs");
const ideogram46 = require("./ideogram46");

const BASE = "https://api.ideogram.ai/v2/image";
/** Ideogram's seed is a signed 32-bit integer. */
const SEED_MAX = 2147483647;
/** 50 MB a picture on Precise Edit, 25 MB on Generate (the docs, 2026-12-10). */
const EDIT_BYTES = 50000000;

function modelOf(req) {
    const model = String(req.model || "").replace(/^\/+|\/+$/g, "");
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(model)) throw new Error("Ideogram recipe has no valid model id.");
    return model;
}

/**
 * Where each picture of a fill or an edit goes: the crop as `image`, the mask on its own, the references in
 * `reference_images`, unnumbered (`style`). `max` is the variant's options.max_images (the crop and the references).
 */
function layout(req) {
    const o = req.options || {};
    const max = +o.max_images > 0 ? +o.max_images : 4;
    const mask = req.kind !== "edit" && req.mask && req.mask.length ? [["mask", "mask"]] : [];
    const refs = refRoles(req).map(([role, i]) => [role, `reference_images[${i}]`, i]);
    return layoutOf({ seq: [["crop", "image"]], own: [...mask, ...refs], max, style: true });
}

/** Generate new takes no reference: Ideogram's `images` on /generate are pictures to edit. */
function textLayout() {
    return layoutOf({ drops: "Ideogram's Generate makes a new image from the prompt alone: reference images are left out" });
}

/** The rows the variant set, as form fields (an empty value is not sent). */
function rowsInto(fd, params, allowed) {
    for (const k of allowed) {
        const v = params[k];
        if (v === "" || v == null) continue;
        fd.append(k, String(v));
    }
}

/** The answer's first picture, downloaded; a refusal of the safety check in its own words. */
async function finish(r, ctx, who, model, extra) {
    if (!r.ok) {
        const why = await readError(r, ctx.key);
        if (r.status === 422) throw new Error(scrub(`${who}: Ideogram's safety check refused the prompt (${why}). Change the wording.`, ctx.key));
        if (r.status === 402) throw new Error(scrub(`${who}: ${why} (add credits at ideogram.ai/platform).`, ctx.key));
        throw new Error(scrub(`${who}: ${why}`, ctx.key));
    }
    let out;
    try { out = await r.json(); } catch (_) { throw new Error(`${who}: the answer was no JSON; the picture may still be billed.`); }
    const img = Array.isArray(out.data) ? out.data[0] : null;
    if (!img) throw new Error(scrub(`${who}: no picture in the answer (${JSON.stringify(out).slice(0, 200)})`, ctx.key));
    if (img.is_image_safe === false || !img.url) throw new Error(`${who}: the picture did not pass Ideogram's safety check, so Ideogram sent none back (it may still be billed). Change the prompt or the selection.`);
    const file = await downloadImage(img.url, ctx, { who, id: out.generation_id || "" });
    const [w, h] = String(img.resolution || "").split("x").map(Number);
    return { bytes: file.bytes, mime: file.mime, seed: num(img.seed, num(out.seed, null)), info: { model, width: w || undefined, height: h || undefined, ...extra } };
}

async function post(url, fd, ctx, who) {
    try {
        return await ctx.fetch(url, { method: "POST", headers: { "Api-Key": ctx.key }, body: fd });
    } catch (err) {
        if (isAbort(err, ctx)) throw err;
        // no idempotency key: never sent again, the job may have run
        throw new Error(scrub(`${who}: no answer (${(err && err.message) || err}); Ideogram may still have made and billed the picture.`, ctx.key));
    }
}

module.exports = {
    label: "Ideogram",
    keyUrl: "https://ideogram.ai/platform",
    keyHint: "API key from ideogram.ai › Settings › API (every call costs Ideogram credits)",
    layout,
    textLayout,

    /** Precise Edit: the crop, the mask (black = edit), the references; the answer at the crop's size. */
    async edit(req, ctx) {
        const model = modelOf(req);
        const who = `Ideogram ${model}`;
        const o = { max_ratio: 6, max_bytes: EDIT_BYTES, ...(req.options || {}) };
        const p = req.params || {};
        const lay = layout(req), n = countOf(lay);
        if (lay.max != null && n > lay.max) throw new Error(`${who} takes at most ${lay.max} picture${lay.max === 1 ? "" : "s"}; this run has ${n}: hide reference layers or turn Original off.`);
        // every check before the request: the crop's shape, the mask, the bytes of each picture
        checkRatio(req.image, o, who);
        const info = {};
        let mask = req.kind !== "edit" && req.mask && req.mask.length ? req.mask : null;
        if (mask) {
            mask = ideogramMask(mask, req.image, ctx, who);
            if (!mask) info.mask = "none: the selection covers the whole crop, so the whole crop was edited";
        }
        const crop = withinBytes(req.image, "crop", o, ctx, who);
        const refs = (req.references || []).map((b, i) => withinBytes(b, `reference picture ${i + 1}`, o, ctx, who));
        const fd = new FormData();
        fd.append("prompt", req.prompt || "");
        fd.append("image", new Blob([crop.bytes], { type: crop.mime }), crop.mime === "image/jpeg" ? "crop.jpg" : "crop.png");
        if (mask) fd.append("mask", new Blob([mask], { type: "image/png" }), "mask.png");
        refs.forEach((r, i) => fd.append("reference_images", new Blob([r.bytes], { type: r.mime }), `reference_${i + 1}.${r.mime === "image/jpeg" ? "jpg" : "png"}`));
        rowsInto(fd, p, ["quality", "context_window"]);
        const seed = seedOf(req, SEED_MAX);
        if (seed !== undefined) fd.append("seed", String(seed));
        fd.append("num_images", "1");
        const r = await post(`${BASE}/precise-edit/${model}`, fd, ctx, who);
        return finish(r, ctx, who, model, info);
    },

    /** Generate: the prompt alone at the asked size on Ideogram's grid. */
    async generate(req, ctx) {
        const model = modelOf(req);
        const who = `Ideogram ${model}`;
        const p = req.params || {};
        const fd = new FormData();
        fd.append("prompt", req.prompt || "");
        const info = {};
        if (+req.width > 0 && +req.height > 0) {
            const [w, h] = ideogram46.size(req.width, req.height, p.quality);
            fd.append("size", `${w}x${h}`);
            info.size = `${w}x${h}`;
        }
        rowsInto(fd, p, ["quality", "background", "magic_prompt"]);
        const seed = seedOf(req, SEED_MAX);
        if (seed !== undefined) fd.append("seed", String(seed));
        fd.append("num_images", "1");
        const r = await post(`${BASE}/generate/${model}`, fd, ctx, who);
        return finish(r, ctx, who, model, info);
    },
};
