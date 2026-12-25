// Civitai resources by AIR or link (item 91 C6, docs/PLAN_CIVITAI.md §2 "LoRA rows by AIR"): what a LoRA row or the
// SDXL Checkpoint row names, resolved through Civitai's public site API (no key is sent there):
//   GET https://civitai.com/api/v1/model-versions/{versionId}   { id, modelId, name, baseModel, trainedWords, air, model: { name, type } }
//   GET https://civitai.com/api/v1/models/{modelId}             { id, name, type, modelVersions: [{ id, ... }] } (the first is the newest)
// A row takes an AIR (urn:air:flux2:lora:civitai:12345@67890), a model page link (https://civitai.com/models/12345/name
// or with ?modelVersionId=67890) or a version link (.../api/download/models/67890, .../model-versions/67890). Only
// civitai.com (and www., civitai.green) is ever asked; any other host is refused before a request.
// Written from Civitai's docs (2026-12-25); never run against the live site API. A version the site API does not answer
// (early access, removed, no network) keeps an AIR the user typed, marked unchecked; a link needs the answer.
"use strict";

const SITE = "https://civitai.com/api/v1";
const HOSTS = new Set(["civitai.com", "www.civitai.com", "civitai.green", "www.civitai.green"]);
const TIMEOUT_MS = 15000;
// the OpenAPI file's AIR pattern without its group names (civitai.js holds the same)
const AIR = /^(?:urn:)?(?:air:)?(?:[a-zA-Z0-9_\-/]+:)?(?:[a-zA-Z0-9_\-/]+:)?[a-zA-Z0-9_\-/]+:[a-zA-Z0-9_\-/.]+(?:@[a-zA-Z0-9_\-/.=,%+:]+)?(?:\.[a-zA-Z0-9_-]+)?$/;
// Civitai's model types a row of each kind takes
const TYPES = { lora: new Set(["lora", "locon", "dora", "lycoris"]), checkpoint: new Set(["checkpoint"]) };

/**
 * The base models a variant's LoRAs must fit (`options.lora_family`), matched to Civitai's `baseModel` names in any
 * case and spacing. Klein's size (4B / 9B) is matched against the run's Model row when the name says one.
 */
const FAMILIES = {
    klein: { label: "FLUX.2 Klein", test: (b) => /flux\.?\s*2.*klein|klein/i.test(b) },
    qwen: { label: "Qwen Image", test: (b) => /^qwen/i.test(b) },
    sdxl: { label: "SDXL (SDXL 1.0, Pony, Illustrious, NoobAI)", test: (b) => /sdxl|pony|illustrious|noob/i.test(b) },
    zimage: { label: "Z-Image", test: (b) => /z[\s._-]?image/i.test(b) },
};

/** A strength as Civitai takes it in the `loras` map (the editor's range, clamped). */
const strengthOf = (v) => Math.max(-4, Math.min(4, Math.round(+v * 1000) / 1000));

/**
 * Whether a resource's base model fits a variant: `{ fits: true }`, `{ fits: false, why }`, or `{ fits: null }` when
 * either side is unknown (an unchecked AIR, a variant that names no family): never refused then.
 * @param {string|null} base   Civitai's baseModel ("Flux.2 Klein 9B", "SDXL 1.0", "Pony")
 * @param {string|null} family the variant's options.lora_family
 * @param {string|null} [size] the run's model size ("9b", "4b-base")
 */
function baseFits(base, family, size) {
    const f = family && FAMILIES[family];
    if (!f || !base) return { fits: null };
    const b = String(base);
    if (!f.test(b)) return { fits: false, why: `made for ${b}, and this recipe runs ${f.label}` };
    if (family === "klein" && size) {
        const want = String(size).match(/^(\d+)b/i);
        const has = b.match(/(\d+)\s*b\b/i);
        if (want && has && want[1] !== has[1]) return { fits: false, why: `made for ${b}, and the Model row runs Klein ${want[1]}B` };
    }
    return { fits: true };
}

/**
 * What a row's text names: `{ air }` (an AIR, a version id read from it where it has one), `{ versionId }`, `{ modelId }`,
 * or `{ error }` in a sentence. Nothing is asked here.
 */
function parseRef(text) {
    const s = String(text == null ? "" : text).trim();
    if (!s) return { error: "Type an AIR or paste a civitai.com link." };
    if (s.length > 600) return { error: "That is no AIR or civitai.com link (too long)." };
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(www\.)?civitai\.(com|green)\//i.test(s)) {
        let u;
        try { u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : "https://" + s); } catch (_) { return { error: "That link cannot be read." }; }
        if (u.protocol !== "https:" && u.protocol !== "http:") return { error: "Only civitai.com links are read." };
        if (!HOSTS.has(u.hostname.toLowerCase())) return { error: `Only civitai.com links are read; ${u.hostname} is not asked.` };
        const v = u.searchParams.get("modelVersionId");
        if (v && /^\d{1,12}$/.test(v)) return { versionId: v };
        let m = u.pathname.match(/\/(?:api\/download\/models|api\/v1\/model-versions|model-versions)\/(\d{1,12})(?:\/|$)/);
        if (m) return { versionId: m[1] };
        m = u.pathname.match(/\/models\/(\d{1,12})(?:\/|$)/);
        if (m) return { modelId: m[1] };
        return { error: "That civitai.com link names no model: open the model's page and copy its address." };
    }
    if (!AIR.test(s)) return { error: `"${s.slice(0, 80)}" is neither an AIR (urn:air:flux2:lora:civitai:12345@67890) nor a civitai.com link.` };
    const m = s.match(/:civitai:(\d{1,12})@(\d{1,12})(?:$|[+.])/);
    return m ? { air: s, versionId: m[2], modelId: m[1] } : { air: s };
}

async function getJson(url, fetcher) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try {
        const r = await fetcher(url, { headers: { Accept: "application/json" }, signal: ac.signal });
        if (r.status === 404) return { status: 404, json: null };
        if (!r.ok) return { status: r.status, json: null };
        return { status: r.status, json: await r.json() };
    } finally { clearTimeout(t); }
}

/** An AIR made from a version's answer when it names none (the ecosystem from its base model; null when unknown). */
function airOfVersion(v, type) {
    if (v && typeof v.air === "string" && AIR.test(v.air)) return v.air;
    const b = String((v && v.baseModel) || "");
    const eco = /klein|flux\.?\s*2/i.test(b) ? "flux2" : /^qwen/i.test(b) ? "qwen" : /pony/i.test(b) ? "pony" : /illustrious/i.test(b) ? "illustrious" : /sdxl/i.test(b) ? "sdxl" : /z[\s._-]?image/i.test(b) ? "zimage" : null;
    if (!eco || !v || !v.modelId || !v.id) return null;
    return `urn:air:${eco}:${type === "checkpoint" ? "checkpoint" : "lora"}:civitai:${v.modelId}@${v.id}`;
}

/**
 * A row's text resolved: `{ air, label, base, type, words, checked: true }`, an AIR the site API did not answer
 * `{ air, label: null, base: null, checked: false, note }`, or `{ error }`. `want` "lora" or "checkpoint" refuses a
 * resource of another type. Never throws.
 * @param {string} text
 * @param {{ want?: "lora"|"checkpoint", fetch?: Function }} [o]
 */
async function resolveResource(text, o = {}) {
    const want = o.want === "checkpoint" ? "checkpoint" : "lora";
    const fetcher = typeof o.fetch === "function" ? o.fetch : globalThis.fetch;
    const ref = parseRef(text);
    if (ref.error) return { error: ref.error };
    const unchecked = (note) => (ref.air ? { air: ref.air, label: null, base: null, type: null, words: [], checked: false, note } : { error: note });
    let versionId = ref.versionId;
    try {
        if (!versionId && ref.modelId) {
            const m = await getJson(`${SITE}/models/${ref.modelId}`, fetcher);
            if (!m.json) return { error: m.status === 404 ? `Civitai has no model ${ref.modelId} (or hides it from the site API).` : `Civitai's site API did not answer about model ${ref.modelId} (HTTP ${m.status}).` };
            const first = Array.isArray(m.json.modelVersions) ? m.json.modelVersions.find((x) => x && x.id) : null;
            if (!first) return { error: `Civitai's model ${ref.modelId} lists no version.` };
            versionId = String(first.id);
        }
        if (!versionId) return unchecked("This AIR names no Civitai version, so it is kept as typed, unchecked.");
        const g = await getJson(`${SITE}/model-versions/${versionId}`, fetcher);
        if (!g.json) return unchecked(g.status === 404 ? `Civitai's site API does not show version ${versionId} (early access or removed): kept as typed, unchecked.` : `Civitai's site API did not answer (HTTP ${g.status}): kept as typed, unchecked.`);
        const v = g.json;
        const type = String((v.model && v.model.type) || "").toLowerCase();
        if (type && !TYPES[want].has(type)) return { error: `${(v.model && v.model.name) || "That model"} is a ${v.model.type}, not a ${want === "lora" ? "LoRA" : "checkpoint"}.` };
        const air = airOfVersion(v, want) || ref.air;
        if (!air) return { error: `Civitai named no AIR for version ${versionId}, and its base model (${v.baseModel || "none"}) says no ecosystem.` };
        const words = (Array.isArray(v.trainedWords) ? v.trainedWords : []).filter((w) => typeof w === "string" && w.trim()).map((w) => w.trim().slice(0, 120)).slice(0, 12);
        const label = [v.model && v.model.name, v.name].filter((x) => typeof x === "string" && x.trim()).join(" · ").slice(0, 160) || null;
        return { air, label, base: typeof v.baseModel === "string" ? v.baseModel.slice(0, 80) : null, type: (v.model && v.model.type) || null, words, checked: true };
    } catch (err) {
        return unchecked(`Civitai's site API did not answer (${String((err && err.message) || err).slice(0, 120)}): kept as typed, unchecked.`);
    }
}

/**
 * A request's AIR rows checked for a Civitai body (inputFor): the switched-on rows as `{ [air]: strength }`, or a
 * refusal in a sentence. A link is refused (the row resolves it to an AIR first), as is a base model that does not
 * fit, and more than `max` rows.
 * @returns {{ map: Object<string, number>, sent: { name: string, strength: number }[] } | { error: string }}
 */
function lorasMap(rows, { family = null, size = null, max = 5 } = {}) {
    const use = (rows || []).filter((r) => r && r.on !== false && typeof r.name === "string" && r.name.trim());
    if (use.length > max) return { error: `takes at most ${max} LoRAs; the rows switch on ${use.length}` };
    const map = {}, sent = [];
    for (const r of use) {
        const air = r.name.trim();
        if (!AIR.test(air) || /:\/\//.test(air)) return { error: `the LoRA row "${air.slice(0, 80)}" is no AIR: pick it again in the LoRAs section (a link is turned into its AIR there)` };
        const fit = baseFits(r.base || null, family, size);
        if (fit.fits === false) return { error: `the LoRA ${r.label || air} is ${fit.why}` };
        const s = strengthOf(r.strength);
        map[air] = s;
        sent.push({ name: air, strength: s });
    }
    return { map, sent };
}

module.exports = { resolveResource, parseRef, baseFits, lorasMap, airOfVersion, FAMILIES, HOSTS, SITE };
