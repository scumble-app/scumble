// FLUX 3.1 Image on the hosts beside Black Forest Labs' own API (item 81, docs/PLAN_FLUX31_HOSTS.md): the variants of
// recipes/flux3_1.json and the request each adapter builds, in plain Node, no Electron, no key and no network:
//   node tools/flux31_hosts_test.js
// A scripted fetch plays each host (its submit, status and result reads, the picture its answer names); a fake codec
// stands in for Electron's nativeImage (its "PNG" is a real signature and IHDR followed by the raw RGBA), so the mask
// each host gets is checked pixel for pixel: black and white, white where Scumble repaints. Each body is held to the
// fields the host documents (the Router's published schema, tools/refs/comfyrouter/bfl_flux-3.1-image.json; OpenRouter's
// endpoint list; WaveSpeed's and Oxen's model pages, read 2026-12-10) and to nothing beside them.
// The light tier (CLAUDE.md "Working rules"): request shapes written from the hosts' docs, never run against the live APIs.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..");
const PROV = path.join(ROOT, "electron", "main", "providers");
const router = require(path.join(PROV, "comfyrouter.js"));
const boxes = require(path.join(PROV, "boxes.js"));
const refsLib = require(path.join(PROV, "refs.js"));
const flux3 = require(path.join(PROV, "flux3.js"));

const ERRORS = [];
const results = [];
function check(what, ok, detail) {
    results.push(!!ok);
    console.log(`[${ok ? "ok" : "FAIL"}] ${what}${detail ? ": " + detail : ""}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const short = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > 500 ? s.slice(0, 500) + " ..." : s; };
const keysOf = (o) => Object.keys(o || {}).sort();
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function section(name, fn) {
    console.log(`\n--- ${name} ---`);
    try { await fn(); } catch (err) { check(`${name}: ran through`, false, err && err.stack || String(err)); }
}

// ---- pictures: the fake codec (IHDR + raw RGBA) ---------------------------------------------------------------------

function header(w, h, len) {
    const b = Buffer.alloc(len, 0);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    b[24] = 8;
    b[25] = 6;
    return b;
}
const sizeOf = (b) => (b && b.length >= 24 && b[0] === 0x89 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);
const rawPng = (w, h, rgba) => { const b = header(w, h, 33 + w * h * 4); Buffer.from(rgba).copy(b, 33); return b; };
function greyPng(w, h, fn) {
    const d = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = fn(x, y), j = (y * w + x) * 4; d[j] = v; d[j + 1] = v; d[j + 2] = v; d[j + 3] = 255; }
    return rawPng(w, h, d);
}
/** A PNG as far as the size rules look (signature and IHDR) with a tag in its bytes; the codec cannot decode it. */
function tagPng(w, h, tag, size = 64) {
    const b = header(w, h, size);
    b.write(tag, 33, "latin1");
    return b;
}
const tagOf = (b) => Buffer.from(b).toString("latin1", 33, 45).replace(/\0+$/, "");
const codec = {
    bitmap(png) {
        const b = Buffer.from(png), s = sizeOf(b);
        if (!s || b.length !== 33 + s[0] * s[1] * 4) return null;
        return { width: s[0], height: s[1], data: Buffer.from(b.subarray(33)) };
    },
    fromBitmap(bm) { return rawPng(bm.width, bm.height, bm.data); },
};
// a nearest-neighbour scale of a raw PNG (the stand-in for Electron's resize); a tag PNG keeps its tag at the new size
function resizePng(png, size) {
    const bm = codec.bitmap(png);
    if (!bm) { const b = header(size.width, size.height, Math.max(64, png.length)); Buffer.from(png).copy(b, 33, 33, Math.min(png.length, 45)); return b; }
    const d = Buffer.alloc(size.width * size.height * 4);
    for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
        const sx = Math.min(bm.width - 1, Math.floor((x * bm.width) / size.width)), sy = Math.min(bm.height - 1, Math.floor((y * bm.height) / size.height));
        bm.data.copy(d, (y * size.width + x) * 4, (sy * bm.width + sx) * 4, (sy * bm.width + sx) * 4 + 4);
    }
    return rawPng(size.width, size.height, d);
}

const W = 1024, H = 768;
// a soft mask as the stitch makes it: the selection 255, a feathered band 1..254 around it, 0 elsewhere
const SOFT = (x, y) => {
    const dx = Math.max(0, 300 - x, x - 700), dy = Math.max(0, 200 - y, y - 500);
    const d = Math.max(dx, dy);
    return d === 0 ? 255 : d < 40 ? Math.round(255 * (1 - d / 40)) : 0;
};
const HARD = (x, y) => (SOFT(x, y) >= flux3.HARD_MASK_FROM ? 255 : 0);
const CROP = tagPng(W, H, "CROP"), MASK = greyPng(W, H, SOFT);
const REF = Array.from({ length: 11 }, (_, i) => tagPng(640, 480, "REF" + i));
const RESULT = greyPng(8, 8, (x, y) => (x * 17 + y) & 255);

/** null when `png` is the hardened mask of SOFT at w x h (black and white, opaque), else where it is not. */
function notHard(png, w = W, h = H, fn = HARD) {
    const bm = codec.bitmap(png || Buffer.alloc(0));
    if (!bm || bm.width !== w || bm.height !== h) return `size ${bm ? bm.width + "x" + bm.height : "unreadable"}`;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const want = fn(x, y), j = (y * w + x) * 4;
        if (bm.data[j] !== want || bm.data[j + 1] !== want || bm.data[j + 2] !== want || bm.data[j + 3] !== 255) return `pixel ${x},${y}: ${bm.data[j]} not ${want}`;
    }
    return null;
}
const b64Buf = (s) => Buffer.from(String(s), "base64");

// ---- the recipe as recipes.js serves it -----------------------------------------------------------------------------

let NORMALIZE = null;
function loadRecipe(id) {
    if (!NORMALIZE) {
        const orig = Module._load;
        Module._load = function (request, ...rest) {
            if (request === "electron") return { app: { getPath: () => ROOT } };
            return orig.call(this, request, ...rest);
        };
        try { NORMALIZE = require(path.join(ROOT, "electron", "main", "recipes.js"))._normalize; } finally { Module._load = orig; }
    }
    return NORMALIZE(JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", id + ".json"), "utf8")));
}
function defaults(rows, fixed) {
    const p = {};
    for (const s of rows || []) p[s.key] = s.spec[1] && s.spec[1].default !== undefined ? s.spec[1].default : (Array.isArray(s.spec[0]) ? s.spec[0][0] : undefined);
    return { ...p, ...(fixed || {}) };
}
const R = loadRecipe("flux3_1");
const BFL = R.providers.bfl;
function editReq(v, provider, extra = {}) {
    return {
        provider, model: v.model, kind: v.input === "edit" ? "edit" : "fill", fields: v.fields || null, options: v.options, prompt: "make the door red", negative: "", seed: 7,
        image: CROP, mask: MASK, maskAlpha: null, width: W, height: H, aspect: null, references: [], original: 0, params: defaults(v.settings, v.fixed),
        refName: R.refs.name, ...extra,
    };
}
function textReq(v, provider, extra = {}) {
    return {
        provider, model: (v.text && v.text.model) || v.model, kind: "text", fields: null, options: v.options, prompt: "a lighthouse at dusk", negative: "", seed: 7,
        image: null, mask: null, maskAlpha: null, width: 1344, height: 768, aspect: null, references: [], original: 0, params: defaults((v.text && v.text.settings) || v.settings, v.text && v.text.fixed),
        refName: R.refs.name, ...extra,
    };
}
// the document's boxes as the renderer sends them (fractions [l, t, r, b] of the frame)
const BX = [
    { id: "cat_1", kind: "new", rect: [0.1, 0.4, 0.5, 0.9], src: null, desc: "a ginger cat" },
    { id: "door_1", kind: "keep", rect: [0, 0, 0.2, 0.5], src: [0, 0, 0.2, 0.5], desc: "the door" },
    { id: "lamp_1", kind: "move", rect: [0.7, 0.1, 0.9, 0.3], src: [0.4, 0.1, 0.6, 0.3], desc: "the lamp" },
    { id: "bin_1", kind: "remove", rect: [0.6, 0.6, 0.8, 0.9], src: [0.6, 0.6, 0.8, 0.9], desc: "a bin" },
    { id: "vase_1", kind: "from", rect: [0.3, 0.6, 0.4, 0.8], src: [0.2, 0.2, 0.8, 0.8], ref: 0, desc: "the vase" },
];
/** What index.js does with a request's boxes: the caption into the prompt, the field rows into req.boundingBoxes. */
function withBoxes(req, lay, list = BX) {
    const r = { ...req, boxes: list };
    const a = boxes.applyBoxes(r, lay);
    r.prompt = a.prompt;
    if (a.field) r.boundingBoxes = a.field;
    return r;
}

// ---- 1. Comfy Router --------------------------------------------------------------------------------------------------

const RKEY = "comfyui-" + "0f1e2d3c4b5a6978".repeat(3);   // the shape of a Comfy key; never a real one
const RAPI = "https://api.comfy.org";
const RID = "6f1a1a6e-6a53-4a5f-9d3a-2b3b0a1f9c21";
const RDL = "https://bfl.test";
const RDOC = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "comfyrouter", "bfl_flux-3.1-image.json"), "utf8"));
function rderef(s) {
    let n = 0;
    while (s && s.$ref && n++ < 30) s = s.$ref.replace(/^#\//, "").split("/").reduce((o, k) => o && o[k], RDOC);
    return s;
}
/** Problems of `v` against the Router's schema `s` ([] when it holds); unknown fields count. */
function rvalidate(s, v, at = "body") {
    s = rderef(s);
    if (!s) return [];
    const out = [];
    for (const k of ["anyOf", "oneOf"]) {
        if (!s[k]) continue;
        if (!s[k].map((x) => rvalidate(x, v, at)).some((p) => !p.length)) out.push(`${at}: matches none of ${k}`);
    }
    const t = s.type;
    const is = { string: typeof v === "string", integer: Number.isInteger(v), number: typeof v === "number", boolean: typeof v === "boolean", array: Array.isArray(v), object: v && typeof v === "object" && !Array.isArray(v) };
    if (t && !is[t]) return out.concat([`${at}: not ${t} (${short(v)})`]);
    if (s.enum && !s.enum.includes(v)) out.push(`${at}: ${short(v)} not in ${short(s.enum)}`);
    if (typeof v === "string" && s.maxLength != null && v.length > s.maxLength) out.push(`${at}: longer than ${s.maxLength}`);
    if (typeof v === "number" && s.minimum != null && v < s.minimum) out.push(`${at}: ${v} < ${s.minimum}`);
    if (Array.isArray(v)) {
        if (s.minItems != null && v.length < s.minItems) out.push(`${at}: fewer than ${s.minItems} items`);
        if (s.maxItems != null && v.length > s.maxItems) out.push(`${at}: more than ${s.maxItems} items`);
        if (s.items) v.forEach((x, i) => out.push(...rvalidate(s.items, x, `${at}[${i}]`)));
    }
    if (is.object && s.properties) {
        for (const r of s.required || []) if (!(r in v)) out.push(`${at}: missing ${r}`);
        for (const [k, x] of Object.entries(v)) {
            if (s.properties[k]) out.push(...rvalidate(s.properties[k], x, `${at}.${k}`));
            else if (s.additionalProperties !== true) out.push(`${at}: unknown field ${k}`);
        }
    }
    return out;
}
/** The schema's rules plus what its descriptions say in words: resolution required and never auto / match_first_image, nine pictures beside a mask. */
function routerProblems(body) {
    const op = RDOC.paths["/v2/models/bfl/flux-3.1-image"].post;
    const out = rvalidate(op.requestBody.content["application/json"].schema, body);
    if (!("resolution" in body) && !("width" in body)) out.push("no resolution (required unless width and height)");
    if (["auto", "match_first_image"].includes(body.resolution)) out.push(`resolution ${body.resolution} (refused with a 400)`);
    if ("mask" in body && (body.images || []).length > 9) out.push("more than nine images beside a mask");
    for (const k of ["version", "user", "width", "height", "seed"]) if (k in body) out.push(`body.${k} sent`);
    return out;
}
function fakeRouter() {
    const calls = [], submits = [], strays = [];
    async function fetch(url, init = {}) {
        const method = String(init.method || "GET").toUpperCase();
        calls.push(`${method} ${url}`);
        const u = new URL(String(url));
        const m = u.origin === RAPI ? /^\/v2\/models\/([^/]+)\/([^/]+)\/requests(?:\/([^/]+)(\/status)?)?$/.exec(u.pathname) : null;
        if (m && method === "POST" && !m[3]) {
            submits.push({ url: String(url), model: `${m[1]}/${m[2]}`, body: JSON.parse(init.body) });
            return json(201, { request_id: RID, status: "IN_QUEUE" });
        }
        if (m && method === "GET" && m[3] === RID && m[4]) return json(200, { request_id: RID, status: "COMPLETED" });
        if (m && method === "GET" && m[3] === RID) return json(200, { id: "bfl-1", status: "Ready", result: { sample: RDL + "/out/x.png", prompt: "expanded", seed: 2784347701 } });
        if (u.origin === RDL && method === "GET") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
        strays.push(`${method} ${url}`);
        return json(404, { detail: "not played by this test" });
    }
    return { fetch, calls, submits, strays };
}
async function runRouter(req) {
    const s = fakeRouter();
    let n = 0;
    const ctx = {
        key: RKEY, fetch: s.fetch, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, resizePng, log: () => {},
        sleep: async () => {}, uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
        routerRetry: { baseDelayMs: 1, maxDelayMs: 5, budgetMs: 200 },
    };
    let out = null, err = null;
    const saved = globalThis.fetch;
    globalThis.fetch = s.fetch;
    try { out = await (req.kind === "text" ? router.generate(req, ctx) : router.edit(req, ctx)); } catch (e) { err = String((e && e.message) || e); ERRORS.push(err); } finally { globalThis.fetch = saved; }
    const sub = s.submits[0] || null;
    return { s, out, err, sub, body: (sub && sub.body) || {} };
}

async function comfyRouter() {
    const V = R.providers.comfyrouter;
    const e = (extra) => editReq(V, "comfyrouter", extra);
    const t = (extra) => textReq(V, "comfyrouter", extra);
    await section("1a. Comfy Router: the variant", async () => {
        check("a comfyrouter variant on bfl/flux-3.1-image, an edit route, after bfl (the default stays bfl)", V && V.model === "bfl/flux-3.1-image" && V.input === "edit" && R.default === "bfl" && R.providerIds.indexOf("comfyrouter") > 0, short(V && { model: V.model, ids: R.providerIds }));
        check("options as BFL's own variant: schema flux31, accepts safety / grounding / mode / mask, 10 pictures, boxes flux3", eq(V.options, BFL.options), short(V.options));
        check("the rows as BFL's own: Mode (quality), Send the mask (on), Safety tolerance 0..4 (2), Grounding off / auto / force (off)", eq(V.settings, BFL.settings) && eq(V.text.settings, BFL.text.settings), short(V.settings.map((s) => s.key)));
        check("Generate new: the same model, sizes 1024 / 2048 / 4096, the reference layers go along", V.text.model === V.model && eq(V.text.sizes, [1024, 2048, 4096]) && V.text.refs && V.text.refs.model === null, short(V.text));
        check("the note opens with the Router sentence, says it has not run live and where the pictures go", /^Runs on Comfy Router \(api\.comfy\.org\) with the Comfy Cloud key, billed in Comfy credits, no paid plan needed; not run against the live API yet\./.test(V.note) && /passes them to Black Forest Labs/.test(V.note), short(V.note.slice(0, 160)));
        check("the description says Also on Comfy Router", /Also on (?:[^\n]*?\b)?Comfy Router\./.test(R.description), R.description.slice(-120));
    });
    await section("1b. Comfy Router: an edit with the mask", async () => {
        let x = await runRouter(e({ references: [REF[0]], original: 0 }));
        check("one submit to /v2/models/bfl/flux-3.1-image/requests, every call one the fake plays", !x.err && x.s.submits.length === 1 && x.sub.url === `${RAPI}/v2/models/bfl/flux-3.1-image/requests` && !x.s.strays.length, x.err || short(x.s.calls));
        check("the body: prompt, images, mask, aspect_ratio, resolution, mode, safety_tolerance, grounding, output_format and nothing else",
            eq(keysOf(x.body), ["aspect_ratio", "grounding", "images", "mask", "mode", "output_format", "prompt", "resolution", "safety_tolerance"]), short(keysOf(x.body)));
        check("images: the crop, then the reference, plain base64", x.body.images.length === 2 && tagOf(b64Buf(x.body.images[0])) === "CROP" && tagOf(b64Buf(x.body.images[1])) === "REF0", short(x.body.images.map((s) => tagOf(b64Buf(s)))));
        const bad = notHard(b64Buf(x.body.mask));
        check("the mask: black and white, white where the stitch repaints (its feathered band from 13 of 255 up), every pixel", bad === null, bad);
        check("aspect_ratio match_first_image, resolution 1k (a tier, never auto: the Router refuses it), mode quality, safety 2, grounding off, png",
            x.body.aspect_ratio === "match_first_image" && x.body.resolution === "1k" && x.body.mode === "quality" && x.body.safety_tolerance === 2 && x.body.grounding === "off" && x.body.output_format === "png", short({ ...x.body, images: undefined, mask: undefined }));
        check("the body holds against the Router's 3.1 schema", !routerProblems(x.body).length, short(routerProblems(x.body)));
        check("the answer: the sample downloaded, the seed it names, fit stretch and the shape for the stitch, the expanded prompt",
            !x.err && Buffer.compare(Buffer.from(x.out.bytes), RESULT) === 0 && x.out.seed === 2784347701 && x.out.info.fit === "stretch" && x.out.info.aspect === "match_first_image" && x.out.info.expanded_prompt === "expanded", x.err || short(x.out && x.out.info));
        x = await runRouter(e({ width: 2048, height: 1536 }));
        check("a 2048 x 1536 crop asks for 2k, a 4096 x 4096 one for 4k", x.body.resolution === "2k" && (await runRouter(e({ width: 4096, height: 4096 }))).body.resolution === "4k", x.body.resolution);
        x = await runRouter(e({ references: REF.slice(0, 8) }));
        check("the crop, eight references and the mask go (nine pictures)", !x.err && x.body.images.length === 9 && "mask" in x.body && !routerProblems(x.body).length, x.err || String(x.body.images && x.body.images.length));
        x = await runRouter(e({ references: REF.slice(0, 9) }));
        check("nine references beside the mask are refused before any call, naming the switch", /takes at most 9 pictures with the mask; this run has 10: .*turn Send the mask off/.test(x.err || "") && x.s.calls.length === 0, x.err);
        const lay = refsLib.checkLayout(router.layout(e({ references: [REF[0]] })), e({ references: [REF[0]] }));
        check("layout: the crop images[0], the reference images[1], the mask in its own field, nine at most", eq(lay.pictures.map((p) => [p.role, p.field, p.n]), [["crop", "images[0]", 1], ["reference", "images[1]", 2], ["mask", "mask", null]]) && lay.max === 9, short(lay));
    });
    await section("1c. Comfy Router: the switches", async () => {
        const off = { ...defaults(V.settings), use_mask: false };
        let x = await runRouter(e({ params: off, references: REF.slice(0, 9) }));
        check("Send the mask off: no mask, ten pictures go", !x.err && !("mask" in x.body) && x.body.images.length === 10 && !routerProblems(x.body).length, x.err || short(keysOf(x.body)));
        x = await runRouter(e({ params: { ...defaults(V.settings), mode: "fast", grounding: "force", safety_tolerance: 9 } }));
        check("Mode fast, Grounding force, a safety of 9 held to 4", !x.err && x.body.mode === "fast" && x.body.grounding === "force" && x.body.safety_tolerance === 4 && !routerProblems(x.body).length, x.err || short({ m: x.body.mode, g: x.body.grounding, s: x.body.safety_tolerance }));
        x = await runRouter(e({ params: { ...defaults(V.settings), grounding: "sometimes" } }));
        check("an unknown grounding is refused before any call", /Grounding is auto, force or off/.test(x.err || "") && x.s.calls.length === 0, x.err);
    });
    await section("1d. Comfy Router: boxes and Generate new", async () => {
        const base = e({ references: [REF[0]] });
        const req = withBoxes(base, router.layout(base));
        let x = await runRouter(req);
        const bb = x.body.bounding_boxes || [];
        check("the boxes go as bounding_boxes in BFL's shape (0..1, [top, left, bottom, right]), the prompt keeps the caption without the rows",
            !x.err && bb.length === 5 && eq(bb[0], { id: "cat_1", from: "target", tgt_bbox: [0.4, 0.1, 0.9, 0.5], desc: "a ginger cat" }) && eq(bb[4], { id: "vase_1", from: "ref_image_1", src_bbox: [0.2, 0.2, 0.8, 0.8], tgt_bbox: [0.6, 0.3, 0.8, 0.4], desc: "the vase" })
            && x.body.prompt.startsWith("make the door red") && !x.body.prompt.includes("[{"), x.err || short(bb));
        check("a removed object's tgt_bbox is left out, not null (the Router's schema types it an array)", eq(bb[3], { id: "bin_1", from: "ref_image_0", src_bbox: [0.6, 0.6, 0.9, 0.8], desc: "a bin" }) && !routerProblems(x.body).length, short([bb[3], routerProblems(x.body)]));
        x = await runRouter(t());
        check("a new image: prompt, the nearest preset 16:9, 1k, mode, safety, grounding, png; no images, no mask",
            !x.err && eq(keysOf(x.body), ["aspect_ratio", "grounding", "mode", "output_format", "prompt", "resolution", "safety_tolerance"]) && x.body.aspect_ratio === "16:9" && x.body.resolution === "1k" && !routerProblems(x.body).length, x.err || short(x.body));
        x = await runRouter(t({ references: [REF[0], REF[1]], width: 2048, height: 2048 }));
        check("a new image with two reference layers: images [ref, ref], 1:1, 2k", !x.err && x.body.images.map((s) => tagOf(b64Buf(s))).join() === "REF0,REF1" && x.body.aspect_ratio === "1:1" && x.body.resolution === "2k" && !("mask" in x.body), x.err || short(keysOf(x.body)));
        const tb = withBoxes(t(), router.textLayout(t()), [BX[0]]);
        x = await runRouter(tb);
        check("a new image's box goes as { id, bbox, desc }", !x.err && eq(x.body.bounding_boxes, [{ id: "cat_1", bbox: [0.4, 0.1, 0.9, 0.5], desc: "a ginger cat" }]) && !routerProblems(x.body).length, x.err || short(x.body.bounding_boxes));
    });
    await section("1e. FLUX 3 Image on the Router is unchanged", async () => {
        const V3 = loadRecipe("flux3").providers.comfyrouter;
        const x = await runRouter(editReq(V3, "comfyrouter", { params: defaults(V3.settings) }));
        check("bfl/flux-3-image: no mask, mode or output_format, a boolean grounding", !x.err && x.sub.model === "bfl/flux-3-image" && eq(keysOf(x.body), ["aspect_ratio", "grounding", "images", "prompt", "resolution", "safety_tolerance"]) && x.body.grounding === true, x.err || short(keysOf(x.body)));
    });
}

// ---- 2. OpenRouter ----------------------------------------------------------------------------------------------------

const openrouter = require(path.join(PROV, "openrouter.js"));
const OKEY = "sk-or-v1-" + "0123456789abcdef".repeat(4);   // the shape of an OpenRouter key; never a real one
// black-forest-labs/flux-3-1-image's endpoint (GET /api/v1/images/models/black-forest-labs/flux-3-1-image/endpoints, 2026-12-10)
const OR_PARAMS = { resolution: ["1K", "1.5K", "2K", "2.5K", "3.5K", "4K"], aspect_ratio: ["21:9", "2:1", "16:9", "3:2", "7:5", "4:3", "5:4", "1:1", "4:5", "3:4", "5:7", "2:3", "9:16", "1:2", "9:21", "auto"], output_format: ["jpeg", "png"], quality: ["low", "high"] };
const OR_PASS = ["safety_tolerance", "grounding", "version", "bounding_boxes", "mask"];
/** Problems of an OpenRouter body against the endpoint's list. */
function orProblems(body) {
    const out = [];
    for (const [k, v] of Object.entries(body)) {
        if (["model", "prompt", "provider", "input_references"].includes(k)) continue;
        if (k === "n") { if (v !== 1) out.push(`n ${v}`); continue; }
        if (!OR_PARAMS[k]) out.push(`unknown field ${k}`);
        else if (!OR_PARAMS[k].includes(v)) out.push(`${k} ${short(v)} not in the list`);
    }
    if (body.model !== "black-forest-labs/flux-3-1-image") out.push(`model ${body.model}`);
    const refs = body.input_references || [];
    const opts = (body.provider && body.provider.options) || {};
    for (const slug of Object.keys(opts)) if (slug !== "black-forest-labs") out.push(`passthrough to ${slug}`);
    const bfl = opts["black-forest-labs"] || {};
    for (const k of Object.keys(bfl)) if (!OR_PASS.includes(k)) out.push(`passthrough ${k} not allowed`);
    if (refs.length > ("mask" in bfl ? 9 : 10)) out.push(`${refs.length} pictures${"mask" in bfl ? " beside the mask" : ""}`);
    if ("grounding" in bfl && !["off", "auto", "force"].includes(bfl.grounding)) out.push(`grounding ${bfl.grounding}`);
    if ("safety_tolerance" in bfl && !(Number.isInteger(bfl.safety_tolerance) && bfl.safety_tolerance >= 0 && bfl.safety_tolerance <= 4)) out.push(`safety ${bfl.safety_tolerance}`);
    if ("mask" in bfl && !/^[A-Za-z0-9+/]+=*$/.test(bfl.mask)) out.push("the mask is not plain base64");
    return out;
}
function fakeOpenRouter() {
    const calls = [], images = [];
    async function fetch(url, init = {}) {
        const method = String(init.method || "GET").toUpperCase();
        calls.push(`${method} ${url}`);
        const u = new URL(String(url));
        if (u.origin !== "https://openrouter.ai") return json(404, { error: { code: 404, message: "not played" } });
        if (u.pathname === "/api/v1/providers" && method === "GET") return json(200, { data: [{ slug: "black-forest-labs", headquarters: "DE", datacenters: ["DE"] }, { slug: "alibaba", headquarters: "CN", datacenters: ["CN"] }] });
        if (u.pathname === "/api/v1/images" && method === "POST") {
            images.push(JSON.parse(init.body));
            return json(200, { created: 1, data: [{ b64_json: RESULT.toString("base64"), media_type: "image/png" }], usage: { cost: 0.03 } });
        }
        return json(404, { error: { code: 404, message: "no route " + u.pathname } });
    }
    return { fetch, calls, images };
}
async function runOpenRouter(req) {
    const s = fakeOpenRouter();
    const ctx = { key: OKEY, fetch: s.fetch, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, resizePng, log: () => {}, sleep: async () => {} };
    let out = null, err = null;
    try { out = await (req.kind === "text" ? openrouter.generate(req, ctx) : openrouter.edit(req, ctx)); } catch (e) { err = String((e && e.message) || e); ERRORS.push(err); }
    const body = s.images[0] || {};
    const pass = (body.provider && body.provider.options && body.provider.options["black-forest-labs"]) || {};
    return { s, out, err, body, pass, refs: (body.input_references || []).map((r) => Buffer.from(String(r.image_url.url).replace(/^data:image\/png;base64,/, ""), "base64")) };
}

async function openRouter() {
    const V = R.providers.openrouter;
    const e = (extra) => editReq(V, "openrouter", { cropAspect: "4:3", ...extra });
    const t = (extra) => textReq(V, "openrouter", extra);
    await section("2a. OpenRouter: the variant", async () => {
        check("an openrouter variant on black-forest-labs/flux-3-1-image, an edit route (a fill would send the mask as a picture), before comfyrouter", V && V.model === "black-forest-labs/flux-3-1-image" && V.input === "edit" && R.providerIds.indexOf("openrouter") > 0 && R.providerIds.indexOf("openrouter") < R.providerIds.indexOf("comfyrouter"), short(V && { model: V.model, ids: R.providerIds }));
        const o = V.options;
        check("options: the endpoint's accepted keys only, its 15 presets, 1K / 2K / 4K by area, 10 pictures (9 with the mask), the passthrough of safety, grounding, mask and boxes to black-forest-labs",
            eq(o.accepts, ["resolution", "aspect_ratio", "quality", "output_format", "n"]) && o.accepts.every((k) => k === "n" || OR_PARAMS[k]) && eq(o.ratios, OR_PARAMS.aspect_ratio.filter((a) => a !== "auto")) && eq(o.tiers, { "1K": 1024, "2K": 2048, "4K": 4096 }) && o.tier_unit === "area"
            && o.max_images === 10 && o.max_with_mask === 9 && eq(o.passthrough, { "black-forest-labs": ["safety_tolerance", "grounding", "mask", "bounding_boxes"] }) && o.passthrough["black-forest-labs"].every((k) => OR_PASS.includes(k)) && o.boxes === "flux3" && o.box_field === "bfl" && eq(V.fixed, { output_format: "png" }), short(o));
        check("the rows as BFL's own variant (Mode, Send the mask, Safety, Grounding), the crop widened to the 15 presets", eq(V.settings, BFL.settings) && eq(V.text.settings, BFL.text.settings) && eq(V.limits.aspects, o.ratios), short(V.limits));
        check("the note: OpenRouter's opening, this model not run live, the mode mapping marked as an assumption", /^Runs on OpenRouter \(one key for many models\); the adapter has run against the live API with GPT Image 2\.5, this model not yet/.test(V.note) && /an assumption/.test(V.note), short(V.note.slice(0, 160)));
        check("the description says Also on OpenRouter", /Also on OpenRouter\./.test(R.description), R.description.slice(-120));
    });
    await section("2b. OpenRouter: an edit with the mask", async () => {
        let x = await runOpenRouter(e({ references: [REF[0]] }));
        check("one POST to /api/v1/images", !x.err && x.s.images.length === 1 && x.s.calls.some((c) => c === "POST https://openrouter.ai/api/v1/images"), x.err || short(x.s.calls));
        check("the body: model, prompt, input_references, resolution, aspect_ratio, quality, output_format, n, provider and nothing else", eq(keysOf(x.body), ["aspect_ratio", "input_references", "model", "n", "output_format", "prompt", "provider", "quality", "resolution"]), short(keysOf(x.body)));
        check("input_references: the crop, then the reference, as data URLs; the mask is no picture", x.refs.length === 2 && tagOf(x.refs[0]) === "CROP" && tagOf(x.refs[1]) === "REF0", short(x.refs.map(tagOf)));
        check("aspect_ratio the crop's preset 4:3, resolution 1K, quality high (Mode quality), png, n 1, the prompt as written", x.body.aspect_ratio === "4:3" && x.body.resolution === "1K" && x.body.quality === "high" && x.body.output_format === "png" && x.body.n === 1 && x.body.prompt === "make the door red", short({ ...x.body, input_references: undefined, provider: undefined }));
        check("provider.options[black-forest-labs]: safety_tolerance 2, grounding off, mask; the China hosts ignored", eq(keysOf(x.pass), ["grounding", "mask", "safety_tolerance"]) && x.pass.safety_tolerance === 2 && x.pass.grounding === "off" && eq(x.body.provider.ignore, ["alibaba", "baidu", "deepseek", "nex-agi", "streamlake", "tencent", "xiaomi"]), short({ ...x.pass, mask: undefined, ignore: x.body.provider.ignore }));
        const bad = notHard(b64Buf(x.pass.mask));
        check("the mask: plain base64, black and white, white where the stitch repaints, every pixel", bad === null, bad);
        check("the body holds against the endpoint's list", !orProblems(x.body).length, short(orProblems(x.body)));
        check("info: fit stretch (the preset's answer goes onto the crop), the mask in the passthrough", !x.err && x.out.info.fit === "stretch" && x.out.info.mask === "passthrough" && x.out.seed === null && Buffer.compare(Buffer.from(x.out.bytes), RESULT) === 0, x.err || short(x.out && x.out.info));
        x = await runOpenRouter(e({ cropAspect: null, width: 1000, height: 700 }));
        check("a crop off every preset still sends the nearest one (OpenRouter has no match_first_image, and 3.1's auto follows the prompt)", !x.err && x.body.aspect_ratio === "7:5" && x.out.info.fit === "stretch", x.err || x.body.aspect_ratio);
        x = await runOpenRouter(e({ width: 2048, height: 1536 }));
        const y = await runOpenRouter(e({ width: 4096, height: 3072, image: tagPng(4096, 3072, "CROP") }));
        check("a 2048 x 1536 crop asks for 2K, a 4096 x 3072 one for 4K (by area)", x.body.resolution === "2K" && y.body.resolution === "4K", short([x.body.resolution, y.body.resolution, y.err]));
        x = await runOpenRouter(e({ references: REF.slice(0, 8) }));
        check("the crop and eight references go beside the mask (nine pictures)", !x.err && x.refs.length === 9 && "mask" in x.pass && !orProblems(x.body).length, x.err || String(x.refs.length));
        x = await runOpenRouter(e({ references: REF.slice(0, 9) }));
        check("nine references beside the mask are refused before any call, naming the switch", /takes at most 9 pictures with the mask; this run has 10 .*turn Send the mask off/.test(x.err || "") && !x.s.images.length, x.err);
        const lay = refsLib.checkLayout(openrouter.layout(e({ references: [REF[0]] })), e({ references: [REF[0]] }));
        check("layout: the crop input_references[0], the reference [1], the mask in the passthrough (no number), nine at most", eq(lay.pictures.map((p) => [p.role, p.field, p.n]), [["crop", "input_references[0]", 1], ["reference", "input_references[1]", 2], ["mask", "provider.options.black-forest-labs.mask", null]]) && lay.max === 9, short(lay));
    });
    await section("2c. OpenRouter: the switches", async () => {
        const off = { ...defaults(V.settings, V.fixed), use_mask: false };
        let x = await runOpenRouter(e({ params: off, references: REF.slice(0, 9) }));
        check("Send the mask off: no mask in the passthrough, ten pictures go", !x.err && !("mask" in x.pass) && x.refs.length === 10 && !orProblems(x.body).length, x.err || short(keysOf(x.pass)));
        check("... and the layout's cap is ten again", openrouter.layout(e({ params: off })).max === 10);
        x = await runOpenRouter(e({ params: { ...defaults(V.settings, V.fixed), mode: "fast", grounding: "force", safety_tolerance: 9 } }));
        check("Mode fast goes as quality low, Grounding force, a safety of 9 held to 4", !x.err && x.body.quality === "low" && x.pass.grounding === "force" && x.pass.safety_tolerance === 4, x.err || short({ q: x.body.quality, ...x.pass, mask: undefined }));
        x = await runOpenRouter(e({ params: { ...defaults(V.settings, V.fixed), grounding: true } }));
        check("a switch from an agent: grounding true reads as auto", !x.err && x.pass.grounding === "auto", x.err || x.pass.grounding);
        x = await runOpenRouter(e({ params: { ...defaults(V.settings, V.fixed), grounding: "sometimes" } }));
        check("an unknown grounding is refused before the request", /Grounding is auto, force or off/.test(x.err || "") && !x.s.images.length, x.err);
        x = await runOpenRouter(e({ params: { ...defaults(V.settings, V.fixed), mode: "turbo" } }));
        check("an unknown mode is refused before the request", /Mode is quality or fast, not "turbo"/.test(x.err || "") && !x.s.images.length, x.err);
        x = await runOpenRouter(e({ params: { ...defaults(V.settings, V.fixed), use_mask: "maybe" } }));
        check("a Send the mask that is no switch is refused before the request", /Send the mask is on or off/.test(x.err || "") && !x.s.images.length, x.err);
    });
    await section("2d. OpenRouter: boxes and Generate new", async () => {
        const base = e({ references: [REF[0]] });
        const req = withBoxes(base, openrouter.layout(base));
        let x = await runOpenRouter(req);
        const bb = x.pass.bounding_boxes || [];
        check("the boxes go in the passthrough's bounding_boxes in BFL's shape (a removal's tgt_bbox null, as BFL's own API), the prompt keeps the caption alone",
            !x.err && bb.length === 5 && eq(bb[0], { id: "cat_1", from: "target", tgt_bbox: [0.4, 0.1, 0.9, 0.5], desc: "a ginger cat" }) && eq(bb[3], { id: "bin_1", from: "ref_image_0", src_bbox: [0.6, 0.6, 0.9, 0.8], tgt_bbox: null, desc: "a bin" })
            && eq(bb[4], { id: "vase_1", from: "ref_image_1", src_bbox: [0.2, 0.2, 0.8, 0.8], tgt_bbox: [0.6, 0.3, 0.8, 0.4], desc: "the vase" }) && x.body.prompt.startsWith("make the door red") && !x.body.prompt.includes("[{") && !orProblems(x.body).length, x.err || short(bb));
        x = await runOpenRouter(t());
        check("a new image: the nearest preset 16:9, 1K, quality high, png, n 1, safety and grounding in the passthrough; no pictures, no mask",
            !x.err && eq(keysOf(x.body), ["aspect_ratio", "model", "n", "output_format", "prompt", "provider", "quality", "resolution"]) && x.body.aspect_ratio === "16:9" && x.body.resolution === "1K" && eq(keysOf(x.pass), ["grounding", "safety_tolerance"]) && !orProblems(x.body).length, x.err || short(x.body));
        x = await runOpenRouter(t({ references: [REF[0], REF[1]], width: 2048, height: 2048, mask: MASK }));
        check("a new image with two reference layers: input_references [ref, ref], 1:1, 2K, and no mask even when one is handed in", !x.err && x.refs.map(tagOf).join() === "REF0,REF1" && x.body.aspect_ratio === "1:1" && x.body.resolution === "2K" && !("mask" in x.pass), x.err || short(keysOf(x.body)));
        const tb = withBoxes(t(), openrouter.textLayout(t()), [BX[0]]);
        x = await runOpenRouter(tb);
        check("a new image's box goes as { id, bbox, desc }", !x.err && eq(x.pass.bounding_boxes, [{ id: "cat_1", bbox: [0.4, 0.1, 0.9, 0.5], desc: "a ginger cat" }]), x.err || short(x.pass.bounding_boxes));
    });
    await section("2e. FLUX 3 Image on OpenRouter is unchanged", async () => {
        const V3 = loadRecipe("flux3").providers.openrouter;
        const x = await runOpenRouter(editReq(V3, "openrouter", { cropAspect: "4:3", params: defaults(V3.settings, V3.fixed) }));
        check("black-forest-labs/flux-3-image: no quality, no mask or grounding in the passthrough", !x.err && !("quality" in x.body) && eq(keysOf(x.pass), ["safety_tolerance"]), x.err || short(keysOf(x.body)));
    });
}

// ---- 3. WaveSpeedAI ---------------------------------------------------------------------------------------------------

const wavespeed = require(path.join(PROV, "wavespeed.js"));
const WKEY = "ws-" + "0123456789abcdef".repeat(4);   // a stand-in key
// black-forest-labs/flux-3.1-image/edit and /text-to-image (WaveSpeed's model pages, read 2026-12-10)
const WS_PRESETS = ["21:9", "2:1", "16:9", "3:2", "7:5", "4:3", "5:4", "1:1", "4:5", "3:4", "5:7", "2:3", "9:16", "1:2"];
const WS_EDIT = ["prompt", "images", "mask_image", "bounding_boxes", "aspect_ratio", "resolution", "mode", "output_format"];
const WS_TEXT = ["prompt", "bounding_boxes", "aspect_ratio", "resolution", "mode", "output_format"];
/** Problems of a WaveSpeed input against the route's documented fields. */
function wsProblems(model, input) {
    const edit = model === "black-forest-labs/flux-3.1-image/edit";
    const out = [];
    for (const k of Object.keys(input)) if (!(edit ? WS_EDIT : WS_TEXT).includes(k)) out.push(`unknown field ${k}`);
    if (!String(input.prompt || "").trim()) out.push("no prompt");
    if ("aspect_ratio" in input && !WS_PRESETS.includes(input.aspect_ratio)) out.push(`aspect_ratio ${input.aspect_ratio}`);
    if ("aspect_ratio" in input && "mask_image" in input) out.push("aspect_ratio beside a mask");
    if ("resolution" in input && !["1k", "2k", "4k"].includes(input.resolution)) out.push(`resolution ${input.resolution}`);
    if ("mode" in input && !["quality", "fast"].includes(input.mode)) out.push(`mode ${input.mode}`);
    if ("output_format" in input && !["jpeg", "png"].includes(input.output_format)) out.push(`output_format ${input.output_format}`);
    if (edit && !(Array.isArray(input.images) && input.images.length >= 1)) out.push("no images");
    if (edit && (input.images || []).length > ("mask_image" in input ? 9 : 10)) out.push(`${input.images.length} images`);
    for (const b of input.bounding_boxes || []) {
        const ks = Object.keys(b).filter((k) => !["id", "description", "box", "source_image", "source_box"].includes(k));
        if (ks.length) out.push(`box ${b.id}: ${ks.join(", ")}`);
        if (!edit && !b.box) out.push(`box ${b.id}: no box on a new image`);
        if (("source_image" in b) !== ("source_box" in b)) out.push(`box ${b.id}: source_image and source_box go together`);
        for (const r of [b.box, b.source_box].filter(Boolean)) if (!eq(keysOf(r), ["x_max", "x_min", "y_max", "y_min"]) || Object.values(r).some((v) => !(v >= 0 && v <= 1))) out.push(`box ${b.id}: ${short(r)}`);
    }
    return out;
}
function fakeWaveSpeed() {
    const calls = [], submits = [], files = new Map(), strays = [];
    async function fetch(url, init = {}) {
        const method = String(init.method || "GET").toUpperCase();
        calls.push(`${method} ${url}`);
        const u = new URL(String(url));
        if (u.origin === "https://api.wavespeed.ai" && u.pathname === "/api/v3/media/uploads" && method === "POST") {
            const name = JSON.parse(init.body).filename;
            return json(200, { code: 200, data: { download_url: `https://cdn.ws.test/${name}`, upload: { url: `https://up.ws.test/${name}`, method: "PUT" } } });
        }
        if (u.origin === "https://up.ws.test" && method === "PUT") {
            files.set(`https://cdn.ws.test${u.pathname}`, Buffer.from(init.body));
            return new Response("", { status: 200 });
        }
        if (u.origin === "https://api.wavespeed.ai" && /^\/api\/v3\/black-forest-labs\//.test(u.pathname) && method === "POST") {
            submits.push({ model: u.pathname.replace(/^\/api\/v3\//, ""), input: JSON.parse(init.body) });
            return json(200, { code: 200, data: { id: "p1", status: "created", urls: { get: "https://api.wavespeed.ai/api/v3/predictions/p1/result" } } });
        }
        if (u.origin === "https://api.wavespeed.ai" && u.pathname === "/api/v3/predictions/p1/result") return json(200, { code: 200, data: { id: "p1", status: "completed", outputs: ["https://cdn.ws.test/out.png"], timings: { inference: 900 } } });
        if (String(url) === "https://cdn.ws.test/out.png") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
        strays.push(`${method} ${url}`);
        return json(404, { message: "not played" });
    }
    return { fetch, calls, submits, files, strays };
}
async function runWaveSpeed(req) {
    const s = fakeWaveSpeed();
    const ctx = { key: WKEY, fetch: s.fetch, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, resizePng, log: () => {}, sleep: async () => {} };
    let out = null, err = null;
    try { out = await (req.kind === "text" ? wavespeed.generate(req, ctx) : wavespeed.edit(req, ctx)); } catch (e) { err = String((e && e.message) || e); ERRORS.push(err); }
    const sub = s.submits[0] || {};
    const input = sub.input || {};
    const file = (u) => s.files.get(u) || null;
    return { s, out, err, model: sub.model, input, file, images: (input.images || []).map(file) };
}

async function waveSpeed() {
    const V = R.providers.wavespeed;
    const e = (extra) => editReq(V, "wavespeed", { cropSize: [W, H], ...extra });
    const t = (extra) => textReq(V, "wavespeed", { model: V.text.model, ...extra });
    await section("3a. WaveSpeedAI: the variant", async () => {
        check("a wavespeed variant on black-forest-labs/flux-3.1-image/edit, after bfl and before openrouter", V && V.model === "black-forest-labs/flux-3.1-image/edit" && V.input === "edit" && R.providerIds.indexOf("wavespeed") > 0 && R.providerIds.indexOf("wavespeed") < R.providerIds.indexOf("openrouter"), short(V && { model: V.model, ids: R.providerIds }));
        const o = V.options;
        check("options: sizing flux31, WaveSpeed's 14 presets, 10 pictures, 256 px to 4 MP, the accepted keys alone, boxes in WaveSpeed's shape; the crop held to 4 MP",
            o.sizing === "flux31" && eq(o.aspect_ratios, WS_PRESETS) && o.max_images === 10 && o.min_side === 256 && o.max_pixels === 4000000 && eq(o.accepts, ["aspect_ratio", "resolution", "mode", "output_format", "bounding_boxes"]) && o.accepts.every((k) => WS_EDIT.includes(k)) && o.boxes === "flux3" && o.box_field === "wavespeed" && V.limits.pixels === 4000000, short(o));
        check("rows: Mode (quality) and Send the mask (on); no Safety, Grounding or prompt expansion (the route names none)", eq(V.settings.map((s) => [s.key, s.spec[1].default]), [["mode", "quality"], ["use_mask", true]]) && eq(V.text.settings.map((s) => s.key), ["mode"]), short(V.settings.map((s) => s.key)));
        check("Generate new: the text-to-image route, the reference layers to the edit route, sizes 1024 / 2048 / 4096", V.text.model === "black-forest-labs/flux-3.1-image/text-to-image" && V.text.refs.model === V.model && eq(V.text.sizes, [1024, 2048, 4096]), short(V.text));
        check("the note opens as WaveSpeed's do and says it has not run live", /^Runs on WaveSpeedAI; written from WaveSpeed's docs and model pages \(2026-12-10\), not run against the live API yet\./.test(V.note), V.note.slice(0, 140));
        check("the description says Also on WaveSpeedAI", /Also on WaveSpeedAI\./.test(R.description));
    });
    await section("3b. WaveSpeedAI: an edit with the mask", async () => {
        let x = await runWaveSpeed(e({ references: [REF[0]] }));
        check("the crop, the reference and the mask uploaded, one submit to black-forest-labs/flux-3.1-image/edit, every call one the fake plays", !x.err && x.model === "black-forest-labs/flux-3.1-image/edit" && x.s.files.size === 3 && !x.s.strays.length, x.err || short(x.s.calls));
        check("the input: prompt, images, mask_image, resolution, mode, output_format and nothing else (no aspect_ratio beside the mask, no seed)", eq(keysOf(x.input), ["images", "mask_image", "mode", "output_format", "prompt", "resolution"]), short(keysOf(x.input)));
        check("images: the crop's URL, then the reference's", x.images.length === 2 && tagOf(x.images[0]) === "CROP" && tagOf(x.images[1]) === "REF0", short(x.input.images));
        const bad = notHard(x.file(x.input.mask_image));
        check("mask_image: black and white, white where the stitch repaints, at the crop's size, every pixel", bad === null, bad);
        check("resolution 1k, mode quality, png; info fit stretch, the mask named", x.input.resolution === "1k" && x.input.mode === "quality" && x.input.output_format === "png" && x.out.info.fit === "stretch" && x.out.info.mask === "mask_image" && x.out.seed === undefined, short({ ...x.input, images: undefined, mask_image: undefined, info: x.out && x.out.info }));
        check("the input holds against the route's fields", !wsProblems(x.model, x.input).length, short(wsProblems(x.model, x.input)));
        x = await runWaveSpeed(e({ cropSize: [4096, 3072] }));
        const y = await runWaveSpeed(e({ cropSize: [2048, 1536] }));
        const z = await runWaveSpeed(e({ cropSize: ["huge", 3] }));
        check("the tier follows the selection's own size (a 4096 x 3072 selection held to a 4 MP crop asks for 4k, 2048 x 1536 for 2k); a size that is no number falls back to the crop's", x.input.resolution === "4k" && y.input.resolution === "2k" && z.input.resolution === "1k", short([x.input.resolution, y.input.resolution, z.input.resolution]));
        x = await runWaveSpeed(e({ references: [tagPng(3000, 3000, "BIG")] }));
        const big = x.images[1] ? sizeOf(x.images[1]) : null;
        check("a 9 MP reference layer is scaled to 4 MP before its upload", !x.err && big && big[0] * big[1] <= 4000000 && tagOf(x.images[1]) === "BIG", x.err || short(big));
        x = await runWaveSpeed(e({ references: REF.slice(0, 8) }));
        check("the crop and eight references go beside the mask (nine pictures)", !x.err && x.images.length === 9 && "mask_image" in x.input && !wsProblems(x.model, x.input).length, x.err || String(x.images.length));
        x = await runWaveSpeed(e({ references: REF.slice(0, 9) }));
        check("nine references beside the mask are refused before any upload, naming the switch", /takes at most 9 pictures with the mask; this run has 10: .*turn Send the mask off/.test(x.err || "") && !x.s.calls.length, x.err);
        const lay = refsLib.checkLayout(wavespeed.layout(e({ references: [REF[0]] })), e({ references: [REF[0]] }));
        check("layout: images[0] the crop, images[1] the reference, the mask in mask_image, nine at most", eq(lay.pictures.map((p) => [p.role, p.field, p.n]), [["crop", "images[0]", 1], ["reference", "images[1]", 2], ["mask", "mask_image", null]]) && lay.max === 9, short(lay));
        x = await runWaveSpeed(e({ prompt: "   " }));
        check("a blank prompt is refused before any upload", /needs a prompt/.test(x.err || "") && !x.s.calls.length, x.err);
    });
    await section("3c. WaveSpeedAI: the switches", async () => {
        const off = { ...defaults(V.settings), use_mask: false };
        let x = await runWaveSpeed(e({ params: off, references: REF.slice(0, 9) }));
        check("Send the mask off: no mask_image, ten pictures, still no aspect_ratio (the route follows image 1)", !x.err && !("mask_image" in x.input) && x.images.length === 10 && !("aspect_ratio" in x.input) && !wsProblems(x.model, x.input).length, x.err || short(keysOf(x.input)));
        check("... and the layout's cap is ten again", wavespeed.layout(e({ params: off })).max === 10);
        x = await runWaveSpeed(e({ params: { ...defaults(V.settings), mode: "fast" } }));
        check("Mode fast", !x.err && x.input.mode === "fast", x.err || x.input.mode);
        x = await runWaveSpeed(e({ params: { ...defaults(V.settings), mode: "turbo" } }));
        check("an unknown mode is refused before the submit", /Mode is quality or fast, not "turbo"/.test(x.err || "") && !x.s.submits.length, x.err);
        x = await runWaveSpeed(e({ params: { ...defaults(V.settings), use_mask: "maybe" } }));
        check("a Send the mask that is no switch is refused before any upload", /Send the mask is on or off/.test(x.err || "") && !x.s.calls.length, x.err);
    });
    await section("3d. WaveSpeedAI: boxes and Generate new", async () => {
        const base = e({ references: [REF[0]] });
        const req = withBoxes(base, wavespeed.layout(base));
        let x = await runWaveSpeed(req);
        const bb = x.input.bounding_boxes || [];
        const xy = (l, tp, r, b) => ({ x_min: l, y_min: tp, x_max: r, y_max: b });
        check("the boxes go as bounding_boxes in WaveSpeed's shape: a new object box alone, a kept one source_image 1 with its box twice",
            !x.err && bb.length === 5 && eq(bb[0], { id: "cat_1", description: "a ginger cat", box: xy(0.1, 0.4, 0.5, 0.9) }) && eq(bb[1], { id: "door_1", description: "the door", box: xy(0, 0, 0.2, 0.5), source_image: 1, source_box: xy(0, 0, 0.2, 0.5) }), x.err || short(bb.slice(0, 2)));
        check("a moved one its new box beside the old, a removed one source alone (no box), one from a reference source_image 2",
            eq(bb[2], { id: "lamp_1", description: "the lamp", box: xy(0.7, 0.1, 0.9, 0.3), source_image: 1, source_box: xy(0.4, 0.1, 0.6, 0.3) }) && eq(bb[3], { id: "bin_1", description: "a bin", source_image: 1, source_box: xy(0.6, 0.6, 0.8, 0.9) })
            && eq(bb[4], { id: "vase_1", description: "the vase", box: xy(0.3, 0.6, 0.4, 0.8), source_image: 2, source_box: xy(0.2, 0.2, 0.8, 0.8) }) && !wsProblems(x.model, x.input).length, short(bb.slice(2)));
        check("the prompt keeps the caption without the rows", x.input.prompt.startsWith("make the door red") && !x.input.prompt.includes("[{"), x.input.prompt.slice(0, 200));
        x = await runWaveSpeed(t());
        check("a new image: black-forest-labs/flux-3.1-image/text-to-image with prompt, the nearest preset 16:9, 1k, mode, png and nothing else",
            !x.err && x.model === "black-forest-labs/flux-3.1-image/text-to-image" && eq(keysOf(x.input), ["aspect_ratio", "mode", "output_format", "prompt", "resolution"]) && x.input.aspect_ratio === "16:9" && x.input.resolution === "1k" && !wsProblems(x.model, x.input).length, x.err || short(x.input));
        x = await runWaveSpeed(t({ width: 4096, height: 1024, aspect: "4:1" }));
        check("a 4:1 new image gets the nearest of WaveSpeed's presets (21:9) and 2k by its area", !x.err && x.input.aspect_ratio === "21:9" && x.input.resolution === "2k", x.err || short(x.input));
        x = await runWaveSpeed(t({ model: V.text.refs.model, references: [REF[0], REF[1]], width: 2048, height: 2048, mask: MASK }));
        check("a new image with two reference layers: the edit route, images [ref, ref], 1:1, 2k, no mask", !x.err && x.model === V.model && x.images.map(tagOf).join() === "REF0,REF1" && x.input.aspect_ratio === "1:1" && x.input.resolution === "2k" && !("mask_image" in x.input) && !wsProblems(x.model, x.input).length, x.err || short(keysOf(x.input)));
        const tb = withBoxes(t(), wavespeed.textLayout(t()), [BX[0]]);
        x = await runWaveSpeed(tb);
        check("a new image's box goes as { id, description, box }", !x.err && eq(x.input.bounding_boxes, [{ id: "cat_1", description: "a ginger cat", box: xy(0.1, 0.4, 0.5, 0.9) }]) && !wsProblems(x.model, x.input).length, x.err || short(x.input.bounding_boxes));
    });
    await section("3e. FLUX 3 Image on WaveSpeed is unchanged", async () => {
        const V3 = loadRecipe("flux3").providers.wavespeed;
        const x = await runWaveSpeed(editReq(V3, "wavespeed", { cropAspect: "4:3", params: defaults(V3.settings) }));
        check("black-forest-labs/flux-3/image-edit: no mask, mode or boxes field, the crop's preset 4:3", !x.err && x.model === "black-forest-labs/flux-3/image-edit" && eq(keysOf(x.input), ["aspect_ratio", "enable_prompt_expansion", "images", "output_format", "prompt", "resolution"]) && x.input.aspect_ratio === "4:3", x.err || short(keysOf(x.input)));
    });
}

// ---- 4. Oxen.ai -------------------------------------------------------------------------------------------------------

const oxen = require(path.join(PROV, "oxen.js"));
const XKEY = "oxn_" + "0123456789abcdef".repeat(2);   // a stand-in for a real key (a "test-" key goes only to a loopback mock)
const XSCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "oxen", "flux-3-1-image.json"), "utf8")).request_schema;
/** Problems of an Oxen body against flux-3-1-image's request_schema (its enums, its fields, nothing hub-only). */
function oxProblems(body) {
    const out = [];
    const { model, response_format, ...rest } = body;
    if (model !== "flux-3-1-image") out.push(`model ${model}`);
    if (response_format !== "b64_json") out.push(`response_format ${response_format}`);
    for (const [k, v] of Object.entries(rest)) {
        const s = XSCHEMA.properties[k];
        if (!s) { out.push(`unknown field ${k}`); continue; }
        if (s["x-hub-only"]) out.push(`${k} is hub-only`);
        if (s.enum && !s.enum.includes(v)) out.push(`${k} ${short(v)} not in ${short(s.enum)}`);
        if (s.type === "array" && (!Array.isArray(v) || (s.maxItems != null && v.length > s.maxItems))) out.push(`${k} ${Array.isArray(v) ? v.length + " items" : "not an array"}`);
        if (s.format === "uri" && typeof v === "string" && !/^data:image\/(png|jpeg);base64,/.test(v)) out.push(`${k} not a data URL`);
    }
    if ("mask" in rest && rest.aspect_ratio !== "match_first_image") out.push("aspect_ratio beside a mask is locked to match_first_image");
    if ("mask" in rest && (rest.input_image || []).length > 9) out.push("more than nine pictures beside a mask");
    return out;
}
const fromData = (u) => Buffer.from(String(u).replace(/^data:[^,]*,/, ""), "base64");
async function runOxen(req) {
    const calls = [], bodies = [];
    const fetch = async (url, init = {}) => {
        calls.push(`${String(init.method || "GET").toUpperCase()} ${url}`);
        if (String(url).startsWith("https://hub.oxen.ai/api/ai/images/")) {
            bodies.push(JSON.parse(init.body));
            return json(200, { model: "flux-3-1-image", created: 1, images: [{ b64_json: RESULT.toString("base64") }] });
        }
        return json(404, { error: { message: "not played" } });
    };
    const ctx = { key: XKEY, fetch, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, resizePng, log: () => {}, sleep: async () => {} };
    let out = null, err = null;
    try { out = await (req.kind === "text" ? oxen.generate(req, ctx) : oxen.edit(req, ctx)); } catch (e) { err = String((e && e.message) || e); ERRORS.push(err); }
    const body = bodies[0] || {};
    return { calls, out, err, body, images: (body.input_image || []).map(fromData) };
}

async function oxenAi() {
    const V = R.providers.oxen;
    const e = (extra) => editReq(V, "oxen", extra);
    const t = (extra) => textReq(V, "oxen", extra);
    await section("4a. Oxen.ai: the variant", async () => {
        check("an oxen variant on flux-3-1-image, an edit route, last", V && V.model === "flux-3-1-image" && V.input === "edit" && R.providerIds[R.providerIds.length - 1] === "oxen", short(V && { model: V.model, ids: R.providerIds }));
        const o = V.options;
        check("options: sizing flux31, the schema's fields alone, its 15 presets, 10 pictures, the prompt as written, BFL's 256 px to 16 MP, the boxes in the prompt (no field)",
            o.sizing === "flux31" && eq(o.accepts, ["aspect_ratio", "resolution", "mode", "safety_tolerance", "grounding", "output_format"]) && o.accepts.every((k) => XSCHEMA.properties[k] && !XSCHEMA.properties[k]["x-hub-only"]) && eq(o.ratios, XSCHEMA.properties.aspect_ratio.enum.filter((a) => /:/.test(a)))
            && o.max_images === 10 && o.prompt === "as_written" && o.min_side === 256 && o.max_pixels === 16000000 && o.boxes === "flux3" && !o.box_field && !o.schema, short(o));
        check("the rows as BFL's own variant (Mode, Send the mask, Safety 0..4, Grounding off / auto / force)", eq(V.settings, BFL.settings) && eq(V.text.settings, BFL.text.settings), short(V.settings.map((s) => s.key)));
        check("the note opens as Oxen's do, says it has not run live and where the pictures go", /^Runs on Oxen\.ai \(one key for many models\); not run against the live API yet \(written from Oxen's docs and model list, 2026-12-10\)\./.test(V.note) && /The pictures go inline \(data URLs, which Oxen's docs allow but do not recommend for production\) in the request to Oxen\.ai/.test(V.note), V.note.slice(0, 140));
        check("the description says Also on Oxen.ai", /Also on Oxen\.ai\./.test(R.description));
    });
    await section("4b. Oxen.ai: an edit with the mask", async () => {
        let x = await runOxen(e({ references: [REF[0]] }));
        check("one POST to hub.oxen.ai/api/ai/images/edit", !x.err && eq(x.calls, ["POST https://hub.oxen.ai/api/ai/images/edit"]), x.err || short(x.calls));
        check("the body: model, prompt, input_image, mask, aspect_ratio, resolution, mode, safety_tolerance, grounding, output_format, response_format and nothing else (no lock_unmasked, no seed)",
            eq(keysOf(x.body), ["aspect_ratio", "grounding", "input_image", "mask", "mode", "model", "output_format", "prompt", "resolution", "response_format", "safety_tolerance"]), short(keysOf(x.body)));
        check("input_image: the crop, then the reference, as data URLs; the prompt as written", x.images.length === 2 && tagOf(x.images[0]) === "CROP" && tagOf(x.images[1]) === "REF0" && x.body.prompt === "make the door red", short(x.images.map(tagOf)));
        const bad = notHard(fromData(x.body.mask));
        check("mask: a PNG data URL, black and white, white where the stitch repaints, every pixel", /^data:image\/png;base64,/.test(x.body.mask) && bad === null, bad);
        check("aspect_ratio match_first_image, resolution 1MP, mode quality, safety 2, grounding off, png; info fit stretch, the mask named",
            x.body.aspect_ratio === "match_first_image" && x.body.resolution === "1MP" && x.body.mode === "quality" && x.body.safety_tolerance === 2 && x.body.grounding === "off" && x.body.output_format === "png" && x.out.info.fit === "stretch" && x.out.info.mask === "mask" && x.out.seed === null, short({ ...x.body, input_image: undefined, mask: undefined, info: x.out && x.out.info }));
        check("the body holds against flux-3-1-image's request_schema", !oxProblems(x.body).length, short(oxProblems(x.body)));
        const tiers = [];
        for (const [w, h] of [[1024, 1024], [1300, 1000], [1600, 1200], [2048, 2048], [2900, 2900], [3500, 3500], [3900, 3900]]) tiers.push((await runOxen(e({ width: w, height: h, image: tagPng(w, h, "CROP"), mask: greyPng(16, 16, () => 255) }))).body.resolution);
        check("the tier: the smallest megapixel tier (of 1024 x 1024) that holds the crop, 15 % slack", eq(tiers, ["1MP", "2MP", "2MP", "4MP", "8MP", "12MP", "16MP"]), short(tiers));
        x = await runOxen(e({ width: 5000, height: 4000, image: tagPng(5000, 4000, "CROP") }));
        check("a crop above BFL's 16 MP is refused before any request", /crop/.test(x.err || "") && !x.calls.length, x.err);
        x = await runOxen(e({ references: REF.slice(0, 8) }));
        check("the crop and eight references go beside the mask (nine pictures)", !x.err && x.images.length === 9 && "mask" in x.body && !oxProblems(x.body).length, x.err || String(x.images.length));
        x = await runOxen(e({ references: REF.slice(0, 9) }));
        check("nine references beside the mask are refused before any request, naming the switch", /takes at most 9 pictures with the mask; this run has 10 .*turn Send the mask off/.test(x.err || "") && !x.calls.length, x.err);
        const lay = refsLib.checkLayout(oxen.layout(e({ references: [REF[0]] })), e({ references: [REF[0]] }));
        check("layout: input_image[0] the crop, [1] the reference, the mask in mask, nine at most", eq(lay.pictures.map((p) => [p.role, p.field, p.n]), [["crop", "input_image[0]", 1], ["reference", "input_image[1]", 2], ["mask", "mask", null]]) && lay.max === 9, short(lay));
    });
    await section("4c. Oxen.ai: the switches", async () => {
        const off = { ...defaults(V.settings), use_mask: false };
        let x = await runOxen(e({ params: off, references: REF.slice(0, 9) }));
        check("Send the mask off: no mask, ten pictures, still match_first_image", !x.err && !("mask" in x.body) && x.images.length === 10 && x.body.aspect_ratio === "match_first_image" && !oxProblems(x.body).length, x.err || short(keysOf(x.body)));
        check("... and the layout's cap is ten again", oxen.layout(e({ params: off })).max === 10);
        x = await runOxen(e({ params: { ...defaults(V.settings), mode: "fast", grounding: "force", safety_tolerance: 9 } }));
        check("Mode fast, Grounding force, a safety of 9 held to 4", !x.err && x.body.mode === "fast" && x.body.grounding === "force" && x.body.safety_tolerance === 4 && !oxProblems(x.body).length, x.err || short({ m: x.body.mode, g: x.body.grounding, s: x.body.safety_tolerance }));
        x = await runOxen(e({ params: { ...defaults(V.settings), grounding: true } }));
        check("a switch from an agent: grounding true reads as auto", !x.err && x.body.grounding === "auto", x.err || x.body.grounding);
        for (const [k, v, re] of [["grounding", "sometimes", /Grounding is auto, force or off/], ["mode", "turbo", /Mode is quality or fast, not "turbo"/], ["use_mask", "maybe", /Send the mask is on or off/]]) {
            x = await runOxen(e({ params: { ...defaults(V.settings), [k]: v } }));
            check(`an unknown ${k} is refused before any request`, re.test(x.err || "") && !x.calls.length, x.err);
        }
    });
    await section("4d. Oxen.ai: boxes and Generate new", async () => {
        const base = e({ references: [REF[0]] });
        const req = withBoxes(base, oxen.layout(base));
        let x = await runOxen(req);
        check("the boxes stay in the prompt (the schema's flux format), no bounding_boxes field", !x.err && !("bounding_boxes" in x.body) && x.body.prompt.startsWith("make the door red") && /cat_1/.test(x.body.prompt) && /bin_1/.test(x.body.prompt) && !oxProblems(x.body).length && !req.boundingBoxes, x.err || x.body.prompt.slice(0, 300));
        x = await runOxen(t());
        check("a new image: /images/generate with prompt, the nearest preset 16:9, 1MP, mode, safety, grounding, png; no pictures, no mask",
            !x.err && eq(x.calls, ["POST https://hub.oxen.ai/api/ai/images/generate"]) && eq(keysOf(x.body), ["aspect_ratio", "grounding", "mode", "model", "output_format", "prompt", "resolution", "response_format", "safety_tolerance"]) && x.body.aspect_ratio === "16:9" && x.body.resolution === "1MP" && !oxProblems(x.body).length, x.err || short(x.body));
        x = await runOxen(t({ width: 4096, height: 4096, aspect: "1:1" }));
        check("a 4096 x 4096 new image asks for 16MP at 1:1", !x.err && x.body.resolution === "16MP" && x.body.aspect_ratio === "1:1", x.err || short(x.body));
        x = await runOxen(t({ references: [REF[0], REF[1]], width: 2048, height: 2048, mask: MASK }));
        check("a new image with two reference layers: /images/edit, input_image [ref, ref], 1:1, 4MP, no mask", !x.err && eq(x.calls, ["POST https://hub.oxen.ai/api/ai/images/edit"]) && x.images.map(tagOf).join() === "REF0,REF1" && x.body.aspect_ratio === "1:1" && x.body.resolution === "4MP" && !("mask" in x.body) && !oxProblems(x.body).length, x.err || short(keysOf(x.body)));
    });
    await section("4e. FLUX 3 Image on Oxen is unchanged", async () => {
        const V3 = loadRecipe("flux3").providers.oxen;
        const x = await runOxen(editReq(V3, "oxen", { cropAspect: "4:3", params: defaults(V3.settings) }));
        check("flux-3-image: no mask or mode, a boolean grounding, a k tier, the crop's preset", !x.err && x.body.model === "flux-3-image" && !("mask" in x.body) && !("mode" in x.body) && x.body.grounding === true && x.body.resolution === "1k" && x.body.aspect_ratio === "4:3", x.err || short({ ...x.body, input_image: undefined }));
    });
}

// ---- 5. fal (F5) ------------------------------------------------------------------------------------------------------

const fal = require(path.join(PROV, "fal.js"));
const FKEY = "fal-" + "0123456789abcdef".repeat(2);
/** fal's input schema of a stored FLUX 3.1 route (tools/refs/fal), and the problems of an input against it. */
function falSchema(route) {
    const d = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "fal", `blackforestlabs_flux-3.1_${route.replace("/", "_")}.json`), "utf8"));
    const sc = d.components.schemas;
    return { input: sc[Object.keys(sc).find((k) => /Input$/.test(k))], all: sc };
}
function falProblems(model, input) {
    const m = /^blackforestlabs\/flux-3\.1\/((?:fast\/)?(?:edit-image|text-to-image))$/.exec(String(model || ""));
    if (!m) return [`route ${model}`];
    const { input: sch, all } = falSchema(m[1]);
    const out = [];
    for (const k of sch.required || []) if (!(k in input)) out.push(`missing ${k}`);
    for (const [k, v] of Object.entries(input)) {
        const d = sch.properties[k];
        if (!d) { out.push(`unknown ${k}`); continue; }
        if (d.enum && !d.enum.includes(v)) out.push(`${k} ${v}`);
        if (d.type === "integer" && (!Number.isInteger(v) || v < d.minimum || v > d.maximum)) out.push(`${k} ${v}`);
        if (d.type === "boolean" && typeof v !== "boolean") out.push(`${k} ${v}`);
        if (d.type === "array" && (!Array.isArray(v) || v.length > d.maxItems)) out.push(`${k} length`);
    }
    if (Array.isArray(input.bounding_boxes)) {
        const box = /edit/.test(m[1]) ? all.EditBoundingBox : all.BoundingBox;
        for (const b of input.bounding_boxes) {
            for (const k of box.required || []) if (!(k in b)) out.push(`box missing ${k}`);
            for (const k of Object.keys(b)) if (!(k in box.properties)) out.push(`box key ${k}`);
            if (b.label != null && !/^[A-Za-z][A-Za-z0-9_]*$/.test(b.label)) out.push(`label ${b.label}`);
            for (const k of ["box", "source_box", "target_box"]) if (b[k] && !["x_min", "y_min", "x_max", "y_max"].every((q) => typeof b[k][q] === "number" && b[k][q] >= 0 && b[k][q] <= 1)) out.push(`${k} ${JSON.stringify(b[k])}`);
        }
    }
    return out;
}
async function runFal(req) {
    let input = null, route = null;
    const calls = [];
    const fetch = async (url, init = {}) => {
        const u = new URL(String(url)), method = String(init.method || "GET").toUpperCase();
        calls.push(`${method} ${u.origin}${u.pathname}`);
        if (method === "POST" && u.hostname === "queue.fal.run") {
            input = JSON.parse(init.body); route = u.pathname.replace(/^\/+/, "");
            const base = `https://queue.fal.run${u.pathname}/requests/r1`;
            return json(200, { request_id: "r1", status: "IN_QUEUE", status_url: base + "/status", response_url: base });
        }
        if (u.hostname === "queue.fal.run" && u.pathname.endsWith("/status")) return json(200, { status: "COMPLETED" });
        if (u.hostname === "queue.fal.run") return json(200, { images: [{ url: "https://v3.fal.media/files/r1.png", content_type: "image/png", width: 8, height: 8 }] });
        if (u.hostname === "v3.fal.media") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
        return json(404, { message: "not played" });
    };
    const ctx = { key: FKEY, fetch, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, resizePng, log: () => {}, sleep: async () => {} };
    let out = null, err = null;
    try { out = await (req.kind === "text" ? fal.generate(req, ctx) : fal.edit(req, ctx)); } catch (e) { err = String((e && e.message) || e); ERRORS.push(err); }
    return { out, err, input: input || {}, route, calls };
}

async function falAi() {
    const V = R.providers.fal;
    const e = (extra) => editReq(V, "fal", extra);
    const t = (extra) => textReq(V, "fal", extra);
    await section("5a. fal: the variant", async () => {
        check("a fal variant on blackforestlabs/flux-3.1/edit-image (an edit, no mask), right after bfl", V && V.model === "blackforestlabs/flux-3.1/edit-image" && V.input === "edit" && R.providerIds.indexOf("fal") === R.providerIds.indexOf("bfl") + 1, short(V && { model: V.model, ids: R.providerIds }));
        const o = V.options;
        check("options: FLUX 3's sizing over fal's 14 presets, ten pictures 256 px to 4 MP, the fast route, boxes in fal's shape; no seed, num_images or negative",
            o.sizing === "flux3" && o.aspect_ratios.length === 14 && o.aspect_ratios.every((a) => falSchema("edit-image").input.properties.aspect_ratio.enum.includes(a)) && o.max_images === 10 && o.min_side === 256 && o.max_pixels === 4000000 && o.mode_route === true && o.boxes === "flux3" && o.box_field === "fal" && eq(o.omit, ["num_images", "seed", "negative_prompt"]) && V.limits.pixels === 4000000, short(o));
        check("rows: Mode (quality), Safety 2, Prompt expansion off; no Send the mask, no Grounding", eq(V.settings.map((s) => [s.key, s.spec[1].default]), [["mode", "quality"], ["safety_tolerance", 2], ["enable_prompt_expansion", false]]) && eq(V.text.settings.map((s) => s.key), ["mode", "safety_tolerance", "enable_prompt_expansion"]), short(V.settings.map((s) => s.key)));
        check("Generate new: the text-to-image route, references to the edit route, sizes 1024 / 2048 / 4096", V.text.model === "blackforestlabs/flux-3.1/text-to-image" && V.text.refs.model === V.model && eq(V.text.sizes, [1024, 2048, 4096]), short(V.text));
        check("the note says it has not run live and takes no mask", /not run against the live API yet/.test(V.note) && /takes no mask/.test(V.note));
        check("the description says Also on fal.ai", /Also on fal\.ai/.test(R.description));
    });
    await section("5b. fal: an edit", async () => {
        let x = await runFal(e({ references: [REF[0]], cropAspect: "4:3" }));
        check("one submit to blackforestlabs/flux-3.1/edit-image, the input holds against fal's schema", !x.err && x.route === "blackforestlabs/flux-3.1/edit-image" && !falProblems(x.route, x.input).length, x.err || short(falProblems(x.route, x.input)));
        check("the input: prompt, image_urls [crop, reference], resolution 1k, aspect 4:3, safety 2, prompt expansion false, png; no mask, mode, seed or num_images",
            eq(keysOf(x.input), ["aspect_ratio", "enable_prompt_expansion", "image_urls", "output_format", "prompt", "resolution", "safety_tolerance"]) && x.input.image_urls.length === 2 && tagOf(Buffer.from(x.input.image_urls[0].split(",")[1], "base64")) === "CROP" && x.input.resolution === "1k" && x.input.aspect_ratio === "4:3" && x.input.safety_tolerance === 2 && x.input.enable_prompt_expansion === false && x.input.output_format === "png", short(keysOf(x.input)));
        check("info: fit stretch at the preset, no seed reported", x.out && x.out.info.fit === "stretch" && x.out.seed == null, short(x.out && x.out.info));
        x = await runFal(e({ params: { ...defaults(V.settings), mode: "fast" } }));
        check("Mode fast goes to blackforestlabs/flux-3.1/fast/edit-image, and no mode field", !x.err && x.route === "blackforestlabs/flux-3.1/fast/edit-image" && !("mode" in x.input) && !falProblems(x.route, x.input).length, x.err || x.route);
        x = await runFal(e({ params: { ...defaults(V.settings), mode: "turbo" } }));
        check("an unknown mode is refused before the submit", /Mode is quality or fast, not "turbo"/.test(x.err || "") && !x.calls.length, x.err);
        x = await runFal(e({ references: REF.slice(0, 9) }));
        check("the crop and nine references go (ten pictures)", !x.err && x.input.image_urls.length === 10, x.err || String(x.input.image_urls && x.input.image_urls.length));
        const lay = refsLib.checkLayout(fal.layout(e({ references: [REF[0]] })), e({ references: [REF[0]] }));
        check("layout: image_urls[0] the crop, image_urls[1] the reference, no mask, ten at most", eq(lay.pictures.map((p) => [p.role, p.field]), [["crop", "image_urls[0]"], ["reference", "image_urls[1]"]]) && lay.max === 10, short(lay));
    });
    await section("5c. fal: boxes and Generate new", async () => {
        const base = e({ references: [REF[0]] });
        let x = await runFal(withBoxes(base, fal.layout(base)));
        const bb = x.input.bounding_boxes || [];
        const xy = (l, tp, r, b) => ({ x_min: l, y_min: tp, x_max: r, y_max: b });
        check("the boxes go as bounding_boxes in fal's shape: a new object { label, description, box }, a kept one source_image_index 0 with both boxes",
            !x.err && bb.length === 5 && eq(bb[0], { label: "cat_1", description: "a ginger cat", box: xy(0.1, 0.4, 0.5, 0.9) }) && eq(bb[1], { label: "door_1", description: "the door", source_image_index: 0, source_box: xy(0, 0, 0.2, 0.5), target_box: xy(0, 0, 0.2, 0.5) }), x.err || short(bb.slice(0, 2)));
        check("a moved one its target beside the source, a removed one no target_box, one from a reference source_image_index 1",
            eq(bb[2], { label: "lamp_1", description: "the lamp", source_image_index: 0, source_box: xy(0.4, 0.1, 0.6, 0.3), target_box: xy(0.7, 0.1, 0.9, 0.3) }) && eq(bb[3], { label: "bin_1", description: "a bin", source_image_index: 0, source_box: xy(0.6, 0.6, 0.8, 0.9) })
            && eq(bb[4], { label: "vase_1", description: "the vase", source_image_index: 1, source_box: xy(0.2, 0.2, 0.8, 0.8), target_box: xy(0.3, 0.6, 0.4, 0.8) }) && !falProblems(x.route, x.input).length, short(bb.slice(2)) + " " + short(falProblems(x.route, x.input)));
        check("the prompt keeps the caption without the rows", x.input.prompt.startsWith("make the door red") && !x.input.prompt.includes("[{"), x.input.prompt.slice(0, 200));
        x = await runFal(t());
        check("a new image: blackforestlabs/flux-3.1/text-to-image, the nearest preset 16:9, 1k, safety, expansion, png, nothing else", !x.err && x.route === "blackforestlabs/flux-3.1/text-to-image" && eq(keysOf(x.input), ["aspect_ratio", "enable_prompt_expansion", "output_format", "prompt", "resolution", "safety_tolerance"]) && x.input.aspect_ratio === "16:9" && !falProblems(x.route, x.input).length, x.err || short(x.input));
        x = await runFal(t({ params: { ...defaults(V.text.settings), mode: "fast" } }));
        check("a new image in fast mode: blackforestlabs/flux-3.1/fast/text-to-image", !x.err && x.route === "blackforestlabs/flux-3.1/fast/text-to-image" && !("mode" in x.input), x.err || x.route);
        x = await runFal(t({ model: V.text.refs.model, references: [REF[0], REF[1]], width: 2048, height: 2048 }));
        check("a new image with two reference layers: the edit route, image_urls [ref, ref], 1:1, 2k", !x.err && x.route === V.model && x.input.image_urls.length === 2 && x.input.aspect_ratio === "1:1" && x.input.resolution === "2k" && !falProblems(x.route, x.input).length, x.err || short(keysOf(x.input)));
        x = await runFal(withBoxes(t(), fal.textLayout(t()), [BX[0]]));
        check("a new image's box goes as { label, description, box }", !x.err && eq(x.input.bounding_boxes, [{ label: "cat_1", description: "a ginger cat", box: xy(0.1, 0.4, 0.5, 0.9) }]) && !falProblems(x.route, x.input).length, x.err || short(x.input.bounding_boxes));
    });
    await section("5d. FLUX 3 Image on fal is unchanged", async () => {
        const V3 = loadRecipe("flux3").providers.fal;
        const x = await runFal(editReq(V3, "fal", { cropAspect: "4:3", params: defaults(V3.settings) }));
        check("blackforestlabs/flux-3/edit-image: no mode or boxes field, prompt expansion on", !x.err && x.route === "blackforestlabs/flux-3/edit-image" && !("mode" in x.input) && !("bounding_boxes" in x.input) && x.input.enable_prompt_expansion === true, x.err || short(keysOf(x.input)));
    });
}

// ---- 6. Replicate (F3) ------------------------------------------------------------------------------------------------

const replicate = require(path.join(PROV, "replicate.js"));
const PKEY = "r8_" + "0123456789abcdef".repeat(2);
const PSCHEMA = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "replicate", "black-forest-labs_flux-3.1-image.json"), "utf8")).components.schemas.Input;
function repProblems(input) {
    const out = [];
    for (const k of PSCHEMA.required || []) if (!(k in input)) out.push(`missing ${k}`);
    for (const [k, v] of Object.entries(input)) {
        const d = PSCHEMA.properties[k];
        if (!d) { out.push(`unknown ${k}`); continue; }
        if (d.enum && !d.enum.includes(v)) out.push(`${k} ${v}`);
        if (d.type === "integer" && (!Number.isInteger(v) || v < d.minimum || v > d.maximum)) out.push(`${k} ${v}`);
        if (d.type === "string" && typeof v !== "string") out.push(`${k} not a string`);
        if (d.type === "array" && (!Array.isArray(v) || v.length > 10)) out.push(`${k} length`);
    }
    if (input.bounding_boxes !== undefined) { try { if (!Array.isArray(JSON.parse(input.bounding_boxes))) out.push("bounding_boxes not a list"); } catch { out.push("bounding_boxes not JSON"); } }
    return out;
}
async function runReplicate(req) {
    let input = null, route = null;
    const calls = [], uploads = new Map();
    const fetch = async (url, init = {}) => {
        const u = new URL(String(url)), method = String(init.method || "GET").toUpperCase();
        calls.push(`${method} ${u.origin}${u.pathname}`);
        if (method === "POST" && u.pathname === "/v1/files") {
            const f = init.body.get("content"), id = "f" + uploads.size;
            uploads.set(`https://api.replicate.com/v1/files/${id}`, Buffer.from(await f.arrayBuffer()));
            return json(200, { id, urls: { get: `https://api.replicate.com/v1/files/${id}` } });
        }
        if (method === "POST" && /\/predictions$/.test(u.pathname)) {
            input = JSON.parse(init.body).input; route = u.pathname;
            return json(201, { id: "p1", status: "succeeded", output: ["https://replicate.delivery/p1.png"], urls: { get: "https://api.replicate.com/v1/predictions/p1" } });
        }
        if (u.hostname === "replicate.delivery") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
        return json(404, { detail: "not played" });
    };
    const ctx = { key: PKEY, fetch, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, resizePng, log: () => {}, sleep: async () => {} };
    let out = null, err = null;
    try { out = await (req.kind === "text" ? replicate.generate(req, ctx) : replicate.edit(req, ctx)); } catch (e) { err = String((e && e.message) || e); ERRORS.push(err); }
    const bytesOf = (v) => (typeof v !== "string" ? null : v.startsWith("data:") ? Buffer.from(v.split(",")[1], "base64") : uploads.get(v) || null);
    return { out, err, input: input || {}, route, calls, uploads, bytesOf };
}

async function replicateAi() {
    const V = R.providers.replicate;
    const e = (extra) => editReq(V, "replicate", extra);
    const t = (extra) => textReq(V, "replicate", extra);
    await section("6a. Replicate: the variant", async () => {
        check("a replicate variant on black-forest-labs/flux-3.1-image (an edit), after wavespeed", V && V.model === "black-forest-labs/flux-3.1-image" && V.input === "edit" && R.providerIds.indexOf("replicate") === R.providerIds.indexOf("wavespeed") + 1, short(V && { model: V.model, ids: R.providerIds }));
        check("options: schema flux31, ten pictures, no seed, boxes in BFL's shape", V.options.schema === "flux31" && V.options.max_images === 10 && eq(V.options.omit, ["seed"]) && V.options.boxes === "flux3" && boxes.boxFieldOf({ options: V.options }) === "bfl", short(V.options));
        check("rows as BFL's: Mode, Send the mask, Safety, Grounding", eq(V.settings.map((s) => s.key), BFL.settings.map((s) => s.key)) && eq(V.text.settings.map((s) => s.key), BFL.text.settings.map((s) => s.key)));
        check("the note says it has not run live; the description says Also on Replicate", /not run against the live API yet/.test(V.note) && /Also on Replicate\./.test(R.description));
    });
    await section("6b. Replicate: an edit with the mask", async () => {
        let x = await runReplicate(e({ references: [REF[0]] }));
        check("one prediction on /v1/models/black-forest-labs/flux-3.1-image/predictions, the input holds against the stored schema", !x.err && x.route === "/v1/models/black-forest-labs/flux-3.1-image/predictions" && !repProblems(x.input).length, x.err || short(repProblems(x.input)));
        check("the input: prompt, images, mask, aspect match_first_image, resolution 1k, mode, safety, grounding off, png; no seed",
            eq(keysOf(x.input), ["aspect_ratio", "grounding", "images", "mask", "mode", "output_format", "prompt", "resolution", "safety_tolerance"]) && x.input.aspect_ratio === "match_first_image" && x.input.resolution === "1k" && x.input.mode === "quality" && x.input.grounding === "off" && x.input.safety_tolerance === 2 && x.input.output_format === "png", short({ ...x.input, images: undefined, mask: undefined }));
        check("images: the crop, then the reference", x.input.images.length === 2 && tagOf(x.bytesOf(x.input.images[0])) === "CROP" && tagOf(x.bytesOf(x.input.images[1])) === "REF0", short(x.input.images.map((v) => v.slice(0, 40))));
        const bad = notHard(x.bytesOf(x.input.mask));
        check("mask: black and white, white where the stitch repaints, every pixel", bad === null, bad);
        check("no seed reported (none is sent)", x.out && x.out.seed === undefined, short(x.out && x.out.seed));
        x = await runReplicate(e({ references: REF.slice(0, 8) }));
        check("the crop and eight references beside the mask", !x.err && x.input.images.length === 9 && "mask" in x.input, x.err);
        x = await runReplicate(e({ references: REF.slice(0, 9) }));
        check("nine references beside the mask are refused before any upload", /at most 9 pictures with the mask/.test(x.err || "") && !x.calls.length, x.err);
        x = await runReplicate(e({ params: { ...defaults(V.settings), use_mask: false }, references: REF.slice(0, 9) }));
        check("Send the mask off: no mask, ten pictures", !x.err && !("mask" in x.input) && x.input.images.length === 10 && !repProblems(x.input).length, x.err || short(keysOf(x.input)));
        x = await runReplicate(e({ params: { ...defaults(V.settings), mode: "fast", grounding: "force", safety_tolerance: 4 } }));
        check("Mode fast, Grounding force, Safety 4 go as written", !x.err && x.input.mode === "fast" && x.input.grounding === "force" && x.input.safety_tolerance === 4, x.err || short(x.input));
        x = await runReplicate(e({ references: [tagPng(640, 480, "BIGREF", 400 * 1024)] }));
        check("a picture over 256 kB goes through the Files API (the reference, and the fake codec's uncompressed mask), the small crop inline", !x.err && x.uploads.size === 2 && /^https:\/\/api\.replicate\.com\/v1\/files\//.test(x.input.mask) && /^https:\/\/api\.replicate\.com\/v1\/files\//.test(x.input.images[1]) && x.input.images[0].startsWith("data:image/png;base64,"), x.err || short({ n: x.uploads.size, calls: x.calls }));
        const lay = refsLib.checkLayout(replicate.layout(e({ references: [REF[0]] })), e({ references: [REF[0]] }));
        check("layout: input.images[0] the crop, input.images[1] the reference, the mask in input.mask, nine at most", eq(lay.pictures.map((p) => [p.role, p.field]), [["crop", "input.images[0]"], ["reference", "input.images[1]"], ["mask", "input.mask"]]) && lay.max === 9, short(lay));
    });
    await section("6c. Replicate: boxes and Generate new", async () => {
        const base = e({ references: [REF[0]] });
        let x = await runReplicate(withBoxes(base, replicate.layout(base)));
        const bb = x.input.bounding_boxes ? JSON.parse(x.input.bounding_boxes) : [];
        check("the boxes go as a JSON string in BFL's shape (id, bbox / from, src_bbox, tgt_bbox, desc)", !x.err && bb.length === 5 && eq(bb[0], { id: "cat_1", from: "target", tgt_bbox: [0.4, 0.1, 0.9, 0.5], desc: "a ginger cat" }) && bb[4].from === "ref_image_1" && !repProblems(x.input).length, x.err || short(bb.slice(0, 2)));
        x = await runReplicate(t());
        check("a new image: prompt, the nearest preset 16:9, 1k, mode, safety, grounding, png; no images, no mask", !x.err && eq(keysOf(x.input), ["aspect_ratio", "grounding", "mode", "output_format", "prompt", "resolution", "safety_tolerance"]) && x.input.aspect_ratio === "16:9" && !repProblems(x.input).length, x.err || short(x.input));
        x = await runReplicate(t({ references: [REF[0], REF[1]], width: 2048, height: 2048 }));
        check("a new image with two reference layers: images [ref, ref], 2k", !x.err && x.input.images.map((v) => tagOf(x.bytesOf(v))).join() === "REF0,REF1" && x.input.resolution === "2k" && !("mask" in x.input), x.err || short(keysOf(x.input)));
    });
}

// ---- 7. Comfy Cloud (F7) ----------------------------------------------------------------------------------------------

const cloud = require(path.join(PROV, "comfycloud.js"));
const CSPEC = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "comfy_cloud", "nodes", "Flux31ImageNode.json"), "utf8")).inputs;
/** Problems of the partner node's inputs against its spec (the keys it lists, its combos and ranges, every required one). */
function cloudProblems(inputs) {
    const out = [];
    const slot = (k) => /^images\.image_([1-9]|10)$/.test(k);
    for (const [k, d] of Object.entries(CSPEC)) if (d.required && !(k in inputs)) out.push(`missing ${k}`);
    for (const [k, v] of Object.entries(inputs)) {
        if (slot(k)) continue;
        const d = CSPEC[k];
        if (!d) { out.push(`unknown ${k}`); continue; }
        if (d.options && !d.options.includes(v)) out.push(`${k} ${v}`);
        if (d.type === "INT" && (!Number.isInteger(v) || v < d.min || v > d.max)) out.push(`${k} ${v}`);
    }
    return out;
}
async function cloudAi() {
    const V = R.providers.comfycloud;
    const uploads = [];
    const ctx = { key: "test-cloud", bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, upload: async (bytes, name) => { uploads.push([name.replace(/^scumble-\w+-/, ""), Buffer.from(bytes)]); return `f${uploads.length}.png`; } };
    const e = (extra) => ({ ...editReq(V, "comfycloud", extra), params: { ...defaults(V.settings), ...((extra && extra.params) || {}) } });
    const t = (extra) => textReq(V, "comfycloud", extra);
    const build = async (req) => { uploads.length = 0; let g = null, err = null; try { g = await cloud._buildGraph(req, ctx, "Flux31ImageNode"); } catch (x) { err = String(x.message || x); } const n = g && Object.values(g).find((x) => x.class_type === "Flux31ImageNode"); return { g, n, err, via: (l) => l && g[l[0]] }; };
    await section("7a. Comfy Cloud: the variant", async () => {
        check("a comfycloud variant on Flux31ImageNode (an edit with the mask, hardened), right after comfyrouter", V && V.input === "edit" && V.options.node === "Flux31ImageNode" && V.options.mask === true && V.options.hard_mask === true && V.options.boxes === "flux3" && R.providerIds.indexOf("comfycloud") === R.providerIds.indexOf("comfyrouter") + 1, short(V && { o: V.options, ids: R.providerIds }));
        check("rows as BFL's, each a node input (or Send the mask)", eq(V.settings.map((s) => s.key), BFL.settings.map((s) => s.key)) && V.settings.every((s) => s.key === "use_mask" || s.key in CSPEC) && eq(V.text.settings.map((s) => s.key), BFL.text.settings.map((s) => s.key)));
        check("the note says it has not run live; the description says Also on Comfy Cloud", /not run against the live API yet/.test(V.note) && /Also on Comfy Cloud\./.test(R.description));
    });
    await section("7b. Comfy Cloud: an edit with the mask", async () => {
        let x = await build(e({ references: [REF[0], REF[1]] }));
        check("an edit: only inputs the node lists, every required one", !x.err && !!x.n && !cloudProblems(x.n.inputs).length, x.err || short(cloudProblems(x.n.inputs)));
        check("... match image 1 for both aspect and size, mode quality, grounding off, safety 2, seed 7, the prompt as written", x.n.inputs.aspect_ratio === "match image 1" && x.n.inputs.resolution === "match image 1" && x.n.inputs.mode === "quality" && x.n.inputs.grounding === "off" && x.n.inputs.safety_tolerance === 2 && x.n.inputs.seed === 7 && x.n.inputs.prompt === "make the door red", short(x.n.inputs));
        check("... the crop as images.image_1, the references as image_2 and image_3, uploaded in that order", eq(uploads.map((u) => u[0]), ["crop.png", "ref1.png", "ref2.png", "mask.png"]) && [1, 2, 3].every((i) => x.via(x.n.inputs[`images.image_${i}`]).class_type === "LoadImage") && !("images.image_4" in x.n.inputs), short(uploads.map((u) => u[0])));
        const m = x.via(x.n.inputs.mask);
        check("... the mask through ImageToMask's red channel", !!m && m.class_type === "ImageToMask" && m.inputs.channel === "red", short(m));
        const bad = notHard(uploads[3] && uploads[3][1]);
        check("... the mask uploaded black and white, white where the stitch repaints, every pixel", bad === null, bad);
        x = await build(e({ params: { use_mask: false }, references: REF.slice(0, 9) }));
        check("Send the mask off: no mask uploaded or wired, ten pictures, no use_mask input", !x.err && !("mask" in x.n.inputs) && !uploads.some((u) => u[0] === "mask.png") && "images.image_10" in x.n.inputs && !("use_mask" in x.n.inputs) && !cloudProblems(x.n.inputs).length, x.err || short(keysOf(x.n.inputs)));
        check("layout: nine with the mask, ten without", cloud.layout(e({})).max === 9 && cloud.layout(e({ params: { use_mask: false } })).max === 10 && eq(cloud.layout(e({ references: [REF[0]] })).pictures.map((p) => [p.role, p.field]), [["crop", "images.image_1"], ["reference", "images.image_2"], ["mask", "mask"]]));
        x = await build(e({ references: REF.slice(0, 9) }));
        check("nine references beside the mask are refused before any upload", /at most 9 pictures/.test(x.err || "") && !uploads.length, x.err);
        x = await build(e({ params: { mode: "fast", grounding: "auto", safety_tolerance: 4 } }));
        check("the rows go as written, Grounding auto included (a real choice here, not the shape's default)", !x.err && x.n.inputs.mode === "fast" && x.n.inputs.grounding === "auto" && x.n.inputs.safety_tolerance === 4, x.err || short(x.n.inputs));
        x = await build(e({ params: { use_mask: "maybe" } }));
        check("a Send the mask that is no switch is refused before any upload", /Send the mask is on or off/.test(x.err || "") && !uploads.length, x.err);
    });
    await section("7c. Comfy Cloud: Generate new", async () => {
        let x = await build(t({ width: 1344, height: 768 }));
        check("a new image: no picture, the preset 16:9 and the tier 1K nearest 1344 x 768, grounding off, safety 2", !x.err && !Object.keys(x.n.inputs).some((k) => k.startsWith("images.")) && x.n.inputs.aspect_ratio === "16:9" && x.n.inputs.resolution === "1K" && x.n.inputs.grounding === "off" && !cloudProblems(x.n.inputs).length, x.err || short(x.n.inputs));
        x = await build(t({ width: 2560, height: 2560 }));
        const y = await build(t({ width: 3500, height: 3500 }));
        check("2560 x 2560 asks for 1:1 at 2.5K, 3500 x 3500 at 3.5K (the tier nearest the side of the same area)", !x.err && x.n.inputs.resolution === "2.5K" && x.n.inputs.aspect_ratio === "1:1" && y.n.inputs.resolution === "3.5K", x.err || short([x.n.inputs.resolution, y.n.inputs.resolution]));
        x = await build(t({ width: 4096, height: 4096, references: [REF[0], REF[1]] }));
        check("a new image with two references: images.image_1 and image_2, 4K", !x.err && x.via(x.n.inputs["images.image_1"]).class_type === "LoadImage" && "images.image_2" in x.n.inputs && !("images.image_3" in x.n.inputs) && x.n.inputs.resolution === "4K" && !("mask" in x.n.inputs), x.err || short(keysOf(x.n.inputs)));
        check("textLayout: the references from images.image_1, ten at most", eq(cloud.textLayout(t({ references: [REF[0]] })).pictures.map((p) => p.field), ["images.image_1"]) && cloud.textLayout(t({})).max === 10);
    });
}

async function main() {
    await comfyRouter();
    await openRouter();
    await waveSpeed();
    await oxenAi();
    await falAi();
    await replicateAi();
    await cloudAi();
    check("no key appears in an error of the run", !ERRORS.some((m) => m.includes(RKEY) || m.includes(OKEY) || m.includes(WKEY) || m.includes(XKEY) || m.includes(FKEY) || m.includes(PKEY)), `${ERRORS.length} errors`);
    const failed = results.filter((r) => !r).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
