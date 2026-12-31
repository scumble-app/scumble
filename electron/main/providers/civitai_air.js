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
const HOSTS = new Set(["civitai.com", "www.civitai.com", "civitai.green", "www.civitai.green", "civitai.red", "www.civitai.red"]);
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
    klein: { label: "FLUX.2 Klein", test: (b) => /klein/i.test(b) && !/flux\.?\s*3/i.test(b) },
    // the 20B model's base name is "Qwen" alone; "Qwen 2", "Qwen 2.1" and "Qwen 3" are models of their own
    qwen: { label: "Qwen Image", test: (b) => /^qwen/i.test(b) && !/^qwen\s*(?:image\s*)?[23](?:\D|$)/i.test(b) },
    sdxl: { label: "SDXL (SDXL 1.0, Pony, Illustrious, NoobAI)", test: (b) => /sdxl|pony|illustrious|noob/i.test(b) && !/pony\s*v?7/i.test(b) },
    zimage: { label: "Z-Image", test: (b) => /z[\s._-]?image/i.test(b) },
    // the open models of 0.1.67 (Civitai's /api/v1/enums and its LoRAs' AIRs, read 2026-12-31)
    flux3klein: { label: "FLUX.3 Klein", test: (b) => /flux\.?\s*3.*klein/i.test(b) },
    flux2dev: { label: "FLUX.2 [dev]", test: (b) => /flux\.?\s*2/i.test(b) && !/klein/i.test(b) },
    qwen21: { label: "Qwen Image 2.1", test: (b) => /^qwen\s*(?:image\s*)?2\.1/i.test(b) },
    krea2: { label: "Krea 2", test: (b) => /^krea\s*2/i.test(b) },
    moss: { label: "MOSS-Image", test: (b) => /^moss/i.test(b) },
    h3image: { label: "MiniMax H3 Image", test: (b) => /h3\s*image/i.test(b) },
    ming: { label: "Ming Image", test: (b) => /^ming/i.test(b) },
    boogu: { label: "Boogu Image", test: (b) => /^boogu/i.test(b) },
    mageflow: { label: "Mage Flow", test: (b) => /^mage\s*flow/i.test(b) },
    hidream: { label: "HiDream I1", test: (b) => /^hidream(?!-?\s*o1)/i.test(b) },
    hidreamo1: { label: "HiDream O1", test: (b) => /^hidream-?\s*o1/i.test(b) },
    fibo2: { label: "Fibo 2.0", test: (b) => /^fibo\s*2/i.test(b) },
    chroma: { label: "Chroma", test: (b) => /^chroma/i.test(b) },
    anima: { label: "Anima", test: (b) => /^anima/i.test(b) },
    ernie: { label: "ERNIE Image", test: (b) => /^ernie/i.test(b) },
    lens: { label: "Lens", test: (b) => /^lens/i.test(b) },
    ponyv7: { label: "Pony V7", test: (b) => /pony\s*v?7/i.test(b) },
    ideogram4: { label: "Ideogram 4", test: (b) => /^ideogram\s*4(?:\.0)?$/i.test(b) },
    flux1: { label: "FLUX.1 [dev]", test: (b) => /flux\.?\s*1/i.test(b) && !/kontext/i.test(b) },
    sd15: { label: "SD 1.5", test: (b) => /^sd\s*1/i.test(b) },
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
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^(www\.)?civitai\.(com|green|red)\//i.test(s)) {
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
    const eco = /flux\.?\s*3/i.test(b) ? null : /klein|flux\.?\s*2/i.test(b) ? "flux2" : FAMILIES.qwen.test(b) ? "qwen" : /pony(?!\s*v?7)/i.test(b) ? "pony" : /illustrious/i.test(b) ? "illustrious" : /sdxl/i.test(b) ? "sdxl" : /z[\s._-]?image/i.test(b) ? "zimage" : null;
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

// ---- the LoRA search (C8): Civitai's public model list, no key ----
//   GET https://civitai.com/api/v1/models?types=LORA&nsfw=false&limit=60&baseModels=..&query=..&sort=..&cursor=..
//   { items: [{ id, name, type, nsfw, nsfwLevel, creator: { username }, stats: { downloadCount, thumbsUpCount },
//               modelVersions: [{ id, name, baseModel, trainedWords, images: [{ url, nsfwLevel, type, width }] }] }],
//     metadata: { nextCursor } }
// Read live 2026-12-29 (no key): `baseModels` repeats and filters by the versions' base model; `nsfw=false` keeps
// pictures at nsfwLevel 1 but still lists models made for mature results (nsfwLevel a bit mask: 1 PG, 2 PG-13, 4 R,
// 8 X, 16 XXX, 32 blocked), so Scumble filters both itself: a model whose level has a bit above PG-13 is not listed,
// a picture above PG-13 is never asked for.

/** Civitai's base model names a family's LoRAs carry (read 2026-12-29); Klein by the Model row's size. */
const SEARCH_BASES = {
    klein: (size) => {
        const n = String(size || "").match(/^(\d+)b/i);
        const sizes = n ? [n[1]] : ["9", "4"];
        return sizes.flatMap((s) => [`Flux.2 Klein ${s}B`, `Flux.2 Klein ${s}B-base`]);
    },
    qwen: () => ["Qwen"],
    sdxl: () => ["SDXL 1.0", "Pony", "Illustrious", "NoobAI"],
    zimage: () => ["ZImageTurbo", "ZImageBase"],
    flux3klein: () => ["Flux.3 Klein", "Flux.3 Klein-base"],
    flux2dev: () => ["Flux.2 D"],
    qwen21: () => ["Qwen 2.1", "Qwen 2.1 Turbo"],
    krea2: () => ["Krea 2", "Krea 2 Turbo"],
    moss: () => ["MOSS Image"],
    h3image: () => ["MiniMax H3 Image"],
    ming: () => ["Ming Image Design 0.1"],
    boogu: () => ["Boogu", "Boogu Turbo"],
    mageflow: () => ["MageFlow", "MageFlow Turbo"],
    hidream: () => ["HiDream"],
    hidreamo1: () => ["HiDream-O1"],
    fibo2: () => ["Fibo 2.0"],
    chroma: () => ["Chroma"],
    anima: () => ["Anima", "Anima Turbo"],
    ernie: () => ["Ernie", "Ernie Turbo"],
    lens: () => ["Lens", "Lens Turbo"],
    ponyv7: () => ["Pony V7"],
    ideogram4: () => ["Ideogram 4.0"],
    flux1: () => ["Flux.1 D", "Flux.1 Krea"],
    sd15: () => ["SD 1.5"],
};
const SORTS = new Set(["Most Downloaded", "Highest Rated", "Newest"]);
const SAFE_LEVEL = 3;              // PG and PG-13: what civitai.green shows
const safe = (level) => Number.isInteger(+level) && +level > 0 && (+level & ~SAFE_LEVEL) === 0;
// with the switch on (settings.civitai.mature, never in the Store build, only while the user's Civitai account shows
// mature content: matureFor): every level but "blocked" (32), from civitai.red's list
const SITE_MATURE = "https://civitai.red/api/v1";
const shown = (level) => Number.isInteger(+level) && +level > 0 && (+level & 32) === 0;
const PICTURE_HOSTS = /^(image\.civitai\.com|[a-z0-9-]+\.civitai\.com)$/i;
const PICTURE_MAX = 2 * 1024 * 1024;
const PICTURE_WIDTH = 320;

/**
 * One page of LoRAs for a family: `{ items: [{ modelId, versionId, name, version, base, creator, downloads, likes,
 * words, picture }], next, bases }` or `{ error }`. `picture` is a safe preview's address at 320 px (null when the
 * version shows none); a model or version made for another base is left out. Never throws.
 * @param {{ query?: string, family?: string, size?: string, sort?: string, cursor?: string }} a
 * @param {{ fetch?: Function }} [o]
 */
async function searchLoras(a, o = {}) {
    const fetcher = typeof o.fetch === "function" ? o.fetch : globalThis.fetch;
    // main's setting, never the window's word: SFW from civitai.com unless the user turned the switch on
    const mature = o.mature === true;
    const ok = mature ? shown : safe;
    const family = a && SEARCH_BASES[a.family] ? a.family : null;
    if (!family) return { error: "This recipe names no LoRA family, so there is nothing to search for." };
    const bases = SEARCH_BASES[family](a.size);
    const q = String((a && a.query) || "").trim().slice(0, 120);
    const sort = SORTS.has(a && a.sort) ? a.sort : "Most Downloaded";
    const cursor = a && a.cursor != null ? String(a.cursor) : "";
    if (cursor && !/^[\w|.:-]{1,80}$/.test(cursor)) return { error: "That page of results cannot be asked for." };
    const u = new URL(`${mature ? SITE_MATURE : SITE}/models`);
    u.searchParams.set("types", "LORA");
    u.searchParams.set("nsfw", mature ? "true" : "false");
    // 60 a page: the SFW filter leaves about one in five of what Civitai lists (seen live 2026-12-29)
    u.searchParams.set("limit", "60");
    u.searchParams.set("sort", sort);
    if (q) u.searchParams.set("query", q);
    for (const b of bases) u.searchParams.append("baseModels", b);
    if (cursor) u.searchParams.set("cursor", cursor);
    let got;
    try { got = await getJson(u.href, fetcher); } catch (err) { return { error: `Civitai's site API did not answer (${String((err && err.message) || err).slice(0, 120)}).` }; }
    if (!got.json) return { error: `Civitai's site API did not answer the search (HTTP ${got.status}).` };
    const fam = FAMILIES[family];
    const want = String(a.size || "").match(/^(\d+)b/i);
    const fits = (b) => fam.test(b) && (family !== "klein" || !want || !/(\d+)\s*b\b/i.test(b) || b.match(/(\d+)\s*b\b/i)[1] === want[1]);
    const items = [];
    for (const m of Array.isArray(got.json.items) ? got.json.items : []) {
        if (!m || (!mature && m.nsfw === true) || !ok(m.nsfwLevel)) continue;
        if (!TYPES.lora.has(String(m.type || "").toLowerCase())) continue;
        const v = (Array.isArray(m.modelVersions) ? m.modelVersions : []).find((x) => x && x.id && typeof x.baseModel === "string" && fits(x.baseModel));
        if (!v) continue;
        const pic = (Array.isArray(v.images) ? v.images : []).find((i) => i && i.type !== "video" && ok(i.nsfwLevel) && pictureUrl(i.url));
        items.push({
            modelId: m.id, versionId: v.id,
            name: String(m.name || "").slice(0, 120), version: String(v.name || "").slice(0, 80), base: v.baseModel.slice(0, 80),
            creator: m.creator && typeof m.creator.username === "string" ? m.creator.username.slice(0, 60) : null,
            downloads: m.stats && Number.isFinite(+m.stats.downloadCount) ? +m.stats.downloadCount : null,
            likes: m.stats && Number.isFinite(+m.stats.thumbsUpCount) ? +m.stats.thumbsUpCount : null,
            words: (Array.isArray(v.trainedWords) ? v.trainedWords : []).filter((w) => typeof w === "string" && w.trim()).map((w) => w.trim().slice(0, 60)).slice(0, 6),
            picture: pic ? pictureUrl(pic.url) : null,
            mature: !safe(m.nsfwLevel) || m.nsfw === true,
        });
    }
    const next = got.json.metadata && got.json.metadata.nextCursor != null ? String(got.json.metadata.nextCursor) : null;
    return { items, next: next && /^[\w|.:-]{1,80}$/.test(next) ? next : null, bases, mature };
}

/** A preview's address at the search's width, or null for anything not on Civitai's picture hosts. */
function pictureUrl(raw) {
    let u;
    try { u = new URL(String(raw || "")); } catch (_) { return null; }
    if (u.protocol !== "https:" || !PICTURE_HOSTS.test(u.hostname)) return null;
    // the CDN's size step: the last path part ("orig", "width=1024", a file name) becomes width=320
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const i = parts.findIndex((p) => /^(orig|width=\d+|original=true)/.test(p));
    if (i >= 0) parts.splice(i, parts.length - i, `width=${PICTURE_WIDTH}`);
    else parts.push(`width=${PICTURE_WIDTH}`);
    return `https://${u.hostname}/${parts.join("/")}`;
}

const pictureCache = new Map();

/**
 * A preview fetched by main (the window never asks Civitai itself): `{ src }` a data URL, or `{ error }`. Only Civitai's
 * picture hosts are asked, redirects included (the CDN answers 301 to blobs-*.civitai.com); an image type and at most
 * 2 MB. The last 200 are kept.
 */
async function fetchPicture(url, o = {}) {
    const fetcher = typeof o.fetch === "function" ? o.fetch : globalThis.fetch;
    let at = pictureUrl(url);
    if (!at || at !== String(url)) return { error: "Only Civitai's preview pictures are fetched." };
    if (pictureCache.has(at)) return { src: pictureCache.get(at) };
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try {
        for (let hop = 0; hop < 4; hop++) {
            const r = await fetcher(at, { redirect: "manual", signal: ac.signal, headers: { Accept: "image/*" } });
            if (r.status >= 300 && r.status < 400) {
                const loc = r.headers && r.headers.get ? r.headers.get("location") : null;
                let n;
                try { n = new URL(loc, at); } catch (_) { return { error: "Civitai sent the picture elsewhere." }; }
                if (n.protocol !== "https:" || !PICTURE_HOSTS.test(n.hostname)) return { error: `Civitai sent the picture to ${n.hostname}, which is not asked.` };
                at = n.href;
                continue;
            }
            if (!r.ok) return { error: `The preview did not come (HTTP ${r.status}).` };
            const type = String((r.headers && r.headers.get && r.headers.get("content-type")) || "").split(";")[0].trim().toLowerCase();
            if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) return { error: "The preview is no picture." };
            const len = +((r.headers && r.headers.get && r.headers.get("content-length")) || 0);
            if (len > PICTURE_MAX) return { error: "The preview is too large." };
            const buf = Buffer.from(await r.arrayBuffer());
            if (buf.length > PICTURE_MAX) return { error: "The preview is too large." };
            const src = `data:${type};base64,${buf.toString("base64")}`;
            pictureCache.set(String(url), src);
            while (pictureCache.size > 200) pictureCache.delete(pictureCache.keys().next().value);
            return { src };
        }
        return { error: "The preview was sent on too often." };
    } catch (err) {
        return { error: `The preview did not come (${String((err && err.message) || err).slice(0, 80)}).` };
    } finally { clearTimeout(t); }
}

// ---- the NSFW switch follows the user's Civitai account (the user, 2026-12-29) ----
// Civitai documents no mature flag on /api/v1/me (read 2026-12-29: id, username, tier, status, isMember,
// subscriptions). Its /api/v1/images reference says "Authenticated callers see content up to their configured browsing
// level"; so the account is asked for R / X / XXX pictures (browsingLevel 28) with the key, and it shows mature content
// when any comes back.
// Read live 2026-12-29 (the user's account shows mature content and was refused): /api/v1/images answers nsfwLevel as
// a word ("None", "Soft", "Mature", "X"), not the bit mask /api/v1/models uses, so the integer test never matched.
// The same read without any key also returned Mature and X pictures for browsingLevel 28 on civitai.com and
// civitai.red: this ask proves that the key works and that Civitai serves mature pictures, not the account's own
// setting (Civitai's site API documents none; recorded in docs/PLAN_CIVITAI.md, the decision is the user's).
const MATURE_LEVELS = 28;
const MATURE_WORDS = new Set(["mature", "x", "xxx"]);
/** A picture's nsfwLevel as /api/v1/images gives it (a word) or as a bit mask (the models API): R, X or XXX. */
function matureLevel(v) {
    if (typeof v === "string" && !/^\d+$/.test(v.trim())) return MATURE_WORDS.has(v.trim().toLowerCase());
    const n = +v;
    return Number.isInteger(n) && n > 0 && (n & MATURE_LEVELS) !== 0 && (n & 32) === 0;
}
const MATURE_TTL_MS = 60 * 60 * 1000;
const matureCache = new Map();

/** Whether the key's Civitai account shows mature content: `{ allowed: true | false | null, why }`. Never throws. */
async function accountMature(key, o = {}) {
    const fetcher = typeof o.fetch === "function" ? o.fetch : globalThis.fetch;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), TIMEOUT_MS);
    try {
        const r = await fetcher(`${SITE}/images?limit=20&browsingLevel=${MATURE_LEVELS}`, { headers: { Accept: "application/json", Authorization: "Bearer " + key }, signal: ac.signal });
        if (r.status === 401 || r.status === 403) return { allowed: false, why: "Civitai refused the stored key, so the switch stays off. Check the key in Settings \u203a API providers." };
        if (!r.ok) return { allowed: null, why: `Civitai did not say whether your account shows mature content (HTTP ${r.status}); the switch stays off for now.` };
        const j = await r.json();
        const items = j && Array.isArray(j.items) ? j.items : [];
        if (items.some((i) => i && matureLevel(i.nsfwLevel))) return { allowed: true, why: null };
        return { allowed: false, why: "Civitai served no mature pictures for your key, so the switch stays off." };
    } catch (err) {
        return { allowed: null, why: `Civitai did not answer (${String((err && err.message) || err).slice(0, 80)}); the switch stays off for now.` };
    } finally { clearTimeout(t); }
}

/**
 * The switch as it stands: `{ available, on, why }`. Not available in the Store build (Store policy 11.7: no sexually
 * explicit content, no opt-in exception, server content counts). Off without a stored key, off while the setting is
 * off, and on only while the account shows mature content (asked once an hour per key, `fresh` asks again).
 * @param {{ store: boolean, key: string|null, on: boolean, fresh?: boolean }} s
 */
async function matureFor(s, o = {}) {
    if (s.store) return { available: false, on: false, why: "The Microsoft Store version shows safe-for-work LoRAs only." };
    if (!s.key) return { available: true, on: false, why: s.on ? "No Civitai key is stored, so the search is safe-for-work: the switch needs your working Civitai key." : "Store your Civitai key first (Settings \u203a API providers): the switch needs a working Civitai key." };
    if (!s.on) return { available: true, on: false, why: null };
    const fp = require("crypto").createHash("sha256").update(String(s.key)).digest("hex").slice(0, 16);
    const had = matureCache.get(fp);
    let acc;
    if (!s.fresh && had && Date.now() - had.at < MATURE_TTL_MS) acc = had.acc;
    else {
        acc = await accountMature(s.key, o);
        if (acc.allowed !== null) matureCache.set(fp, { acc, at: Date.now() });
    }
    return { available: true, on: acc.allowed === true, why: acc.allowed === true ? null : acc.why };
}

module.exports = { resolveResource, parseRef, baseFits, lorasMap, airOfVersion, searchLoras, fetchPicture, pictureUrl, accountMature, matureFor, matureLevel, SEARCH_BASES, FAMILIES, HOSTS, SITE, _matureCache: matureCache };
