// Ideogram 4.6 on Comfy Router (recipes/ideogram_4_6.json through electron/main/providers/comfyrouter.js), in plain
// Node, no Electron, no key and no network:
//   node tools/ideogram46_test.js
// A scripted fetch plays api.comfy.org's queue (the submit answers 201 IN_QUEUE, the status COMPLETED at once, the
// result read Ideogram's native answer) and the host the answer's picture URL names. Every body is held against the
// Router's published schema (tools/refs/comfyrouter/ideogram_ideogram-4-6.json, read 2026-12-10), every picture goes as
// a data URI and is read back from the body. A fake codec stands in for Electron's nativeImage (its "PNG" is a real
// signature and IHDR followed by the raw RGBA), so the inverted mask is checked pixel for pixel.
// The light tier (CLAUDE.md "Working rules"): request shapes written from the Router's schema and Ideogram's pages
// (docs/PLAN_IDEOGRAM_46.md), never run against the live API. Section 7 holds Ideogram 4.5 to what it sent before.
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..");
const PROV = path.join(ROOT, "electron", "main", "providers");
const router = require(path.join(PROV, "comfyrouter.js"));
const cloud = require(path.join(PROV, "comfycloud.js"));
const fal = require(path.join(PROV, "fal.js"));
const replicate = require(path.join(PROV, "replicate.js"));
const ideogram = require(path.join(PROV, "ideogram.js"));
const boxes = require(path.join(PROV, "boxes.js"));

const KEY = "comfyui-" + "0f1e2d3c4b5a6978".repeat(3);   // the shape of a Comfy key; never a real one
const API = "https://api.comfy.org";
const MODEL = "ideogram/ideogram-4-6";
const RID = "6f1a1a6e-6a53-4a5f-9d3a-2b3b0a1f9c21";
const DL = "https://ideogram.test";
const OUT = DL + "/out/x.png";
const ERRORS = [];

const results = [];
function check(what, ok, detail) {
    results.push(!!ok);
    console.log(`[${ok ? "ok" : "FAIL"}] ${what}${detail ? ": " + detail : ""}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const short = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > 500 ? s.slice(0, 500) + " ..." : s; };
const keysOf = (o) => Object.keys(o || {}).sort();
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
const codec = {
    bitmap(png) {
        const b = Buffer.from(png), s = sizeOf(b);
        if (!s || b.length !== 33 + s[0] * s[1] * 4) return null;
        return { width: s[0], height: s[1], data: b.subarray(33) };
    },
    fromBitmap(bm) { return rawPng(bm.width, bm.height, bm.data); },
};
function greyPng(w, h, fn) {
    const d = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = fn(x, y), j = (y * w + x) * 4; d[j] = v; d[j + 1] = v; d[j + 2] = v; d[j + 3] = 255; }
    return rawPng(w, h, d);
}
const W = 64, H = 48;
const RECT = (x, y) => (x >= 16 && x < 40 && y >= 12 && y < 30 ? 255 : 0);
const IMAGE = greyPng(W, H, (x, y) => (x * 7 + y * 13) & 255);
const MASK = greyPng(W, H, RECT);
const REF = [3, 5, 9, 11].map((k) => greyPng(32, 24, (x, y) => (x * k + y) & 255));
const RESULT = greyPng(8, 8, (x, y) => (x * 17 + y) & 255);

const fromUri = (s) => { const m = /^data:image\/png;base64,(.*)$/s.exec(String(s)); return m ? Buffer.from(m[1], "base64") : null; };
const sameBytes = (uri, buf) => { const b = fromUri(uri); return !!b && Buffer.compare(b, Buffer.from(buf)) === 0; };
/** null when the sent mask is Ideogram's inversion of fn (>= 128 black, else white, opaque), else where not. */
function notInverted(sent, w, h, fn) {
    const bm = codec.bitmap(fromUri(sent) || Buffer.alloc(0));
    if (!bm || bm.width !== w || bm.height !== h) return `size ${bm ? bm.width + "x" + bm.height : "unreadable"}`;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const want = fn(x, y) >= 128 ? 0 : 255, j = (y * w + x) * 4;
        if (bm.data[j] !== want || bm.data[j + 1] !== want || bm.data[j + 2] !== want || bm.data[j + 3] !== 255) return `pixel ${x},${y}`;
    }
    return null;
}

// ---- the Router's published schema for ideogram/ideogram-4-6 ------------------------------------------------------

const DOC = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "comfyrouter", "ideogram_ideogram-4-6.json"), "utf8"));
function deref(s) {
    let n = 0;
    while (s && s.$ref && n++ < 30) s = s.$ref.replace(/^#\//, "").split("/").reduce((o, k) => o && o[k], DOC);
    return s;
}
/** Problems of `v` against `s` ([] when it holds); unknown fields count. */
function validate(s, v, at = "body") {
    s = deref(s);
    if (!s) return [];
    const out = [];
    if (s.allOf) for (const x of s.allOf) out.push(...validate(x, v, at));
    for (const k of ["anyOf", "oneOf"]) {
        if (!s[k]) continue;
        const alts = s[k].map((x) => validate(x, v, at));
        if (!alts.some((p) => !p.length)) out.push(`${at}: matches none of ${k}`);
    }
    const t = s.type;
    const is = { string: typeof v === "string", integer: Number.isInteger(v), number: typeof v === "number", boolean: typeof v === "boolean", array: Array.isArray(v), object: v && typeof v === "object" && !Array.isArray(v) };
    if (t && !is[t]) return out.concat([`${at}: not ${t} (${short(v)})`]);
    if (s.enum && !s.enum.includes(v)) out.push(`${at}: ${short(v)} not in ${short(s.enum)}`);
    if (typeof v === "string" && s.maxLength != null && v.length > s.maxLength) out.push(`${at}: longer than ${s.maxLength}`);
    if (typeof v === "string" && s.minLength != null && v.length < s.minLength) out.push(`${at}: shorter than ${s.minLength}`);
    if (typeof v === "number" && s.minimum != null && v < s.minimum) out.push(`${at}: ${v} < ${s.minimum}`);
    if (typeof v === "number" && s.maximum != null && v > s.maximum) out.push(`${at}: ${v} > ${s.maximum}`);
    if (Array.isArray(v)) {
        if (s.minItems != null && v.length < s.minItems) out.push(`${at}: fewer than ${s.minItems} items`);
        if (s.maxItems != null && v.length > s.maxItems) out.push(`${at}: more than ${s.maxItems} items`);
    }
    if (is.object && s.properties) {
        for (const r of s.required || []) if (!(r in v)) out.push(`${at}: missing ${r}`);
        for (const [k, x] of Object.entries(v)) {
            if (s.properties[k]) out.push(...validate(s.properties[k], x, `${at}.${k}`));
            else if (!s.allOf && !s.anyOf && !s.oneOf && s.additionalProperties !== true) out.push(`${at}: unknown field ${k}`);
        }
    }
    return out;
}
const MEDIA = /^data:image\/(png|webp|jpeg);base64,[A-Za-z0-9+/]+=*$/;
/** The schema's rules plus what its descriptions say in words (Precise Edit and generate fields apart, the size grid). */
function schemaProblems(body) {
    const op = DOC.paths[`/v2/models/${MODEL}`].post;
    const out = validate(op.requestBody.content["application/json"].schema, body);
    for (const k of ["image", "mask"]) if (k in body && !MEDIA.test(String(body[k]))) out.push(`body.${k}: not a data URI`);
    for (const x of body.reference_images || []) if (!MEDIA.test(String(x))) out.push("body.reference_images: not a data URI");
    const edit = "image" in body;
    if (edit && "images" in body) out.push("image and images together");
    for (const k of ["size", "magic_prompt", "background"]) if (edit && k in body) out.push(`body.${k} on Precise Edit (generate only)`);
    for (const k of ["context_window", "mask", "reference_images"]) if (!edit && k in body) out.push(`body.${k} without image (Precise Edit only)`);
    if (edit && body.mask && Array.isArray(body.reference_images) && body.reference_images.length > 3) out.push("more than three references beside a mask");
    if ("size" in body) {
        const m = /^(\d+)x(\d+)$/.exec(body.size);
        if (!m) out.push(`size ${body.size}: not WxH`);
        else {
            const [w, h] = [+m[1], +m[2]];
            if (w % 32 || h % 32) out.push(`size ${body.size}: off the 32 px grid`);
            if (w * h > 16777216) out.push(`size ${body.size}: above 16,777,216 pixels`);
            if (Math.max(w, h) > 8192 || Math.min(w, h) < 256) out.push(`size ${body.size}: a side outside 256..8192`);
            if (Math.max(w, h) > 6 * Math.min(w, h)) out.push(`size ${body.size}: steeper than 6:1`);
            if (body.quality === "very_low" && w * h > 2048 * 2048) out.push(`size ${body.size}: above 2K on very_low`);
        }
    }
    return out;
}

// ---- a fake Comfy Router -------------------------------------------------------------------------------------------

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const native = (body) => ({ data: [{ url: OUT, seed: 918273645, resolution: body.size || "64x48", prompt: String(body.prompt || ""), is_image_safe: true }], generation_id: "gen_0123456789", seed: 1234 });
function fakeRouter(opt = {}) {
    const calls = [], submits = [], strays = [];
    async function fetch(url, init = {}) {
        const method = String(init.method || "GET").toUpperCase();
        calls.push(`${method} ${url}`);
        const u = new URL(String(url));
        const m = u.origin === API ? /^\/v2\/models\/([^/]+)\/([^/]+)\/requests(?:\/([^/]+)(\/status)?)?$/.exec(u.pathname) : null;
        if (m && method === "POST" && !m[3]) {
            submits.push({ url: String(url), model: `${m[1]}/${m[2]}`, body: JSON.parse(init.body) });
            return json(201, { request_id: RID, status: "IN_QUEUE" });
        }
        if (m && method === "GET" && m[3] === RID && m[4]) return json(200, { request_id: RID, status: "COMPLETED" });
        if (m && method === "GET" && m[3] === RID) return json(200, (opt.answer || native)(submits[submits.length - 1].body));
        if (u.origin === DL && method === "GET") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
        strays.push(`${method} ${url}`);
        return json(404, { detail: "not played by this test" });
    }
    return { fetch, calls, submits, strays };
}
async function run(req, opt = {}) {
    const s = fakeRouter(opt);
    let n = 0;
    const ctx = {
        key: KEY, fetch: s.fetch, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap, log: () => {},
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
    const r = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", id + ".json"), "utf8"));
    r.id = r.id || id;
    r.kind = r.kind === "provider" ? "provider" : "comfy";
    return NORMALIZE(r);
}
function defaults(rows, fixed) {
    const p = {};
    for (const s of rows || []) p[s.key] = s.spec[1] && s.spec[1].default !== undefined ? s.spec[1].default : (Array.isArray(s.spec[0]) ? s.spec[0][0] : undefined);
    return { ...p, ...(fixed || {}) };
}

async function main() {
    const R = loadRecipe("ideogram_4_6");
    const V = R.providers.comfyrouter;
    const editReq = (extra = {}) => ({ provider: "comfyrouter", model: V.model, kind: "fill", prompt: "a red door", negative: "", seed: 7, width: W, height: H, aspect: null, image: IMAGE, mask: MASK, maskAlpha: null, references: [], original: 0, fields: V.fields || null, options: V.options, params: defaults(V.settings, V.fixed), ...extra });
    // Generate new: the edit's Settings rows plus text.fixed, as the app builds them
    const textParams = (more = {}) => ({ ...defaults(V.settings), ...((V.text && V.text.fixed) || {}), ...more });
    const textReq = (extra = {}) => ({ provider: "comfyrouter", model: V.text && V.text.model, kind: "text", prompt: "a lighthouse at dusk", negative: "", seed: 7, width: 2048, height: 2048, aspect: null, image: null, mask: null, maskAlpha: null, references: [], original: 0, fields: null, options: V.options, params: textParams(), ...extra });

    // ---- 1. the recipe ----
    await section("1. the recipe", async () => {
        check("ideogram_4_6: Comfy Router first and the default (the user, 2026-12-10), Comfy Cloud second", eq(R.providerIds.slice(0, 2), ["comfyrouter", "comfycloud"]) && R.default === "comfyrouter", short({ ids: R.providerIds, def: R.default }));
        check("the variant: a fill on ideogram/ideogram-4-6 that edits", V.model === MODEL && V.input === "fill" && V.edit === true, short({ model: V.model, input: V.input, edit: V.edit }));
        const o = V.options || {};
        check("options: max_images 4, max_ratio 6, max_bytes 25 MB, seed_max 2147483647, boxes ideogram4, no text_values (4.6 takes very_low on a new image)", o.max_images === 4 && o.max_ratio === 6 && o.max_bytes === 25000000 && o.seed_max === 2147483647 && o.boxes === "ideogram4" && !("text_values" in o) && !("resolutions" in o), short(o));
        const rows = (V.settings || []).map((s) => [s.key, s.spec[0], s.spec[1] && s.spec[1].default]);
        check("Settings rows: Quality (very_low .. high, medium) and Background (auto, transparent, opaque; auto)", eq(rows, [["quality", ["very_low", "low", "medium", "high"], "medium"], ["background", ["auto", "transparent", "opaque"], "auto"]]), short(rows));
        check("the text shape: the same model, size classes 1K / 2K / 4K, magic_prompt off", V.text && V.text.model === MODEL && eq(V.text.sizes, [1024, 2048, 4096]) && eq(V.text.fixed, { magic_prompt: "off" }), short(V.text));
        const l = V.limits || {};
        check("the edit's limits: 4096 on the long side, a 32 px step, the 2K class by area (2048 x 2048: an edit above it bills as 4K), 6:1", l.max === 4096 && l.step === 32 && l.pixels === 4194304 && l.ratio === 6, short(l));
        check("the note opens with the Router sentence and says it has not run live", /^Runs on Comfy Router \(api\.comfy\.org\) with the Comfy Cloud key, billed in Comfy credits, no paid plan needed; not run against the live API yet\. Written from the Router's published schema \(2026-12-10\)\./.test(V.note || ""), short((V.note || "").slice(0, 200)));
        check("boxes.schemaOf takes the variant's ideogram4 on an edit and a new image", boxes.schemaOf(editReq()) === "ideogram4" && boxes.schemaOf(textReq()) === "ideogram4");
    });

    // ---- 2. an edit with a mask ----
    await section("2. an edit with a mask", async () => {
        const x = await run(editReq());
        check("one submit to /v2/models/ideogram/ideogram-4-6/requests, every call one the fake plays", !x.err && x.s.submits.length === 1 && x.sub.url === `${API}/v2/models/${MODEL}/requests` && !x.s.strays.length, x.err || short(x.s.calls));
        check("the body: context_window, image, mask, num_images, prompt, quality, seed and nothing else", eq(keysOf(x.body), ["context_window", "image", "mask", "num_images", "prompt", "quality", "seed"]), short(keysOf(x.body)));
        check("context_window auto beside the mask; quality medium, num_images 1, seed 7, the prompt as typed", x.body.context_window === "auto" && x.body.quality === "medium" && x.body.num_images === 1 && x.body.seed === 7 && x.body.prompt === "a red door", short({ ...x.body, image: undefined, mask: undefined }));
        check("image: the crop's exact bytes as a data URI", sameBytes(x.body.image, IMAGE));
        const bad = notInverted(x.body.mask, W, H, RECT);
        check("the mask: Scumble's inverted, every pixel (the selection black, the rest white)", bad === null, bad);
        check("the body holds against the Router's 4.6 schema", !schemaProblems(x.body).length, short(schemaProblems(x.body)));
        check("the answer: the downloaded picture, the resolution Ideogram names in info", !x.err && Buffer.compare(Buffer.from(x.out.bytes), RESULT) === 0 && x.out.info.answered === "64x48" && !("mask" in x.out.info), x.err || short(x.out && x.out.info));
        const y = await run(editReq({ params: { ...defaults(V.settings), quality: "high", background: "transparent" } }));
        check("Background set on an edit does not go (generate only); quality high does", !y.err && !("background" in y.body) && y.body.quality === "high" && !schemaProblems(y.body).length, y.err || short(keysOf(y.body)));
    });

    // ---- 3. whole selections and references ----
    await section("3. whole selections and references", async () => {
        let x = await run(editReq({ mask: greyPng(W, H, () => 255) }));
        check("the whole crop selected: no mask and no context_window, the crop goes, info.mask says the whole crop was edited", !x.err && !("mask" in x.body) && !("context_window" in x.body) && sameBytes(x.body.image, IMAGE) && /^none: /.test(x.out.info.mask || "") && !schemaProblems(x.body).length, x.err || short(keysOf(x.body)));
        x = await run(editReq({ references: REF.slice(0, 3) }));
        check("three references beside the mask: reference_images holds them in order, the body holds against the schema", !x.err && Array.isArray(x.body.reference_images) && x.body.reference_images.length === 3 && x.body.reference_images.every((u, i) => sameBytes(u, REF[i])) && !schemaProblems(x.body).length, x.err || short(schemaProblems(x.body)));
        const lay = router.layout(editReq({ references: REF.slice(0, 3) }));
        check("the edit's layout: the crop in image, the mask and the references in fields of their own, unnumbered (style: a prompt that names one is refused)", lay.style === true && !lay.drops && lay.pictures.some((p) => p.role === "crop" && p.field === "image"), short(lay));
        x = await run(editReq({ mask: greyPng(W, H, () => 0) }));
        check("an empty selection: refused before any call", !!x.err && x.s.calls.length === 0, x.err);
    });

    // ---- 4. a new image: the size ----
    await section("4. a new image: the size", async () => {
        const cases = [
            [1024, 1024, "medium", "1024x1024"], [2048, 2048, "medium", "2048x2048"], [4096, 4096, "medium", "4096x4096"],
            [4096, 2304, "high", "4096x2304"], [2304, 4096, "low", "2304x4096"], [1000, 700, "medium", null],
            [8192, 4096, "medium", null], [6000, 1000, "medium", null], [3000, 100, "medium", null],
            [4096, 4096, "very_low", null], [4096, 2304, "very_low", null], [2048, 2048, "very_low", "2048x2048"],
        ];
        for (const [w, h, q, want] of cases) {
            const x = await run(textReq({ width: w, height: h, params: textParams({ quality: q }) }));
            const p = schemaProblems(x.body);
            const m = /^(\d+)x(\d+)$/.exec(x.body.size || "");
            const [sw, sh] = m ? [+m[1], +m[2]] : [0, 0];
            // the shape kept within a grid step of the asked one (the 6:1 cap and the 256 floor aside)
            const steep = Math.max(w, h) > 6 * Math.min(w, h);
            const shapeOk = steep ? Math.max(sw, sh) <= 6 * Math.min(sw, sh) : Math.abs(Math.log((sw / sh) / (w / h))) < 0.08;
            check(`${w} x ${h} at ${q}: ${x.body.size}${want ? ` (${want})` : ""}`, !x.err && (want ? x.body.size === want : !!m) && shapeOk && !p.length && x.body.quality === q, x.err || short(p));
        }
        const big = await run(textReq({ width: 8192, height: 4096 }));
        const [bw, bh] = String(big.body.size).split("x").map(Number);
        check("8192 x 4096 (33.5 MP) comes down to the 16.7 MP cap, not far under it", bw * bh <= 16777216 && bw * bh > 16777216 * 0.95, big.body.size);
        const low = await run(textReq({ width: 4096, height: 4096, params: textParams({ quality: "very_low" }) }));
        check("4096 x 4096 at very_low goes as 2048 x 2048 (very_low renders up to 2K)", low.body.size === "2048x2048", low.body.size);
        const none = await run(textReq({ width: 0, height: 0 }));
        check("a request without a size sends none (the Router's auto, about 2K)", !none.err && !("size" in none.body) && !schemaProblems(none.body).length, none.err || short(keysOf(none.body)));
    });

    // ---- 5. a new image: the fields ----
    await section("5. a new image: the fields", async () => {
        let x = await run(textReq());
        check("the body: magic_prompt, num_images, prompt, quality, seed, size and nothing else (background auto is not sent)", !x.err && eq(keysOf(x.body), ["magic_prompt", "num_images", "prompt", "quality", "seed", "size"]), x.err || short(keysOf(x.body)));
        check("magic_prompt off (the recipe's text.fixed), quality medium, num_images 1", x.body.magic_prompt === "off" && x.body.quality === "medium" && x.body.num_images === 1);
        check("no picture field on a new image (image, images, mask, reference_images, context_window)", ["image", "images", "mask", "reference_images", "context_window"].every((k) => !(k in x.body)));
        x = await run(textReq({ params: textParams({ background: "transparent" }) }));
        check("Background transparent goes on a new image, and holds against the schema", !x.err && x.body.background === "transparent" && !schemaProblems(x.body).length, x.err || short(keysOf(x.body)));
        x = await run(textReq({ references: REF.slice(0, 2) }));
        check("references on a new image: the layout declares the drop, so the prompt goes alone", !x.err && !("images" in x.body) && !("reference_images" in x.body), x.err || short(keysOf(x.body)));
        const lay = router.layout(textReq());
        check("... the text layout says so (drops)", !!lay.drops, short(lay));
    });

    // ---- 6. the answer ----
    await section("6. the answer", async () => {
        let x = await run(textReq(), { answer: () => ({ data: [{ url: "", is_image_safe: false, resolution: "2048x2048", seed: 1 }] }) });
        check("is_image_safe false: refused in Ideogram's words", !!x.err && /not safe/.test(x.err), x.err);
        x = await run(textReq());
        check("an answer: the picture, Ideogram's seed and generation id", !x.err && x.out.seed === 918273645 && x.out.info.generation_id === "gen_0123456789", x.err || short(x.out && x.out.info));
    });

    // ---- 7. Ideogram 4.5 is unchanged ----
    await section("7. Ideogram 4.5 is unchanged", async () => {
        const R45 = loadRecipe("ideogram_4_5");
        const V45 = R45.providers.comfyrouter;
        const x = await run({ provider: "comfyrouter", model: V45.model, kind: "fill", prompt: "a red door", negative: "", seed: 7, width: W, height: H, aspect: null, image: IMAGE, mask: MASK, maskAlpha: null, references: [], original: 0, fields: null, options: V45.options, params: defaults(V45.settings) });
        check("4.5's edit sends no context_window", !x.err && x.sub.model === "ideogram/ideogram-4-5" && eq(keysOf(x.body), ["image", "mask", "num_images", "prompt", "quality", "seed"]), x.err || short(keysOf(x.body)));
        const t = await run({ provider: "comfyrouter", model: V45.model, kind: "text", prompt: "a lighthouse", negative: "", seed: 7, width: 1024, height: 683, aspect: "3:2", image: null, mask: null, maskAlpha: null, references: [], original: 0, fields: null, options: V45.options, params: { ...defaults(V45.settings), ...V45.text.fixed, quality: "very_low" } });
        check("4.5's new image keeps its presets and swaps very_low for low", !t.err && t.body.size === "1248x832" && t.body.quality === "low" && !("background" in t.body), t.err || short(t.body));
    });

    // ---- 8. Comfy Cloud: the partner nodes (I3) ----
    await section("8. Comfy Cloud", async () => {
        const C = R.providers.comfycloud;
        const spec = (n) => JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "comfy_cloud", "nodes", n + ".json"), "utf8"));
        const EDIT = spec("IdeogramPreciseEditApi"), TEXT = spec("IdeogramTextToImageApi");
        const o = C.options || {};
        check("the variant: a fill on ideogram-4.6, the edit node and the text node, the mask sent, boxes ideogram4", C.model === "ideogram-4.6" && C.input === "fill" && o.node === "IdeogramPreciseEditApi" && o.text_node === "IdeogramTextToImageApi" && o.mask === true && o.boxes === "ideogram4", short({ model: C.model, input: C.input, o }));
        const rows = (C.settings || []).map((x) => x.key), trows = ((C.text && C.text.settings) || []).map((x) => x.key);
        check("rows by the node's input keys: Quality on an edit; Quality and Background on a new image", eq(rows, ["model.quality"]) && eq(trows, ["model.quality", "model.background"]) && rows.concat(trows).every((k) => k in EDIT.inputs || k in TEXT.inputs), short({ rows, trows }));
        const uploads = [];
        const ctx = { key: KEY, upload: async (bytes, name) => { uploads.push(name); return `f${uploads.length}.png`; } };
        const req = (extra = {}) => ({ provider: "comfycloud", model: C.model, kind: "fill", prompt: "a red door", negative: "", seed: 7, width: W, height: H, aspect: null, image: IMAGE, mask: MASK, maskAlpha: null, references: [], original: 0, options: o, params: defaults(C.settings), ...extra });
        const partner = (g, cls) => Object.values(g).find((n) => n.class_type === cls);
        const known = (inputs, sp) => Object.keys(inputs).filter((k) => !(k in sp.inputs));
        let g = await cloud._buildGraph(req({ references: REF.slice(0, 3) }), ctx, "IdeogramPreciseEditApi");
        let n = partner(g, "IdeogramPreciseEditApi");
        check("an edit: only inputs the node lists", !!n && !known(n.inputs, EDIT).length, short(n && known(n.inputs, EDIT)));
        check("... model ideogram-4.6, quality medium, context_window auto, seed 7, the prompt as written", n.inputs.model === "ideogram-4.6" && n.inputs["model.quality"] === "medium" && n.inputs["model.context_window"] === "auto" && n.inputs["model.seed"] === 7 && n.inputs["model.prompt"] === "a red door", short(n.inputs));
        const via = (link) => link && g[link[0]];
        check("... the crop as image_1, three references as image_2 .. image_4, uploaded in that order", eq(uploads.slice(0, 4).map((x) => x.replace(/^scumble-\w+-/, "")), ["crop.png", "ref1.png", "ref2.png", "ref3.png"]) && [1, 2, 3, 4].every((i) => via(n.inputs[`model.images.image_${i}`]) && via(n.inputs[`model.images.image_${i}`]).class_type === "LoadImage") && !("model.images.image_5" in n.inputs), short(uploads));
        const m = via(n.inputs["model.mask"]);
        check("... the mask as model.mask through ImageToMask's red channel (white = edit, as the node wants)", !!m && m.class_type === "ImageToMask" && m.inputs.channel === "red" && g[m.inputs.image[0]].class_type === "LoadImage", short(m));
        check("... a SaveImage of the node's first output", Object.values(g).some((x) => x.class_type === "SaveImage" && x.inputs.images[1] === 0));
        const lm = cloud.layout(req({ references: REF.slice(0, 4) })), ln = cloud.layout(req({ references: REF.slice(0, 4), mask: null }));
        check("pictures: 4 with the mask (3 references), 5 without (4 references)", lm.max === 4 && ln.max === 5, short({ withMask: lm.max, without: ln.max }));
        uploads.length = 0;
        const e = await cloud._buildGraph(req({ references: REF.slice(0, 4) }), ctx, "IdeogramPreciseEditApi").then(() => null, (err) => err.message);
        check("4 references beside the mask: refused before any upload", /takes at most 4 pictures; this run has 5/.test(e || "") && uploads.length === 0, e);
        g = await cloud._buildGraph(req({ mask: null }), ctx, "IdeogramPreciseEditApi");
        check("no mask (a selection over the whole crop): no model.mask, context_window auto edits the whole crop", !("model.mask" in partner(g, "IdeogramPreciseEditApi").inputs));
        g = await cloud._buildGraph(req({ params: { "model.quality": "high" } }), ctx, "IdeogramPreciseEditApi");
        check("a Quality row overrides the node's default", partner(g, "IdeogramPreciseEditApi").inputs["model.quality"] === "high");

        // a new image: the text node, picked by text_node
        const treq = (extra = {}) => req({ kind: "text", image: null, mask: null, width: 2048, height: 1536, params: defaults(C.text.settings), ...extra });
        const tl = cloud.textLayout(treq({ references: REF.slice(0, 2) }));
        check("a new image: the text node's layout drops the references", !!tl.drops && /no reference images/.test(tl.drops), short(tl));
        uploads.length = 0;
        g = await cloud._buildGraph(treq(), ctx, "IdeogramTextToImageApi");
        n = partner(g, "IdeogramTextToImageApi");
        check("... only inputs the text node lists, nothing uploaded", !!n && !known(n.inputs, TEXT).length && uploads.length === 0, short(n && n.inputs));
        check("... size custom at 2048 x 1536, magic_prompt off, background auto, quality medium", n.inputs["model.size"] === "custom" && n.inputs["model.width"] === 2048 && n.inputs["model.height"] === 1536 && n.inputs["model.magic_prompt"] === "off" && n.inputs["model.background"] === "auto" && n.inputs["model.quality"] === "medium", short(n.inputs));
        g = await cloud._buildGraph(treq({ width: 4096, height: 4096, params: { "model.quality": "very_low" } }), ctx, "IdeogramTextToImageApi");
        n = partner(g, "IdeogramTextToImageApi");
        check("... Very low held to 2048 x 2048", n.inputs["model.width"] === 2048 && n.inputs["model.height"] === 2048, short(n.inputs));
        g = await cloud._buildGraph(treq({ width: 1000, height: 700, params: { "model.background": "transparent" } }), ctx, "IdeogramTextToImageApi");
        n = partner(g, "IdeogramTextToImageApi");
        check("... an odd size on the 32 px grid (1000 x 700 -> 992 x 704) and Background transparent", n.inputs["model.width"] === 992 && n.inputs["model.height"] === 704 && n.inputs["model.background"] === "transparent", short(n.inputs));
        g = await cloud._buildGraph(treq({ width: null, height: null }), ctx, "IdeogramTextToImageApi");
        check("... no size asked: size auto, no width or height", partner(g, "IdeogramTextToImageApi").inputs["model.size"] === "auto" && !("model.width" in partner(g, "IdeogramTextToImageApi").inputs));
    });

    // ---- 9. fal (I1) ----
    await section("9. fal", async () => {
        const F = R.providers.fal;
        const schemaOf = (f) => { const d = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "fal", f), "utf8")); const sc = d.components.schemas; return sc[Object.keys(sc).find((k) => /Input$/.test(k))]; };
        const EIN = schemaOf("ideogram_v4.6_edit.json"), TIN = schemaOf("ideogram_v4.6.json");
        const unknown = (body, sch) => Object.keys(body).filter((k) => !(k in sch.properties));
        const runFal = async (req) => {
            let body = null, route = null;
            const fetch = async (url, init = {}) => {
                const u = new URL(String(url)), method = String(init.method || "GET").toUpperCase();
                if (method === "POST") {
                    body = JSON.parse(init.body); route = u.pathname.replace(/^\/+/, "");
                    const base = `https://queue.fal.run${u.pathname}/requests/r1`;
                    return new Response(JSON.stringify({ request_id: "r1", status: "IN_QUEUE", status_url: base + "/status", response_url: base }), { status: 200, headers: { "content-type": "application/json" } });
                }
                if (u.pathname.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200, headers: { "content-type": "application/json" } });
                if (u.hostname === "queue.fal.run") return new Response(JSON.stringify({ images: [{ url: "https://v3.fal.media/files/r1.png", content_type: "image/png" }], seed: 11 }), { status: 200, headers: { "content-type": "application/json" } });
                if (u.hostname === "v3.fal.media") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
                return new Response("{}", { status: 404 });
            };
            let out = null, err = null;
            try { out = await (req.kind === "text" ? fal.generate(req, { key: "test-fal", fetch, log() {}, sleep: async () => {}, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap }) : fal.edit(req, { key: "test-fal", fetch, log() {}, sleep: async () => {}, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap })); } catch (e) { err = String(e && e.message || e); }
            return { out, err, body: body || {}, route };
        };
        const ereq = (extra = {}) => ({ provider: "fal", model: F.model, kind: "fill", prompt: "a red door", negative: "blurry", seed: 7, width: W, height: H, aspect: null, image: IMAGE, mask: MASK, maskAlpha: null, references: [], original: 0, fields: F.fields, options: F.options, params: defaults(F.settings, F.fixed), ...extra });
        const treq = (extra = {}) => ({ provider: "fal", model: F.text.model, kind: "text", prompt: "a lighthouse", negative: "", seed: 7, width: 2048, height: 1536, aspect: null, image: null, mask: null, maskAlpha: null, references: [], original: 0, fields: F.fields, options: F.options, params: defaults(F.text.settings, F.text.fixed), ...extra });
        check("the variant: a fill on ideogram/v4.6/edit, the text route ideogram/v4.6, fixed edit_precision high, prompt expansion off on a new image", F.model === "ideogram/v4.6/edit" && F.input === "fill" && F.text.model === "ideogram/v4.6" && eq(F.fixed, { edit_precision: "high" }) && eq(F.text.fixed, { enable_prompt_expansion: false }), short({ fixed: F.fixed, t: F.text.fixed }));
        let x = await runFal(ereq({ references: REF.slice(0, 3) }));
        check("an edit with a mask and three references: only fields of fal's edit schema", !x.err && x.route === "ideogram/v4.6/edit" && !unknown(x.body, EIN).length, x.err || short(unknown(x.body, EIN)));
        check("... image_url the crop, three reference_image_urls, edit_precision high, context_window auto, quality medium, seed 7, num_images 1", sameBytes(x.body.image_url, IMAGE) && (x.body.reference_image_urls || []).length === 3 && REF.slice(0, 3).every((r, i) => sameBytes(x.body.reference_image_urls[i], r)) && x.body.edit_precision === "high" && x.body.context_window === "auto" && x.body.quality === "medium" && x.body.seed === 7 && x.body.num_images === 1, short(keysOf(x.body)));
        check("... the mask inverted to black = edit", notInverted(x.body.mask_url, W, H, RECT) === null, notInverted(x.body.mask_url, W, H, RECT));
        check("... no image_size, background, output_format or negative_prompt on an edit", ["image_size", "background", "output_format", "negative_prompt"].every((k) => !(k in x.body)), short(keysOf(x.body)));
        const lay = fal.layout(ereq({ references: REF.slice(0, 2) }));
        check("the layout: references unnumbered (style), so the prompt cannot name one", lay.style === true, short(lay));
        x = await runFal(ereq({ mask: greyPng(W, H, () => 255) }));
        check("a selection over the whole crop: no mask, no context_window, the note says so", !x.err && !("mask_url" in x.body) && !("context_window" in x.body) && /whole crop/.test(x.out.info.mask || ""), x.err || short(x.body && keysOf(x.body)));
        x = await runFal(treq());
        check("a new image: only fields of fal's text schema", !x.err && x.route === "ideogram/v4.6" && !unknown(x.body, TIN).length, x.err || short(unknown(x.body, TIN)));
        check("... image_size 2048 x 1536, prompt expansion off, quality medium, no background on auto", eq(x.body.image_size, { width: 2048, height: 1536 }) && x.body.enable_prompt_expansion === false && x.body.quality === "medium" && !("background" in x.body), short(x.body));
        x = await runFal(treq({ width: 8192, height: 4096 }));
        check("... 8192 x 4096 held to fal's 4096 a side on the grid (4096 x 2048)", eq(x.body.image_size, { width: 4096, height: 2048 }), short(x.body.image_size));
        x = await runFal(treq({ width: 4096, height: 4096, params: { ...defaults(F.text.settings, F.text.fixed), quality: "very_low", background: "transparent" } }));
        check("... Very low at 2048 x 2048, Background transparent goes", eq(x.body.image_size, { width: 2048, height: 2048 }) && x.body.background === "transparent" && x.body.quality === "very_low", short(x.body));
    });

    // ---- 10. Replicate (I2) ----
    await section("10. Replicate", async () => {
        const P = R.providers.replicate;
        const schemaOf = (f) => { const d = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "replicate", f), "utf8")); return d.components.schemas; };
        const ES = schemaOf("ideogram-ai_ideogram-4-6-precise-edit.json"), TS = schemaOf("ideogram-ai_ideogram-4-6.json");
        const unknown = (body, sc) => Object.keys(body).filter((k) => !(k in sc.Input.properties));
        const SIZES = (TS.size || TS[TS.Input.properties.size.allOf[0].$ref.split("/").pop()]).enum.filter((x) => /x/.test(x));
        const runRep = async (req) => {
            let body = null, url0 = null;
            const fetch = async (url, init = {}) => {
                const u = new URL(String(url)), method = String(init.method || "GET").toUpperCase();
                if (method === "POST" && u.hostname === "api.replicate.com" && !u.pathname.endsWith("/files")) {
                    url0 = String(url); body = JSON.parse(init.body);
                    return new Response(JSON.stringify({ id: "p1", status: "succeeded", output: ["https://replicate.delivery/p1.png"] }), { status: 201, headers: { "content-type": "application/json" } });
                }
                if (method === "POST" && u.pathname.endsWith("/files")) return new Response(JSON.stringify({ urls: { get: "https://api.replicate.com/v1/files/f" + Math.random().toString(36).slice(2) } }), { status: 201, headers: { "content-type": "application/json" } });
                if (u.hostname === "replicate.delivery") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
                return new Response("{}", { status: 404 });
            };
            const c = { key: "r8_test", fetch, log() {}, sleep: async () => {}, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap };
            let out = null, err = null;
            try { out = await (req.kind === "text" ? replicate.generate(req, c) : replicate.edit(req, c)); } catch (e) { err = String(e && e.message || e); }
            return { out, err, input: (body && body.input) || {}, url: url0 };
        };
        const ereq = (extra = {}) => ({ provider: "replicate", model: P.model, kind: "fill", prompt: "a red door", negative: "blurry", seed: 7, width: W, height: H, aspect: null, image: IMAGE, mask: MASK, maskAlpha: null, references: [], original: 0, fields: P.fields, options: P.options, params: defaults(P.settings, P.fixed), ...extra });
        const treq = (extra = {}) => ({ provider: "replicate", model: P.text.model, kind: "text", prompt: "a lighthouse", negative: "", seed: 7, width: 2048, height: 1536, aspect: null, image: null, mask: null, maskAlpha: null, references: [], original: 0, fields: P.fields, options: P.options, params: defaults(P.text.settings, P.text.fixed), ...extra });
        check("the variant: a fill on ideogram-4-6-precise-edit, Generate new on ideogram-4-6, the sizes are the schema's exact ones", P.model === "ideogram-ai/ideogram-4-6-precise-edit" && P.text.model === "ideogram-ai/ideogram-4-6" && eq(P.options.sizes, SIZES), short(P.options.sizes && P.options.sizes.length));
        let x = await runRep(ereq({ references: REF.slice(0, 3) }));
        check("an edit with a mask and three references: only fields of the precise-edit schema, to its model route", !x.err && /models\/ideogram-ai\/ideogram-4-6-precise-edit\/predictions$/.test(x.url || "") && !unknown(x.input, ES).length, x.err || short({ url: x.url, bad: unknown(x.input, ES) }));
        check("... image the crop, the mask inverted to black = edit, three reference_images, quality medium, seed 7, one image, no negative", sameBytes(x.input.image, IMAGE) && notInverted(x.input.mask, W, H, RECT) === null && (x.input.reference_images || []).length === 3 && x.input.quality === "medium" && x.input.seed === 7 && x.input.num_images === 1 && !("negative_prompt" in x.input), short(keysOf(x.input)));
        x = await runRep(ereq({ mask: greyPng(W, H, () => 255) }));
        check("a selection over the whole crop sends no mask", !x.err && !("mask" in x.input), x.err || short(keysOf(x.input)));
        x = await runRep(treq());
        check("a new image: only fields of the text schema, 2048 x 1536 asked goes as 2304x1728 (4:3 at 2K)", !x.err && !unknown(x.input, TS).length && x.input.size === "2304x1728" && !("aspect_ratio" in x.input), x.err || short(x.input));
        x = await runRep(treq({ width: 4096, height: 3072 }));
        check("... 4096 x 3072 goes as 4608x3456 (4:3 at 4K)", x.input.size === "4608x3456", short(x.input.size));
        x = await runRep(treq({ width: 1024, height: 1024 }));
        check("... 1024 x 1024 goes as 1024x1024 (the 1K class)", x.input.size === "1024x1024", short(x.input.size));
        x = await runRep(treq({ width: 4096, height: 4096, params: { quality: "very_low" } }));
        check("... Very low at 4096 x 4096 goes as 2048x2048 and very_low", x.input.size === "2048x2048" && x.input.quality === "very_low", short(x.input));
        x = await runRep(treq({ width: 6000, height: 1000 }));
        check("... 6000 x 1000 picks the steepest shape of the list, at 2K (3328x1248, nearer 6 MP than 4K)", SIZES.includes(x.input.size) && x.input.size === "3328x1248", short(x.input.size));
    });

    // ---- 11. Ideogram's own API (I4) ----
    await section("11. Ideogram direct", async () => {
        const I = R.providers.ideogram;
        // the field names of the two endpoints, from developer.ideogram.ai (v2, 2026-12-10)
        const EDIT_FIELDS = ["prompt", "image", "reference_images", "mask", "context_window", "quality", "seed", "num_images", "enable_copyright_detection", "async", "webhook_url"];
        const GEN_FIELDS = ["prompt", "magic_prompt", "images", "mask", "size", "background", "quality", "seed", "num_images", "enable_copyright_detection", "async", "webhook_url"];
        const formOf = async (fd) => {
            const all = {};
            for (const [k, v] of fd.entries()) (all[k] = all[k] || []).push(typeof v === "string" ? v : "data:image/png;base64," + Buffer.from(await v.arrayBuffer()).toString("base64"));
            return all;
        };
        const runIdeo = async (req, answer = {}) => {
            const calls = [];
            const fetch = async (url, init = {}) => {
                const u = new URL(String(url)), method = String(init.method || "GET").toUpperCase();
                if (method === "POST" && u.hostname === "api.ideogram.ai") {
                    calls.push({ url: String(url), headers: init.headers || {}, form: await formOf(init.body) });
                    if (answer.throws) throw new Error("socket hang up");
                    if (answer.status) return new Response(JSON.stringify(answer.body || {}), { status: answer.status, headers: { "content-type": "application/json" } });
                    return new Response(JSON.stringify({ generation_kind: "sampling", generation_id: "g1", seed: 9, data: [{ prompt: "p", resolution: `${W}x${H}`, is_image_safe: answer.unsafe ? false : true, seed: 9, url: answer.unsafe ? "" : "https://ideogram.ai/api/images/ephemeral/g1.png" }] }), { status: 200, headers: { "content-type": "application/json" } });
                }
                if (u.hostname === "ideogram.ai") return new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } });
                return new Response("{}", { status: 404 });
            };
            const c = { key: "ideo-test-key", fetch, log() {}, sleep: async () => {}, bitmap: codec.bitmap, fromBitmap: codec.fromBitmap };
            let out = null, err = null;
            try { out = await (req.kind === "text" ? ideogram.generate(req, c) : ideogram.edit(req, c)); } catch (e) { err = String(e && e.message || e); }
            return { out, err, calls, form: (calls[0] && calls[0].form) || {}, call: calls[0] || null };
        };
        const one = (f, k) => (f[k] || [])[0];
        const idxPath = path.join(PROV, "index.js");
        const orig = Module._load;
        Module._load = function (request, parent, ...rest) {
            if (request === "electron") return { app: { getPath: () => ROOT }, nativeImage: { createFromBuffer: () => null } };
            if (parent && parent.filename === idxPath) {
                if (request === "../log") return { record: () => {} };
                if (request === "../keys") return { get: () => "", describe: (id) => ({ name: id, set: false }) };
                if (request === "../settings") return { get: () => ({}) };
            }
            return orig.call(this, request, parent, ...rest);
        };
        let index;
        try { index = require(idxPath); } finally { Module._load = orig; }
        const ereq = (extra = {}) => ({ provider: "ideogram", model: I.model, kind: "fill", prompt: "a red door", negative: "blurry", seed: 7, width: W, height: H, aspect: null, image: IMAGE, mask: MASK, maskAlpha: null, references: [], original: 0, fields: I.fields || {}, options: I.options, params: defaults(I.settings, I.fixed), ...extra });
        const treq = (extra = {}) => ({ provider: "ideogram", model: I.text.model, kind: "text", prompt: "a lighthouse", negative: "", seed: 7, width: 2048, height: 1536, aspect: null, image: null, mask: null, maskAlpha: null, references: [], original: 0, fields: I.fields || {}, options: I.options, params: defaults(I.text.settings, I.text.fixed), ...extra });
        check("the provider is registered with a key row of its own and a text route", !!index.PROVIDERS.ideogram && index.textProviders().includes("ideogram") && !!index.describeAll().find((x) => x.id === "ideogram" && x.sharesKey === null && /ideogram\.ai/.test(x.keyUrl)), "");
        let x = await runIdeo(ereq({ references: REF.slice(0, 3) }));
        check("an edit with a mask and three references: one POST to precise-edit/ideogram-4-6 with the Api-Key header", !x.err && x.calls.length === 1 && x.call.url === "https://api.ideogram.ai/v2/image/precise-edit/ideogram-4-6" && x.call.headers["Api-Key"] === "ideo-test-key", x.err || short(x.call && x.call.url));
        check("... only the endpoint's fields", Object.keys(x.form).every((k) => EDIT_FIELDS.includes(k)), short(Object.keys(x.form)));
        check("... image the crop, the mask inverted to black = edit, three reference_images in order", sameBytes(one(x.form, "image"), IMAGE) && notInverted(one(x.form, "mask"), W, H, RECT) === null && (x.form.reference_images || []).length === 3 && REF.slice(0, 3).every((r, i) => sameBytes(x.form.reference_images[i], r)), short(Object.keys(x.form)));
        check("... quality medium, seed 7, num_images 1, no context_window (Ideogram's default auto), no negative, no size", one(x.form, "quality") === "medium" && one(x.form, "seed") === "7" && one(x.form, "num_images") === "1" && !x.form.context_window && !x.form.negative_prompt && !x.form.size, short(x.form.quality));
        check("... the answer: the picture, Ideogram's seed, the resolution", !!x.out && Buffer.compare(Buffer.from(x.out.bytes), RESULT) === 0 && x.out.seed === 9 && x.out.info.width === W, short(x.out && x.out.info));
        x = await runIdeo(ereq({ references: REF.slice(0, 4) }));
        check("4 references plus the crop are refused before any request", !!x.err && x.calls.length === 0, x.err);
        x = await runIdeo(ereq({ mask: greyPng(W, H, () => 255) }));
        check("a selection over the whole crop sends no mask and says so", !x.err && !x.form.mask && /whole crop/.test(x.out.info.mask || ""), x.err || short(Object.keys(x.form)));
        x = await runIdeo(ereq({ seed: 0xfffffffe }));
        check("a seed above 2^31 is held under it", +one(x.form, "seed") <= 2147483647, short(x.form.seed));
        x = await runIdeo(ereq(), { unsafe: true });
        check("a picture that fails the safety check is a refusal in its own words", !!x.err && /safety check/.test(x.err) && !/ideo-test-key/.test(x.err), x.err);
        x = await runIdeo(ereq(), { status: 422, body: { error: "prompt flagged" } });
        check("a 422 names the prompt's safety check", !!x.err && /safety check refused the prompt/.test(x.err), x.err);
        x = await runIdeo(ereq(), { throws: true });
        check("a lost answer is sent once, never again, and says it may be billed", !!x.err && x.calls.length === 1 && /may still/.test(x.err), x.err);
        x = await runIdeo(treq());
        check("a new image: one POST to generate/ideogram-4-6 with only the endpoint's fields", !x.err && x.call.url === "https://api.ideogram.ai/v2/image/generate/ideogram-4-6" && Object.keys(x.form).every((k) => GEN_FIELDS.includes(k)), x.err || short(Object.keys(x.form)));
        check("... size 2048x1536, magic_prompt off, quality medium, background auto, no picture", one(x.form, "size") === "2048x1536" && one(x.form, "magic_prompt") === "off" && one(x.form, "quality") === "medium" && one(x.form, "background") === "auto" && !x.form.images && !x.form.mask, short(x.form));
        x = await runIdeo(treq({ width: 4096, height: 4096, params: { ...defaults(I.text.settings, I.text.fixed), quality: "very_low", background: "transparent" } }));
        check("... Very low at 4096 x 4096 goes as 2048x2048, Background transparent", one(x.form, "size") === "2048x2048" && one(x.form, "background") === "transparent", short(x.form));
        const tl = ideogram.textLayout(treq({ references: REF.slice(0, 1) }));
        check("Generate new drops reference images with a word", !!tl.drops, short(tl));
    });

    check("the key appears in no error of the run", !ERRORS.some((m) => m.includes(KEY)), `${ERRORS.length} errors`);
    const failed = results.filter((r) => !r).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
