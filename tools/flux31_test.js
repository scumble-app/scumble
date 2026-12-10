// FLUX 3.1 Image on Black Forest Labs' API (electron/main/providers/flux3.js's 3.1 branch through bfl.js) and its
// recipe (recipes/flux3_1.json), in plain Node, no Electron, no key and no network:
//   node tools/flux31_test.js
// Written before the release (2026-12-02) from the field list the user had from BFL: POST /v1/flux-3.1-image with
// prompt, images (up to 10, 9 with a mask), mask, aspect_ratio (15 presets, match_first_image, auto), resolution,
// width / height, bounding_boxes, grounding (auto / force / off), mode (fast / quality), output_format (jpeg / png),
// safety_tolerance, version, webhook_url, webhook_secret, user. The mask's encoding (a PNG, white where to repaint) is
// read as FLUX Fill's; the shapes are checked here against that reading, not against a served schema.
"use strict";

const path = require("node:path");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..");
const PROV = path.join(ROOT, "electron", "main", "providers");
const util = require(path.join(PROV, "util.js"));
util.sleep = async () => {};   // before bfl.js takes its copy
const bfl = require(path.join(PROV, "bfl.js"));
const flux3 = require(path.join(PROV, "flux3.js"));
const refs = require(path.join(PROV, "refs.js"));
const boxes = require(path.join(PROV, "boxes.js"));

const KEY = "test-bfl-0123456789abcdef";
const results = [];
function check(what, ok, detail) {
    results.push(!!ok);
    console.log(`[${ok ? "ok" : "FAIL"}] ${what}${detail ? ": " + detail : ""}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const short = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > 500 ? s.slice(0, 500) + " ..." : s; };
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A PNG as far as the adapter looks: the signature, an IHDR of w x h and a tag that makes its bytes its own. */
function pngOf(w, h, tag, size = 64) {
    const b = Buffer.alloc(size, 0);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
    b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b[24] = 8; b[25] = 6;
    b.write(tag, 33, "latin1");
    return b;
}
const tagOf = (b) => Buffer.from(b).toString("latin1", 33, 45).replace(/\0+$/, "");
const tagsOf = (list) => (Array.isArray(list) ? list.map((s) => tagOf(Buffer.from(String(s), "base64"))) : list);

const CROP = pngOf(1024, 768, "CROP"), MASK = pngOf(1024, 768, "MASK"), RESULT = pngOf(1024, 768, "RESULT");
const REF = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => pngOf(640, 480, "REF" + i));

function loadRecipe(file) {
    const orig = Module._load;
    Module._load = function (request, ...rest) {
        if (request === "electron") return { app: { getPath: () => ROOT } };
        return orig.call(this, request, ...rest);
    };
    let recipes;
    try { recipes = require(path.join(ROOT, "electron", "main", "recipes.js")); } finally { Module._load = orig; }
    return recipes._normalize(JSON.parse(JSON.stringify(require(path.join(ROOT, "recipes", file)))));
}
const RECIPE = loadRecipe("flux3_1.json");
const V = RECIPE.providers.bfl;
const V30 = loadRecipe("flux3.json").providers.bfl;

function defaults(rows, fixed) {
    const p = {};
    for (const s of rows || []) p[s.key] = s.spec[1].default;
    return { ...p, ...(fixed || {}) };
}
function editReq(extra = {}) {
    return {
        provider: "bfl", model: V.model, kind: "edit", fields: null, options: V.options, prompt: "make the door red", negative: "", seed: 7,
        image: CROP, mask: MASK, maskAlpha: MASK, width: 1024, height: 768, references: [], original: 0, params: defaults(V.settings, V.fixed),
        refName: V.refs.name, ...extra,
    };
}
function textReq(extra = {}) {
    return {
        provider: "bfl", model: V.text.model, kind: "text", fields: null, options: V.options, prompt: "a lighthouse at dusk", negative: "", seed: 7,
        image: null, mask: null, maskAlpha: null, width: 1344, height: 768, references: [], original: 0, params: defaults(V.text.settings, V.text.fixed),
        refName: V.refs.name, ...extra,
    };
}

const READY = { status: "Ready", result: { sample: "https://delivery-eu1.bfl.ai/r/1.png", prompt: "expanded", duration: 9 } };
const BODIES = [];

async function run(req, verb = "edit", answer = READY) {
    const calls = [];
    let body = null;
    async function fetch(url, init = {}) {
        const u = new URL(String(url));
        const method = String(init.method || "GET").toUpperCase();
        calls.push({ method, url: String(url), headers: { ...(init.headers || {}) } });
        if (method === "POST") { body = JSON.parse(init.body); return json(200, { id: "t1", cost: 6, polling_url: "https://api.eu1.bfl.ai/v1/get_result?id=t1" }); }
        if (u.pathname.endsWith("/get_result")) return json(200, answer);
        if (u.hostname.startsWith("delivery")) return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
        return json(404, { detail: "no route" });
    }
    let out = null, err = null;
    try { out = await bfl[verb]({ ...req }, { key: KEY, fetch, log: () => {} }); } catch (e) { err = String((e && e.message) || e); }
    if (body && flux3.isFlux31(req, req.model)) BODIES.push(body);
    return { out, err, calls, body };
}

/** The fields of the 3.1 list Scumble may send, and those it never sends. */
const FIELDS = ["prompt", "images", "mask", "aspect_ratio", "resolution", "mode", "safety_tolerance", "grounding", "output_format", "bounding_boxes"];
const NEVER = ["width", "height", "version", "webhook_url", "webhook_secret", "user", "seed", "negative_prompt", "input_image", "image"];
const ASPECTS = [...flux3.FLUX3_ASPECTS, "match_first_image", "auto"];

(async () => {
    console.log("\n--- 1. recipes/flux3_1.json ---");
    check("bfl first and the default (the other hosts follow it, tools/flux31_hosts_test.js), an edit route, named FLUX 3.1 Image of Black Forest Labs", RECIPE.providerIds[0] === "bfl" && RECIPE.default === "bfl" && V.input === "edit" && RECIPE.name === "FLUX 3.1 Image" && RECIPE.family === "Black Forest Labs", short({ ids: RECIPE.providerIds, input: V.input, name: RECIPE.name }));
    check("the endpoint flux-3.1-image, schema flux31: FLUX 3 for the routing (host, poll, info), 3.1 for the body",
        V.model === "flux-3.1-image" && V.options.schema === "flux31" && flux3.isFlux3({ options: V.options }, V.model) && flux3.isFlux31({ options: V.options }, V.model), short(V.options));
    check("by the endpoint alone: flux-3.1-image is 3.1, flux-3-image and flux-3.10 are not; options.schema flux3 wins over the name",
        flux3.isFlux31({}, "flux-3.1-image") && !flux3.isFlux31({}, "flux-3-image") && !flux3.isFlux31({}, "flux-3.10-image") && !flux3.isFlux31({ options: { schema: "flux3" } }, "flux-3.1-image"), "");
    check("options: accepts safety_tolerance, grounding, mode and mask (the adapter's default too), 10 pictures, boxes in the flux3 format",
        eq(V.options.accepts, ["safety_tolerance", "grounding", "mode", "mask"]) && eq(flux3.FLUX31_ACCEPTS, V.options.accepts) && V.options.max_images === 10 && V.options.boxes === "flux3" && boxes.schemaOf({ options: V.options }) === "flux3", short(V.options));
    const row = (rows, k) => (rows || []).find((s) => s.key === k);
    check("the edit rows: Mode quality / fast (quality), Send the mask (on), Safety tolerance 0 to 4 (2), Grounding off / auto / force (off, the API's default)",
        eq(row(V.settings, "mode").spec, [["quality", "fast"], { default: "quality" }]) && eq(row(V.settings, "use_mask").spec, ["BOOLEAN", { default: true }])
        && eq(row(V.settings, "safety_tolerance").spec, ["INT", { default: 2, min: 0, max: 4 }]) && eq(row(V.settings, "grounding").spec, [["off", "auto", "force"], { default: "off" }]) && eq(row(V.text.settings, "grounding").spec, [["off", "auto", "force"], { default: "off" }]) && V.settings.length === 4, short(V.settings));
    check("Generate new: the same endpoint, sizes 1024 / 2048 / 4096, the reference layers go along, no mask row",
        V.text && V.text.model === V.model && eq(V.text.sizes, [1024, 2048, 4096]) && eq(V.text.refs, { max: null, field: null, model: null, options: null, name: null }) && !row(V.text.settings, "use_mask") && V.text.settings.length === 3, short(V.text));
    check("refs.name 'image {n}', the edit limits the generic ones (no preset list: the answer takes the crop's shape)", V.refs.name === "image {n}" && eq(V.limits.aspects, []) && V.limits.min === 256, short({ refs: V.refs, limits: V.limits }));

    console.log("\n--- 2. an edit with the mask ---");
    let x = await run(editReq());
    check("POST to https://api.bfl.ai/v1/flux-3.1-image with x-key", !x.err && x.calls[0].url === "https://api.bfl.ai/v1/flux-3.1-image" && x.calls[0].headers["x-key"] === KEY, x.err || short(x.calls[0]));
    check("the body: prompt, images [crop], mask, aspect_ratio match_first_image, resolution 1k, mode quality, safety 2, grounding off, output_format png",
        x.body && eq(Object.keys(x.body).sort(), FIELDS.filter((k) => k !== "bounding_boxes").sort()) && eq(tagsOf(x.body.images), ["CROP"]) && Buffer.from(x.body.mask, "base64").equals(MASK)
        && x.body.aspect_ratio === "match_first_image" && x.body.resolution === "1k" && x.body.mode === "quality" && x.body.safety_tolerance === 2 && x.body.grounding === "off" && x.body.output_format === "png",
        x.err || short(x.body && { ...x.body, images: tagsOf(x.body.images), mask: x.body.mask && tagsOf([x.body.mask]) }));
    check("without boxes no bounding_boxes; nothing of width / height, version, the webhook, user or a seed", x.body && NEVER.every((k) => !(k in x.body)), short(x.body && Object.keys(x.body)));
    check("info: aspect match_first_image, 1k, fit stretch (the answer maps onto the crop), the expanded prompt; no seed",
        x.out && x.out.info.aspect === "match_first_image" && x.out.info.resolution === "1k" && x.out.info.fit === "stretch" && x.out.info.expanded_prompt === "expanded" && x.out.seed === undefined, short(x.out && x.out.info));
    x = await run(editReq({ width: 2048, height: 1536 }));
    check("a crop of 2048 x 1536 asks for the 2k tier", !x.err && x.body.resolution === "2k", x.err || x.body.resolution);
    x = await run(editReq({ cropAspect: "4:3", width: 1000, height: 700 }));
    check("a planned preset is not sent: the crop is image 1 (match_first_image)", !x.err && x.body.aspect_ratio === "match_first_image", x.err || x.body.aspect_ratio);

    const lay = refs.checkLayout(bfl.layout(editReq({ references: [REF[0], REF[1]], original: 1 })), editReq({ references: [REF[0], REF[1]], original: 1 }));
    check("layout: crop images[0], Original [1], reference [2], the mask in its own field (not counted), max 9",
        eq(lay.pictures.map((p) => [p.role, p.field, p.n]), [["crop", "images[0]", 1], ["original", "images[1]", 2], ["reference", "images[2]", 3], ["mask", "mask", null]]) && lay.max === 9 && refs.countOf(lay) === 3, short(lay));
    x = await run(editReq({ references: REF.slice(0, 8) }));
    check("the crop, 8 references and the mask (9 pictures) go out", !x.err && x.body.images.length === 9 && "mask" in x.body, x.err || String(x.body && x.body.images.length));
    x = await run(editReq({ references: REF.slice(0, 9) }));
    check("the crop and 9 references with the mask are refused before any request, naming the switch",
        x.err === "BFL flux-3.1-image takes at most 9 pictures with the mask; this run has 10: hide reference layers or turn Original off, or turn Send the mask off." && x.calls.length === 0, x.err + " " + x.calls.length);

    console.log("\n--- 3. Send the mask off, and a run without a mask ---");
    const off = { ...defaults(V.settings), use_mask: false };
    x = await run(editReq({ params: off, references: REF.slice(0, 9) }));
    check("Send the mask off: no mask field, 10 pictures go out", !x.err && !("mask" in x.body) && x.body.images.length === 10, x.err || short(x.body && Object.keys(x.body)));
    const layOff = bfl.layout(editReq({ params: off }));
    check("layout with the switch off: no mask picture, max 10", !layOff.pictures.some((p) => p.role === "mask") && layOff.max === 10, short(layOff));
    x = await run(editReq({ params: { ...off, use_mask: "on" } }));
    check("the switch as an agent gives it ('on') sends the mask", !x.err && "mask" in x.body, x.err || "");
    x = await run(editReq({ params: { ...off, use_mask: "maybe" } }));
    check("a switch that is no switch is refused before any request", /FLUX 3\.1 Image: Send the mask is on or off/.test(x.err || "") && x.calls.length === 0, x.err);
    x = await run(editReq({ mask: null }));
    check("an edit without a mask sends none (and takes 10 pictures)", !x.err && !("mask" in x.body) && flux3.maxOf(editReq({ mask: null })) === 10, x.err || "");
    x = await run(editReq({ options: { ...V.options, accepts: ["safety_tolerance", "grounding", "mode"] } }));
    check("a variant that does not accept mask sends none", !x.err && !("mask" in x.body), x.err || "");

    console.log("\n--- 4. grounding, mode, safety ---");
    const p = (over) => ({ ...defaults(V.settings), ...over });
    x = await run(editReq({ params: p({ grounding: "force", mode: "fast", safety_tolerance: 9 }) }));
    check("grounding force, mode fast, a safety of 9 clamped to 4", !x.err && x.body.grounding === "force" && x.body.mode === "fast" && x.body.safety_tolerance === 4, x.err || short(x.body && { g: x.body.grounding, m: x.body.mode, s: x.body.safety_tolerance }));
    x = await run(editReq({ params: p({ grounding: true }) }));
    const on = x.body && x.body.grounding;
    x = await run(editReq({ params: p({ grounding: false }) }));
    check("a 3.0 switch (an agent's true / false) reads as auto / off", on === "auto" && x.body && x.body.grounding === "off", short([on, x.body && x.body.grounding]));
    x = await run(editReq({ params: p({ grounding: "sometimes" }) }));
    check("an unknown grounding is refused before any request", x.err === "FLUX 3.1 Image: Grounding is auto, force or off, not \"sometimes\". Nothing was sent." && x.calls.length === 0, x.err);
    x = await run(editReq({ params: p({ mode: "turbo" }) }));
    check("an unknown mode is refused before any request", x.err === "FLUX 3.1 Image: Mode is fast or quality, not \"turbo\". Nothing was sent." && x.calls.length === 0, x.err);
    x = await run(editReq({ prompt: " " }));
    check("a blank prompt is refused in 3.1's name", x.err === "FLUX 3.1 Image needs a prompt: say what to make or change. Nothing was sent." && x.calls.length === 0, x.err);
    x = await run(editReq({ image: pngOf(200, 200, "SMALL"), width: 200, height: 200, mask: pngOf(200, 200, "M") }));
    check("a crop under 256 px is refused in 3.1's name", /^FLUX 3\.1 Image takes pictures of at least 256 px a side; the crop is 200 × 200/.test(x.err || "") && x.calls.length === 0, x.err);

    console.log("\n--- 5. Generate new ---");
    x = await run(textReq(), "generate");
    check("a new image: prompt, the nearest preset 16:9, 1k, mode, safety, grounding, png; no images and no mask",
        !x.err && eq(Object.keys(x.body).sort(), ["aspect_ratio", "grounding", "mode", "output_format", "prompt", "resolution", "safety_tolerance"]) && x.body.aspect_ratio === "16:9" && x.body.resolution === "1k",
        x.err || short(x.body));
    x = await run(textReq({ references: [REF[0], REF[1]], mask: MASK, width: 2048, height: 2048 }), "generate");
    check("with two reference layers: images [ref, ref], 1:1, 2k, and no mask even when one is handed in", !x.err && eq(tagsOf(x.body.images), ["REF0", "REF1"]) && x.body.aspect_ratio === "1:1" && x.body.resolution === "2k" && !("mask" in x.body), x.err || short(x.body && { ...x.body, images: tagsOf(x.body.images) }));
    const tl = bfl.textLayout(textReq({ references: [REF[0]] }));
    check("textLayout: images[0], max 10, no mask", eq(tl.pictures.map((q) => q.field), ["images[0]"]) && tl.max === 10, short(tl));

    console.log("\n--- 6. FLUX 3 Image is unchanged ---");
    const r30 = { ...editReq(), model: V30.model, options: V30.options, params: defaults(V30.settings) };
    x = await run(r30);
    check("a FLUX 3 edit still sends no mask, mode or output_format, a preset or auto, a boolean grounding",
        !x.err && eq(Object.keys(x.body), ["prompt", "images", "aspect_ratio", "resolution", "safety_tolerance", "grounding"]) && x.body.grounding === true && x.body.aspect_ratio !== "match_first_image"
        && x.calls[0].url === "https://api.bfl.ai/v1/flux-3-image" && flux3.maxOf(r30) === 10, x.err || short(x.body && Object.keys(x.body)));

    console.log("\n--- 6b. from the published docs (2026-12-04): bounding_boxes, No Card Generated ---");
    const BX = [
        { id: "cat_1", kind: "new", rect: [0.1, 0.4, 0.5, 0.9], src: null, desc: "a ginger cat" },
        { id: "door_1", kind: "keep", rect: [0, 0, 0.2, 0.5], src: [0, 0, 0.2, 0.5], desc: "the door" },
        { id: "bin_1", kind: "remove", rect: [0.6, 0.6, 0.8, 0.9], src: [0.6, 0.6, 0.8, 0.9], desc: "a bin" },
    ];
    const breq = editReq({ boxes: BX });
    const a = boxes.applyBoxes(breq, bfl.layout(breq));
    check("an edit's boxes go as bounding_boxes in 0..1: new from target without src_bbox, keep from ref_image_0, remove with tgt_bbox null",
        eq(a.field, [
            { id: "cat_1", from: "target", tgt_bbox: [0.4, 0.1, 0.9, 0.5], desc: "a ginger cat" },
            { id: "door_1", from: "ref_image_0", src_bbox: [0, 0, 0.5, 0.2], tgt_bbox: [0, 0, 0.5, 0.2], desc: "the door" },
            { id: "bin_1", from: "ref_image_0", src_bbox: [0.6, 0.6, 0.9, 0.8], tgt_bbox: null, desc: "a bin" },
        ]) && !a.prompt.includes("[{") && a.prompt.startsWith("make the door red"), short(a));
    x = await run(editReq({ prompt: a.prompt, boundingBoxes: a.field }));
    check("the body carries them as bounding_boxes", !x.err && eq(x.body.bounding_boxes, a.field), x.err || short(x.body && x.body.bounding_boxes));
    const treq = textReq({ boxes: [BX[0]] });
    const t = boxes.applyBoxes(treq, bfl.textLayout(treq));
    check("a new image's box goes as { id, bbox, desc }", eq(t.field, [{ id: "cat_1", bbox: [0.4, 0.1, 0.9, 0.5], desc: "a ginger cat" }]), short(t.field));
    const a30 = boxes.applyBoxes({ ...breq, options: V30.options }, bfl.layout({ ...breq, options: V30.options }));
    check("FLUX 3 Image still gets the rows in the prompt, no field", !a30.field && a30.prompt.includes('[{"id":"cat_1"'), short(a30));
    const many = Array.from({ length: 33 }, (_, i) => ({ id: `box_${i + 1}`, kind: "new", rect: [0.1, 0.1, 0.2, 0.2], src: null, desc: "x" }));
    let thrown = null;
    try { boxes.applyBoxes(editReq({ boxes: many }), bfl.layout(editReq())); } catch (e) { thrown = e.message; }
    check("33 boxes are refused before anything is sent", /at most 32 boxes/.test(thrown || ""), thrown);
    x = await run(editReq(), "edit", { status: "No Card Generated" });
    check("No Card Generated ends the poll as a failure", /No Card Generated/.test(x.err || ""), x.err);

    const mk = (vals) => ({ width: vals.length, height: 1, data: Uint8Array.from(vals.flatMap((v) => [v, v, v, 255])) });
    const hb = mk([0, 5, 12, 13, 40, 128, 254, 255]);
    const white = flux3.hardenMask(hb);
    check("the mask goes black and white: white from 13 of 255 up (the feathered band repainted, the stitch blends it)",
        white === 5 && eq(Array.from(hb.data.filter((_, i) => i % 4 === 0)), [0, 0, 0, 255, 255, 255, 255, 255]) && hb.data.every((v, i) => i % 4 !== 3 || v === 255), short(Array.from(hb.data)));
    let seen = null;
    const fakeCtx = { bitmap: () => mk([0, 100, 255]), fromBitmap: (b) => { seen = Array.from(b.data.filter((_, i) => i % 4 === 0)); return Buffer.from("HARD"); } };
    const hbody = await flux3.body(editReq(), V.model, fakeCtx);
    check("body() sends the hardened mask when the context decodes it", eq(seen, [0, 255, 255]) && Buffer.from(hbody.mask, "base64").toString() === "HARD", short(seen));

    console.log("\n--- 7. every 3.1 body against the field list ---");
    const bad = [];
    for (const b of BODIES) {
        for (const k of Object.keys(b)) if (!FIELDS.includes(k)) bad.push(`${k} not in the list`);
        if (!ASPECTS.includes(b.aspect_ratio)) bad.push(`aspect_ratio ${b.aspect_ratio}`);
        if (!["1k", "2k", "4k"].includes(b.resolution)) bad.push(`resolution ${b.resolution}`);
        if ("grounding" in b && !["auto", "force", "off"].includes(b.grounding)) bad.push(`grounding ${b.grounding}`);
        if ("mode" in b && !["fast", "quality"].includes(b.mode)) bad.push(`mode ${b.mode}`);
        if (b.output_format !== "png") bad.push(`output_format ${b.output_format}`);
        const n = (b.images || []).length;
        if (n > ("mask" in b ? 9 : 10)) bad.push(`${n} images${"mask" in b ? " with a mask" : ""}`);
    }
    check(`every 3.1 body sent (${BODIES.length}) holds only the list's fields, its values in their sets, the picture caps kept`, BODIES.length >= 12 && !bad.length, bad.slice(0, 5).join(" | ") || String(BODIES.length));

    const failed = results.filter((ok) => !ok).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
