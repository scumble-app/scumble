// Nano Banana 3 on Google's own API (recipes/nano_banana_3.json through electron/main/providers/gemini.js, the
// Interactions API path), in plain Node, no Electron, no key and no network:
//   node tools/nanobanana3_test.js
// A scripted fetch plays generativelanguage.googleapis.com/v1beta/interactions: it records each request and answers
// with the steps a test hands it. The light tier (CLAUDE.md "Working rules"): the request shapes written from Google's
// image generation page of 2026-12-08 (the REST examples: the hard mask's annotations, response_format, thinking_level,
// store), never run against the live API. The last section holds Nano Banana 2.1 to generateContent as before.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const gemini = require(path.join(ROOT, "electron", "main", "providers", "gemini.js"));

const KEY = "AIza" + "0".repeat(35);   // the shape of an AI Studio key; never a real one
const URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

const results = [];
function check(what, ok, detail) {
    results.push(!!ok);
    console.log(`[${ok ? "ok" : "FAIL"}] ${what}${detail ? ": " + detail : ""}`);
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const short = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s && s.length > 400 ? s.slice(0, 400) + " ..." : s; };
async function section(name, fn) {
    console.log(`\n--- ${name} ---`);
    try { await fn(); } catch (err) { check(`${name}: ran through`, false, err && err.stack || String(err)); }
}
async function thrown(fn) { try { await fn(); return null; } catch (err) { return String(err && err.message || err); } }

const recipe = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "nano_banana_3.json"), "utf8"));
const nb21 = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "nano_banana_2_1.json"), "utf8"));
const variant = recipe.providers.gemini;
/** The params the editor sends: each setting at its default, then `over`. */
function paramsOf(v, over = {}, list = v.settings) {
    const p = { model: v.model };
    for (const s of list || []) p[s.key] = s.spec[1].default;
    return { ...p, ...over };
}
const pic = (tag) => Buffer.from(`png:${tag}`);
const png64 = (tag) => Buffer.from(`png:${tag}`).toString("base64");
/** The first bytes of a PNG of w x h (signature and IHDR), enough for util.pngSize, then a tag. */
function headPng(w, h, tag) {
    const b = Buffer.alloc(24);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
    b.writeUInt32BE(13, 8); b.write("IHDR", 12, "latin1"); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
    return Buffer.concat([b, Buffer.from(tag)]);
}

/** A fake fetch: records every call, answers with `steps` (default: one model_output with one picture). */
function fakeFetch(steps, status = 200) {
    const calls = [];
    const fetch = async (url, init) => {
        calls.push({ url, init, body: JSON.parse(init.body) });
        const answer = status === 200
            ? { id: "int_1", status: "completed", steps: steps || [{ type: "model_output", content: [{ type: "image", mime_type: "image/png", data: png64("final") }] }] }
            : { error: { code: status, message: "Request contains an invalid argument.", status: "INVALID_ARGUMENT" } };
        return { ok: status === 200, status, json: async () => answer, text: async () => JSON.stringify(answer), headers: { get: () => null } };
    };
    return { fetch, calls };
}
const run = (req, steps, ctxOver = {}) => {
    const f = fakeFetch(steps);
    return gemini.edit(req, { fetch: f.fetch, key: KEY, ...ctxOver }).then((out) => ({ out, call: f.calls[0], calls: f.calls }));
};
const fillReq = (over = {}) => ({
    kind: "fill", prompt: "a red door", image: pic("crop"), mask: pic("mask"), references: [], width: 1024, height: 768,
    cropSize: [1024, 768], params: paramsOf(variant), options: variant.options, model: variant.model, ...over,
});
const textReq = (over = {}) => ({
    kind: "text", prompt: "a lighthouse", references: [], width: 2048, height: 512, aspect: "4:1",
    params: paramsOf(variant, {}, variant.text.settings), options: variant.options, model: variant.model, ...over,
});
const images = (body) => body.input.filter((x) => x.type === "image");
const isMask = (x) => !!(x.annotations && x.annotations[0].reference_type === "mask");

(async () => {
    await section("1. the recipe", async () => {
        check("id, name, family, default gemini", recipe.id === "nano_banana_3" && recipe.name === "Nano Banana 3" && recipe.family === "Google" && recipe.default === "gemini");
        check("refs as Nano Banana 2.1 (image {n})", eq(recipe.refs, nb21.refs), short(recipe.refs));
        check("model gemini-nano-banana-3, input fill, the interactions path, 14 pictures", variant.model === "gemini-nano-banana-3" && variant.input === "fill" && variant.options.api === "interactions" && variant.options.max_images === 14);
        const set = Object.fromEntries(variant.settings.map((s) => [s.key, s.spec]));
        check("Send the mask: a switch, on", set.use_mask[0] === "BOOLEAN" && set.use_mask[1].default === true);
        check("Size: auto, 1K, 2K, 4K, 8K (no 512), default auto", eq(set.image_size[0], ["auto", "1K", "2K", "4K", "8K"]) && set.image_size[1].default === "auto", short(set.image_size));
        check("Thinking: minimal, medium, high, default medium", eq(set.thinking_level[0], ["minimal", "medium", "high"]) && set.thinking_level[1].default === "medium");
        check("Background: auto, opaque, transparent, default auto", eq(set.background[0], ["auto", "opaque", "transparent"]) && set.background[1].default === "auto");
        check("Google Search: a switch, off", set.search[0] === "BOOLEAN" && set.search[1].default === false);
        check("the 14 ratios of Google's table", eq([...variant.options.ratios].sort(), ["1:1", "1:4", "1:8", "2:3", "3:2", "3:4", "4:1", "4:3", "4:5", "5:4", "8:1", "9:16", "16:9", "21:9"].sort()));
        const L = variant.limits;
        check("limits: the hard mask's base image range (512 to the 2K budget, 4,194,304 px), 32 px steps, 8:1", L.min === 512 && L.pixels === 4194304 && L.minPixels === 262144 && L.step === 32 && L.ratio === 8, short(L));
        check("Generate new: sizes up to 8192, no mask row", eq(variant.text.sizes, [1024, 2048, 4096, 8192]) && !variant.text.settings.some((s) => s.key === "use_mask"));
    });

    await section("2. an edit with the hard mask", async () => {
        const { call, out } = await run(fillReq());
        check("POST to v1beta/interactions", call.url === URL && call.init.method === "POST", call.url);
        check("the key as x-goog-api-key, the API revision of Google's examples", call.init.headers["x-goog-api-key"] === KEY && call.init.headers["Api-Revision"] === "2026-05-20");
        const b = call.body;
        check("model and store false", b.model === "gemini-nano-banana-3" && b.store === false);
        check("input: the text, then the crop as base_image, then the mask as mask", b.input.length === 3 && b.input[0].type === "text"
            && b.input[1].data === png64("crop") && eq(b.input[1].annotations, [{ type: "image_metadata", reference_type: "base_image" }])
            && b.input[2].data === png64("mask") && eq(b.input[2].annotations, [{ type: "image_metadata", reference_type: "mask" }]), short(b.input.map((x) => x.type)));
        check("both pictures as image/png", images(b).every((x) => x.mime_type === "image/png"));
        check("the instruction does not call the mask a picture (it has its own item)", !/mask/i.test(b.input[0].text) && /a red door/.test(b.input[0].text), b.input[0].text);
        check("response_format: image, png, Size auto -> 1K for a 1024 x 768 selection, no aspect, no background on auto", eq(b.response_format, { type: "image", mime_type: "image/png", image_size: "1K" }), short(b.response_format));
        check("generation_config.thinking_level medium (lower case, as Google's examples)", eq(b.generation_config, { thinking_level: "medium" }));
        check("no tools while Google Search is off", !("tools" in b));
        check("the answer: the model_output's picture", out.bytes.toString() === "png:final" && out.mime === "image/png" && out.info.size === "1K");

        const off = await run(fillReq({ params: paramsOf(variant, { use_mask: false }) }));
        check("Send the mask off: the crop alone, no annotations", images(off.call.body).length === 1 && !off.call.body.input[1].annotations, short(off.call.body.input));
        const offText = await run(fillReq({ params: paramsOf(variant, { use_mask: "off" }) }));
        check("an agent's \"off\" reads as off", images(offText.call.body).length === 1);
        const bad = await thrown(() => run(fillReq({ params: paramsOf(variant, { use_mask: "maybe" }) })));
        check("a Mask value that is no switch is refused", !!bad && /Send the mask is on or off/.test(bad), bad);

        const refs = await run(fillReq({ references: [pic("orig"), pic("r1")], original: 1 }));
        const rb = refs.call.body;
        check("with the Original and a reference: label + picture each, the mask last", rb.input.map((x) => x.type).join(",") === "text,text,image,text,image,text,image,image"
            && rb.input[2].data === png64("crop") && rb.input[4].data === png64("orig") && rb.input[6].data === png64("r1") && rb.input[7].data === png64("mask"), short(rb.input.map((x) => x.type)));
        check("the labels say image 1 .. 3", rb.input[1].text === "Image 1:" && rb.input[3].text === "Image 2:" && rb.input[5].text === "Image 3:", short([rb.input[1], rb.input[3], rb.input[5]]));
        check("only the crop carries base_image", rb.input.filter((x) => x.annotations && x.annotations[0].reference_type === "base_image").length === 1);
    });

    await section("3. the mask's own rules", async () => {
        const mis = await thrown(() => run(fillReq({ image: headPng(1024, 768, "c"), mask: headPng(512, 384, "m") })));
        check("a mask of another size than the crop is refused before the fetch", !!mis && /the mask is 512 × 384, the crop 1024 × 768/.test(mis), mis);
        // a context that decodes: the stitch's grey band becomes black and white (>= 13 white)
        const seen = [];
        const ctxOver = {
            bitmap: () => ({ width: 2, height: 2, data: Uint8ClampedArray.from([0, 0, 0, 255, 12, 12, 12, 255, 13, 13, 13, 255, 200, 200, 200, 255]) }),
            fromBitmap: (b) => { seen.push(Array.from(b.data)); return Buffer.from("png:hard"); },
        };
        const hard = await run(fillReq(), undefined, ctxOver);
        check("the mask goes hardened: 0 and 12 black, 13 and 200 white", eq(seen[0], [0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255]) && hard.call.body.input[2].data === Buffer.from("png:hard").toString("base64"), short(seen[0]));
        const f = fakeFetch();
        const empty = await thrown(() => gemini.edit(fillReq(), { fetch: f.fetch, key: KEY, bitmap: () => ({ width: 1, height: 1, data: Uint8ClampedArray.from([0, 0, 0, 255]) }), fromBitmap: () => Buffer.from("x") }));
        check("a mask without a white pixel is refused before any fetch", !!empty && /no white pixel/.test(empty) && f.calls.length === 0, empty);
    });

    await section("4. size, aspect, background, search", async () => {
        // Google refuses image_size above 2K beside the hard mask (live 2026-12-09): the edit renders at 2K, then the
        // upsampler takes its answer to the asked class
        const upTo = (r, size) => r.calls.length === 2 && r.calls[0].body.response_format.image_size === "2K"
            && r.calls[1].body.generation_config.image_config.task === "upscale" && r.calls[1].body.response_format.image_size === size
            && r.calls[1].body.input.length === 1 && r.calls[1].body.input[0].data === png64("final") && !r.calls[1].body.input[0].annotations
            && r.out.info.size === size && r.out.info.rendered === "2K" && r.out.info.passes === 2
            && r.out.notes.some((n) => /repainted at 2K and that answer upscaled to/.test(n));
        const big = await run(fillReq({ cropSize: [3000, 2000] }));
        check("Size auto on a 3000 x 2000 selection with the mask: 2K, then the upsampler to 4K (the class that holds 6 MP)", upTo(big, "4K"), short(big.calls.map((c) => c.body.response_format)));
        const huge = await run(fillReq({ cropSize: [12000, 8000] }));
        check("Size auto never asks 8K for an edit (4K at most)", upTo(huge, "4K"));
        const mid = await run(fillReq({ cropSize: [2048, 1536] }));
        check("a 2048 x 1536 selection: 2K, one call", mid.calls.length === 1 && mid.call.body.response_format.image_size === "2K" && !mid.out.info.passes);
        const eight = await run(fillReq({ params: paramsOf(variant, { image_size: "8K" }) }));
        check("Size 8K with the mask: 2K, then the upsampler to 8K", upTo(eight, "8K"));
        const four = await run(fillReq({ params: paramsOf(variant, { image_size: "4K" }) }));
        check("Size 4K with the mask: 2K, then the upsampler to 4K", upTo(four, "4K"));
        const bare = await run(fillReq({ params: paramsOf(variant, { image_size: "4K", use_mask: false }) }));
        check("Size 4K without the mask goes in one call as asked", bare.calls.length === 1 && bare.call.body.response_format.image_size === "4K");
        const newer = await run(textReq({ params: paramsOf(variant, { image_size: "8K" }, variant.text.settings) }));
        check("Generate new at 8K goes in one call (no mask)", newer.calls.length === 1 && newer.call.body.response_format.image_size === "8K");
        {
            const f = fakeFetch(null, 400);
            const err = await thrown(() => gemini.edit(fillReq({ cropSize: [3000, 2000] }), { fetch: f.fetch, key: KEY }));
            check("an edit refused by Google stops there: no upscale call", !!err && /invalid argument/.test(err) && f.calls.length === 1, err);
            const answer = { error: { code: 400, message: "Request contains an invalid argument.", status: "INVALID_ARGUMENT", details: [
                { "@type": "type.googleapis.com/google.rpc.BadRequest", fieldViolations: [{ field: "response_format.image_size", description: "not with a mask" }] }] } };
            const withWhy = async () => ({ ok: false, status: 400, json: async () => answer, text: async () => JSON.stringify(answer), headers: { get: () => null } });
            const why = await thrown(() => gemini.edit(fillReq(), { fetch: withWhy, key: KEY }));
            check("Google's field violations reach the message", !!why && /invalid argument\. \(response_format\.image_size: not with a mask\)/.test(why), why);
        }
        const low = await thrown(() => run(fillReq({ params: paramsOf(variant, { image_size: "8k" }) })));
        check("a lower-case 8k is refused (Google rejects it)", !!low && /Size is auto, 1K, 2K, 4K or 8K/.test(low), low);
        const asp = await run(fillReq({ params: paramsOf(variant, { aspect_ratio: "16:9" }) }));
        check("an Aspect row value goes as aspect_ratio", asp.call.body.response_format.aspect_ratio === "16:9");
        const tr = await run(fillReq({ params: paramsOf(variant, { background: "transparent" }) }));
        check("Background transparent goes, with png", tr.call.body.response_format.background === "transparent" && tr.call.body.response_format.mime_type === "image/png");
        const badBg = await thrown(() => run(fillReq({ params: paramsOf(variant, { background: "white" }) })));
        check("an unknown Background is refused", !!badBg && /Background is auto, opaque or transparent/.test(badBg), badBg);
        const s = await run(fillReq({ params: paramsOf(variant, { search: true, thinking_level: "HIGH" }) }));
        check("Google Search on: tools google_search; Thinking HIGH goes lower case", eq(s.call.body.tools, [{ type: "google_search" }]) && s.call.body.generation_config.thinking_level === "high");
    });

    await section("5. Generate new", async () => {
        const { call } = await run(textReq());
        const b = call.body;
        check("the prompt alone as the one text item", b.input.length === 1 && b.input[0].type === "text" && b.input[0].text === "a lighthouse", short(b.input));
        check("the asked 4:1 and Size auto -> 1K for 2048 x 512 (1 MP)", eq(b.response_format, { type: "image", mime_type: "image/png", image_size: "1K", aspect_ratio: "4:1" }), short(b.response_format));
        const big = await run(textReq({ width: 8192, height: 8192, aspect: "1:1" }));
        check("an asked 8192 x 8192: Size auto -> 8K (a new image may reach it)", big.call.body.response_format.image_size === "8K");
        const wide = await run(textReq({ aspect: null, width: 4096, height: 520, references: [pic("r0")] }));
        check("references and no asked aspect: the closest ratio (8:1), the reference as image 1", wide.call.body.response_format.aspect_ratio === "8:1" && images(wide.call.body).length === 1 && !images(wide.call.body)[0].annotations, short(wide.call.body.response_format));
        check("no mask on a text run", !images(big.call.body).length);
    });

    await section("6. the cap of 14 pictures", async () => {
        const refs = (n) => Array.from({ length: n }, (_, i) => pic(`r${i}`));
        const ok = await run(fillReq({ references: refs(12) }));
        check("crop + 12 references (13) + the mask go", images(ok.call.body).length === 14, String(images(ok.call.body).length));
        const f = fakeFetch();
        const err = await thrown(() => gemini.edit(fillReq({ references: refs(13) }), { fetch: f.fetch, key: KEY }));
        check("crop + 13 references beside the mask are refused before any fetch", !!err && /at most 13 pictures beside the mask; this run has 14/.test(err) && f.calls.length === 0, err);
        const noMask = await run(fillReq({ references: refs(13), params: paramsOf(variant, { use_mask: false }) }));
        check("without the mask 14 pictures go", images(noMask.call.body).length === 14);
    });

    await section("7. the answer", async () => {
        const thought = { type: "thought", summary: [{ type: "image", mime_type: "image/png", data: png64("draft") }] };
        const two = await run(fillReq(), [thought, { type: "model_output", content: [{ type: "text", text: "Here it is." }, { type: "image", mime_type: "image/png", data: png64("final") }] }]);
        check("a thought step's picture is passed over, the model_output's comes back", two.out.bytes.toString() === "png:final", two.out.bytes.toString());
        const none = await thrown(() => run(fillReq(), [thought, { type: "model_output", content: [{ type: "text", text: "I cannot draw that." }] }]));
        check("no picture: the error gives the model's words", !!none && /I cannot draw that/.test(none), none);
        const f = fakeFetch(null, 400);
        const err = await thrown(() => gemini.edit(fillReq(), { fetch: f.fetch, key: KEY }));
        check("an HTTP error names the model and no key", !!err && /gemini-nano-banana-3/.test(err) && !err.includes(KEY), err);
    });

    await section("8. 20 MB per request", async () => {
        const MAX = gemini.INLINE_MAX;
        const bigRef = Buffer.alloc(Math.ceil(MAX * 0.6), 7);   // 60 % of the cap as raw bytes, 80 % as base64
        const toJpeg = async (png) => Buffer.alloc(Math.floor(png.length / 10), 1);
        const small = await run(fillReq({ references: [bigRef] }), undefined, { opaque: () => true, toJpeg });
        check("under the cap: nothing re-encoded", images(small.call.body).every((x) => x.mime_type === "image/png") && !small.out.notes);
        const two = await run(fillReq({ references: [bigRef, Buffer.from(bigRef)] }), undefined, { opaque: () => true, toJpeg });
        const jp = images(two.call.body).filter((x) => x.mime_type === "image/jpeg");
        check("over the cap: the largest opaque picture goes as JPEG until it fits, the mask stays PNG", jp.length === 1 && images(two.call.body).find(isMask).mime_type === "image/png" && JSON.stringify(two.call.body).length <= MAX && two.out.notes && /went as JPEG/.test(two.out.notes[0]), short(images(two.call.body).map((x) => x.mime_type)));
        const f = fakeFetch();
        const err = await thrown(() => gemini.edit(fillReq({ references: [bigRef, Buffer.from(bigRef)] }), { fetch: f.fetch, key: KEY, opaque: () => false, toJpeg }));
        check("pictures with transparency stay PNG; past the cap the run is refused before any fetch", !!err && /more than the 20 MB Google takes \(a picture with transparency stays PNG\)/.test(err) && f.calls.length === 0, err);
    });

    await section("9. the upscale recipe", async () => {
        const up = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "nano_banana_3_upscale.json"), "utf8"));
        const uv = up.providers.gemini;
        check("task upscale, family Upscale, the factor fixed, the interactions path", up.task === "upscale" && up.family === "Upscale" && up.factor.fixed === true && uv.options.api === "interactions" && uv.model === "gemini-nano-banana-3");
        check("Size: 2K, 4K, 8K, default 8K", eq(uv.settings[0].spec, [["2K", "4K", "8K"], { default: "8K" }]));
        const upReq = (image, over = {}) => ({ kind: "upscale", image, prompt: "ignored", params: { model: uv.model, image_size: "8K", ...over }, options: uv.options, model: uv.model, factor: null });
        const upRun = (req, steps) => { const f = fakeFetch(steps); return gemini.upscale(req, { fetch: f.fetch, key: KEY }).then((out) => ({ out, calls: f.calls })); };

        const big = await upRun(upReq(headPng(4096, 2304, "pic")));
        const b = big.calls[0].body;
        check("a 4096 x 2304 picture at 8K: one call", big.calls.length === 1 && big.out.info.passes === 1);
        check("the body: the picture alone (no text), task upscale, 8K, png, store false, no aspect", b.input.length === 1 && b.input[0].type === "image" && eq(b.generation_config, { image_config: { task: "upscale" } }) && eq(b.response_format, { type: "image", mime_type: "image/png", image_size: "8K" }) && b.store === false && big.calls[0].url === URL, short(b));
        check("the prompt does not go (Google answers 400 to text)", !JSON.stringify(b).includes("ignored"));

        const small = await upRun(upReq(headPng(1024, 1024, "pic")), [{ type: "model_output", content: [{ type: "image", mime_type: "image/png", data: png64("step") }] }]);
        check("a 1024 x 1024 picture at 8K: 2K first, then that answer to 8K", small.calls.length === 2 && small.calls[0].body.response_format.image_size === "2K" && small.calls[1].body.response_format.image_size === "8K" && small.calls[1].body.input[0].data === png64("step") && small.out.info.passes === 2, short(small.calls.map((c) => c.body.response_format.image_size)));
        check("the two calls are said in the notes", small.out.notes && /two calls, both billed/.test(small.out.notes[0]), short(small.out.notes));
        check("2048 x 1024 (exactly 2,048 patches) is under 8K's class, 2048 x 1056 is not, a long side of 4096 is", !gemini._takes8K(2048, 1024) && gemini._takes8K(2048, 1056) && gemini._takes8K(4096, 100));
        const four = await upRun(upReq(headPng(512, 512, "pic"), { image_size: "4K" }));
        check("4K: one call whatever the size", four.calls.length === 1 && four.calls[0].body.response_format.image_size === "4K");

        const refuse = async (req, re, what) => { const f = fakeFetch(); const e = await thrown(() => gemini.upscale(req, { fetch: f.fetch, key: KEY })); check(what, !!e && re.test(e) && f.calls.length === 0, e); };
        await refuse(upReq(headPng(9000, 9000, "p")), /at most 8192 × 8192/, "81 MP is refused before any fetch");
        await refuse(upReq(headPng(9000, 1000, "p")), /no steeper than 8:1/, "9:1 is refused");
        await refuse(upReq(headPng(20000, 4000, "p")), /16 to 16,384 px a side/, "a side over 16,384 is refused");
        await refuse(upReq(headPng(1024, 1024, "p"), { image_size: "16K" }), /Size is 2K, 4K or 8K/, "an unknown Size is refused");
        await refuse({ ...upReq(headPng(1024, 1024, "p")), options: {} }, /has no upscaler/, "another Gemini model has no upscaler");
    });

    await section("10. Nano Banana 2.1 as before", async () => {
        const v = nb21.providers.gemini;
        const f = fakeFetch();
        // generateContent answers in candidates; this fake answers in steps, so the run fails after the request is recorded
        await thrown(() => gemini.edit({ kind: "fill", prompt: "x", image: pic("crop"), mask: pic("mask"), references: [], width: 1024, height: 768, params: paramsOf(v), options: v.options, model: v.model }, { fetch: f.fetch, key: KEY }));
        check("2.1 still goes to generateContent", f.calls[0] && /gemini-nano-banana-2\.1:generateContent$/.test(f.calls[0].url), f.calls[0] && f.calls[0].url);
        check("2.1's layout still numbers the mask", gemini.layout({ kind: "fill", mask: pic("m"), references: [], options: v.options }).pictures.some((p) => p.role === "mask" && p.n === 2));
    });

    await section("11. Comfy Router and Comfy Cloud", async () => {
        const PROV = path.join(ROOT, "electron", "main", "providers");
        const STOP = "captured";
        const ROUTER_KEY = "test-nb3-0123456789", ROUTER_BASE = "http://127.0.0.1:5599";
        const router = require(path.join(PROV, "comfyrouter.js"));
        const routerCalls = [];
        // the Router goes through Comfy's SDK, which calls the bare global fetch: the fake takes its place for the run
        async function firstRouterRequest(req) {
            let got = null;
            const fetch = async (url, init = {}) => {
                routerCalls.push(`${String(init.method || "GET").toUpperCase()} ${url}`);
                if (!got) got = { url: String(url), body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
                return new Response(JSON.stringify({ detail: STOP }), { status: 400, headers: { "content-type": "application/json", "x-comfy-error-type": "invalid_input" } });
            };
            const saved = globalThis.fetch;
            globalThis.fetch = fetch;
            let err;
            try {
                err = await thrown(() => router[req.kind === "text" ? "generate" : "edit"](req, { fetch, key: ROUTER_KEY, base: ROUTER_BASE, sleep: async () => {}, routerRetry: { baseDelayMs: 1, maxDelayMs: 5, budgetMs: 200 } }));
            } finally { globalThis.fetch = saved; }
            if (!got) throw new Error("no request: " + err);
            return got;
        }
        const hostReq = (pid, over = {}) => {
            const v = recipe.providers[pid];
            const base = { provider: pid, kind: v.input === "edit" ? "edit" : "fill", model: v.model, options: v.options || {}, fields: v.fields || {}, fixed: null, prompt: "a red door", negative: "", seed: 7, image: pic("crop"), mask: pic("mask"), references: [], width: 1024, height: 768 };
            return { ...base, ...over, params: paramsOf(v, over.params || {}) };
        };

        const rv = recipe.providers.comfyrouter;
        check("Router variant: vertexai/gemini-nano-banana-pro-3 (the id the Router and Comfy's node call), fill, fourteen pictures, 1K to 8K", rv && rv.model === "vertexai/gemini-nano-banana-pro-3" && rv.input === "fill" && rv.options.max_images === 14 && eq(Object.keys(rv.options.tiers), ["1K", "2K", "4K", "8K"]), short(rv && rv.options));
        const r = await firstRouterRequest(hostReq("comfyrouter"));
        const ic = r.body.generationConfig.imageConfig || {};
        check("Router: the model's URL, Size 2K, Thinking MEDIUM in the schema's upper case, no background on auto", /vertexai\/gemini-nano-banana-pro-3/.test(r.url) && ic.imageSize === "2K" && eq(r.body.generationConfig.thinkingConfig, { thinkingLevel: "MEDIUM" }) && !("background" in ic), short({ url: r.url, gc: r.body.generationConfig }));
        const inline = r.body.contents[0].parts.filter((x) => x.inlineData).map((x) => Buffer.from(x.inlineData.data, "base64").toString());
        check("Router: no mask field, so the crop and the mask go as pictures", eq(inline, ["png:crop", "png:mask"]), short(inline));
        const rt = await firstRouterRequest(hostReq("comfyrouter", { params: { background: "transparent", image_size: "8K" } }));
        check("Router: Background transparent goes as TRANSPARENT, Size 8K as 8K", rt.body.generationConfig.imageConfig.background === "TRANSPARENT" && rt.body.generationConfig.imageConfig.imageSize === "8K", short(rt.body.generationConfig.imageConfig));
        const rw = await firstRouterRequest({ ...hostReq("comfyrouter", { params: { image_size: "auto" } }), kind: "text", image: null, mask: null, references: [pic("r0")], width: 4096, height: 520 });
        check("Router: a new image with a reference, Size auto, 4096 x 520: 8:1 and the 4K class", rw.body.generationConfig.imageConfig.aspectRatio === "8:1" && rw.body.generationConfig.imageConfig.imageSize === "4K", short(rw.body.generationConfig.imageConfig));
        check("Router: three runs, one submit each, to the loopback mock alone", routerCalls.length === 3 && routerCalls.every((c) => c.startsWith(`POST ${ROUTER_BASE}/v2/models/`)), short(routerCalls));

        const cloud = require(path.join(PROV, "comfycloud.js"));
        const uploads = [];
        const cctx = { key: "k-test", fetch: async (url) => {
            uploads.push(String(url));
            return { ok: true, status: 200, json: async () => ({ name: `u${uploads.length}.png`, subfolder: "", type: "input" }), text: async () => "{}" };
        } };
        const nodeOf = (g) => Object.values(g).find((x) => x.class_type === "GeminiNanoBanana3");
        const loadOf = (g, link) => link && g[link[0]] && g[link[0]].inputs.image;
        const cv = recipe.providers.comfycloud;
        check("Cloud variant: the node GeminiNanoBanana3, an instruction edit (no mask input)", cv && cv.options.node === "GeminiNanoBanana3" && cv.input === "edit", short(cv && cv.options));
        let g = await cloud._buildGraph(hostReq("comfycloud", { references: [pic("r0")], original: 0 }), cctx, "GeminiNanoBanana3");
        let n = nodeOf(g);
        check("Cloud: no model input, Size 2K, aspect auto (the crop's shape from 2K up), Thinking MEDIUM, background auto, IMAGE only", n && !("model" in n.inputs) && n.inputs.resolution === "2K" && n.inputs["resolution.aspect_ratio"] === "auto" && n.inputs.thinking_level === "MEDIUM" && n.inputs.background === "auto" && n.inputs.response_modalities === "IMAGE", short(n && n.inputs));
        check("Cloud: the crop at images.image_1, the reference at images.image_2, no mask uploaded", loadOf(g, n.inputs["images.image_1"]) === "u1.png" && loadOf(g, n.inputs["images.image_2"]) === "u2.png" && uploads.length === 2 && !Object.values(g).some((x) => x.class_type === "ImageToMask"), short({ inputs: n.inputs, uploads }));
        g = await cloud._buildGraph(hostReq("comfycloud", { params: { resolution: "1K", background: "transparent", thinking_level: "HIGH" } }), cctx, "GeminiNanoBanana3");
        n = nodeOf(g);
        check("Cloud: at 1K the nearest preset goes (1024 x 768: 4:3), the rows over the defaults", n.inputs["resolution.aspect_ratio"] === "4:3" && n.inputs.resolution === "1K" && n.inputs.background === "transparent" && n.inputs.thinking_level === "HIGH", short(n.inputs));
        g = await cloud._buildGraph(hostReq("comfycloud", { params: { "resolution.aspect_ratio": "21:9" } }), cctx, "GeminiNanoBanana3");
        check("Cloud: an Aspect row stays as chosen", nodeOf(g).inputs["resolution.aspect_ratio"] === "21:9", short(nodeOf(g).inputs));
        g = await cloud._buildGraph({ ...hostReq("comfycloud"), kind: "text", image: null, mask: null, references: [pic("r0")], width: 1344, height: 768, aspect: "16:9" }, cctx, "GeminiNanoBanana3");
        n = nodeOf(g);
        check("Cloud: Generate new with a reference: the reference at images.image_1, no crop, the asked 16:9", n && n.inputs["resolution.aspect_ratio"] === "16:9" && n.inputs["images.image_1"] && !n.inputs["images.image_2"], short(n && n.inputs));
        const many = Array.from({ length: 13 }, (_, i) => pic("r" + i));
        check("Cloud: fourteen pictures fit (the crop and thirteen references), fifteen do not", cloud.layout({ ...hostReq("comfycloud"), references: many }).max === 14 && !(await thrown(() => cloud._buildGraph({ ...hostReq("comfycloud"), references: many }, cctx, "GeminiNanoBanana3"))) && /at most 14/.test(await thrown(() => cloud._buildGraph({ ...hostReq("comfycloud"), references: [...many, pic("r13")] }, cctx, "GeminiNanoBanana3")) || ""));
    });

    await section("12. fal (with the mask), Replicate, WaveSpeed, OpenRouter (2026-12-09, from their pages)", async () => {
        const PROV = path.join(ROOT, "electron", "main", "providers");
        /** The first request an adapter sends, then a throw: { url, body }. */
        async function firstRequest(adapter, req, ctxOver = {}) {
            let got = null;
            const fetch = async (url, init = {}) => {
                got = { url: String(url), body: typeof init.body === "string" ? JSON.parse(init.body) : init.body };
                throw new Error("captured");
            };
            const err = await thrown(() => adapter[req.kind === "text" ? "generate" : "edit"](req, { fetch, key: "k-test", sleep: async () => {}, ...ctxOver }));
            if (!got) throw new Error("no request: " + err);
            return got;
        }
        const hostReq = (pid, over = {}) => {
            const v = recipe.providers[pid];
            const params = paramsOf(v, over.params || {});
            delete params.model;
            return { provider: pid, kind: v.input === "edit" ? "edit" : "fill", model: v.model, options: v.options || {}, fields: v.fields || {}, fixed: v.fixed || null, prompt: "a red door", negative: "", seed: 7, image: pic("crop"), mask: pic("mask"), references: [], width: 1024, height: 768, ...over, params };
        };
        check("the recipe lists the four new hosts beside Google, Comfy Cloud and Comfy Router", eq(Object.keys(recipe.providers), ["gemini", "fal", "replicate", "wavespeed", "comfycloud", "openrouter", "comfyrouter"]), short(Object.keys(recipe.providers)));

        const fal = require(path.join(PROV, "fal.js"));
        const fv = recipe.providers.fal;
        check("fal: the mask's limits as Google direct (512 to 4 MP, 8:1)", eq(fv.limits, variant.limits));
        const f = await firstRequest(fal, hostReq("fal"));
        check("fal: google/nano-banana-3/edit, the crop in image_urls, the mask as mask_url, Resolution 2K, Thinking medium, Background auto",
            /queue\.fal\.run\/google\/nano-banana-3\/edit$/.test(f.url) && f.body.image_urls.length === 1 && f.body.image_urls[0] === "data:image/png;base64," + png64("crop")
            && typeof f.body.mask_url === "string" && f.body.resolution === "2K" && f.body.thinking_level === "medium" && f.body.background === "auto", short({ url: f.url, keys: Object.keys(f.body) }));
        check("fal: the Send the mask row is not sent as a field", !("use_mask" in f.body));
        const seen = [];
        const hard = await firstRequest(fal, hostReq("fal"), { bitmap: () => ({ width: 2, height: 2, data: Buffer.from([0, 0, 0, 255, 12, 12, 12, 255, 13, 13, 13, 255, 200, 200, 200, 255]) }), fromBitmap: (b) => { seen.push([...b.data]); return pic("hard"); } });
        check("fal: the mask goes hardened (0 and 12 black, 13 and 200 white)", hard.body.mask_url === "data:image/png;base64," + png64("hard") && eq(seen[0], [0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255, 255, 255, 255, 255]), short(seen[0]));
        const off = await firstRequest(fal, hostReq("fal", { params: { use_mask: false } }));
        check("fal: Send the mask off: no mask_url, the crop alone", !("mask_url" in off.body) && off.body.image_urls.length === 1 && !("use_mask" in off.body));
        check("fal: layout without the mask has no mask slot", !fal.layout(hostReq("fal", { params: { use_mask: "off" } })).pictures.some((x) => x.role === "mask"));
        const bad = await thrown(() => firstRequest(fal, hostReq("fal", { params: { use_mask: "maybe" } })));
        check("fal: a Send the mask value that is no switch is refused", !!bad && /Send the mask is on or off/.test(bad), bad);
        const ft = await firstRequest(fal, { ...hostReq("fal"), kind: "text", image: null, mask: null, model: fv.text.model, width: 2048, height: 1152, aspect: "16:9" });
        check("fal: Generate new goes to google/nano-banana-3 with no mask and no use_mask", /queue\.fal\.run\/google\/nano-banana-3$/.test(ft.url) && !("mask_url" in ft.body) && !("use_mask" in ft.body), short({ url: ft.url, body: ft.body }));

        const rep = require(path.join(PROV, "replicate.js"));
        const r = await firstRequest(rep, hostReq("replicate"));
        check("Replicate: models/google/nano-banana-3, the crop in image_input, Resolution 2K, Thinking high (Replicate's default)",
            /\/v1\/models\/google\/nano-banana-3\/predictions$/.test(r.url) && r.body.input.image_input.length === 1 && r.body.input.resolution === "2K" && r.body.input.thinking_level === "high" && r.body.input.transparent_background === false, short(r));
        check("Replicate: Thinking offers minimal and high only, Resolution up to 8K", eq(recipe.providers.replicate.settings.find((s) => s.key === "thinking_level").spec[0], ["minimal", "high"]) && eq(recipe.providers.replicate.settings.find((s) => s.key === "resolution").spec[0], ["1K", "2K", "4K", "8K"]));

        const ws = recipe.providers.wavespeed;
        check("WaveSpeed: google/nano-banana-3/edit, its text-to-image route for Generate new, lower-case 1k-8k, 14 pictures", ws.model === "google/nano-banana-3/edit" && ws.text.model === "google/nano-banana-3/text-to-image" && eq(ws.settings[0].spec[0], ["1k", "2k", "4k", "8k"]) && ws.options.max_images === 14);

        const or = require(path.join(PROV, "openrouter.js"));
        const o = await firstRequest(or, hostReq("openrouter"), { base: "https://openrouter.ai" });
        check("OpenRouter: the Image API with google/gemini-nano-banana-3, the crop and the mask as input_references",
            /\/api\/v1\/images$/.test(o.url) && o.body.model === "google/gemini-nano-banana-3" && o.body.input_references.length === 2, short({ url: o.url, model: o.body.model }));
        check("OpenRouter: Resolution up to 4K (its Image API names no 8K)", eq(recipe.providers.openrouter.settings[0].spec[0], ["auto", "1K", "2K", "4K"]));
    });

    const failed = results.filter((x) => !x).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exitCode = failed ? 1 : 0;
})();
