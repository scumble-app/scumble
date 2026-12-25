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
// Settings rows go into the step's input under their keys (modelVersion, steps, cfgScale ...).
// A new image (Generate new) runs `createImage` at the asked size; with reference layers it runs `editImage` with the
// references alone as `images`, at the asked size.
"use strict";

const crypto = require("node:crypto");
const { dataUri, downloadImage, pollJob, askStop, isAbort, scrub, retryAfterMs, pngSize, textShape, withinBytes } = require("./util");
const { layoutOf, refRoles, countOf } = require("./refs");
const { costGate, limitOf } = require("./costgate");

const HOST = "orchestration.civitai.com";
const BASE = `https://${HOST}`;
const SUBMIT_TRIES = 4;                 // the first send and three more with the same externalId
const WAIT_MS = 15 * 60 * 1000;
const POLL_MS = [2000, 5000, 10000, 15000];   // the docs' cadence, then every 30 s
const POLL_LATER_MS = 30000;
const TERMINAL = new Set(["succeeded", "failed", "expired", "canceled"]);
// words in a failure that name Civitai's moderation: such a run is never sent again
const BLOCKED = /\bblock|moderat|prohibit|policy|not allowed|violat/i;
const BUY_URL = "https://civitai.com/purchase/buzz";
const ASK_FIELD = { setting: "civitai", key: "askAbove", unit: "Buzz", default: 100, max: 10000 };
const WHERE = "Settings › API providers › Civitai";

const sleepOf = (ctx) => (ms) => (ctx && typeof ctx.sleep === "function" ? ctx.sleep(ms) : new Promise((r) => setTimeout(r, ms)));

/** The step's label for messages: "Civitai FLUX.2 Klein 9b". */
function whoOf(req) {
    const o = req.options || {}, p = req.params || {};
    const name = o.model === "klein" ? "FLUX.2 Klein" : String(o.model || req.model || "");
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
    return { total, insufficient: !!(t && t.insufficientBuzz === true), variable: !!(c && c.variable === true) };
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
    const input = { engine: String(o.engine || ""), model: String(o.model || "") };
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
        if (given.length) {
            input.operation = "editImage";
            input.images = given.map((b, i) => pic(b, `reference picture ${i + 1}`));
        } else {
            input.operation = "createImage";
        }
    } else {
        const lay = layout(req), n = countOf(lay);
        if (max != null && n > max) throw new Error(`${who} takes at most ${max} picture${max === 1 ? "" : "s"}, the crop included; this run has ${n}: hide reference layers or turn Original off. Nothing was sent.`);
        const size = pngSize(Buffer.from(req.image || []));
        if (!size) throw new Error(`${who}: the crop is no PNG. Nothing was sent.`);
        // the stitch sends the crop on the variant's grid (limits); one off it is refused here rather than by Civitai
        const [lo, hi, st] = [+o.min > 0 ? +o.min : 512, +o.max > 0 ? +o.max : 2048, +o.step > 0 ? +o.step : 16];
        if (size.some((v) => v < lo || v > hi || v % st)) throw new Error(`${who} takes ${lo} to ${hi} pixels a side in steps of ${st}; the crop is ${size[0]} × ${size[1]}. Nothing was sent.`);
        input.operation = "editImage";
        input.width = size[0];
        input.height = size[1];
        input.images = [pic(req.image, "crop"), ...(req.references || []).map((b, i) => pic(b, `reference picture ${i + 1}`))];
    }
    input.prompt = prompt;
    if (req.negative && String(req.negative).trim()) input.negativePrompt = String(req.negative);
    const p = req.params || {};
    if (req.seed != null && req.seed !== "" && !p.random_seed) input.seed = Number(req.seed) >>> 0;
    for (const [k, v] of Object.entries(p)) {
        if (k === "random_seed" || v === "" || v == null) continue;
        input[k] = v;
    }
    input.quantity = 1;
    input.outputFormat = "png";
    info.operation = input.operation;
    info.size = `${input.width}x${input.height}`;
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

/** An edit's pictures: the crop first, then the references, all in `images` (refs.js layoutOf). */
function layout(req) {
    const o = req.options || {};
    const F = "steps[0].input.images";
    return layoutOf({ seq: [["crop", `${F}[0]`], ...refRoles(req).map(([role, i]) => [role, `${F}[${i + 1}]`, i])], max: +o.max_images > 0 ? +o.max_images : null });
}

/** A new image's references: `images` from its first place (an editImage at the asked size), as many as max_images. */
function textLayout(req) {
    const o = req.options || {};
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

module.exports = {
    label: "Civitai",
    keyUrl: "https://civitai.com/user/account",
    keyHint: "API key from civitai.com › Account settings › API Keys",
    // the key row's "Ask above ... Buzz" (providers/index.js askFieldOf, renderer/shell_settings.js)
    askField: ASK_FIELD,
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
        if (!o.engine || !o.model) throw new Error("This Civitai recipe names no engine and model (options.engine, options.model).");
        const who = whoOf(req);
        const sent = {};
        const input = inputFor(req, ctx, sent);
        const externalId = externalIdOf(req, ctx);
        const body = workflowOf(input, externalId);
        const auth = "Bearer " + ctx.key;
        ctx.jobSent = false;
        // the price first (C2): the same workflow as a whatif under its own id; refused, or asked, before the real one
        const est = estimateOf(await submit(workflowOf(input, quoteIdOf(externalId)), ctx, who, { whatif: true }));
        sent.estimate = est.total == null ? undefined : est.total;
        await costGate(est, ctx, who, { unit: "Buzz", label: "Civitai", limit: ctx.askAbove == null ? ASK_FIELD.default : limitOf(ctx.askAbove, ASK_FIELD.default, ASK_FIELD.max), where: WHERE, buyUrl: BUY_URL });
        let wf = await submit(body, ctx, who);
        ctx.jobSent = true;
        const id = String(wf.id);
        let ended = false, completed = false, polls = 0;
        let file;
        try {
            wf = await pollJob(ctx, {
                who,
                timeoutWho: "Civitai",
                statusWho: "Civitai status",
                id,
                waitMs: WAIT_MS,
                initial: wf,
                url: `${BASE}/v2/consumer/workflows/${encodeURIComponent(id)}`,
                headers: { Authorization: auth },
                delay: () => POLL_MS[polls++] || POLL_LATER_MS,
                parse: (j, prev) => {
                    if (!j || typeof j !== "object" || typeof j.status !== "string") return null;
                    const step = stepOf(j);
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
            // the picture's link is signed and may need the key only on Civitai's own host; never to another
            const headersFor = (u) => { try { const x = new URL(u); return x.protocol === "https:" && x.hostname === HOST && !x.username && !x.password ? { Authorization: auth } : undefined; } catch (_) { return undefined; } };
            try {
                file = await downloadImage(pic.url, ctx, { who, id, headers: headersFor(pic.url) });
            } catch (err) {
                if (isAbort(err, ctx)) throw err;
                // a signed link that expired: the workflow read again gives a fresh one, tried once
                const r = await ctx.fetch(`${BASE}/v2/consumer/workflows/${encodeURIComponent(id)}`, { headers: { Authorization: auth } });
                const again = r.ok ? pictureOf(await r.json(), who) : null;
                if (!again || again.error || again.url === pic.url) throw err;
                pic = again;
                file = await downloadImage(pic.url, ctx, { who, id, headers: headersFor(pic.url) });
            }
        } catch (err) {
            if (isAbort(err, ctx)) {
                if (completed) ctx.jobDone = true;
                else if (!ended && await askStop(`${BASE}/v2/consumer/workflows/${encodeURIComponent(id)}`, { host: HOST, method: "DELETE", auth })) ctx.cancelAsked = true;
            } else if (err && err.timedOut && !ended && await askStop(`${BASE}/v2/consumer/workflows/${encodeURIComponent(id)}`, { host: HOST, method: "DELETE", auth })) {
                ctx.cancelAsked = true;
                err.message = err.message.replace("the job may still finish and be charged.", "Scumble asked Civitai to stop the job (Civitai refunds it when it had not started).");
            }
            throw err;
        }
        const cost = wf.cost && wf.cost.total != null && Number.isFinite(+wf.cost.total) ? +wf.cost.total : undefined;
        const notes = [cost != null ? `Civitai charged ${cost} Buzz.` : sent.estimate != null ? `Civitai estimated about ${sent.estimate} Buzz.` : ""].filter(Boolean);
        return { bytes: file.bytes, mime: file.mime, seed: input.seed, notes, info: { model: `${o.engine}/${o.model}${input.modelVersion ? " " + input.modelVersion : ""}`, id, buzz: cost, ...sent } };
    },
};
