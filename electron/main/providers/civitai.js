// Civitai's Orchestration API (item 91, docs/PLAN_CIVITAI.md C1): one workflow with one `imageGen` step.
//   POST https://orchestration.civitai.com/v2/consumer/workflows?wait=0   { steps: [{ $type: "imageGen", input }], ... }
//   GET  .../v2/consumer/workflows/{id}                                    until succeeded | failed | expired | canceled
//   DELETE .../v2/consumer/workflows/{id}                                  Cancel (Civitai refunds a job not yet started)
// header Authorization: Bearer <key> (a key from civitai.com's account page). Written from Civitai's developer docs and
// their OpenAPI file (developer.civitai.com/openapi/v2-consumers.json, read 2026-12-25); never run against the live API.
//
// The workflow's `externalId` is Civitai's idempotency key: a submit whose answer was lost (no answer, 408 / 425 / 429 /
// 5xx) goes again with the same id, at most SUBMIT_TRIES times, and gets the existing workflow back instead of a second
// paid one. Every workflow asks for safe-for-work results only (`allowMatureContent: false`, `upgradeMode: "manual"`):
// nothing is paid in yellow Buzz, a result Civitai withholds as mature is a plain error. A refusal by Civitai's
// moderation is never sent again (repeated refused prompts can get the account muted).
//
// The Buzz estimate (C2): before the real submit the same workflow goes with `whatif=true` under its own externalId
// (`<externalId>-q`: Civitai answers an earlier workflow for a reused id, a whatif's included). Its `cost.total` and
// `transactions.insufficientBuzz` go through costgate.js: not enough Buzz is refused, the estimate shows in the run's
// bar, above the key row's "Ask above" (settings.civitai.askAbove, 100 Buzz) the window asks first. The run's notes
// say what Civitai charged (the finished workflow's `cost.total`).
//
// Pictures go inline as data URLs (the schema's `images`: "Either A URL, A DataURL or a Base64 string"); the blob
// upload's request body is not described in the OpenAPI file, so it is not used yet. `options.max_bytes` holds each
// picture to that size (an opaque one over it goes as JPEG, util.withinBytes). The answer is asked as PNG
// (`outputFormat`, Civitai's default is JPEG).
//
// A variant's `options`:
//   engine, model           the step's engine and model ("flux2", "klein")
//   max_images              how many pictures an edit's `images` takes, the crop included
//   prompt_max              the longest prompt the model takes (Klein: 1,000 characters, the docs); a longer one is
//                           refused, never cut
//   max_bytes               see above
//   min, max, step          the size grid of a new image (Klein: 512 to 2048, a multiple of 16)
//   text_model              the model a new image from the prompt alone runs on where it is not `model` (Krea 2: "edit"
//                           repaints the crop, "turbo" makes a new image)
//   edit_resolution         an edit whose size Civitai derives from `resolution` (its square the pixel budget, the first
//                           picture's shape kept: Qwen Image 2.1, Ming): the crop's own area goes there
// The open models on engine "comfy" (0.1.67) follow the OpenAPI file alone: Civitai's docs pages do not describe them.
// Settings rows go into the step's input under their keys (modelVersion, steps, cfgScale ...).
// A new image (Generate new) runs `createImage` at the asked size; with reference layers it runs `editImage` with the
// references alone as `images`, at the asked size.
"use strict";

const crypto = require("node:crypto");
const { dataUri, downloadImage, pollJob, askStop, isAbort, scrub, retryAfterMs, pngSize, textShape, withinBytes } = require("./util");
const { layoutOf, refRoles, countOf } = require("./refs");
const { costGate, limitOf } = require("./costgate");
const cloudjobs = require("./cloudjobs");
const { resolveResource, lorasMap } = require("./civitai_air");

const HOST = "orchestration.civitai.com";
const BASE = `https://${HOST}`;
const SUBMIT_TRIES = 4;                 // the first send and three more with the same externalId
const WAIT_MS = 15 * 60 * 1000;
const POLL_MS = [2000, 5000, 10000, 15000];   // the docs' cadence, then every 30 s
const POLL_LATER_MS = 30000;
const TERMINAL = new Set(["succeeded", "failed", "expired", "canceled"]);
// Civitai's AIR, a model's address (the OpenAPI file's pattern without its group names)
const AIR = /^(?:urn:)?(?:air:)?(?:[a-zA-Z0-9_\-/]+:)?(?:[a-zA-Z0-9_\-/]+:)?[a-zA-Z0-9_\-/]+:[a-zA-Z0-9_\-/.]+(?:@[a-zA-Z0-9_\-/.=,%+:]+)?(?:\.[a-zA-Z0-9_-]+)?$/;
// words in a failure that name Civitai's moderation: such a run is never sent again
const BLOCKED = /\bblock|moderat|prohibit|policy|not allowed|violat/i;
const BUY_URL = "https://civitai.com/purchase/buzz";
const ASK_FIELD = { setting: "civitai", key: "askAbove", unit: "Buzz", default: 100, max: 10000 };
const WHERE = "Settings › API providers › Civitai";

const sleepOf = (ctx) => (ms) => (ctx && typeof ctx.sleep === "function" ? ctx.sleep(ms) : new Promise((r) => setTimeout(r, ms)));

/** The step's label for messages: "Civitai FLUX.2 Klein 9b". */
function whoOf(req) {
    const o = req.options || {}, p = req.params || {};
    const name = o.label ? String(o.label) : o.model === "klein" ? "FLUX.2 Klein" : String(o.model || req.model || "");
    return `Civitai ${name}${p.modelVersion ? " " + p.modelVersion : ""}`.trim();
}

/** Civitai's idempotency key for this run: [A-Za-z0-9_-], at most 128 characters. */
function externalIdOf(req, ctx) {
    const raw = String(req.runId || (ctx && typeof ctx.uuid === "function" ? ctx.uuid() : crypto.randomUUID()));
    return ("scumble-" + raw.replace(/[^A-Za-z0-9_-]/g, "-")).slice(0, 128);
}

/** The whatif's own externalId: the run's with "-q" (a reused id answers the earlier workflow instead). */
const quoteIdOf = (externalId) => String(externalId).slice(0, 126) + "-q";

/** What a whatif answer says: { total (whole Buzz, null when it names none), insufficient, variable }. */
function estimateOf(wf) {
    const c = wf && wf.cost && typeof wf.cost === "object" ? wf.cost : null;
    const total = c && c.total != null && Number.isFinite(+c.total) ? Math.max(0, Math.round(+c.total)) : null;
    const t = wf && wf.transactions && typeof wf.transactions === "object" ? wf.transactions : null;
    // cost.fees: the licence fees of the run's LoRAs, keyed by AIR (C6)
    let fees = 0;
    if (c && c.fees && typeof c.fees === "object") for (const v of Object.values(c.fees)) if (Number.isFinite(+v) && +v > 0) fees += +v;
    return { total, insufficient: !!(t && t.insufficientBuzz === true), variable: !!(c && c.variable === true), fees: Math.round(fees * 100) / 100 };
}

/** A size on the grid: the asked shape, the long side at most `max`, the short at least `min`, both multiples of `step`. */
function gridSize(w, h, o) {
    const min = +o.min > 0 ? +o.min : 512, max = +o.max > 0 ? +o.max : 2048, step = +o.step > 0 ? +o.step : 16;
    let s = 1;
    if (Math.max(w, h) * s > max) s = max / Math.max(w, h);
    if (Math.min(w, h) * s < min) s = min / Math.min(w, h);
    const fit = (v) => Math.min(max, Math.max(min, Math.round((v * s) / step) * step));
    return [fit(w), fit(h)];
}

/** The readable part of a problem+json answer (RFC 7807, ValidationProblemDetails' `errors` per field). */
function problemText(j, key) {
    if (!j || typeof j !== "object") return "";
    const parts = [];
    if (typeof j.title === "string" && j.title) parts.push(j.title);
    if (typeof j.detail === "string" && j.detail && j.detail !== j.title) parts.push(j.detail);
    if (j.errors && typeof j.errors === "object") {
        for (const [f, list] of Object.entries(j.errors)) {
            const words = Array.isArray(list) ? list.join(" ") : String(list);
            parts.push(f ? `${f}: ${words}` : words);
        }
    }
    if (!parts.length && typeof j.message === "string") parts.push(j.message);
    return scrub(parts.join(" ").replace(/\s+/g, " ").trim(), key).slice(0, 500);
}

async function readProblem(r, key) {
    let text = "";
    try { text = await r.text(); } catch (_) { text = ""; }
    let j = null;
    try { j = JSON.parse(text); } catch (_) { j = null; }
    return problemText(j, key) || scrub(text, key).slice(0, 300) || `HTTP ${r.status}`;
}

const transient = (s) => s === 408 || s === 425 || s === 429 || s >= 500;

/** The step's input; what the answer's info says about it goes into `info`. Every check comes before anything is sent. */
function inputFor(req, ctx, info) {
    const o = req.options || {};
    const who = whoOf(req);
    const prompt = String(req.prompt || "");
    if (!prompt.trim()) throw new Error(`${who} needs a prompt. Nothing was sent.`);
    if (+o.prompt_max > 0 && prompt.length > +o.prompt_max) {
        throw new Error(`${who} takes prompts of at most ${+o.prompt_max} characters; this one has ${prompt.length}. Shorten it (boxes add their text to the prompt). Nothing was sent.`);
    }
    const input = { engine: String(o.engine || "") };
    // sdcpp's models name their family (`ecosystem`: qwen, zImage, sdxl) beside the model (C4)
    if (o.ecosystem) input.ecosystem = String(o.ecosystem);
    // SDXL names its checkpoint by AIR and has no `model` field
    if (o.model) input.model = String(o.model);
    // a model's release: Qwen 20B edits on 2511 (`version`), makes a new image on `text_version` (latest)
    const versionOf = (edit) => (edit ? o.version : (o.text_version || o.version));
    // an edit whose size the engine takes from its first picture (Qwen: width and height are read-only on editImage)
    const sizeOnEdit = o.edit_size !== false;
    const budget = (w, h) => { input.resolution = Math.min(+o.max || 2048, Math.max(+o.min || 512, Math.round(Math.sqrt(w * h)))); };
    const max = +o.max_images > 0 ? +o.max_images : null;
    const pic = (bytes, what) => {
        const b = withinBytes(bytes, what, o, ctx, who);
        return dataUri(b.bytes, b.mime);
    };
    if (req.kind === "text") {
        // the asked size (the Generate new dialog's, an agent's width and height), else the asked aspect at 1024 x 1024's
        // area, then on the grid
        const [aw, ah] = textShape(req);
        const sized = +req.width > 0 && +req.height > 0;
        const [w, h] = sized ? gridSize(+req.width, +req.height, o) : gridSize(1024 * Math.sqrt(aw / ah), 1024 * Math.sqrt(ah / aw), o);
        input.width = w;
        input.height = h;
        const given = req.references || [];
        const lay = textLayout(req), n = countOf(lay);
        if (lay.max != null && n > lay.max) throw new Error(`${who} takes at most ${lay.max} reference picture${lay.max === 1 ? "" : "s"} for a new image; this run has ${n}: hide reference layers. Nothing was sent.`);
        if (given.length && o.text_refs !== false) {
            input.operation = "editImage";
            input.images = given.map((b, i) => pic(b, `reference picture ${i + 1}`));
            if (!sizeOnEdit) { delete input.width; delete input.height; }
            if (o.edit_resolution) budget(w, h);
            if (versionOf(true)) input.version = String(versionOf(true));
        } else {
            input.operation = "createImage";
            if (o.text_model) input.model = String(o.text_model);
            if (versionOf(false)) input.version = String(versionOf(false));
        }
    } else {
        const lay = layout(req), n = countOf(lay);
        if (max != null && n > max) throw new Error(`${who} takes at most ${max} picture${max === 1 ? "" : "s"}, the crop included; this run has ${n}: hide reference layers or turn Original off. Nothing was sent.`);
        const size = pngSize(Buffer.from(req.image || []));
        if (!size) throw new Error(`${who}: the crop is no PNG. Nothing was sent.`);
        // the stitch sends the crop on the variant's grid (limits); one off it is refused here rather than by Civitai
        const [lo, hi, st] = [+o.min > 0 ? +o.min : 512, +o.max > 0 ? +o.max : 2048, +o.step > 0 ? +o.step : 16];
        if (size.some((v) => v < lo || v > hi || v % st)) throw new Error(`${who} takes ${lo} to ${hi} pixels a side in steps of ${st}; the crop is ${size[0]} × ${size[1]}. Nothing was sent.`);
        if (o.edit_op === "createVariant") {
            // SDXL (C5): an img2img of the crop alone at the Strength row's value, at the crop's size
            input.operation = "createVariant";
            input.width = size[0];
            input.height = size[1];
            input.image = pic(req.image, "crop");
        } else {
            input.operation = "editImage";
            if (sizeOnEdit) { input.width = size[0]; input.height = size[1]; }
            if (o.edit_resolution) budget(size[0], size[1]);
            if (versionOf(true)) input.version = String(versionOf(true));
            input.images = [pic(req.image, "crop"), ...(req.references || []).map((b, i) => pic(b, `reference picture ${i + 1}`))];
        }
    }
    input.prompt = prompt;
    if (req.negative && String(req.negative).trim()) input.negativePrompt = String(req.negative);
    const p = req.params || {};
    if (req.seed != null && req.seed !== "" && !p.random_seed) input.seed = Number(req.seed) >>> 0;
    for (const [k, v] of Object.entries(p)) {
        if (k === "random_seed" || v === "" || v == null) continue;
        // a row only the variant of the crop takes (SDXL's Strength): not on a new image
        if ((o.variant_only || []).includes(k) && input.operation !== "createVariant") continue;
        // a model given by its AIR (SDXL's Checkpoint row, C5): one Civitai would refuse is refused here, nothing sent
        if ((o.air_fields || []).includes(k)) {
            const air = String(v).trim();
            if (!air) continue;
            // a link (https://civitai.com/models/...) fits the pattern's letters too: edit() resolves those first (C6)
            if (!AIR.test(air) || /:\/\//.test(air)) throw new Error(`${who}: the ${k === "checkpointModel" || k === "model" ? "Checkpoint" : k} row takes an AIR such as ${o.air_example || "urn:air:sdxl:checkpoint:civitai:101055@128078"} (the "AIR" on the model's page at civitai.com); "${air.slice(0, 80)}" is none. Nothing was sent.`);
            input[k] = air;
            continue;
        }
        input[k] = v;
    }
    // the LoRA rows (C6): a variant with options.loras "air" takes them as Civitai's map { air: strength }
    if (o.loras === "air" && req.loras && Array.isArray(req.loras.rows) && req.loras.rows.length) {
        const got = lorasMap(req.loras.rows, { family: o.lora_family || null, size: p.modelVersion || null, max: +o.loras_max > 0 ? +o.loras_max : 5 });
        if (got.error) throw new Error(`${who}: ${got.error}. Nothing was sent.`);
        if (got.sent.length) { input.loras = got.map; info.loras = got.sent; }
    }
    input.quantity = 1;
    input.outputFormat = "png";
    info.operation = input.operation;
    info.size = input.width ? `${input.width}x${input.height}` : "the first picture's";
    return input;
}

/** The workflow a run submits: one imageGen step, safe-for-work only, never yellow Buzz. */
function workflowOf(input, externalId) {
    return {
        steps: [{ $type: "imageGen", input }],
        allowMatureContent: false,
        upgradeMode: "manual",
        externalId,
    };
}

/**
 * The request with every AIR row that holds a civitai.com link (SDXL's Checkpoint, C6) turned into its AIR through the
 * public site API (no key goes there); a link that does not resolve refuses the run before anything is sent.
 */
async function withResolvedAirs(req, ctx, who) {
    const o = req.options || {}, p = req.params || {};
    const links = (o.air_fields || []).filter((k) => typeof p[k] === "string" && /civitai\.(com|green)\//i.test(p[k]));
    if (!links.length) return req;
    const params = { ...p };
    for (const k of links) {
        const got = await resolveResource(p[k], { want: "checkpoint", fetch: ctx && typeof ctx.fetch === "function" ? ctx.fetch : undefined });
        if (got.error) throw new Error(`${who}: the ${k === "checkpointModel" || k === "model" ? "Checkpoint" : k} row's link: ${got.error} Nothing was sent.`);
        params[k] = got.air;
    }
    return { ...req, params };
}

/** An edit's pictures: the crop first, then the references, all in `images` (refs.js layoutOf); SDXL's variant the crop alone. */
function layout(req) {
    const o = req.options || {};
    if (o.edit_op === "createVariant") return layoutOf({ seq: [["crop", "steps[0].input.image"]], drops: `Civitai's ${o.label || o.model || "model"} varies the crop alone: reference images are left out` });
    const F = "steps[0].input.images";
    return layoutOf({ seq: [["crop", `${F}[0]`], ...refRoles(req).map(([role, i]) => [role, `${F}[${i + 1}]`, i])], max: +o.max_images > 0 ? +o.max_images : null });
}

/**
 * A new image's references: `images` from its first place (an editImage at the asked size), as many as max_images; a
 * model that makes new images from the prompt alone (Z-Image, `text_refs: false`) declares the drop.
 */
function textLayout(req) {
    const o = req.options || {};
    if (o.text_refs === false) return layoutOf({ drops: `Civitai's ${o.label || o.model || "model"} makes a new image from the prompt alone: reference images are left out` });
    const F = "steps[0].input.images";
    return layoutOf({ seq: refRoles(req).map(([role, i]) => [role, `${F}[${i}]`, i]), max: +o.max_images > 0 ? +o.max_images : null });
}

/**
 * Sends the workflow; a send without an answer, or with 408 / 425 / 429 / 5xx, goes again with the same externalId
 * (Civitai answers the existing workflow then), honouring Retry-After. Answers the workflow JSON.
 */
async function submit(body, ctx, who, { whatif = false } = {}) {
    const url = `${BASE}/v2/consumer/workflows?wait=0${whatif ? "&whatif=true" : ""}`;
    // a whatif runs nothing: a lost answer is asked again by its own id, and ctx.jobSent stays as it is (false)
    const what = whatif ? "Civitai's estimate" : "the submit";
    const headers = { Authorization: "Bearer " + ctx.key, "Content-Type": "application/json" };
    const text = JSON.stringify(body);
    let last = "";
    for (let attempt = 1; attempt <= SUBMIT_TRIES; attempt++) {
        let r;
        try {
            r = await ctx.fetch(url, { method: "POST", headers, body: text });
        } catch (err) {
            if (isAbort(err, ctx)) throw err;
            last = scrub(String((err && err.message) || err), ctx.key);
            if (!whatif) ctx.jobSent = undefined;   // it may have arrived: the next send asks for it by its id
            if (attempt < SUBMIT_TRIES) await sleepOf(ctx)(2000 * attempt);
            continue;
        }
        if (r.ok) {
            let j = null;
            try { j = await r.json(); } catch (_) { j = null; }
            if (whatif) {
                if (!j || typeof j !== "object") throw new Error(`${who}: Civitai's estimate came back unreadable. Nothing was sent.`);
                return j;
            }
            if (!j || typeof j !== "object" || !j.id) throw new Error(scrub(`${who}: Civitai answered the submit without a workflow id; the job may still run and be charged.`, ctx.key));
            return j;
        }
        const words = await readProblem(r, ctx.key);
        if (!transient(r.status)) {
            // a 4xx refusal: nothing ran (a 401 names the key, a moderation refusal is never sent again)
            if (r.status === 401) throw new Error(`${who}: Civitai refused the key (${words}). Check it in Settings › API providers. Nothing was charged.`);
            if (r.status === 402) throw new Error(`${who}: Civitai says the account does not hold enough Buzz for this run (${words}). Buy Buzz at ${BUY_URL}. Nothing was charged.`);
            if (BLOCKED.test(words)) throw Object.assign(new Error(`${who}: Civitai's moderation refused this run (${words}). Change the prompt or the pictures; sending the same again can get the account muted.`), { blocked: true });
            throw new Error(`${who}: Civitai refused the run (HTTP ${r.status}: ${words}). Nothing was charged.`);
        }
        last = `HTTP ${r.status}${words ? " " + words : ""}`;
        if (!whatif) ctx.jobSent = undefined;
        if (attempt < SUBMIT_TRIES) await sleepOf(ctx)(retryAfterMs(r, 2000 * attempt));
    }
    if (whatif) throw new Error(scrub(`${who}: ${what} got no answer after ${SUBMIT_TRIES} tries (${last}). Nothing was sent; try again later.`, ctx.key));
    throw new Error(scrub(`${who}: the submit got no answer after ${SUBMIT_TRIES} tries (${last}); a job may have started at Civitai and be charged.`, ctx.key));
}

/** The first imageGen step of a workflow answer. */
const stepOf = (wf) => (wf && Array.isArray(wf.steps) ? wf.steps.find((s) => s && s.$type === "imageGen") || wf.steps[0] : null) || null;

/** Why a workflow ended without a picture, in Civitai's words; `blocked` when they name its moderation. */
function failureOf(wf, who) {
    const step = stepOf(wf) || {};
    const out = step.output || {};
    const errors = Array.isArray(out.errors) ? out.errors.filter((e) => typeof e === "string" && e) : [];
    const reasons = (Array.isArray(out.images) ? out.images : []).map((b) => b && b.blockedReason).filter(Boolean);
    const words = [...errors, ...reasons].join("; ").slice(0, 400);
    const status = String(wf.status || step.status || "");
    if (reasons.length || BLOCKED.test(words)) {
        return Object.assign(new Error(`${who}: Civitai's moderation refused this run${words ? ` (${words})` : ""}. Change the prompt or the pictures; sending the same again can get the account muted.`), { blocked: true });
    }
    if (status === "expired") return new Error(`${who}: the job expired at Civitai before a worker finished it${words ? ` (${words})` : ""}. It can be sent again.`);
    if (status === "canceled") return new Error(`${who}: Civitai canceled the job${words ? ` (${words})` : ""}; it may have run out of Buzz.`);
    if (/no_provider_available/i.test(words)) return new Error(`${who}: no Civitai worker is free for this model now. Try again later.`);
    return new Error(`${who}: the job failed at Civitai${words ? ` (${words})` : ""}.`);
}

/** The picture a succeeded workflow has, or the plain error of one Civitai withheld. */
function pictureOf(wf, who) {
    const step = stepOf(wf) || {};
    const images = (step.output && Array.isArray(step.output.images)) ? step.output.images : [];
    const ok = images.find((b) => b && b.available !== false && typeof b.url === "string" && b.url);
    if (ok) return ok;
    const held = images.find((b) => b && (b.available === false || b.blockedReason));
    if (held) {
        if (held.blockedReason) return { error: failureOf(wf, who) };
        const level = held.nsfwLevel ? ` (rated ${held.nsfwLevel})` : "";
        return { error: new Error(`${who}: Civitai withheld the result${level}. Scumble asks for safe-for-work results only, so a picture Civitai rates as mature is not delivered; it is charged as a run.`) };
    }
    return { error: failureOf(wf, who) };
}

/** The picture's link is signed and may need the key only on Civitai's own host over https; never another host. */
function keyFor(u, auth) {
    try { const x = new URL(u); return x.protocol === "https:" && x.hostname === HOST && !x.username && !x.password ? { Authorization: auth } : undefined; } catch (_) { return undefined; }
}

const KEPT = cloudjobs.keptWords("Civitai");

/** An error whose job stays noted: its words end with what Scumble does about it. */
function keptError(err) {
    const said = String((err && err.message) || err || "").trim();
    const e = new Error(`${said}${/[.!?]$/.test(said) ? "" : "."} ${KEPT}`);
    e.cause = err;
    return e;
}

/** What a stopped job costs, by the status it had: Civitai refunds a job not yet running and bills one that is. */
function refundWords(status) {
    return status === "processing"
        ? "It was already running, so Civitai charges it."
        : "It had not started, so Civitai refunds it.";
}

/**
 * The run's stage in the bar while it waits (a progress frame with `noteKey: "stage"`): the model loading on a worker
 * (`preparing`: the step's first `preparation` resource, its place, share and seconds left), a wait for a worker
 * (`scheduled` / `unassigned`: the jobs ahead), nothing once it runs. Sent only when the words change.
 */
function stageOf(ctx) {
    let last = null;
    return (wf) => {
        if (!ctx || typeof ctx.progress !== "function" || !wf) return;
        const step = stepOf(wf) || {};
        const st = String(step.status || wf.status || "");
        let words = "";
        if (st === "preparing") {
            const r = Array.isArray(step.preparation) ? step.preparation[0] : null;
            const bits = [];
            if (r && r.queuePosition != null && Number.isFinite(+r.queuePosition)) bits.push(`place ${Math.max(0, Math.round(+r.queuePosition)) + 1}`);
            if (r && r.progress != null && Number.isFinite(+r.progress)) bits.push(`${Math.round(Math.max(0, Math.min(1, +r.progress)) * 100)} %`);
            if (r && r.etaSeconds != null && Number.isFinite(+r.etaSeconds)) bits.push(`about ${Math.max(0, Math.round(+r.etaSeconds))} s`);
            words = `Civitai is loading the model${bits.length ? ` (${bits.join(", ")})` : ""}`;
        } else if (st === "scheduled" || st === "unassigned") {
            const q = step.queuePosition && typeof step.queuePosition === "object" ? step.queuePosition : null;
            const ahead = q && q.precedingJobs != null && Number.isFinite(+q.precedingJobs) ? Math.max(0, Math.round(+q.precedingJobs)) : null;
            words = `waiting for a Civitai worker${ahead ? ` (${ahead} job${ahead === 1 ? "" : "s"} ahead)` : ""}`;
        }
        if (words === last) return;
        last = words;
        try { ctx.progress({ status: st, note: words, noteKey: "stage", urgent: true }); } catch (_) { /* the bar is optional */ }
    };
}

const RECOVER_TIMEOUT_MS = 20000;            // one read of a noted workflow (a start must not wait minutes on Civitai)
const RECOVER_MAX_AGE_MS = 7 * 24 * 3600e3;  // Civitai keeps a workflow 30 days; a note older than a week goes unread

/**
 * The noted Civitai workflows (C3, cloudjobs.js), read whenever the window asks (providers/index.js recoverCloudJobs):
 * a succeeded one is downloaded through a fresh signed link (the workflow read again; a link is never stored) and its
 * note stays until the window opens it (ackCloudJob); one still on its way (`running`), one Civitai did not answer
 * about (`unanswered`: no answer, a 5xx, a 429, a 401 or 403) and a succeeded one whose picture did not come down yet
 * (`unread`) stay noted; a failed, canceled or expired one, one Civitai no longer knows (a 404), one whose picture
 * Civitai withheld or blocked and one noted more than a week ago go, each with a log line. Nothing is sent again.
 * The jobs in flight here (cloudjobs.flying) and the ids of `skip` are left alone; `only` reads those notes alone.
 */
async function recoverJobs(jobs, ctx, now = Date.now(), opts = null) {
    const o = Array.isArray(opts) ? { only: opts } : opts || {};
    const only = Array.isArray(o.only) ? o.only.map(String) : null;
    const skip = new Set([...(Array.isArray(o.skip) ? o.skip : []), ...cloudjobs.flying].map(String));
    const stale = jobs.list().filter((e) => cloudjobs.settled.has(e.jobId)).map((e) => e.jobId);
    if (stale.length) jobs.drop(stale);
    const kinds = {};
    const answer = (pictures, dropped, skipped) => {
        const keptIds = Object.keys(kinds);
        const count = (k) => keptIds.filter((id) => kinds[id] === k).length;
        return { pictures, kept: keptIds.length, keptIds, running: count("running"), unanswered: count("unanswered"), unread: count("unread"), dropped, skipped };
    };
    const all = jobs.list().filter((e) => (!only || only.includes(e.jobId)) && !skip.has(e.jobId) && !cloudjobs.settled.has(e.jobId));
    if (!all.length) return answer([], 0, null);
    const say = (m) => { if (typeof ctx.log === "function") ctx.log(m); };
    const settled = [];
    const fresh = [];
    for (const e of all) {
        if (now - (+e.started || 0) < RECOVER_MAX_AGE_MS) fresh.push(e);
        else { settled.push(e.jobId); say(`Civitai: the noted workflow ${e.jobId} is more than a week old and was dropped unread.`); }
    }
    if (!String(ctx.key || "").trim()) {
        jobs.drop(settled);
        for (const e of fresh) kinds[e.jobId] = "unanswered";
        return answer([], settled.length, "no key");
    }
    const auth = "Bearer " + ctx.key;
    const timed = (ms) => {
        const signal = AbortSignal.timeout(ms);
        return { ...ctx, signal, fetch: (u, i = {}) => globalThis.fetch(u, { ...i, signal: i.signal ? AbortSignal.any([i.signal, signal]) : signal }) };
    };
    const pictures = [];
    for (const e of fresh) {
        const who = `Civitai (${e.model || "a noted run"})`;
        const url = `${BASE}/v2/consumer/workflows/${encodeURIComponent(e.jobId)}`;
        let wf;
        try {
            const r = await timed(RECOVER_TIMEOUT_MS).fetch(url, { headers: { Authorization: auth } });
            if (r.status === 404) { settled.push(e.jobId); say(`Civitai: the noted workflow ${e.jobId} is gone (404) and was dropped.`); continue; }
            if (!r.ok) { kinds[e.jobId] = "unanswered"; continue; }
            wf = await r.json();
        } catch (_) { kinds[e.jobId] = "unanswered"; continue; }
        const status = String(wf && wf.status || "");
        if (!status) { kinds[e.jobId] = "unanswered"; continue; }
        if (!TERMINAL.has(status)) { kinds[e.jobId] = "running"; continue; }
        if (status !== "succeeded") {
            settled.push(e.jobId);
            say(`Civitai: the noted workflow ${e.jobId} ended ${status} without a picture: ${scrub(failureOf(wf, who).message, ctx.key)}`);
            continue;
        }
        const pic = pictureOf(wf, who);
        if (pic.error) { settled.push(e.jobId); say(`Civitai: the noted workflow ${e.jobId} brought no picture: ${scrub(pic.error.message, ctx.key)}`); continue; }
        try {
            const file = await downloadImage(pic.url, timed(120000), { who, id: e.jobId, headers: keyFor(pic.url, auth) });
            pictures.push({ jobId: e.jobId, model: e.model || null, recipe: e.recipe || null, started: e.started, bytes: Buffer.from(file.bytes.buffer, file.bytes.byteOffset, file.bytes.byteLength), mime: file.mime || "image/png" });
        } catch (err) {
            if (/\b404\b/.test(String(err && err.message))) { settled.push(e.jobId); say(`Civitai: the picture of the noted workflow ${e.jobId} is gone (404).`); }
            else kinds[e.jobId] = "unread";
        }
    }
    jobs.drop(settled);
    return answer(pictures, settled.length, null);
}

module.exports = {
    label: "Civitai",
    keyUrl: "https://civitai.com/user/account",
    keyHint: "API key from civitai.com › Account settings › API Keys",
    // the key row's "Ask above ... Buzz" (providers/index.js askFieldOf, renderer/shell_settings.js)
    askField: ASK_FIELD,
    // the noted workflows after a crash or a lost answer (C3): providers/index.js recoverCloudJobs
    recoverJobs,
    generate(req, ctx) {
        return this.edit(req, ctx);   // inputFor() runs createImage (or editImage with the references) for kind "text"
    },
    layout,
    textLayout,
    // for tests: the pieces that hold the request's shape
    _inputFor: inputFor,
    _workflowOf: workflowOf,
    _gridSize: gridSize,
    _problemText: problemText,
    _estimateOf: estimateOf,
    async edit(req, ctx) {
        const o = req.options || {};
        if (!o.engine || !(o.model || o.ecosystem)) throw new Error("This Civitai recipe names no engine and model (options.engine, options.model or options.ecosystem).");
        const who = whoOf(req);
        const sent = {};
        req = await withResolvedAirs(req, ctx, who);
        const input = inputFor(req, ctx, sent);
        const externalId = externalIdOf(req, ctx);
        const body = workflowOf(input, externalId);
        const auth = "Bearer " + ctx.key;
        ctx.jobSent = false;
        // the price first (C2): the same workflow as a whatif under its own id; refused, or asked, before the real one
        const quote = await submit(workflowOf(input, quoteIdOf(externalId)), ctx, who, { whatif: true });
        // the quote's breakdown and what it priced, for the log (no key, no pictures): the docs' price formulas are
        // not trusted since the first live run (a 9B edit charged 60 Buzz where the formula said 4)
        if (typeof ctx.log === "function") {
            const shown = {};
            for (const [k, v] of Object.entries(input)) shown[k] = k === "images" ? `${(v || []).length} picture(s)` : k === "image" ? "1 picture" : k === "prompt" || k === "negativePrompt" ? `${String(v).length} chars` : v;
            const c = quote && quote.cost, t = quote && quote.transactions;
            ctx.log(`${who}: quote ${JSON.stringify({ input: shown, cost: c || null, transactions: t ? { insufficientBuzz: t.insufficientBuzz, list: t.list } : null })}`.slice(0, 1800));
        }
        const est = estimateOf(quote);
        sent.estimate = est.total == null ? undefined : est.total;
        if (est.fees) sent.estimateFees = est.fees;
        await costGate(est, ctx, who, { unit: "Buzz", label: "Civitai", limit: ctx.askAbove == null ? ASK_FIELD.default : limitOf(ctx.askAbove, ASK_FIELD.default, ASK_FIELD.max), where: WHERE, buyUrl: BUY_URL });
        let wf = await submit(body, ctx, who);
        ctx.jobSent = true;
        const id = String(wf.id);
        // noted until the run ends (C3, cloudjobs.js): a crash, a quit or a lost answer leaves the workflow for the next
        // ask of the window (recoverJobs below); in flight here until then, so such an ask leaves it to this run
        const note = { jobId: id, provider: "civitai", model: req.model ? String(req.model).slice(0, 200) : null, recipe: req.recipe != null ? String(req.recipe).slice(0, 200) : null, started: Date.now() };
        cloudjobs.flying.add(id);
        if (ctx.jobs) { ctx.jobs.add(note); ctx.jobNote = note; }
        const stopUrl = `${BASE}/v2/consumer/workflows/${encodeURIComponent(id)}`;
        let ended = false, completed = false, polls = 0, keepNote = false, status = String(wf.status || "");
        let file;
        const stage = stageOf(ctx);
        stage(wf);
        try {
            wf = await pollJob(ctx, {
                who,
                timeoutWho: "Civitai",
                statusWho: "Civitai status",
                id,
                waitMs: WAIT_MS,
                initial: wf,
                url: stopUrl,
                headers: { Authorization: auth },
                delay: () => POLL_MS[polls++] || POLL_LATER_MS,
                parse: (j, prev) => {
                    if (!j || typeof j !== "object" || typeof j.status !== "string") return null;
                    status = j.status;
                    const step = stepOf(j);
                    stage(j);
                    if (step && step.estimatedProgressRate != null && typeof ctx.progress === "function") {
                        try { ctx.progress({ status: j.status, value: Math.max(0, Math.min(1, +step.estimatedProgressRate || 0)) }); } catch (_) { /* the bar is optional */ }
                    }
                    return { ...prev, ...j };
                },
                done: (w) => {
                    if (!TERMINAL.has(String(w.status))) return false;
                    ended = true;
                    completed = w.status === "succeeded";
                    return true;
                },
            });
            for (const s of Array.isArray(wf.steps) ? wf.steps : []) {
                for (const w of Array.isArray(s && s.warnings) ? s.warnings : []) if (w && w.message && typeof ctx.log === "function") ctx.log(`${who}: Civitai's warning: ${scrub(String(w.message), ctx.key)}`);
            }
            if (wf.status !== "succeeded") {
                ctx.jobEnded = String(wf.status);
                throw failureOf(wf, who);
            }
            let pic = pictureOf(wf, who);
            if (pic.error) throw pic.error;
            try {
                file = await downloadImage(pic.url, ctx, { who, id, headers: keyFor(pic.url, auth) });
            } catch (err) {
                if (isAbort(err, ctx)) throw err;
                // a signed link that expired: the workflow read again gives a fresh one, tried once
                let again = null;
                try {
                    const r = await ctx.fetch(stopUrl, { headers: { Authorization: auth } });
                    again = r.ok ? pictureOf(await r.json(), who) : null;
                } catch (e2) { if (isAbort(e2, ctx)) throw e2; again = null; }
                if (!again || again.error || again.url === pic.url) throw err;
                pic = again;
                file = await downloadImage(pic.url, ctx, { who, id, headers: keyFor(pic.url, auth) });
            }
        } catch (err) {
            if (isAbort(err, ctx)) {
                if (completed) ctx.jobDone = true;
                else if (!ended) {
                    if (await askStop(stopUrl, { host: HOST, method: "DELETE", auth })) {
                        ctx.cancelAsked = true;
                        ctx.cancelNote = refundWords(status);
                    } else {
                        // the stop was not confirmed: the job may still run and be charged, so its note stays
                        keepNote = !!ctx.jobs;
                        ctx.noteKept = keepNote;
                        ctx.keptWords = KEPT;
                    }
                }
                throw err;
            }
            if (err && err.timedOut && !ended) {
                if (await askStop(stopUrl, { host: HOST, method: "DELETE", auth })) {
                    ctx.cancelAsked = true;
                    err.message = err.message.replace("the job may still finish and be charged.", `Scumble asked Civitai to stop the job; ${refundWords(status).replace(/^./, (c) => c.toLowerCase())}`);
                    throw err;
                }
                keepNote = true;
            } else if (completed && !file) {
                keepNote = true;   // done and charged, its picture not home: brought when a later read gets it
            } else if (!ended && !(err && err.blocked) && !/HTTP 404\b|\b404\b/.test(String(err && err.message))) {
                keepNote = true;   // reads that got no answer, or a refused read: the job may still run on Civitai
            }
            if (keepNote && ctx.jobs) { ctx.noteKept = true; throw keptError(err); }
            keepNote = false;
            throw err;
        } finally {
            cloudjobs.flying.delete(id);
            if (ctx.jobs && !keepNote) ctx.jobs.remove(id);
        }
        const cost = wf.cost && wf.cost.total != null && Number.isFinite(+wf.cost.total) ? +wf.cost.total : undefined;
        const notes = [cost != null ? `Civitai charged ${cost} Buzz.` : sent.estimate != null ? `Civitai estimated about ${sent.estimate} Buzz.` : ""].filter(Boolean);
        if (sent.estimateFees) notes.push(`${sent.estimateFees} Buzz of the estimate were licence fees to LoRA creators.`);
        const loras = sent.loras || [];
        delete sent.loras;
        return { bytes: file.bytes, mime: file.mime, seed: input.seed, notes, loras, info: { model: `${o.ecosystem || o.engine}${o.model ? "/" + o.model : ""}${input.modelVersion ? " " + input.modelVersion : ""}${input.version ? " " + input.version : ""}`, id, buzz: cost, ...sent } };
    },
};
