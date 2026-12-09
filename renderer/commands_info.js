// @ts-check
// Item 38's read commands (docs/PLAN_MCP_COMMANDS.md): what the next Generate sends, the fonts, the API providers, the
// configured ComfyUI, the manual, the picture's pixels and one recipe in full. Each reads and changes nothing, except
// list_fonts with a path, which imports a font file into the local store; and import_recipe (package 2), which keeps a
// recipe file as a user recipe.

import { host } from "./editor/host.js";
import { fontList, loadFontList } from "./editor/inpaint_text.js";
import { chapterText, parseManual, plain } from "./help/manual.js";
import { P, fileFrom, findLayer } from "./commands_util.js";

/** @typedef {import("./commands.js").Command} Command */

/** read_pixels: the most pixels a box returns one by one; a larger box returns its statistics only. */
const PIXELS_MAX = 1024;
/** read_pixels: the most pixels its statistics are read at (a larger box is sampled at a scale). */
const STATS_MAX = 4e6;
/** read_manual: the most chapters a query returns, and the most matching paragraphs of each. */
const MANUAL_HITS = 10, MANUAL_LINES = 6;

const hex2 = (v) => v.toString(16).padStart(2, "0");

/** The manual, parsed once per window (docs/MANUAL.md through main; the Help panel parses its own copy). */
let manualCache = null;
async function manual() {
    if (!manualCache) manualCache = parseManual(await window.scumble.help.manual());
    return manualCache;
}

/** A query's terms as the Help panel's search splits them (renderer/help.js termsOf). */
const termsOf = (q) => String(q || "").toLowerCase().split(/\s+/).filter((t) => t.length >= 2);

/** The stored ComfyUI URL without a user name or password in it. */
function bareUrl(u) {
    try { const x = new URL(String(u)); x.username = ""; x.password = ""; return x.toString().replace(/\/$/, ""); } catch (_) { return u ? String(u) : null; }
}

/** @satisfies {Record<string, Command>} */
export const InfoCommandsPart = {
    crop_info: {
        readOnly: true,
        needsImage: true,
        description: "What the next Generate sends, as the Generate tab's Info rows say it: the selection, the crop around it (context) and its edge (grow, feather, blend), the size it is emitted at and the batch, the control layers, where each reference goes (img1 -> <image3>, not sent), the result input; and for an API recipe the frame the provider gets (api_frame: x, y, w, h, emitted). Without a selection the whole picture goes. Changes nothing.",
        params: {},
        async run(ed) {
            if (typeof ed.refreshRefLayout === "function") { try { await ed.refreshRefLayout(); } catch (_) { /* the rows say what is known */ } }
            const b = ed.getBounds();
            const [x, y, w, h] = ed.cropRect();
            const ap = ed.autoParams();
            const auto = ed.cropSettings.feather === "auto";
            const r = host.recipe;
            let frame = null;
            try { frame = r && r.kind === "provider" && b ? host.cropFrame(ed) : null; } catch (_) { frame = null; }
            const rs = ed.resultInputState();
            return {
                recipe: r ? { id: r.id, name: r.name || r.id, kind: r.kind || "comfy", provider: r.provider || null } : null,
                mode: ed.genSettings.mode,
                selection: b ? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] } : null,
                crop: { x, y, w, h, context: ed.cropSettings.context === "auto" ? "auto" : "manual", ...(ap && ed.cropSettings.context === "auto" ? { context_px: ap.pad } : {}) },
                edge: ap ? (auto ? { feather: "auto", grow: ap.grow, feather_px: ap.feather, blend: ap.blend } : { feather: "manual", feather_px: ed.widgetValue("feather", 0) }) : null,
                api_frame: frame ? { x: frame.x, y: frame.y, w: frame.w, h: frame.h, emitted: frame.emitted || null } : null,
                result: { input: rs.name, wired: !!rs.wired, fallback: !!rs.fallback },
                rows: Object.fromEntries(ed.infoRows()),
            };
        },
    },
    list_fonts: {
        description: "The font families add_text and set_text take by name: the ones Scumble ships (with their category) and the ones imported (category user). With path, first imports a .ttf, .otf, .woff or .woff2 file from your disk into the local store (it is listed from then on, in every document) and names it in imported. A family not in the list falls back to a font of the system.",
        params: { path: P.str("an absolute path of a font file to import first (optional)") },
        async run(ed, a) {
            let imported = null;
            if (a.path) {
                const p = String(a.path);
                if (!/\.(ttf|otf|woff2?)$/i.test(p)) throw new Error(`${p.split(/[\\/]/).pop()} is no font file (.ttf, .otf, .woff, .woff2)`);
                await loadFontList();
                const file = await fileFrom({ path: p });
                // the name addFontFiles stores it under (inpaint_ed_text.js)
                const stored = (file.name || "font.ttf").replace(/[^a-z0-9._ \-\[\],]/gi, "_");
                await ed.addFontFiles([file]);
                const added = fontList().find((f) => f.ref && f.ref.filename === stored);
                if (!added) throw new Error(`${file.name} was not imported (the status line says why)`);
                imported = added.family;
            }
            const list = await loadFontList();
            return { fonts: list.map((f) => ({ family: f.family, category: f.category, ...(f.variable ? { variable: true } : {}) })), ...(imported ? { imported } : {}) };
        },
    },
    list_providers: {
        readOnly: true,
        scope: "app",
        description: "The API providers Scumble runs recipes through: id, label, key (whether a key is stored; true or false only, never the key), stale (a key stored on another PC or Windows account, to type again), key_url (where a key is made), balance (whether Scumble can ask the account's balance) and shares_key (the provider whose key it uses). Keys are typed in by you in Settings › API providers; no command takes one.",
        params: {},
        run() {
            const list = host.shell && typeof host.shell.providersInfo === "function" ? host.shell.providersInfo() : [];
            return { providers: list };
        },
    },
    probe_comfy: {
        readOnly: true,
        scope: "app",
        description: "Settings › ComfyUI › Test without the dialog: asks the configured ComfyUI (its stored URL and auth; GET requests only, nothing is queued) for its version, the answer time, the GPUs with their free VRAM, the queue (running and pending prompts: check it before a local run, the server may be busy with someone's work), whether the Inpaint Canvas node pack is installed, and per local recipe which of its model files the server has and which are missing.",
        params: {},
        async run() {
            const sh = host.shell;
            if (!sh || typeof sh.probeComfy !== "function") throw new Error("the ComfyUI probe is not available in this window");
            let p;
            try { p = await sh.probeComfy(); } catch (err) { throw new Error(`ComfyUI did not answer: ${String((err && err.message) || err)}`); }
            const recipes = [];
            for (const r of (sh.recipes() || []).filter((x) => x.kind !== "provider" && x.task !== "relight")) {
                const rep = typeof sh.recipeModelReport === "function" ? sh.recipeModelReport(r, p) : null;
                if (!rep) continue;
                recipes.push({ id: r.id, name: r.name || r.id, found: rep.checks.length - rep.missing.length, of: rep.checks.length, missing: rep.missing.map((c) => ({ label: c.label, file: c.want })) });
            }
            return {
                url: bareUrl(p.url), version: p.version || null, latency_ms: p.latency, os: p.os || null, python: p.python || null,
                devices: (p.devices || []).map((d) => ({ name: d.name, vram_total_gb: d.vramTotal ? +(d.vramTotal / 1024 ** 3).toFixed(2) : null, vram_free_gb: d.vramTotal ? +(d.vramFree / 1024 ** 3).toFixed(2) : null })),
                queue: p.queue || null, node_pack: !!p.node, node_version: p.nodeVersion || null, recipes,
            };
        },
    },
    read_manual: {
        readOnly: true,
        scope: "app",
        description: "Scumble's user manual (the Help panel's text): without arguments its chapters (slug, title, summary); with chapter (a slug or a title) that chapter as plain text; with query the chapters holding every word of it, each with its matching paragraphs (at most 10 chapters). Read a chapter before telling the user how a feature works.",
        params: { chapter: P.str("a chapter's slug or title (read_manual without arguments lists them)"), query: P.str("words to find; the chapters holding all of them") },
        async run(_ed, a) {
            const m = await manual();
            if (a.chapter != null && String(a.chapter).trim()) {
                const want = String(a.chapter).trim().toLowerCase();
                const c = m.chapters.find((x) => x.slug === want) || m.chapters.find((x) => x.title.toLowerCase() === want)
                    || (() => { const hits = m.chapters.filter((x) => x.title.toLowerCase().includes(want)); return hits.length === 1 ? hits[0] : null; })();
                if (!c) throw new Error(`no chapter "${a.chapter}" (${m.chapters.map((x) => x.slug).join(", ")})`);
                return { slug: c.slug, title: c.title, text: chapterText(c) };
            }
            if (a.query != null && String(a.query).trim()) {
                const terms = termsOf(a.query);
                if (!terms.length) throw new Error("query needs a word of two letters or more");
                const hits = [];
                for (const c of m.chapters) {
                    const text = chapterText(c);
                    const low = text.toLowerCase();
                    if (!terms.every((t) => low.includes(t))) continue;
                    const lines = text.split("\n").filter((l) => terms.some((t) => l.toLowerCase().includes(t))).slice(0, MANUAL_LINES);
                    hits.push({ slug: c.slug, title: c.title, lines });
                    if (hits.length >= MANUAL_HITS) break;
                }
                return { query: String(a.query), chapters: hits };
            }
            return { title: m.title, chapters: m.chapters.map((c) => ({ slug: c.slug, title: c.title, summary: plain(c.summary || "") })) };
        },
    },
    read_pixels: {
        readOnly: true,
        needsImage: true,
        description: "The colour values of the picture as it exports (no reference or control layer), or of one layer alone: at a point x, y its RGBA and hex; over a box [x, y, w, h] (the selection's bounds, or the whole picture, when neither is given) the mean, min and max per channel, the pixels one by one as hex when the box holds at most 1024 of them, and with histogram a 256-bin count per channel. A large box is read at a scale (scale in the answer). Changes nothing.",
        params: {
            x: P.int("a point's x (with y)"), y: P.int("a point's y"),
            box: P.arr("[x, y, w, h] in image pixels", { items: { type: "integer" } }),
            layer: P.str("read this layer alone (id, name, a unique part of it, or \"active\") instead of the picture"),
            histogram: P.bool("also a 256-bin histogram per channel (r, g, b, a)", { default: false }),
        },
        async run(ed, a) {
            const W = ed.width, H = ed.height;
            const point = a.x != null && a.y != null && a.x !== "" && a.y !== "";
            let x0, y0, x1, y1;
            if (point) {
                const px = Math.floor(+a.x), py = Math.floor(+a.y);
                if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px >= W || py >= H) throw new Error(`the point ${a.x}, ${a.y} is outside the ${W} × ${H} picture`);
                [x0, y0, x1, y1] = [px, py, px + 1, py + 1];
            } else if (a.box != null) {
                const b = Array.isArray(a.box) ? a.box.map(Number) : [];
                if (b.length !== 4 || !b.every(Number.isFinite)) throw new Error("box must be [x, y, w, h]");
                x0 = Math.max(0, Math.floor(b[0])); y0 = Math.max(0, Math.floor(b[1]));
                x1 = Math.min(W, Math.floor(b[0] + b[2])); y1 = Math.min(H, Math.floor(b[1] + b[3]));
                if (x1 <= x0 || y1 <= y0) throw new Error(`the box ${JSON.stringify(a.box)} holds no pixel of the ${W} × ${H} picture`);
            } else {
                const sb = ed.getBounds();
                [x0, y0, x1, y1] = sb ? sb : [0, 0, W, H];
            }
            const n = (x1 - x0) * (y1 - y0);
            const scale = Math.min(1, Math.sqrt(STATS_MAX / n));
            let layer = null;
            if (a.layer != null && a.layer !== "") {
                layer = findLayer(ed, a.layer);
                if (layer.kind === "filter" && !(typeof ed.hasOwnPixels === "function" && ed.hasOwnPixels(layer))) throw new Error(`${layer.name} is a filter layer: it has no pixels of its own (read the picture instead)`);
            }
            let canvas;
            if (layer) {
                // the layer source is the active layer: the read takes this one for its own synchronous pass only
                const was = ed.activeLayerId;
                ed.activeLayerId = layer.id;
                try { canvas = ed.sampleRegion("layer", [x0, y0, x1, y1], scale); } finally { ed.activeLayerId = was; }
            } else {
                canvas = await ed.sampleRegionSettled("image", [x0, y0, x1, y1], scale, { forRun: true, display: true });
            }
            const cw = canvas.width, ch = canvas.height;
            const data = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, cw, ch).data;
            canvas.width = canvas.height = 0;
            const sum = [0, 0, 0, 0], min = [255, 255, 255, 255], max = [0, 0, 0, 0];
            const hist = a.histogram ? [0, 1, 2, 3].map(() => new Array(256).fill(0)) : null;
            for (let i = 0; i < data.length; i += 4) {
                for (let c = 0; c < 4; c++) {
                    const v = data[i + c];
                    sum[c] += v;
                    if (v < min[c]) min[c] = v;
                    if (v > max[c]) max[c] = v;
                    if (hist) hist[c][v]++;
                }
            }
            const count = data.length / 4;
            const mean = sum.map((v) => Math.round((v / count) * 100) / 100);
            const hexOf = (i) => "#" + hex2(data[i]) + hex2(data[i + 1]) + hex2(data[i + 2]) + (data[i + 3] < 255 ? hex2(data[i + 3]) : "");
            const source = layer ? { layer: layer.id, name: layer.name } : "picture";
            if (point) return { x: x0, y: y0, source, rgba: [data[0], data[1], data[2], data[3]], hex: hexOf(0) };
            const out = { box: [x0, y0, x1 - x0, y1 - y0], source, scale: Math.round(scale * 1e4) / 1e4, pixels: count, mean: { r: mean[0], g: mean[1], b: mean[2], a: mean[3] }, min: { r: min[0], g: min[1], b: min[2], a: min[3] }, max: { r: max[0], g: max[1], b: max[2], a: max[3] } };
            out.mean_hex = "#" + mean.slice(0, 3).map((v) => hex2(Math.round(v))).join("");
            if (scale === 1 && count <= PIXELS_MAX) {
                const rows = [];
                for (let yy = 0; yy < ch; yy++) { const row = []; for (let xx = 0; xx < cw; xx++) row.push(hexOf((yy * cw + xx) * 4)); rows.push(row); }
                out.values = rows;
            }
            if (hist) out.histogram = { r: hist[0], g: hist[1], b: hist[2], a: hist[3] };
            return out;
        },
    },
    import_recipe: {
        scope: "app",
        description: "Import a recipe from a .json file on your disk, as File › Import Workflow as Recipe does: a ComfyUI workflow holding an Inpaint Canvas node (UI or API format; a UI workflow is read with the connected ComfyUI's node list), a recipe file, or a workflow exported from Comfy Cloud. It is kept as a user recipe (a recipe of the same id is replaced) and listed from then on; with select it becomes the recipe every tab generates with. Returns its id, name, mode, the number of nodes and Settings rows, and the import's notes.",
        params: { path: P.str("an absolute path of the .json file", { required: true }), select: P.bool("select it for every tab afterwards", { default: false }) },
        async run(_ed, a) {
            const p = String(a.path || "").trim();
            if (!p) throw new Error("path is required");
            if (!/\.json$/i.test(p)) throw new Error(`${p.split(/[\\/]/).pop()} is no .json file: a recipe or workflow is a JSON file`);
            if (!/^([a-z]:[\\/]|\/|\\\\)/i.test(p)) throw new Error(`path must be absolute: ${p}`);
            const sh = host.shell;
            if (!sh || typeof sh.importRecipeFile !== "function") throw new Error("importing recipes is not available in this window");
            let r;
            try { r = await sh.importRecipeFile(p, a.select === true || a.select === "true"); } catch (err) { throw new Error(String((err && err.message) || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, "")); }
            const selected = !!(host.recipe && host.recipe.id === r.id);
            return {
                id: r.id, name: r.name || r.id, kind: r.kind || "comfy", mode: r.mode || null,
                ...(r.kind === "provider" ? { providers: r.providerIds || [] } : { nodes: Object.keys(r.prompt || {}).length, settings: (r.settings || []).length }),
                notes: r.notes || [], selected,
            };
        },
    },
    get_recipe: {
        readOnly: true,
        scope: "app",
        description: "One recipe in full, as list_recipes names it: for a ComfyUI recipe its API-format graph (prompt), the Inpaint Canvas node's id (canvas), the result it reads, its Settings rows, the node types it needs, its LoRA and boxes declarations; for an API recipe its provider variants (model, settings, limits, the text-to-image route). The UI workflow a recipe saved from the ComfyUI window keeps only with workflow true (it is large). Changes nothing.",
        params: { id: P.str("the recipe's id (list_recipes)", { required: true }), workflow: P.bool("also the saved UI workflow", { default: false }) },
        run(_ed, a) {
            const all = (host.shell && host.shell.recipes && host.shell.recipes()) || [];
            const r = all.find((x) => x.id === String(a.id));
            if (!r) throw new Error(`no recipe "${a.id}" (${all.map((x) => x.id).join(", ")})`);
            const copy = JSON.parse(JSON.stringify(r));
            if (!a.workflow) delete copy.workflow;
            else if (!copy.workflow) copy.workflow = null;
            return { recipe: copy, has_workflow: !!r.workflow };
        },
    },
};
