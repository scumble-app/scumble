// Civitai's Orchestration API (electron/main/providers/civitai.js, recipes/flux2_klein.json's civitai variant; item 91,
// docs/PLAN_CIVITAI.md C1) in plain Node, no Electron, no key and no network:
//   node tools/civitai_test.js
// A scripted fetch plays orchestration.civitai.com (the submit, the workflow reads, the DELETE of a Cancel) and the host
// the answer's picture URL names. Every workflow body is held against the excerpt of Civitai's OpenAPI file saved in
// tools/refs/civitai/v2-consumers.excerpt.json (read 2026-12-25): no field the schema lacks (it says
// additionalProperties false), every enum, range and required field, the pictures read back from their data URLs.
// The light tier (CLAUDE.md "Working rules"): request shapes written from Civitai's docs, never run against the live API.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const PROV = path.join(ROOT, "electron", "main", "providers");
const civitai = require(path.join(PROV, "civitai.js"));
const SPEC = JSON.parse(fs.readFileSync(path.join(ROOT, "tools", "refs", "civitai", "v2-consumers.excerpt.json"), "utf8"));
const S = SPEC.components.schemas;
const RECIPE = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "flux2_klein.json"), "utf8"));
const V = RECIPE.providers.civitai;

const KEY = "civ_" + "7e3a9b1c5d2f4e60".repeat(2);   // the shape of a key; never a real one
const API = "https://orchestration.civitai.com";
const WF = "wf-0b1c2d3e";
const OUT = "https://blobs.civitai.test/out/x.png";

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

// ---- pictures: a PNG signature and IHDR, the rest bytes ----------------------------------------------------------

function png(w, h, fill) {
    const b = Buffer.alloc(64, fill);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
}
const CROP = png(1024, 768, 1);
const REF = [png(300, 200, 2), png(400, 300, 3), png(500, 500, 4)];
const RESULT = png(1024, 768, 9);
const fromUri = (s) => { const m = /^data:image\/(?:png|jpeg);base64,(.*)$/s.exec(String(s)); return m ? Buffer.from(m[1], "base64") : null; };
const same = (uri, buf) => { const b = fromUri(uri); return !!b && b.equals(buf); };

// ---- the schema: allOf merged, enums and ranges held ----------------------------------------------------------------

const deref = (x) => (x && x.$ref ? S[x.$ref.split("/").pop()] : x);
/** Every property and required name of a schema with its allOf chain, the last definition of a property winning. */
function merged(name) {
    const props = {}, req = new Set();
    (function walk(sc) {
        sc = deref(sc);
        if (!sc) return;
        for (const part of sc.allOf || []) walk(part);
        for (const [k, v] of Object.entries(sc.properties || {})) props[k] = v;
        for (const k of sc.required || []) req.add(k);
    })(S[name]);
    return { props, req: [...req] };
}
/** What is wrong with `obj` against the merged schema `name` (one level; arrays of strings and enums held). */
function problems(obj, name) {
    const { props, req } = merged(name), bad = [];
    // a read-only property is the answer's (Qwen's edit width and height): required of it, never of a request
    for (const k of req) if (!(k in obj) && !(deref(props[k]) || {}).readOnly && !(props[k] || {}).readOnly) bad.push(`lacks ${k}`);
    for (const [k, v] of Object.entries(obj)) {
        const sc = props[k];
        if (!sc) { bad.push(`${k} is no field of ${name}`); continue; }
        const t = deref(sc);
        const en = (t && t.enum) || (sc.enum);
        if (en && !en.includes(v)) bad.push(`${k} ${short(v)} not in [${en.join(", ")}]`);
        if (typeof v === "number") {
            if (t.minimum != null && v < t.minimum) bad.push(`${k} ${v} < ${t.minimum}`);
            if (t.maximum != null && v > t.maximum) bad.push(`${k} ${v} > ${t.maximum}`);
            if (/integer/.test(JSON.stringify(t.type)) && !Number.isInteger(v)) bad.push(`${k} ${v} is no integer`);
        }
        if (Array.isArray(v) && t.maxItems != null && v.length > t.maxItems) bad.push(`${k} has ${v.length} > ${t.maxItems}`);
        if (typeof v === "string" && t.pattern && !new RegExp(t.pattern).test(v)) bad.push(`${k} ${short(v)} fails ${t.pattern}`);
        if (typeof v === "string" && t.maxLength != null && v.length > t.maxLength) bad.push(`${k} longer than ${t.maxLength}`);
    }
    return bad;
}

// ---- the scripted host --------------------------------------------------------------------------------------------

const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const wfOf = (status, extra = {}) => ({ id: WF, status, steps: [{ $type: "imageGen", name: "0", status, ...extra }], cost: { base: 4, tips: {}, total: 4 } });
const quoteOf = (total, extra = {}) => ({ id: null, status: "unassigned", steps: [], cost: { base: total, tips: { civitai: 0, creators: 0 }, total }, transactions: { list: [], insufficientBuzz: false }, ...extra });
const done = (images = [{ type: "image", id: "b1", available: true, url: OUT, nsfwLevel: "pg" }], extra = {}) => wfOf("succeeded", { output: { images }, ...extra });

/**
 * Runs `edit` / `generate` against a host whose answers come from `plan`: `submits` (an array of answers or functions
 * throwing, one per POST), `reads` (one per GET of the workflow, the last repeated), `pictures` (per GET of a picture),
 * `abortAt` (the read count at which the run is cancelled). Answers what was sent and what came back.
 */
async function run(req, plan = {}) {
    const shot = { site: [], posts: [], quotes: [], order: [], asks: [], reads: 0, deletes: [], pictureHeaders: [], sleeps: [], progress: [], logs: [], out: null, err: null, errObj: null };
    const submits = plan.submits || [() => json(202, wfOf("unassigned"))];
    const reads = plan.reads || [wfOf("processing", { estimatedProgressRate: 0.5 }), done()];
    const pictures = plan.pictures || [() => new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } })];
    const ac = new AbortController();
    let pics = 0;
    const fake = async (url, init = {}) => {
        const u = new URL(String(url)), method = String(init.method || "GET").toUpperCase();
        if (u.host === "orchestration.civitai.com" && method === "POST" && u.pathname === "/v2/consumer/workflows" && u.searchParams.get("whatif") === "true") {
            shot.quotes.push({ url: String(url), auth: init.headers && init.headers.Authorization, body: init.body });
            shot.order.push("quote");
            const q = plan.quotes || [() => json(200, quoteOf(4))];
            const a = q[Math.min(shot.quotes.length - 1, q.length - 1)];
            return typeof a === "function" ? a() : a;
        }
        if (u.host === "orchestration.civitai.com" && method === "POST" && u.pathname === "/v2/consumer/workflows") {
            shot.order.push("submit");
            shot.posts.push({ url: String(url), auth: init.headers && init.headers.Authorization, body: init.body });
            const a = submits[Math.min(shot.posts.length - 1, submits.length - 1)];
            return typeof a === "function" ? a() : a;
        }
        if (u.host === "orchestration.civitai.com" && method === "DELETE") { shot.deletes.push({ url: String(url), auth: init.headers && init.headers.Authorization }); return new Response(null, { status: plan.deleteStatus || 204 }); }
        if (u.host === "orchestration.civitai.com" && method === "GET" && u.pathname === `/v2/consumer/workflows/${WF}`) {
            shot.reads++;
            if (plan.abortAt && shot.reads >= plan.abortAt) ac.abort();
            const a = reads[Math.min(shot.reads - 1, reads.length - 1)];
            const v = typeof a === "function" ? a() : a;
            return v instanceof Response ? v : json(200, v);
        }
        if (method === "GET" && (u.host === "blobs.civitai.test" || u.pathname.startsWith("/v2/consumer/blobs/"))) {
            shot.pictureHeaders.push({ url: String(url), auth: (init.headers || {}).Authorization || null });
            const a = pictures[Math.min(pics++, pictures.length - 1)];
            return typeof a === "function" ? a() : a;
        }
        // Civitai's public site API (C6's resolver): plan.site maps a path to its answer, no key may go there
        if (u.host === "civitai.com" && method === "GET") {
            shot.site.push({ url: String(url), auth: (init.headers || {}).Authorization || null });
            const a = (plan.site || {})[u.pathname];
            return a ? json(200, a) : json(404, { error: "not found" });
        }
        return json(404, { title: "no route " + u.pathname });
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = fake;   // askStop (the Cancel's DELETE) reads the global fetch, as in the app
    const ctx = {
        key: KEY, signal: ac.signal, log: (m) => shot.logs.push(String(m)), uuid: () => "fixed-uuid",
        fetch: (url, init = {}) => (ac.signal.aborted ? Promise.reject(Object.assign(new Error("cancelled"), { name: "AbortError" })) : fake(url, init)),
        sleep: async (ms) => { shot.sleeps.push(ms); if (ac.signal.aborted) throw Object.assign(new Error("cancelled"), { name: "AbortError" }); },
        progress: (f) => shot.progress.push(f), opaque: () => true, toJpeg: () => null,
    };
    if (plan.askAbove !== undefined) ctx.askAbove = plan.askAbove;
    if (plan.jobs) ctx.jobs = plan.jobs;
    if (plan.ask) ctx.ask = async (spec) => { shot.asks.push(spec); return typeof plan.ask === "function" ? plan.ask(spec, ac) : plan.ask; };
    try { shot.out = await (req.kind === "text" ? civitai.generate(req, ctx) : civitai.edit(req, ctx)); } catch (e) { shot.err = String(e && e.message || e); shot.errObj = e; } finally { globalThis.fetch = realFetch; }
    shot.ctx = ctx;
    shot.body = shot.posts.length ? JSON.parse(shot.posts[0].body) : null;
    shot.input = shot.body ? shot.body.steps[0].input : null;
    shot.quoteBody = shot.quotes.length ? JSON.parse(shot.quotes[0].body) : null;
    return shot;
}

function defaults(rows) {
    const out = {};
    for (const r of rows || []) { const [kind, o] = r.spec; out[r.key] = Array.isArray(kind) ? (o && o.default != null ? o.default : kind[0]) : o.default; }
    return out;
}
const ereq = (extra = {}) => ({ provider: "civitai", model: V.model, kind: "edit", prompt: "make the door red", negative: "", seed: 7, width: 1024, height: 768, image: CROP, mask: null, references: [], original: 0, fields: null, options: V.options, params: defaults(V.settings), runId: "run-42", ...extra });
const treq = (extra = {}) => ({ provider: "civitai", model: V.model, kind: "text", prompt: "a lighthouse at dusk", negative: "", seed: 7, width: 1344, height: 768, aspect: null, image: null, mask: null, references: [], original: 0, fields: null, options: V.options, params: defaults(V.settings), runId: "run-43", ...extra });

(async () => {
    await section("1. the recipe's civitai variant against the schema", async () => {
        const edit = merged("Flux2KleinEditImageInput").props;
        check("the variant: input edit, engine flux2 / model klein, the size grid 512..2048 by 16 in limits and options, max at 1 MP", V.input === "edit" && V.options.engine === "flux2" && V.options.model === "klein" && eq(V.limits, { max: 2048, step: 16, min: 512, maxPixels: 1048576 }) && V.options.min === 512 && V.options.max === 2048 && V.options.step === 16, short(V));
        check("... the schema's width and height range is 512..2048", edit.width.minimum === 512 && edit.width.maximum === 2048 && edit.height.minimum === 512 && edit.height.maximum === 2048);
        const rows = Object.fromEntries(V.settings.map((r) => [r.key, r]));
        check("every Settings row is a field of the Klein input", V.settings.every((r) => r.key in edit), short(V.settings.map((r) => r.key)));
        check("Model offers the schema's 9b and 4b, 9B by default", eq(rows.modelVersion.spec[0], ["9b", "4b"]) && rows.modelVersion.spec[1].default === "9b" && rows.modelVersion.spec[0].every((x) => edit.modelVersion.enum.includes(x)));
        check("Steps and CFG stay inside the schema's ranges", rows.steps.spec[1].min >= edit.steps.minimum && rows.steps.spec[1].max <= edit.steps.maximum && rows.cfgScale.spec[1].min >= edit.cfgScale.minimum && rows.cfgScale.spec[1].max <= edit.cfgScale.maximum, short([rows.steps.spec, rows.cfgScale.spec]));
        check("an edit takes 2 pictures (the docs' number; the schema allows 4 on 9B)", V.options.max_images === 2 && edit.images.maxItems >= 4, short(edit.images.description));
        check("the variant takes references for a new image itself (text.refs {})", eq(V.text, { refs: {} }));
        check("the recipe's default stays BFL", RECIPE.default === "bfl");
        const src = fs.readFileSync(path.join(PROV, "index.js"), "utf8"), store = fs.readFileSync(path.join(ROOT, "electron", "main", "recipes_store.js"), "utf8");
        check("providers/index.js lists civitai, recipes_store.js counts it as a text provider", /\n\s+civitai: require\("\.\/civitai"\),/.test(src) && /TEXT_PROVIDERS = new Set\(\[[^\]]*"civitai"/.test(store));
    });

    await section("2. an edit: the workflow, the poll, the picture", async () => {
        const x = await run(ereq({ references: [REF[0]], negative: "blurry" }));
        check("ran through", !x.err && x.out, x.err);
        check("one POST to /v2/consumer/workflows?wait=0 with the Bearer key", x.posts.length === 1 && x.posts[0].url === `${API}/v2/consumer/workflows?wait=0` && x.posts[0].auth === "Bearer " + KEY, short(x.posts.map((p) => p.url)));
        check("the workflow: only WorkflowTemplate fields", !problems(x.body, "WorkflowTemplate").length, short(problems(x.body, "WorkflowTemplate")));
        check("... safe-for-work only, manual upgrade, externalId scumble-run-42", x.body.allowMatureContent === false && x.body.upgradeMode === "manual" && x.body.externalId === "scumble-run-42", short(x.body));
        check("... one step, $type imageGen", x.body.steps.length === 1 && x.body.steps[0].$type === "imageGen" && !problems(x.body.steps[0], "ImageGenStepTemplate").length, short(problems(x.body.steps[0], "ImageGenStepTemplate")));
        check("the input: only fields of Flux2KleinEditImageInput, each in its enum and range", !problems(x.input, "Flux2KleinEditImageInput").length, short(problems(x.input, "Flux2KleinEditImageInput")));
        check("... editImage at the crop's 1024 x 768, png, one picture, 9b, 4 steps, CFG 1, seed 7, the negative prompt", x.input.operation === "editImage" && x.input.width === 1024 && x.input.height === 768 && x.input.outputFormat === "png" && x.input.quantity === 1 && x.input.modelVersion === "9b" && x.input.steps === 4 && x.input.cfgScale === 1 && x.input.seed === 7 && x.input.negativePrompt === "blurry", short({ ...x.input, images: undefined }));
        check("... images: the crop, then the reference, as data URLs", x.input.images.length === 2 && same(x.input.images[0], CROP) && same(x.input.images[1], REF[0]));
        check("the answer: the picture, the seed, the workflow id and the Buzz", x.out && x.out.bytes.equals(RESULT) && x.out.seed === 7 && x.out.info.id === WF && x.out.info.buzz === 4 && x.out.info.operation === "editImage", short(x.out && x.out.info));
        check("the picture on another host goes without the key", x.pictureHeaders.length === 1 && x.pictureHeaders[0].auth === null, short(x.pictureHeaders));
        check("the poll waits the docs' 2 s, then 5 s", eq(x.sleeps.slice(0, 2), [2000, 5000]), short(x.sleeps));
        check("the step's estimated progress goes to the bar as a share", x.progress.some((f) => f.value === 0.5), short(x.progress));
        check("no negative prompt when none is given", !("negativePrompt" in (await run(ereq())).input));
        const r = await run(ereq({ params: { ...defaults(V.settings), random_seed: true } }));
        check("Random seed on sends no seed", !("seed" in r.input), short(r.input && r.input.seed));
        const k = await run(ereq({ params: { ...defaults(V.settings), modelVersion: "4b", steps: 8, cfgScale: 2.5 } }));
        check("Model 4B, Steps 8 and CFG 2.5 go as set", k.input.modelVersion === "4b" && k.input.steps === 8 && k.input.cfgScale === 2.5);
        const own = await run(ereq(), { reads: [done([{ type: "image", id: "b2", available: true, url: `${API}/v2/consumer/blobs/b2` }])] });
        check("a picture on Civitai's own host goes with the key", !own.err && own.pictureHeaders[0].auth === "Bearer " + KEY, own.err || short(own.pictureHeaders));
        const w = await run(ereq(), { reads: [done(undefined, { warnings: [{ code: "deprecated", message: "klein 9b retires soon" }] })] });
        check("a step's warning goes to the log", w.logs.some((l) => /warning: klein 9b retires soon/.test(l)), short(w.logs));
    });

    await section("3. refusals before anything is sent", async () => {
        let x = await run(ereq({ references: [REF[0], REF[1]] }));
        check("the crop and two references (3 pictures, 2 taken): refused, nothing sent", x.err && /at most 2 pictures/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq({ image: png(1000, 750, 1) }));
        check("a crop off the 16 px grid: refused, nothing sent", x.err && /512 to 2048 pixels a side in steps of 16/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq({ image: png(2064, 768, 1) }));
        check("a crop above 2048: refused, nothing sent", x.err && !x.posts.length, x.err);
        x = await run(ereq({ prompt: "x".repeat(1001) }));
        check("a prompt of 1,001 characters: refused (never cut), nothing sent", x.err && /at most 1000 characters; this one has 1001/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq({ prompt: "x".repeat(1000) }));
        check("... 1,000 characters go", !x.err && x.input.prompt.length === 1000, x.err);
        x = await run(ereq({ prompt: "  " }));
        check("an empty prompt: refused, nothing sent", x.err && /needs a prompt/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq({ options: { ...V.options, engine: "" } }));
        check("a variant without engine: refused", x.err && /names no engine/.test(x.err) && !x.posts.length, x.err);
    });

    await section("4. a new image", async () => {
        let x = await run(treq());
        check("no references: createImage at the asked 1344 x 768, no images, only Flux2KleinCreateImageInput fields", !x.err && x.input.operation === "createImage" && x.input.width === 1344 && x.input.height === 768 && !("images" in x.input) && !problems(x.input, "Flux2KleinCreateImageInput").length, x.err || short(problems(x.input, "Flux2KleinCreateImageInput")));
        x = await run(treq({ width: 4096, height: 4096 }));
        check("4096 x 4096 asked goes as 2048 x 2048", x.input.width === 2048 && x.input.height === 2048, short([x.input.width, x.input.height]));
        x = await run(treq({ width: 300, height: 300 }));
        check("300 x 300 asked goes as 512 x 512", x.input.width === 512 && x.input.height === 512, short([x.input.width, x.input.height]));
        x = await run(treq({ width: 0, height: 0, aspect: "16:9" }));
        check("an aspect alone: 16:9 near 1024 x 1024's area, on the grid", x.input.width % 16 === 0 && x.input.height % 16 === 0 && Math.abs(x.input.width / x.input.height - 16 / 9) < 0.03 && x.input.width === 1360 && x.input.height === 768, short([x.input.width, x.input.height]));
        x = await run(treq({ width: 3000, height: 600 }));
        check("a steep 3000 x 600: long side 2048, short side held at 512", x.input.width === 2048 && x.input.height === 512, short([x.input.width, x.input.height]));
        x = await run(treq({ references: [REF[0], REF[1]] }));
        check("two references: editImage with the references alone, at the asked size", !x.err && x.input.operation === "editImage" && x.input.images.length === 2 && same(x.input.images[0], REF[0]) && same(x.input.images[1], REF[1]) && x.input.width === 1344, x.err || short({ ...x.input, images: x.input.images && x.input.images.length }));
        x = await run(treq({ references: REF }));
        check("three references: refused, nothing sent", x.err && /at most 2 reference pictures/.test(x.err) && !x.posts.length, x.err);
    });

    await section("5. the submit: the same externalId on a lost answer, refusals never sent again", async () => {
        let x = await run(ereq(), { submits: [() => { throw new Error("socket hang up"); }, () => json(503, { title: "Service Unavailable" }, { "retry-after": "3" }), () => json(202, wfOf("unassigned"))] });
        check("a dropped send, then a 503 with Retry-After 3, then 202: three POSTs of the same body, the run goes on", !x.err && x.posts.length === 3 && new Set(x.posts.map((p) => p.body)).size === 1 && x.out, x.err || short(x.posts.length));
        check("... it waited 2 s after the drop and Retry-After's 3 s after the 503", x.sleeps[0] === 2000 && x.sleeps[1] === 3000, short(x.sleeps));
        x = await run(ereq(), { submits: [() => json(429, { title: "Too Many Requests" }, { "retry-after": "1" }), () => json(200, wfOf("processing"))] });
        check("a 429, then the workflow: two POSTs, one externalId", !x.err && x.posts.length === 2 && JSON.parse(x.posts[1].body).externalId === "scumble-run-42", x.err);
        x = await run(ereq(), { submits: [() => json(503, {})] });
        check("four 503s: four POSTs, then the words that a job may have started", x.posts.length === 4 && /got no answer after 4 tries .*may have started at Civitai and be charged/.test(x.err), x.err);
        x = await run(ereq(), { submits: [() => json(401, { title: "Unauthorized", detail: "bad token " + KEY })] });
        check("a 401: the key is named, sent once, the key itself scrubbed", x.posts.length === 1 && /refused the key/.test(x.err) && !x.err.includes(KEY) && x.err.includes("[key]"), x.err);
        x = await run(ereq(), { submits: [() => json(400, { title: "One or more validation errors occurred.", status: 400, errors: { "steps[0].input.width": ["Must be between 512 and 2048."] } })] });
        check("a 400 with field errors: one POST, the field and Civitai's words", x.posts.length === 1 && /HTTP 400: One or more validation errors occurred\. steps\[0\]\.input\.width: Must be between 512 and 2048\./.test(x.err) && /Nothing was charged/.test(x.err), x.err);
        x = await run(ereq(), { submits: [() => json(400, { title: "Bad Request", detail: "The prompt was blocked by content moderation." })] });
        check("a 400 that names moderation: one POST, blocked, the muting warning", x.posts.length === 1 && x.errObj && x.errObj.blocked === true && /moderation refused this run/.test(x.err) && /muted/.test(x.err), x.err);
    });

    await section("6. a workflow that ends without a picture", async () => {
        let x = await run(ereq(), { reads: [wfOf("failed", { output: { images: [], errors: ["Prompt blocked by moderation: minor"] } })] });
        check("failed with a moderation error: blocked, the muting warning, never sent again", x.errObj && x.errObj.blocked === true && /moderation refused this run \(Prompt blocked by moderation: minor\)/.test(x.err) && x.posts.length === 1, x.err);
        x = await run(ereq(), { reads: [wfOf("failed", { output: { images: [], errors: ["no_provider_available"] } })] });
        check("failed with no_provider_available: no worker free, try later", /no Civitai worker is free/.test(x.err) && !(x.errObj && x.errObj.blocked), x.err);
        x = await run(ereq(), { reads: [wfOf("failed", { output: { images: [], errors: ["CUDA out of memory"] } })] });
        check("failed otherwise: Civitai's words", /the job failed at Civitai \(CUDA out of memory\)/.test(x.err), x.err);
        x = await run(ereq(), { reads: [wfOf("expired")] });
        check("expired: it can be sent again", /expired at Civitai .*can be sent again/.test(x.err), x.err);
        x = await run(ereq(), { reads: [wfOf("canceled")] });
        check("canceled by Civitai: may have run out of Buzz", /Civitai canceled the job; it may have run out of Buzz/.test(x.err), x.err);
        x = await run(ereq(), { reads: [done([{ type: "image", id: "b3", available: false, url: null, nsfwLevel: "r" }])] });
        check("succeeded, the picture withheld as mature: plain words, no download", /withheld the result \(rated r\)/.test(x.err) && /safe-for-work/.test(x.err) && !x.pictureHeaders.length, x.err);
        x = await run(ereq(), { reads: [done([{ type: "image", id: "b4", available: false, blockedReason: "ProhibitedContent" }])] });
        check("succeeded, the picture blocked: blocked words, no download", x.errObj && x.errObj.blocked === true && /ProhibitedContent/.test(x.err) && !x.pictureHeaders.length, x.err);
        x = await run(ereq(), { reads: [done([])] });
        check("succeeded without a picture: the job failed", /the job failed at Civitai/.test(x.err), x.err);
    });

    await section("7. Cancel, an expired link", async () => {
        let x = await run(ereq(), { reads: [wfOf("processing")], abortAt: 2 });
        check("cancelled while it runs: a DELETE of the workflow with the key, cancelAsked", x.err && x.deletes.length === 1 && x.deletes[0].url === `${API}/v2/consumer/workflows/${WF}` && x.deletes[0].auth === "Bearer " + KEY && x.ctx.cancelAsked === true && x.ctx.jobSent === true, short({ err: x.err, d: x.deletes }));
        x = await run(ereq(), { submits: [() => json(202, wfOf("unassigned"))], abortAt: 1 });
        check("cancelled on the first read: a DELETE too", x.deletes.length === 1 && x.ctx.cancelAsked === true, short(x.deletes));
        x = await run(ereq(), { submits: [() => { throw Object.assign(new Error("cancelled"), { name: "AbortError" }); }] });
        check("cancelled before the submit had an answer: no DELETE (no id), jobSent false", x.err && !x.deletes.length && x.ctx.jobSent === false, short(x.ctx.jobSent));
        x = await run(ereq(), { pictures: [() => new Response("expired", { status: 403 })], reads: [done(), done([{ type: "image", id: "b1", available: true, url: OUT + "?fresh" }])] });
        // the first link answers 403 three times; the workflow read again names a new link, which also answers 403 (one picture plan)
        check("an expired link: the workflow is read again for a fresh one", x.pictureHeaders.some((p) => /\?fresh$/.test(p.url)) && x.reads >= 2, short(x.pictureHeaders.map((p) => p.url)));
        let n = 0;
        x = await run(ereq(), { pictures: [() => (n++ < 3 ? new Response("expired", { status: 403 }) : new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } }))], reads: [done(), done([{ type: "image", id: "b1", available: true, url: OUT + "?fresh" }])] });
        check("... and the fresh link brings the picture", !x.err && x.out && x.out.bytes.equals(RESULT), x.err);
        x = await run(ereq(), { reads: [done(), done()], pictures: [() => new Response("expired", { status: 403 })] });
        check("... a read that names the same link again ends with the download's error", x.err && /could not be downloaded/.test(x.err), x.err);
    });

    await section("8. the request's shape through the adapter's pieces", async () => {
        check("gridSize keeps a size on the grid as it is", eq(civitai._gridSize(1024, 768, V.options), [1024, 768]));
        check("problemText: title, detail, field errors; the key scrubbed", civitai._problemText({ title: "T", detail: "D " + KEY, errors: { f: ["a", "b"] } }, KEY) === "T D [key] f: a b");
        const lay = civitai.layout({ kind: "edit", options: V.options, references: [REF[0]], original: 0 });
        check("layout: the crop at images[0], the reference at images[1], max 2", lay.max === 2 && eq(lay.pictures.map((p) => [p.role, p.field]), [["crop", "steps[0].input.images[0]"], ["reference", "steps[0].input.images[1]"]]), short(lay));
    });

    await section("9. the Buzz estimate before the run (C2)", async () => {
        const { limitOf } = require(path.join(PROV, "costgate.js"));
        let x = await run(ereq());
        check("a whatif first: one POST to ?wait=0&whatif=true with the key, before the real one", x.quotes.length === 1 && x.quotes[0].url === `${API}/v2/consumer/workflows?wait=0&whatif=true` && x.quotes[0].auth === "Bearer " + KEY && eq(x.order, ["quote", "submit"]), short({ q: x.quotes.map((q) => q.url), order: x.order }));
        check("... the same workflow under its own externalId scumble-run-42-q", x.quoteBody && x.quoteBody.externalId === "scumble-run-42-q" && eq({ ...x.quoteBody, externalId: 0 }, { ...x.body, externalId: 0 }) && !problems(x.quoteBody, "WorkflowTemplate").length, short(x.quoteBody && x.quoteBody.externalId));
        check("4 Buzz, under the default 100: no question, the estimate in the bar at once", !x.err && !x.asks.length && x.progress.some((f) => f.note === "about 4 Buzz" && f.urgent === true && f.status === "estimate"), x.err || short(x.progress));
        check("... the notes say what Civitai charged, info has the estimate", x.out && eq(x.out.notes, ["Civitai charged 4 Buzz."]) && x.out.info.estimate === 4, short(x.out && [x.out.notes, x.out.info]));
        const long = await run(ereq({ runId: "r".repeat(200) }));
        check("a long run id: the whatif's id at most 128 characters, ending -q, unlike the real one", long.quoteBody.externalId.length <= 128 && /-q$/.test(long.quoteBody.externalId) && long.quoteBody.externalId !== long.body.externalId && long.body.externalId.length <= 128, short([long.quoteBody.externalId.length, long.body.externalId.length]));

        const over = { quotes: [() => json(200, quoteOf(150))] };
        x = await run(ereq(), { ...over, ask: "yes" });
        check("150 Buzz, above 100, answered yes: asked once, then the run goes", !x.err && x.asks.length === 1 && x.posts.length === 1 && x.out, x.err);
        check("... the question names the estimate and the threshold, Run (about 150 Buzz) / Don't run", /about 150 Buzz for this run, above the 100 Buzz/.test(x.asks[0].message) && x.asks[0].ok === "Run (about 150 Buzz)" && x.asks[0].cancel === "Don't run" && /Settings › API providers › Civitai/.test(x.asks[0].detail) && /Civitai/.test(x.asks[0].title), short(x.asks[0]));
        x = await run(ereq(), { ...over, ask: "no" });
        check("... answered Don't run: not sent, nothing charged, jobSent false", x.err && /not sent \(about 150 Buzz\): you chose Don't run\. Nothing was charged\./.test(x.err) && !x.posts.length && x.ctx.jobSent === false, x.err);
        x = await run(ereq(), { ...over, ask: "timeout" });
        check("... no answer within a minute: not sent", x.err && /no answer came within a minute/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq(), { ...over, ask: "nowindow" });
        check("... the question could not be shown: not sent", x.err && /could not be shown/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq(), over);
        check("... with no window to ask in (no ctx.ask): refused with the estimate and where the threshold is", x.err && /about 150 Buzz/.test(x.err) && /no Scumble window to ask in/.test(x.err) && /Ask above/.test(x.err) && /Nothing was sent/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq(), { ...over, askAbove: 500 });
        check("Ask above 500: 150 Buzz runs unasked", !x.err && x.posts.length === 1, x.err);
        x = await run(ereq(), { quotes: [() => json(200, quoteOf(1))], askAbove: 0, ask: "yes" });
        check("Ask above 0: 1 Buzz asks", !x.err && x.asks.length === 1, x.err);
        x = await run(ereq(), { quotes: [() => json(200, quoteOf(0))], askAbove: 0 });
        check("... 0 Buzz runs unasked even at 0", !x.err && x.posts.length === 1, x.err);
        x = await run(ereq(), { quotes: [() => json(200, quoteOf(150))], askAbove: "250" });
        check("a stored threshold \"250\" counts as 250", !x.err && x.posts.length === 1, x.err);

        x = await run(ereq(), { quotes: [() => json(200, quoteOf(40, { transactions: { list: [], insufficientBuzz: true } }))], ask: "yes" });
        check("not enough Buzz: refused with the estimate and where to buy, never asked, nothing sent", x.err && /does not hold enough Buzz for this run \(about 40 Buzz, Civitai's estimate\)/.test(x.err) && /civitai\.com\/purchase\/buzz/.test(x.err) && !x.asks.length && !x.posts.length, x.err);
        x = await run(ereq(), { quotes: [() => json(402, { title: "Payment Required", detail: "Insufficient buzz" })] });
        check("a whatif answered 402: the Buzz words, nothing sent", x.err && /does not hold enough Buzz/.test(x.err) && /purchase\/buzz/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq(), { quotes: [() => json(200, { id: null, status: "unassigned", steps: [] })] });
        check("a whatif without a cost and no window: refused, no estimate", x.err && /Civitai gave no estimate for this run/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq(), { quotes: [() => json(200, { id: null, status: "unassigned", steps: [] })], ask: "yes" });
        check("... with a window: asked (Run), then sent; no estimate in the bar", !x.err && x.asks.length === 1 && x.asks[0].ok === "Run" && x.posts.length === 1 && !x.progress.some((f) => f.note && f.noteKey !== "stage"), x.err);
        x = await run(ereq(), { quotes: [() => json(200, quoteOf(9, { cost: { base: 9, tips: { civitai: 0, creators: 0 }, total: 9, variable: true } }))], askAbove: 5, ask: "yes" });
        check("a price that is a cap: the question says what is not used is refunded", /refunded/.test(x.asks[0] && x.asks[0].detail), short(x.asks[0]));
        x = await run(ereq(), { quotes: [() => json(503, {})] });
        check("four 503s on the whatif: nothing sent, jobSent still false, no words about a charge", x.err && /Civitai's estimate got no answer after 4 tries/.test(x.err) && /Nothing was sent/.test(x.err) && !/charged/.test(x.err) && x.quotes.length === 4 && !x.posts.length && x.ctx.jobSent === false, x.err);
        x = await run(ereq(), { quotes: [() => json(400, { title: "Bad Request", detail: "The prompt was blocked by content moderation." })] });
        check("a whatif refused by moderation: blocked, never sent again", x.errObj && x.errObj.blocked === true && x.quotes.length === 1 && !x.posts.length, x.err);
        x = await run(ereq(), { quotes: [() => json(401, { title: "Unauthorized" })] });
        check("a whatif refused for the key: the key named, nothing sent", x.err && /refused the key/.test(x.err) && !x.posts.length, x.err);
        x = await run(ereq(), { ...over, ask: (spec, ac) => { ac.abort(); return "cancelled"; } });
        check("Cancel while the question is open: an AbortError, nothing sent, no DELETE, jobSent false", x.errObj && x.errObj.name === "AbortError" && !x.posts.length && !x.deletes.length && x.ctx.jobSent === false, short({ err: x.err, jobSent: x.ctx.jobSent }));
        x = await run(treq(), { ...over, ask: "yes" });
        check("a new image goes through the same estimate", !x.err && x.quotes.length === 1 && x.asks.length === 1 && x.quoteBody.steps[0].input.operation === "createImage", x.err);
        check("limitOf: \"250\" 250, -5 0, 20000 10000, \"x\" / null / \"\" the default 100, 12.6 13", limitOf("250") === 250 && limitOf(-5) === 0 && limitOf(20000) === 10000 && limitOf("x") === 100 && limitOf(null) === 100 && limitOf("") === 100 && limitOf(12.6) === 13);
        const idx = fs.readFileSync(path.join(PROV, "index.js"), "utf8"), main = fs.readFileSync(path.join(ROOT, "electron", "main", "main.js"), "utf8"), set = fs.readFileSync(path.join(ROOT, "electron", "main", "settings.js"), "utf8");
        check("index.js hands the run's ask hook and the threshold to the adapter, and the key row its field", /ctx\.ask = \(spec\) => hooks\.ask\(spec, ac\.signal\)/.test(idx) && /if \(p\.askField\) ctx\.askAbove = askFieldOf\(p\)\.value/.test(idx) && /ask: askFieldOf\(p\)/.test(idx));
        check("main.js answers the ask from the window that started the run, a minute at most; settings default 100", /ask: \(spec, signal\) => askForRun\(sender, spec, signal\)/.test(main) && /RUN_ASK_MS = 60 \* 1000/.test(main) && /civitai: \{ askAbove: 100, mature: false \}/.test(set) && civitai.askField.default === 100 && civitai.askField.max === 10000);
    });

    await section("10. the job's note, recovery, the Cancel's words, the stage in the bar (C3)", async () => {
        const cloudjobs = require(path.join(PROV, "cloudjobs.js"));
        const KEPT = cloudjobs.keptWords("Civitai");
        const mem = (seed = []) => {
            let jobs = seed.map((e) => ({ ...e }));
            return {
                added: [], removed: [],
                list: () => jobs.map((e) => ({ ...e })),
                add(e) { this.added.push({ ...e }); jobs = jobs.filter((x) => x.jobId !== String(e.jobId)).concat([{ ...e, jobId: String(e.jobId) }]); return true; },
                remove(id) { this.removed.push(String(id)); jobs = jobs.filter((x) => x.jobId !== String(id)); },
                drop(ids) { for (const id of ids || []) this.remove(id); },
            };
        };
        let st = mem();
        let flyingSeen = null;
        let x = await run(ereq({ recipe: "flux2_klein" }), { jobs: st, reads: [() => { flyingSeen = cloudjobs.flying.has(WF); return done(); }] });
        const n = st.added[0] || {};
        check("while it runs the workflow counts as in flight, so an ask of the window leaves it to this run", flyingSeen === true, String(flyingSeen));
        check("a run notes its workflow at the submit (provider civitai, the model and recipe, when it started), not the estimate's",
            !x.err && st.added.length === 1 && n.jobId === WF && n.provider === "civitai" && n.model === V.model && n.recipe === "flux2_klein" && Math.abs(n.started - Date.now()) < 60000, short(st.added));
        check("... and takes the note out when the picture is in; nothing in flight is left", st.removed.includes(WF) && st.list().length === 0 && !cloudjobs.flying.has(WF), short({ removed: st.removed }));
        st = mem();
        x = await run(ereq(), { jobs: st, quotes: [() => json(200, quoteOf(40, { transactions: { list: [], insufficientBuzz: true } }))] });
        check("a run refused at its estimate notes nothing (nothing was sent)", x.err && !st.added.length, x.err);
        st = mem();
        x = await run(ereq(), { jobs: st, reads: [wfOf("failed", { output: { errors: ["out of memory"] } })] });
        check("a workflow that failed: the note goes, the words keep no job", x.err && st.list().length === 0 && !x.err.endsWith(KEPT) && !x.ctx.noteKept, x.err);
        st = mem();
        x = await run(ereq(), { jobs: st, reads: [() => json(503, {})] });
        check("status reads that get no answer: the note stays, the words say Scumble brings the picture, nothing stopped",
            x.err && x.err.endsWith(KEPT) && x.ctx.noteKept === true && st.list().length === 1 && st.list()[0].jobId === WF && !x.deletes.length && !cloudjobs.flying.has(WF), x.err);
        st = mem();
        x = await run(ereq(), { jobs: st, reads: [() => json(401, { title: "Unauthorized" })] });
        check("a status read refused (401): the job may still run, so its note stays", x.err && x.err.endsWith(KEPT) && st.list().length === 1, x.err);
        st = mem();
        x = await run(ereq(), { jobs: st, reads: [done(), done()], pictures: [() => new Response("nope", { status: 500 })] });
        check("succeeded but the picture did not come down: paid, so the note stays and the words say so", x.err && /could not be downloaded/.test(x.err) && x.err.endsWith(KEPT) && st.list().length === 1, x.err);
        x = await run(ereq(), { reads: [() => json(503, {})] });
        check("... without a notes file (no data folder) the words promise nothing", x.err && !x.err.endsWith(KEPT) && !x.ctx.noteKept, x.err);

        st = mem();
        x = await run(ereq(), { jobs: st, reads: [wfOf("processing")], abortAt: 2 });
        check("Cancel while it runs: the stop asked, the words say Civitai charges a job that was running, the note goes",
            x.ctx.cancelAsked === true && x.ctx.cancelNote === "It was already running, so Civitai charges it." && st.list().length === 0, short({ note: x.ctx.cancelNote, left: st.list() }));
        x = await run(ereq(), { reads: [wfOf("preparing")], abortAt: 2 });
        check("Cancel while the model loads: Civitai refunds a job that had not started", x.ctx.cancelAsked === true && x.ctx.cancelNote === "It had not started, so Civitai refunds it.", x.ctx.cancelNote);
        x = await run(ereq(), { submits: [() => json(202, wfOf("scheduled"))], abortAt: 1 });
        check("... and while it waits for a worker", x.ctx.cancelNote === "It had not started, so Civitai refunds it.", x.ctx.cancelNote);
        st = mem();
        x = await run(ereq(), { jobs: st, reads: [wfOf("processing")], abortAt: 2, deleteStatus: 500 });
        check("a stop Civitai did not confirm: the job may still run, its note stays, the words say Scumble brings its picture",
            !x.ctx.cancelAsked && x.ctx.noteKept === true && x.ctx.keptWords === KEPT && st.list().length === 1, short({ kept: x.ctx.noteKept, left: st.list() }));
        const idx = fs.readFileSync(path.join(PROV, "index.js"), "utf8");
        check("index.js: Civitai gets the notes file, the Cancel's words carry the refund line and Civitai's own kept words",
            /id === "comfycloud" \|\| typeof p\.recoverJobs === "function"\) && userData\(\)\) ctx\.jobs = cloudjobs\.store/.test(idx) && /ctx\.cancelNote \? " " \+ ctx\.cancelNote/.test(idx) && /ctx\.keptWords \|\| cloudjobs\.KEPT/.test(idx));

        const prep = wfOf("preparing", { preparation: [{ resource: "urn:air:flux2:checkpoint:civitai:1@2", sizeBytes: 9e9, lane: "normal", queuePosition: 2, etaSeconds: 40 }] });
        const load = wfOf("preparing", { preparation: [{ resource: "urn:air:flux2:checkpoint:civitai:1@2", sizeBytes: 9e9, lane: "normal", progress: 0.42, etaSeconds: 12 }] });
        const sched = wfOf("scheduled", { queuePosition: { support: "available", precedingJobs: 3 } });
        x = await run(ereq(), { reads: [prep, prep, load, sched, wfOf("processing", { estimatedProgressRate: 0.5 }), done()] });
        const stages = x.progress.filter((f) => f.noteKey === "stage");
        check("the stage in the bar: waiting for a worker, the model loading (its place, then its share and seconds), the jobs ahead, then nothing; each once and at once",
            !x.err && eq(stages.map((f) => f.note), ["waiting for a Civitai worker", "Civitai is loading the model (place 3, about 40 s)", "Civitai is loading the model (42 %, about 12 s)", "waiting for a Civitai worker (3 jobs ahead)", ""]) && stages.every((f) => f.urgent === true),
            short(stages.map((f) => f.note)));
        const hg = fs.readFileSync(path.join(ROOT, "renderer", "editor", "host_generate.js"), "utf8");
        check("host_generate.js keeps one line per noteKey after the run's label (the estimate stays while the stage changes)", /notes\.set\(k, said\)/.test(hg) && /\[token\.baseLabel, \.\.\.notes\.values\(\)\]\.join\(" · "\)/.test(hg));

        // recovery: each noted workflow read back by its id, nothing sent again
        const H = Date.now();
        const W = (id, status, extra = {}) => ({ id, status, steps: [{ $type: "imageGen", name: "0", status, ...extra }] });
        const routes = {
            "w-done": () => json(200, W("w-done", "succeeded", { output: { images: [{ id: "b1", available: true, url: OUT }] } })),
            "w-run": () => json(200, W("w-run", "processing")),
            "w-prep": () => json(200, W("w-prep", "preparing")),
            "w-fail": () => json(200, W("w-fail", "failed", { output: { errors: ["no_provider_available"] } })),
            "w-gone": () => json(404, { title: "Not Found" }),
            "w-503": () => json(503, {}),
            "w-401": () => json(401, { title: "Unauthorized" }),
            "w-held": () => json(200, W("w-held", "succeeded", { output: { images: [{ id: "b2", available: false, nsfwLevel: "x" }] } })),
            "w-unread": () => json(200, W("w-unread", "succeeded", { output: { images: [{ id: "b3", available: true, url: OUT + "?unread" }] } })),
        };
        const asked = [], picAsk = [];
        const realFetch = globalThis.fetch;
        globalThis.fetch = async (url, init = {}) => {
            const u = new URL(String(url)), method = String(init.method || "GET").toUpperCase();
            if (u.host === "blobs.civitai.test") { picAsk.push({ url: String(url), auth: (init.headers || {}).Authorization || null }); return /unread/.test(u.search) ? new Response("busy", { status: 500 }) : new Response(RESULT, { status: 200, headers: { "content-type": "image/png" } }); }
            asked.push({ method, path: u.pathname, auth: (init.headers || {}).Authorization || null });
            const id = decodeURIComponent(u.pathname.split("/").pop());
            return routes[id] ? routes[id]() : json(404, {});
        };
        const notes = [...Object.keys(routes), "w-old", "w-fly", "w-skip"].map((id) => ({ jobId: id, provider: "civitai", model: "FLUX.2 Klein", recipe: "flux2_klein", started: id === "w-old" ? H - 8 * 24 * 3600e3 : H - 60000 }));
        st = mem(notes);
        cloudjobs.flying.add("w-fly");
        const logs = [];
        let r;
        try {
            r = await civitai.recoverJobs(st, { key: KEY, log: (m) => logs.push(String(m)), sleep: async () => {} }, H, { skip: ["w-skip"] });
        } finally { globalThis.fetch = realFetch; cloudjobs.flying.delete("w-fly"); }
        const left = st.list().map((e) => e.jobId).sort().join(",");
        const pic = r.pictures[0] || {};
        check("recovery: a succeeded workflow comes as its picture (read again for a fresh link), its note stays until the window acks it",
            r.pictures.length === 1 && pic.jobId === "w-done" && Buffer.from(pic.bytes).equals(RESULT) && pic.model === "FLUX.2 Klein" && pic.recipe === "flux2_klein" && st.list().some((e) => e.jobId === "w-done"), short({ ...r, pictures: r.pictures.map((p) => p.jobId) }));
        check("... running and preparing stay (running), a 503 and a 401 stay (unanswered), a picture that did not come down stays (unread)",
            r.running === 2 && r.unanswered === 2 && r.unread === 1 && eq(r.keptIds.slice().sort(), ["w-401", "w-503", "w-prep", "w-run", "w-unread"]), short(r));
        check("... failed, gone (404), withheld and a week-old note go, each with a log line; the in-flight and skipped notes are not read",
            r.dropped === 4 && left === "w-401,w-503,w-done,w-fly,w-prep,w-run,w-skip,w-unread" && !asked.some((a) => /w-old|w-fly|w-skip/.test(a.path)) && logs.filter((m) => /w-fail|w-gone|w-held|w-old/.test(m)).length === 4, short({ left, logs }));
        check("... only GETs of the workflows, each with the key; the picture's link on another host gets no key; nothing is sent again",
            asked.every((a) => a.method === "GET" && a.auth === "Bearer " + KEY && a.path.startsWith("/v2/consumer/workflows/")) && picAsk.length >= 2 && picAsk.every((p) => p.auth === null), short({ asked: asked.length, picAsk }));
        globalThis.fetch = async () => { throw new Error("no fetch without a key"); };
        try { r = await civitai.recoverJobs(mem([notes[0]]), { key: "" }, H); } finally { globalThis.fetch = realFetch; }
        check("... without a key nothing is asked: the notes wait, unanswered", r.unanswered === 1 && r.skipped === "no key" && !r.pictures.length, short(r));
    });

    await section("11. Qwen Image Edit 2511 and Z-Image on sdcpp (C4)", async () => {
        const QR = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "qwen_image_edit_2511.json"), "utf8"));
        const Q = QR.providers.civitai;
        const ZT = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "z_image_turbo.json"), "utf8")).providers.civitai;
        const ZB = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "z_image.json"), "utf8")).providers.civitai;
        const qe = merged("Qwen20bEditImageGenInput").props, qc = merged("Qwen20bCreateImageGenInput").props;
        const qreq = (extra = {}) => ereq({ model: Q.model, options: Q.options, params: defaults(Q.settings), image: png(1000, 752, 1), width: 1000, height: 752, ...extra });
        const qtreq = (extra = {}) => treq({ model: Q.model, options: Q.options, params: defaults(Q.settings), ...extra });
        const zreq = (v, extra = {}) => treq({ model: v.model, options: v.options, params: defaults(v.settings), ...extra });
        const within = (rows, props) => rows.every((r) => r.key in props && (!r.spec[1] || (r.spec[1].min == null || r.spec[1].min >= (deref(props[r.key]).minimum ?? -Infinity)) && (r.spec[1].max == null || r.spec[1].max <= (deref(props[r.key]).maximum ?? Infinity))));

        check("the Qwen recipe: Civitai alone and its default; the edit on 2511, a new image on latest (each in its schema's enum)",
            QR.default === "civitai" && eq(Object.keys(QR.providers), ["civitai"]) && Q.options.version === "2511" && qe.version.enum.includes("2511") && Q.options.text_version === "latest" && qc.version.enum.includes("latest"), short(Q.options));
        check("... ten pictures at most (the crop and nine references, the schema's maxItems), sizes 64..2048 on an 8 px grid, the prompt at most 10,000",
            Q.options.max_images === qe.images.maxItems && Q.options.min === qc.width.minimum && Q.options.max === qc.width.maximum && Q.options.step === 8 && eq(Q.limits, { max: 2048, step: 8, min: 64, maxPixels: 1048576 }) && Q.options.prompt_max === qe.prompt.maxLength);
        check("... its Settings rows are fields of the Qwen input, inside the schema's ranges", within(Q.settings, qe), short(Q.settings.map((r) => r.key)));

        let x = await run(qreq({ references: [REF[0], REF[1]], negative: "blurry" }));
        check("an edit: sdcpp / qwen / 20b, editImage on 2511, the crop then the references, no width or height (read-only: Civitai takes the crop's)",
            !x.err && x.input.engine === "sdcpp" && x.input.ecosystem === "qwen" && x.input.model === "20b" && x.input.operation === "editImage" && x.input.version === "2511" && !("width" in x.input) && !("height" in x.input) && x.input.images.length === 3 && same(x.input.images[0], png(1000, 752, 1)) && same(x.input.images[2], REF[1]), x.err || short(x.input));
        check("... only Qwen20bEditImageGenInput fields, each in its enum and range; the negative prompt and png sent", !problems(x.input, "Qwen20bEditImageGenInput").length && x.input.negativePrompt === "blurry" && x.input.outputFormat === "png" && x.input.steps === 20 && x.input.cfgScale === 2.5, short(problems(x.input, "Qwen20bEditImageGenInput")));
        check("... the info names the model and its release", x.out && /^qwen\/20b 2511$/.test(x.out.info.model) && x.out.info.size === "the first picture's", short(x.out && x.out.info));
        x = await run(qreq({ image: png(1001, 752, 1), width: 1001 }));
        check("a crop off the 8 px grid is refused before anything is sent, in Qwen's name", x.err && /Civitai Qwen Image Edit 2511 takes 64 to 2048 pixels a side in steps of 8; the crop is 1001 × 752/.test(x.err) && !x.quotes.length && !x.posts.length, x.err);
        x = await run(qreq({ references: Array.from({ length: 10 }, (_, i) => png(64, 64, i)) }));
        check("eleven pictures (the crop and ten references) are refused", x.err && /at most 10 pictures, the crop included; this run has 11/.test(x.err) && !x.posts.length, x.err);
        x = await run(qtreq({ width: 1000, height: 752 }));
        check("a new image: createImage on latest at the asked size on the 8 px grid, only Qwen20bCreateImageGenInput fields",
            !x.err && x.input.operation === "createImage" && x.input.version === "latest" && x.input.width === 1000 && x.input.height === 752 && !("images" in x.input) && !problems(x.input, "Qwen20bCreateImageGenInput").length, x.err || short(problems(x.input, "Qwen20bCreateImageGenInput")));
        x = await run(qtreq({ references: [REF[2]] }));
        check("... with a reference: the 2511 edit on it, no size (the answer comes at the reference's)", !x.err && x.input.operation === "editImage" && x.input.version === "2511" && !("width" in x.input) && x.input.images.length === 1 && !problems(x.input, "Qwen20bEditImageGenInput").length, x.err || short(x.input));

        for (const [v, name, schema, steps, cfg] of [[ZT, "turbo", "ZImageTurboCreateImageGenInput", 9, 1], [ZB, "base", "ZImageBaseCreateImageGenInput", 20, 4]]) {
            const props = merged(schema).props;
            check(`Z-Image ${name}: Generate new only, no references, sizes 64..2048 on a 16 px grid, the rows inside the schema`,
                v.edit === false && v.options.text_refs === false && v.options.ecosystem === "zImage" && v.options.model === name && v.options.min === props.width.minimum && v.options.max === props.width.maximum && v.options.step === 16 && within(v.settings, props)
                && defaults(v.settings).steps === steps && defaults(v.settings).cfgScale === cfg && steps === deref(props.steps).default && cfg === deref(props.cfgScale).default, short(v.options));
            x = await run(zreq(v, { width: 1344, height: 760 }));
            check(`... a run: createImage, sdcpp / zImage / ${name}, no version, 1344 x 768 on the grid, only ${schema} fields`,
                !x.err && x.input.engine === "sdcpp" && x.input.ecosystem === "zImage" && x.input.model === name && x.input.operation === "createImage" && !("version" in x.input) && x.input.width === 1344 && x.input.height === 768 && !problems(x.input, schema).length, x.err || short(problems(x.input, schema)));
        }
        const lay = civitai.textLayout(zreq(ZT, { references: [REF[0]] }));
        x = await run(zreq(ZT, { references: [REF[0]] }));
        check("Z-Image with reference layers shown: the route declares the drop, and the adapter sends createImage without them",
            lay && /Z-Image Turbo makes a new image from the prompt alone/.test(lay.drops || "") && !x.err && x.input.operation === "createImage" && !("images" in x.input), short({ drops: lay && lay.drops, err: x.err }));
        const idx = fs.readFileSync(path.join(ROOT, "electron", "main", "recipes_store.js"), "utf8");
        check("the recipes load: Qwen 2511 named in the recipes folder, both Z-Image recipes list civitai", fs.existsSync(path.join(ROOT, "recipes", "qwen_image_edit_2511.json")) && !!ZT && !!ZB && /TEXT_PROVIDERS = new Set\(\[[^\]]*"civitai"/.test(idx));
    });

    await section("12. SDXL (Civitai): a variant of the crop, a new image, the Checkpoint by its AIR (C5)", async () => {
        const SR = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "sdxl.json"), "utf8"));
        const X = SR.providers.civitai;
        const sv = merged("SdxlVariantImageGenInput").props, sc = merged("SdxlCreateImageGenInput").props;
        const sreq = (extra = {}) => ereq({ model: X.model, options: X.options, params: defaults(X.settings), image: png(1152, 896, 1), width: 1152, height: 896, ...extra });
        const streq = (extra = {}) => treq({ model: X.model, options: X.options, params: defaults(X.settings), ...extra });
        const rows = Object.fromEntries(X.settings.map((r) => [r.key, r]));
        check("the recipe: Civitai alone and its default, sdcpp / sdxl, the 1.5 MP class on a 16 px grid",
            SR.default === "civitai" && eq(Object.keys(SR.providers), ["civitai"]) && X.options.engine === "sdcpp" && X.options.ecosystem === "sdxl" && X.limits.pixels === 1572864 && X.options.step === 16 && X.options.min === sv.width.minimum && X.options.max === sv.width.maximum);
        check("... every row a field of the variant input; Strength, Steps and CFG inside the schema; the Sampler and Schedule lists the schema's enums",
            X.settings.every((r) => r.key in sv) && rows.strength.spec[1].default === deref(sv.strength).default && rows.strength.spec[1].max <= sv.strength.maximum && rows.steps.spec[1].max <= deref(sv.steps).maximum && rows.cfgScale.spec[1].max <= deref(sv.cfgScale).maximum
            && rows.sampleMethod.spec[0].every((m) => S.SdCppSampleMethod.enum.includes(m)) && rows.sampleMethod.spec[0].length === S.SdCppSampleMethod.enum.length && rows.schedule.spec[0].every((m) => S.SdCppSchedule.enum.includes(m)) && rows.schedule.spec[1].default === sv.schedule.default && rows.sampleMethod.spec[1].default === sv.sampleMethod.default, short(X.settings.map((r) => [r.key, r.spec[1]])));
        check("... the Checkpoint's default is the schema's and an AIR", rows.checkpointModel.spec[1].default === sv.checkpointModel.default && new RegExp(sv.checkpointModel.pattern.replace(/\?<\w+>/g, "")).test(rows.checkpointModel.spec[1].default));
        let x = await run(sreq({ negative: "lowres" }));
        check("Generate: createVariant of the crop alone (image, not images) at its size, Strength 0.7, the Checkpoint, only SdxlVariantImageGenInput fields",
            !x.err && x.input.operation === "createVariant" && same(x.input.image, png(1152, 896, 1)) && !("images" in x.input) && x.input.width === 1152 && x.input.height === 896 && x.input.strength === 0.7 && x.input.checkpointModel === rows.checkpointModel.spec[1].default && x.input.negativePrompt === "lowres" && !("version" in x.input) && !problems(x.input, "SdxlVariantImageGenInput").length,
            x.err || short(problems(x.input, "SdxlVariantImageGenInput")));
        const lay = civitai.layout(sreq({ references: [REF[0]] }));
        check("... reference layers are declared dropped (the variant takes the crop alone)", /SDXL varies the crop alone: reference images are left out/.test(lay.drops || "") && lay.pictures.length === 1 && lay.pictures[0].field === "steps[0].input.image", short(lay));
        x = await run(sreq({ params: { ...defaults(X.settings), checkpointModel: "urn:air:pony:checkpoint:civitai:257749@290640" } }));
        check("another checkpoint's AIR goes as given", !x.err && x.input.checkpointModel === "urn:air:pony:checkpoint:civitai:257749@290640", x.err);
        x = await run(sreq({ params: { ...defaults(X.settings), checkpointModel: "https://civitai.com/models/101055" } }));
        check("a civitai.com link the site API does not answer is refused in plain words, nothing sent (C6 resolves the others)", x.err && /the Checkpoint row's link: Civitai has no model 101055/.test(x.err) && !x.quotes.length && !x.posts.length, x.err);
        x = await run(sreq({ params: { ...defaults(X.settings), checkpointModel: "not an air" } }));
        check("... and text that is no AIR as before", x.err && /the Checkpoint row takes an AIR such as urn:air:sdxl:checkpoint:civitai:101055@128078/.test(x.err) && !x.quotes.length && !x.posts.length, x.err);
        x = await run(sreq({ params: { ...defaults(X.settings), checkpointModel: "  " } }));
        check("an empty Checkpoint row sends none (Civitai's default)", !x.err && !("checkpointModel" in x.input), x.err);
        x = await run(streq({ width: 1216, height: 832, references: [REF[0]] }));
        check("Generate new: createImage at the asked size, no picture even with references shown, no Strength, only SdxlCreateImageGenInput fields",
            !x.err && x.input.operation === "createImage" && x.input.width === 1216 && x.input.height === 832 && !("image" in x.input) && !("images" in x.input) && !("strength" in x.input) && !("model" in x.input) && !problems(x.input, "SdxlCreateImageGenInput").length,
            x.err || short(problems(x.input, "SdxlCreateImageGenInput")));
        check("... the info names SDXL without a model", x.out && x.out.info.model === "sdxl", short(x.out && x.out.info));
    });

    await section("13. LoRA rows by AIR or link, the base model, the fees (C6)", async () => {
        const air = require(path.join(PROV, "civitai_air.js"));
        const A9 = "urn:air:flux2:lora:civitai:111@222", A4 = "urn:air:flux2:lora:civitai:333@444";
        const P = air.parseRef;
        check("parseRef: an AIR with its version, a model page, a page with modelVersionId, a download link",
            P(A9).air === A9 && P(A9).versionId === "222" && P("https://civitai.com/models/111/neon-style").modelId === "111" && P("https://civitai.com/models/111?modelVersionId=222").versionId === "222"
            && P("civitai.com/api/download/models/222").versionId === "222" && P("urn:air:sdxl:lora:huggingface:org/repo").air && !P("urn:air:sdxl:lora:huggingface:org/repo").versionId);
        check("... refuses another host, a page that names no model, and text that is no AIR",
            /Only civitai\.com links are read; example\.com is not asked/.test(P("https://example.com/models/111").error || "") && /names no model/.test(P("https://civitai.com/images/5").error || "") && /neither an AIR/.test(P("a neon look").error || ""));
        const site = [];
        const siteFetch = (answers) => async (url, init = {}) => {
            const u = new URL(String(url));
            site.push({ url: String(url), auth: (init.headers || {}).Authorization || null, host: u.host });
            const a = answers[u.pathname];
            return a ? json(200, a) : json(404, { error: "not found" });
        };
        const ver = (id, extra = {}) => ({ id, modelId: 111, name: "v2", baseModel: "Flux.2 Klein 9B", trainedWords: ["neon glow", " "], air: `urn:air:flux2:lora:civitai:111@${id}`, model: { name: "Neon Style", type: "LORA" }, ...extra });
        let got = await air.resolveResource("https://civitai.com/models/111/neon", { fetch: siteFetch({ "/api/v1/models/111": { id: 111, modelVersions: [{ id: 222 }, { id: 200 }] }, "/api/v1/model-versions/222": ver(222) }) });
        check("a model page resolves to its newest version: the AIR, the name, the base model, the trigger words, checked", got.air === A9 && got.label === "Neon Style · v2" && got.base === "Flux.2 Klein 9B" && eq(got.words, ["neon glow"]) && got.checked === true, short(got));
        check("... only civitai.com was asked, with no key", site.length === 2 && site.every((s) => s.host === "civitai.com" && !s.auth), short(site));
        site.length = 0;
        got = await air.resolveResource("https://evil.example/models/111", { fetch: siteFetch({}) });
        check("a link to another host asks nobody", got.error && !site.length, short(got));
        got = await air.resolveResource(A9, { fetch: siteFetch({}) });
        check("an AIR the site API does not show is kept as typed, unchecked, with a note", got.air === A9 && got.checked === false && /kept as typed, unchecked/.test(got.note || ""), short(got));
        got = await air.resolveResource("https://civitai.com/models/999", { fetch: siteFetch({}) });
        check("... a link it does not show is refused (there is no AIR to keep)", /Civitai has no model 999/.test(got.error || ""), short(got));
        got = await air.resolveResource(A9, { fetch: siteFetch({ "/api/v1/model-versions/222": ver(222, { model: { name: "Base", type: "Checkpoint" } }) }) });
        check("a checkpoint offered as a LoRA is refused by its type", /Base is a Checkpoint, not a LoRA/.test(got.error || ""), short(got));
        got = await air.resolveResource("https://civitai.com/models/111?modelVersionId=222", { fetch: siteFetch({ "/api/v1/model-versions/222": ver(222, { air: undefined, baseModel: "SDXL 1.0" }) }) });
        check("... a version answer without an air gets one from its base model", got.air === "urn:air:sdxl:lora:civitai:111@222", short(got));
        const F = air.baseFits;
        check("baseFits: Klein 9B on 9b fits, on 4b not; Pony fits SDXL; SDXL does not fit Klein; an unknown base never refuses",
            F("Flux.2 Klein 9B", "klein", "9b").fits === true && F("Flux.2 Klein 9B", "klein", "4b-base").fits === false && F("Pony", "sdxl").fits === true && F("SDXL 1.0", "klein", "9b").fits === false && F(null, "klein").fits === null && F("Qwen", null).fits === null);
        check("every Civitai variant declares loras by AIR with a family the table knows",
            ["flux2_klein", "qwen_image_edit_2511", "z_image_turbo", "z_image", "sdxl"].every((f) => { const o = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", f + ".json"), "utf8")).providers.civitai.options; return o.loras === "air" && !!air.FAMILIES[o.lora_family]; }));
        const rows = (list) => ({ rows: list, air: true });
        let x = await run(ereq({ loras: rows([{ name: A9, strength: 0.8, on: true, base: "Flux.2 Klein 9B", label: "Neon" }, { name: A4, strength: 1, on: false }]) }));
        check("a run: the switched-on rows as Civitai's map { air: strength } in the quote and the submit, the edit input still the schema's",
            !x.err && eq(x.input.loras, { [A9]: 0.8 }) && eq(x.quoteBody.steps[0].input.loras, { [A9]: 0.8 }) && !problems(x.input, "Flux2KleinEditImageInput").length, x.err || short(problems(x.input, "Flux2KleinEditImageInput")));
        check("... the answer names what went (loras_sent)", x.out && eq(x.out.loras, [{ name: A9, strength: 0.8 }]), short(x.out && x.out.loras));
        x = await run(ereq({ loras: rows([{ name: A9, strength: 1, on: true, base: "SDXL 1.0", label: "Old" }]) }));
        check("a row made for another base model is refused before anything is sent", /the LoRA Old is made for SDXL 1\.0, and this recipe runs FLUX\.2 Klein\. Nothing was sent/.test(x.err || "") && !x.quotes.length && !x.posts.length, x.err);
        x = await run(ereq({ params: { ...defaults(V.settings), modelVersion: "4b" }, loras: rows([{ name: A9, strength: 1, on: true, base: "Flux.2 Klein 9B" }]) }));
        check("... a 9B LoRA on the 4b Model row too", /Model row runs Klein 4B/.test(x.err || "") && !x.posts.length, x.err);
        x = await run(ereq({ loras: rows([{ name: "https://civitai.com/models/111", strength: 1, on: true }]) }));
        check("a row that still holds a link is refused (the row turns it into its AIR)", /is no AIR: pick it again in the LoRAs section/.test(x.err || "") && !x.posts.length, x.err);
        x = await run(ereq({ loras: rows(Array.from({ length: 6 }, (_, i) => ({ name: `urn:air:flux2:lora:civitai:1${i}@2${i}`, strength: 1, on: true }))) }));
        check("more than five switched-on rows are refused", /takes at most 5 LoRAs; the rows switch on 6/.test(x.err || "") && !x.posts.length, x.err);
        x = await run(ereq({ options: { ...V.options, loras: undefined }, loras: rows([{ name: A9, strength: 1, on: true }]) }));
        check("a variant that declares no AIR LoRAs sends none", !x.err && !("loras" in x.input), x.err);
        x = await run(ereq({ loras: rows([{ name: A9, strength: 1, on: true }]) }), { quotes: [() => json(200, quoteOf(12, { cost: { base: 10, tips: {}, total: 12, fees: { [A9]: 2 } } }))] });
        const est = x.progress.find((f) => f.status === "estimate");
        check("the creator's licence fee: in the bar beside the estimate, and in the run's notes",
            !x.err && est && est.note === "about 12 Buzz (2 in LoRA fees)" && (x.out.notes || []).some((n) => /2 Buzz of the estimate were licence fees to LoRA creators/.test(n)), x.err || short([est, x.out && x.out.notes]));
        check("... estimateOf sums cost.fees", civitai._estimateOf({ cost: { total: 9, fees: { a: 1.5, b: 2, c: "x" } } }).fees === 3.5);
        const SX = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "sdxl.json"), "utf8")).providers.civitai;
        x = await run(ereq({ model: SX.model, options: SX.options, image: png(1152, 896, 1), params: { ...defaults(SX.settings), checkpointModel: "https://civitai.com/models/257749/pony" } }),
            { site: { "/api/v1/models/257749": { id: 257749, modelVersions: [{ id: 290640 }] }, "/api/v1/model-versions/290640": { id: 290640, modelId: 257749, baseModel: "Pony", air: "urn:air:pony:checkpoint:civitai:257749@290640", model: { name: "Pony", type: "Checkpoint" } } } });
        check("SDXL's Checkpoint row takes a civitai.com link: resolved to its AIR before the quote, the site asked with no key",
            !x.err && x.input.checkpointModel === "urn:air:pony:checkpoint:civitai:257749@290640" && x.site.length === 2 && x.site.every((s) => !s.auth), x.err || short(x.site));
        const { _lorasOfRequest } = require(path.join(PROV, "index.js"));
        const lr = _lorasOfRequest({ air: true, rows: [{ name: A9, strength: 1, on: true, base: "Flux.2 Klein 9B", label: "Neon", extra: 1 }] });
        check("main's request check keeps an AIR row's base and label and the air mark", lr && lr.air === true && lr.rows[0].base === "Flux.2 Klein 9B" && lr.rows[0].label === "Neon" && !("extra" in lr.rows[0]) && !("declared" in lr), short(lr));
    });

    await section("14b. the status line on a Civitai run (live 2026-12-30): the model the run used, the charge line no warning", async () => {
        const U = await import(require("url").pathToFileURL(path.join(ROOT, "renderer", "editor", "host_util.js")).href);
        const rec = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "flux2_klein.json"), "utf8"));
        const r = { ...rec, ...rec.providers.civitai, name: rec.name };
        check("Klein on Civitai at 4b is named 4B, at 9b 9B; no params or another host: the recipe's own name",
            /\[klein\] 4B via Civitai/.test(U.viaLine(r, "Civitai", 31, null, { modelVersion: "4b" })) && /\[klein\] 9B via Civitai/.test(U.viaLine(r, "Civitai", 31, null, { modelVersion: "9b" }))
            && U.viaLine(r, "Civitai", 31) === rec.name + " via Civitai, 31 s" && U.runName({ name: "X", options: {} }, { modelVersion: "4b" }) === "X",
            short([U.viaLine(r, "Civitai", 31, null, { modelVersion: "4b" }), U.viaLine(r, "Civitai", 31)]));
        const ed = { statusKind: "info" };
        check("\"Civitai charged N Buzz.\" alone keeps the line info; a note that says something was left out still makes it warn",
            U.notesKind(ed, ["Civitai charged 6 Buzz."]) === "info" && U.notesKind(ed, ["Civitai charged 6 Buzz.", "The second reference stayed out."]) === "warn");
    });
    await section("14. the crop's size: Highres fix max stops at 1 MP on Civitai's edits (Civitai bills by the pixel, live 2026-12-29)", async () => {
        const S = await import(require("url").pathToFileURL(path.join(ROOT, "renderer", "editor", "stitch.js")).href);
        const W = 4000, H = 3000;
        const planOf = (b, l, mode) => S.planCrop({ width: W, height: H, gen: { mode: "api", denoise: 1 }, crop: { context: "auto", feather: "auto", fill: "none", paste: "selection" }, params: { padding: 0, target_size: 0, feather: 0, multiple_of: 16 }, limits: { ...l, mode }, base: null }, { bounds: b, fullW: W, fullH: H });
        const lim = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", f + ".json"), "utf8")).providers.civitai.limits;
        const area = (p) => p.ew * p.eh;
        const K = lim("flux2_klein"), Q = lim("qwen_image_edit_2511"), SX = lim("sdxl");
        check("Klein's and Qwen 2511's Civitai limits carry maxPixels 1 MP; SDXL keeps its own 1.5 MP pixels", K.maxPixels === 1048576 && Q.maxPixels === 1048576 && !SX.maxPixels && SX.pixels === 1572864, short([K, Q, SX]));
        const box = [1000, 1000, 1600, 1450];
        const pm = planOf(box, K, "max"), p2 = planOf(box, K, "x2"), pc = planOf(box, K, "crop");
        check("max: a 600 x 450 selection goes at most 1 MP (not 2048 a side)", area(pm) <= 1048576 && area(pm) > 800000 && pm.ew % 16 === 0 && pm.eh % 16 === 0, `${pm.ew} x ${pm.eh}`);
        check("x2 still doubles it past 1 MP (up to 2048 a side)", area(p2) > 1048576 && Math.max(p2.ew, p2.eh) <= 2048, `${p2.ew} x ${p2.eh}`);
        check("crop keeps the crop's own size (on the 16 px grid)", Math.abs(pc.ew - pc.cw) <= 16 && Math.abs(pc.eh - pc.ch) <= 16, `${pc.ew} x ${pc.eh} for ${pc.cw} x ${pc.ch}`);
        const big = planOf([0, 0, 4000, 3000], K, "max");
        check("max on the whole 4000 x 3000 picture: 1 MP too", area(big) <= 1048576, `${big.ew} x ${big.eh}`);
        const fal = planOf(box, { max: 2048, step: 16, min: 512 }, "max");
        check("a variant without maxPixels still goes to its max (the rule is Civitai's alone)", Math.max(fal.ew, fal.eh) === 2048, `${fal.ew} x ${fal.eh}`);
    });

    await section("15. the LoRA search: Civitai's public model list, SFW only, the previews by main (C8)", async () => {
        const AIRM = require(path.join(PROV, "civitai_air.js"));
        const asked = [];
        const img = (level, id) => ({ url: `https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/${id}/orig`, nsfwLevel: level, type: "image", width: 1024 });
        const page = {
            items: [
                { id: 1, name: "Neon Lines", type: "LORA", nsfw: false, nsfwLevel: 1, creator: { username: "ann" }, stats: { downloadCount: 12345, thumbsUpCount: 9 },
                    modelVersions: [{ id: 11, name: "v2", baseModel: "Flux.2 Klein 9B", trainedWords: ["neonlines"], images: [img(8, "x-rated"), img(1, "safe-one")] }] },
                { id: 2, name: "Mature Thing", type: "LORA", nsfw: false, nsfwLevel: 29, modelVersions: [{ id: 21, baseModel: "Flux.2 Klein 9B", images: [img(1, "a")] }] },
                { id: 3, name: "Flagged", type: "LORA", nsfw: true, nsfwLevel: 1, modelVersions: [{ id: 31, baseModel: "Flux.2 Klein 9B", images: [img(1, "b")] }] },
                { id: 4, name: "Four B only", type: "LORA", nsfw: false, nsfwLevel: 1, modelVersions: [{ id: 41, baseModel: "Flux.2 Klein 4B", images: [img(1, "c")] }] },
                { id: 5, name: "Newer Qwen, older Klein", type: "LORA", nsfw: false, nsfwLevel: 3, modelVersions: [{ id: 51, baseModel: "Qwen 2.1", images: [] }, { id: 52, name: "k", baseModel: "Flux.2 Klein 9B-base", images: [img(2, "pg13")] }] },
                { id: 6, name: "A checkpoint", type: "Checkpoint", nsfw: false, nsfwLevel: 1, modelVersions: [{ id: 61, baseModel: "Flux.2 Klein 9B", images: [] }] },
                { id: 7, name: "No safe picture", type: "LORA", nsfw: false, nsfwLevel: 1, modelVersions: [{ id: 71, baseModel: "Flux.2 Klein 9B", images: [img(4, "r"), { url: "https://evil.example/x.jpg", nsfwLevel: 1 }] }] },
            ],
            metadata: { nextCursor: "17344|462|2324315" },
        };
        const fake = async (url, init) => { asked.push({ url, init }); return { ok: true, status: 200, json: async () => page }; };
        const got = await AIRM.searchLoras({ query: "neon", family: "klein", size: "9b", sort: "Highest Rated" }, { fetch: fake });
        const u = new URL(asked[0].url);
        check("the search asks civitai.com/api/v1/models with types LORA, nsfw false, the query, the sort and Klein 9B's two base names, no key",
            u.origin + u.pathname === "https://civitai.com/api/v1/models" && u.searchParams.get("types") === "LORA" && u.searchParams.get("nsfw") === "false" && u.searchParams.get("query") === "neon"
            && u.searchParams.get("sort") === "Highest Rated" && eq(u.searchParams.getAll("baseModels"), ["Flux.2 Klein 9B", "Flux.2 Klein 9B-base"]) && !JSON.stringify(asked[0].init || {}).match(/authorization/i), asked[0].url);
        const ids = got.items.map((x) => x.modelId);
        check("a model rated above PG-13, one flagged nsfw, a 4B LoRA under 9B and a checkpoint are not listed", eq(ids, [1, 5, 7]), short(ids));
        const n = got.items[0];
        check("a card: name, version, base, creator, downloads, words, the first SAFE preview at 320 px (the X-rated one skipped)",
            n.name === "Neon Lines" && n.versionId === 11 && n.base === "Flux.2 Klein 9B" && n.creator === "ann" && n.downloads === 12345 && eq(n.words, ["neonlines"])
            && n.picture === "https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/safe-one/width=320", short(n));
        check("the version that fits is taken (the newer Qwen one skipped), PG-13 counts as safe", got.items[1].versionId === 52 && /pg13\/width=320$/.test(got.items[1].picture), short(got.items[1]));
        check("no picture when only an R one or one on another host is there", got.items[2].picture === null);
        check("the next page's cursor is passed on", got.next === "17344|462|2324315");
        asked.length = 0;
        await AIRM.searchLoras({ family: "klein", size: "4b", cursor: "17344|462|2324315" }, { fetch: fake });
        const u2 = new URL(asked[0].url);
        check("4B asks the 4B names, no query when none, the cursor, Most Downloaded by default", eq(u2.searchParams.getAll("baseModels"), ["Flux.2 Klein 4B", "Flux.2 Klein 4B-base"]) && !u2.searchParams.has("query") && u2.searchParams.get("cursor") === "17344|462|2324315" && u2.searchParams.get("sort") === "Most Downloaded", asked[0].url);
        asked.length = 0;
        const bad = await AIRM.searchLoras({ family: "klein", cursor: "a&nsfw=true" }, { fetch: fake });
        const nof = await AIRM.searchLoras({ family: "nosuch" }, { fetch: fake });
        check("a cursor that is no cursor and an unknown family are refused before a request", bad.error && nof.error && !asked.length, short([bad, nof]));
        check("the other families' base names: Qwen, SDXL / Pony / Illustrious / NoobAI, Z-Image Turbo and Base",
            eq(AIRM.SEARCH_BASES.qwen(), ["Qwen"]) && eq(AIRM.SEARCH_BASES.sdxl(), ["SDXL 1.0", "Pony", "Illustrious", "NoobAI"]) && eq(AIRM.SEARCH_BASES.zimage(), ["ZImageTurbo", "ZImageBase"]));
        const e404 = await AIRM.searchLoras({ family: "klein" }, { fetch: async () => ({ ok: false, status: 503, json: async () => null }) });
        check("an unanswered search says so", /HTTP 503/.test(e404.error || ""), short(e404));
        // the previews
        const pics = [];
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
        const hdr = (o) => ({ get: (k) => o[k.toLowerCase()] ?? null });
        const pf = async (url, init) => {
            pics.push({ url, init });
            if (url.startsWith("https://image.civitai.com/")) return { ok: false, status: 301, headers: hdr({ location: "https://blobs-b2.civitai.com/file/x.jpg" }) };
            return { ok: true, status: 200, headers: hdr({ "content-type": "image/jpeg", "content-length": String(jpeg.length) }), arrayBuffer: async () => jpeg };
        };
        const ok = await AIRM.fetchPicture(n.picture, { fetch: pf });
        check("a preview: asked with redirect manual, the CDN's 301 to blobs-*.civitai.com followed, a data URL back", ok.src === "data:image/jpeg;base64," + jpeg.toString("base64") && pics.length === 2 && pics.every((x) => x.init.redirect === "manual"), short(ok));
        pics.length = 0;
        const again = await AIRM.fetchPicture(n.picture, { fetch: pf });
        check("... and kept: asked again, no request", again.src === ok.src && !pics.length);
        const off = await AIRM.fetchPicture("https://evil.example/width=320", { fetch: pf });
        const orig = await AIRM.fetchPicture("https://image.civitai.com/a/b/orig", { fetch: pf });
        check("another host, or an address that is not the search's own 320 px one, is refused unasked", off.error && orig.error && !pics.length, short([off, orig]));
        const away = await AIRM.fetchPicture("https://image.civitai.com/a/away/width=320", { fetch: async () => ({ ok: false, status: 302, headers: hdr({ location: "https://evil.example/p.jpg" }) }) });
        const html = await AIRM.fetchPicture("https://image.civitai.com/a/html/width=320", { fetch: async () => ({ ok: true, status: 200, headers: hdr({ "content-type": "text/html" }), arrayBuffer: async () => Buffer.from("<html>") }) });
        const huge = await AIRM.fetchPicture("https://image.civitai.com/a/huge/width=320", { fetch: async () => ({ ok: true, status: 200, headers: hdr({ "content-type": "image/png", "content-length": String(5e6) }), arrayBuffer: async () => Buffer.alloc(10) }) });
        check("a redirect off Civitai, a page that is no picture and one above 2 MB are refused", /evil\.example/.test(away.error || "") && /no picture/.test(html.error || "") && /too large/.test(huge.error || ""), short([away, html, huge]));
    });

    await section("16. the NSFW switch: off by default, on asks civitai.red for mature LoRAs and previews (C8, 2026-12-29)", async () => {
        const AIRM = require(path.join(PROV, "civitai_air.js"));
        const { DEFAULTS } = require(path.join(ROOT, "electron", "main", "settings.js"));
        check("a new profile has the switch off (settings.civitai.mature false), Ask above kept", DEFAULTS.civitai.mature === false && DEFAULTS.civitai.askAbove === 100, short(DEFAULTS.civitai));
        const img = (level, id) => ({ url: `https://image.civitai.com/x/${id}/orig`, nsfwLevel: level, type: "image" });
        const page = { items: [
            { id: 1, name: "Explicit", type: "LORA", nsfw: true, nsfwLevel: 28, modelVersions: [{ id: 11, baseModel: "Flux.2 Klein 9B", images: [img(16, "xxx")] }] },
            { id: 2, name: "Safe", type: "LORA", nsfw: false, nsfwLevel: 1, modelVersions: [{ id: 21, baseModel: "Flux.2 Klein 9B", images: [img(1, "pg")] }] },
            { id: 3, name: "Blocked", type: "LORA", nsfw: true, nsfwLevel: 32, modelVersions: [{ id: 31, baseModel: "Flux.2 Klein 9B", images: [img(1, "b")] }] },
            { id: 4, name: "Blocked picture only", type: "LORA", nsfw: true, nsfwLevel: 8, modelVersions: [{ id: 41, baseModel: "Flux.2 Klein 9B", images: [img(32, "blk"), img(8, "x")] }] },
        ], metadata: {} };
        const asked = [];
        const fake = async (url) => { asked.push(url); return { ok: true, status: 200, json: async () => page }; };
        const off = await AIRM.searchLoras({ family: "klein", size: "9b" }, { fetch: fake });
        const on = await AIRM.searchLoras({ family: "klein", size: "9b" }, { fetch: fake, mature: true });
        const uOff = new URL(asked[0]), uOn = new URL(asked[1]);
        check("off: civitai.com with nsfw=false, only the safe one listed, answer says mature false", uOff.origin === "https://civitai.com" && uOff.searchParams.get("nsfw") === "false" && eq(off.items.map((x) => x.modelId), [2]) && off.mature === false, short([asked[0], off.items.map((x) => x.modelId)]));
        check("on: civitai.red with nsfw=true, mature models and previews listed, blocked ones (32) never", uOn.origin === "https://civitai.red" && uOn.pathname === "/api/v1/models" && uOn.searchParams.get("nsfw") === "true" && eq(on.items.map((x) => x.modelId), [1, 2, 4]) && on.mature === true, short([asked[1], on.items.map((x) => x.modelId)]));
        check("on: a card says it is mature, its first preview not blocked is taken", on.items[0].mature === true && /xxx\/width=320$/.test(on.items[0].picture) && on.items[1].mature === false && /\/x\/width=320$/.test(on.items[2].picture), short(on.items));
        check("a window's word cannot turn it on: only main's option counts (a mature field in the search's own arguments is ignored)",
            (await AIRM.searchLoras({ family: "klein", mature: true }, { fetch: fake })).mature === false && new URL(asked[2]).origin === "https://civitai.com");
        check("a civitai.red link resolves like a civitai.com one", eq(AIRM.parseRef("https://civitai.red/models/123?modelVersionId=456"), { versionId: "456" }) && eq(AIRM.parseRef("civitai.red/models/9"), { modelId: "9" }));
        // the switch follows the user's Civitai account, never in the Store build (the user, 2026-12-29)
        const calls = [];
        let acct = { status: 200, items: [{ nsfwLevel: 8 }, { nsfwLevel: 1 }] };
        const af = async (url, init) => { calls.push({ url, auth: init && init.headers && init.headers.Authorization }); return { ok: acct.status === 200, status: acct.status, json: async () => ({ items: acct.items }) }; };
        AIRM._matureCache.clear();
        const st0 = await AIRM.matureFor({ store: true, key: "k1", on: true }, { fetch: af });
        const st1 = await AIRM.matureFor({ store: false, key: null, on: true }, { fetch: af });
        const st2 = await AIRM.matureFor({ store: false, key: "k1", on: false }, { fetch: af });
        check("the Store build: not available, off, Civitai not asked; no key: off with the reason; the setting off: off, unasked",
            st0.available === false && st0.on === false && /Microsoft Store/.test(st0.why) && st1.on === false && /key/.test(st1.why) && st2.on === false && st2.available === true && !calls.length, short([st0, st1, st2]));
        const st3 = await AIRM.matureFor({ store: false, key: "k1", on: true }, { fetch: af });
        const u3 = new URL(calls[0].url);
        check("on with a key: the account asked for R / X / XXX pictures (browsingLevel 28) on civitai.com with the key; an X picture back: on",
            st3.on === true && u3.origin + u3.pathname === "https://civitai.com/api/v1/images" && u3.searchParams.get("browsingLevel") === "28" && calls[0].auth === "Bearer k1", short([st3, calls[0].url]));
        await AIRM.matureFor({ store: false, key: "k1", on: true }, { fetch: af });
        check("... kept for an hour per key: asked again, no request", calls.length === 1);
        // as /api/v1/images answers live (2026-12-29): the level as a word, not a bit mask
        acct = { status: 200, items: [{ nsfwLevel: "None" }, { nsfwLevel: "Mature" }, { nsfwLevel: "X" }] };
        const stw = await AIRM.matureFor({ store: false, key: "kw", on: true }, { fetch: af });
        acct = { status: 200, items: [{ nsfwLevel: "None" }, { nsfwLevel: "Soft" }] };
        const stw2 = await AIRM.matureFor({ store: false, key: "kw2", on: true }, { fetch: af });
        check("the images API's level words: Mature / X back is on, None / Soft only is off; words and masks read alike",
            stw.on === true && stw2.on === false && AIRM.matureLevel("XXX") && AIRM.matureLevel(8) && AIRM.matureLevel("4") && !AIRM.matureLevel("Soft") && !AIRM.matureLevel(2) && !AIRM.matureLevel(32) && !AIRM.matureLevel("Blocked") && calls.length === 3, short([stw, stw2, calls.length]));
        acct = { status: 200, items: [{ nsfwLevel: 1 }, { nsfwLevel: 2 }] };
        const st4 = await AIRM.matureFor({ store: false, key: "k1", on: true, fresh: true }, { fetch: af });
        acct = { status: 200, items: [] };
        const st5 = await AIRM.matureFor({ store: false, key: "k2", on: true }, { fetch: af });
        check("an account that answers only PG / PG-13 or nothing: off, and the reason says no mature pictures came for the key", st4.on === false && /served no mature pictures for your key/.test(st4.why) && st5.on === false && calls.length === 5, short([st4, st5]));
        acct = { status: 401, items: [] };
        const st6 = await AIRM.matureFor({ store: false, key: "k3", on: true }, { fetch: af });
        acct = { status: 503, items: [] };
        const st7 = await AIRM.matureFor({ store: false, key: "k4", on: true }, { fetch: af });
        await AIRM.matureFor({ store: false, key: "k4", on: true }, { fetch: af });
        check("a refused key: off; no answer: off and not kept (asked again next time)", st6.on === false && /refused the stored key/.test(st6.why) && st7.on === false && /HTTP 503/.test(st7.why) && calls.length === 8, short([st6, st7, calls.length]));
        const MAIN = fs.readFileSync(path.join(ROOT, "electron", "main", "main.js"), "utf8");
        check("main: the search's switch is matureFor's answer (Store build, key, setting, account), settings.civitai.mature written only after it says on",
            /mature: \(await civitaiMature\(false\)\)\.on === true/.test(MAIN) && /store: msix\.isStore\(\)/.test(MAIN) && /if \(st\.on\) settings\.set\(\{ civitai: \{ \.\.\.cur, mature: true \} \}\)/.test(MAIN));
        const SRC = fs.readFileSync(path.join(PROV, "civitai.js"), "utf8");
        check("the switch changes no run: civitai.js still sends allowMatureContent false and reads no mature setting", /allowMatureContent: false,/.test(SRC) && !/\.mature\b|settings\.get|civitai\.red/.test(SRC));
    });

    await section("16. the open models on engine comfy (0.1.67): every request against its own schema", async () => {
        const AIRM = require(path.join(PROV, "civitai_air.js"));
        // recipe id: [the edit's schema (null: Generate new only), the new image's, a base model its LoRAs carry]
        const T = {
            civitai_flux3_klein: ["ComfyFlux3KleinDistilledEditImageInput", "ComfyFlux3KleinDistilledCreateImageInput", "Flux.3 Klein"],
            civitai_flux2_dev: ["ComfyFlux2DevEditImageInput", "ComfyFlux2DevCreateImageInput", "Flux.2 D"],
            civitai_flux1_dev: ["ComfyFlux1VariantImageGenInput", "ComfyFlux1CreateImageGenInput", "Flux.1 D"],
            civitai_qwen_image_2_1: ["ComfyQwen21EditImageGenInput", "ComfyQwen21CreateImageGenInput", "Qwen 2.1"],
            civitai_qwen_image_2_1_turbo: ["ComfyQwen21TurboEditImageGenInput", "ComfyQwen21TurboCreateImageGenInput", "Qwen 2.1 Turbo"],
            civitai_krea_2: ["ComfyKrea2EditImageInput", "ComfyKrea2TurboCreateImageGenInput", "Krea 2 Turbo"],
            civitai_moss_image: [null, "ComfyMossImageSftCreateImageInput", "MOSS Image"],
            civitai_minimax_h3_image: ["ComfyMiniMaxH3EditImageInput", "ComfyMiniMaxH3CreateImageInput", "MiniMax H3 Image"],
            civitai_ming_image: ["ComfyMingDesignEditImageGenInput", "ComfyMingDesignCreateImageGenInput", "Ming Image Design 0.1"],
            civitai_boogu: ["ComfyBooguEditImageInput", "ComfyBooguBaseCreateImageGenInput", "Boogu"],
            civitai_boogu_turbo: ["ComfyBooguEditTurboImageInput", "ComfyBooguTurboCreateImageGenInput", "Boogu Turbo"],
            civitai_mage_flow: ["ComfyMageFlow4bEditImageInput", "ComfyMageFlow4bCreateImageGenInput", "MageFlow"],
            civitai_mage_flow_turbo: ["ComfyMageFlow4bEditTurboImageInput", "ComfyMageFlow4bTurboCreateImageGenInput", "MageFlow Turbo"],
            civitai_hidream_o1: ["ComfyHiDreamO1DevEditImageGenInput", "ComfyHiDreamO1DevCreateImageGenInput", "HiDream-O1"],
            civitai_hidream_i1: [null, "ComfyHiDreamI1CreateImageGenInput", "HiDream"],
            civitai_fibo_2: ["ComfyFibo2EditTurboEditImageInput", "ComfyFibo2DevCreateImageInput", "Fibo 2.0"],
            civitai_anima: ["ComfyAnimaVariantImageGenInput", "ComfyAnimaCreateImageGenInput", "Anima"],
            civitai_chroma: [null, "ComfyChromaCreateImageGenInput", "Chroma"],
            civitai_ernie: [null, "ComfyErnieStandardCreateImageGenInput", "Ernie"],
            civitai_ernie_turbo: [null, "ComfyErnieTurboCreateImageGenInput", "Ernie Turbo"],
            civitai_lens_turbo: [null, "ComfyLensTurboCreateImageGenInput", "Lens Turbo"],
            civitai_ideogram_4: [null, "ComfyIdeogram4CreateImageGenInput", "Ideogram 4.0"],
            civitai_pony_v7: [null, "ComfyPonyV7CreateImageGenInput", "Pony V7"],
            civitai_sd_1_5: ["ComfySd1VariantImageGenInput", "ComfySd1CreateImageGenInput", "SD 1.5"],
        };
        const files = fs.readdirSync(path.join(ROOT, "recipes")).filter((f) => /^civitai_.*\.json$/.test(f)).map((f) => f.slice(0, -5)).sort();
        check("every civitai_ recipe is in this table, and the table holds no other", eq(files, Object.keys(T).sort()), short(files));
        const A = "urn:air:any:lora:civitai:1@2";
        for (const [id, [E, N, base]] of Object.entries(T)) {
            const R = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", id + ".json"), "utf8")), v = R.providers.civitai, o = v.options;
            const n = merged(N).props, loras = { rows: [{ name: A, strength: 0.8, on: true, base }] };
            const bad = [];
            const say = (ok, what) => { if (!ok) bad.push(what); };
            say(eq(Object.keys(R.providers), ["civitai"]) && R.family === "Civitai" && / \(Civitai\)$/.test(R.name) && (v.edit === false) === !E, "the recipe's head");
            say(AIRM.FAMILIES[o.lora_family] && AIRM.SEARCH_BASES[o.lora_family]().every((b) => AIRM.FAMILIES[o.lora_family].test(b)) && AIRM.SEARCH_BASES[o.lora_family]().includes(base), "the LoRA family");
            say(o.min >= n.width.minimum && o.max <= n.width.maximum && v.limits.max === o.max && v.limits.min === o.min && v.limits.step === o.step, "the size grid");
            say(v.settings.every((r) => { const own = r.key === "strength" ? merged(E).props : E && !o.text_model ? merged(E).props : n, d = (deref(own[r.key]) || {}).default; return r.key in own && (Array.isArray(r.spec[0]) || r.spec[0] === "STRING" || o.text_model || d === r.spec[1].default); }), "the rows' defaults are the schema's");
            let x = await run(treq({ model: v.model, options: o, params: { ...defaults(v.settings), ...(v.text.fixed || {}) }, loras, width: 1000, height: 760 }));
            say(!x.err && x.input.engine === "comfy" && x.input.operation === "createImage" && !problems(x.input, N).length && x.input.loras && x.input.loras[A] === 0.8 && !("strength" in x.input), "a new image: " + (x.err || problems(x.input, N)));
            if (E) {
                const p = merged(E).props, many = !!p.images, side = o.step === 32 ? 1024 : 768;
                const req = (extra = {}) => ereq({ model: v.model, options: o, params: defaults(v.settings), image: png(side, 640, 1), width: side, height: 640, ...extra });
                if (many) say(o.max_images === p.images.maxItems, "max_images " + o.max_images + " of " + p.images.maxItems);
                x = await run(req({ loras, references: many ? [REF[0]] : [] }));
                say(!x.err && x.input.operation === (many ? "editImage" : "createVariant") && !problems(x.input, E).length && x.input.loras[A] === 0.8 && (many ? x.input.images.length === 2 && same(x.input.images[0], png(side, 640, 1)) : same(x.input.image, png(side, 640, 1))), "an edit: " + (x.err || problems(x.input, E)));
                if (x.input && o.edit_resolution) say(x.input.resolution === Math.round(Math.sqrt(side * 640)) && !("width" in x.input), "the crop's area as resolution: " + x.input.resolution);
                else if (x.input) say(x.input.width === side && x.input.height === 640, "the crop's size");
                if (many) { x = await run(req({ references: Array.from({ length: o.max_images }, () => REF[0]) })); say(/at most/.test(x.err || "") && !x.posts.length, "one picture too many"); }
            }
            check(`${id}: ${E ? "an edit and " : ""}a new image inside Civitai's schema, its LoRAs with it`, !bad.length, bad.join(" | "));
        }
        const fit = (b, f, s) => AIRM.baseFits(b, f, s).fits;
        check("a LoRA of a neighbour family is refused: FLUX.3 Klein under FLUX.2 Klein and the other way, Qwen 2.1 under Qwen 20B, Pony V7 under SDXL, Kontext under FLUX.1, HiDream O1 under I1",
            fit("Flux.3 Klein", "klein", "9b") === false && fit("Flux.2 Klein 9B", "flux3klein") === false && fit("Flux.2 Klein 9B", "flux2dev") === false && fit("Qwen 2.1", "qwen") === false && fit("Qwen 2", "qwen") === false && fit("Qwen", "qwen") === true && fit("Qwen", "qwen21") === false
            && fit("Pony V7", "sdxl") === false && fit("Pony", "sdxl") === true && fit("Pony", "ponyv7") === false && fit("Flux.1 Kontext", "flux1") === false && fit("HiDream-O1", "hidream") === false && fit("Flux.2 Klein 9B", "klein", "9b") === true);
        const F = JSON.parse(fs.readFileSync(path.join(ROOT, "recipes", "civitai_fibo_2.json"), "utf8")).providers.civitai;
        check("Fibo 2.0's new image runs Dev at 30 steps and CFG 5 (its text shape's fixed values), without references", eq(F.text.fixed, { steps: 30, cfgScale: 5 }) && F.options.text_model === "dev" && F.options.text_refs === false);
    });

    const failed = results.filter((x) => !x).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exitCode = failed ? 1 : 0;
})();
