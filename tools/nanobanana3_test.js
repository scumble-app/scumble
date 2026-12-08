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
        const big = await run(fillReq({ cropSize: [3000, 2000] }));
        check("Size auto on a 3000 x 2000 selection: 4K (the class that holds 6 MP)", big.call.body.response_format.image_size === "4K");
        const huge = await run(fillReq({ cropSize: [12000, 8000] }));
        check("Size auto never picks 8K for an edit (4K at most)", huge.call.body.response_format.image_size === "4K");
        const mid = await run(fillReq({ cropSize: [2048, 1536] }));
        check("a 2048 x 1536 selection: 2K", mid.call.body.response_format.image_size === "2K");
        const eight = await run(fillReq({ params: paramsOf(variant, { image_size: "8K" }) }));
        check("Size 8K goes as asked", eight.call.body.response_format.image_size === "8K");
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

    await section("8. Nano Banana 2.1 as before", async () => {
        const v = nb21.providers.gemini;
        const f = fakeFetch();
        // generateContent answers in candidates; this fake answers in steps, so the run fails after the request is recorded
        await thrown(() => gemini.edit({ kind: "fill", prompt: "x", image: pic("crop"), mask: pic("mask"), references: [], width: 1024, height: 768, params: paramsOf(v), options: v.options, model: v.model }, { fetch: f.fetch, key: KEY }));
        check("2.1 still goes to generateContent", f.calls[0] && /gemini-nano-banana-2\.1:generateContent$/.test(f.calls[0].url), f.calls[0] && f.calls[0].url);
        check("2.1's layout still numbers the mask", gemini.layout({ kind: "fill", mask: pic("m"), references: [], options: v.options }).pictures.some((p) => p.role === "mask" && p.n === 2));
    });

    const failed = results.filter((x) => !x).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exitCode = failed ? 1 : 0;
})();
