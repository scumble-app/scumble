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

async function main() {
    await comfyRouter();
    check("no key appears in an error of the run", !ERRORS.some((m) => m.includes(RKEY)), `${ERRORS.length} errors`);
    const failed = results.filter((r) => !r).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
