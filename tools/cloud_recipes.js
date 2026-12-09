// The Comfy Cloud recipes Scumble ships (item 35 V6 steps 4 and 5, docs/PLAN_COMFY_VIEW.md): Comfy's own templates as
// Comfy Cloud exports them (tools/refs/comfy_cloud/edit and t2i, MIT, picked by the user on 2026-10-03), read the way Save
// as new recipe reads a graph nobody titled (recipes.fromWorkflow + fromCloudGraph, the roles from the graph), written to
// recipes/<id>.json with a name and a description of their own. An image-edit template makes an edit recipe, a
// text-to-image one a recipe for Generate new alone; `text` pairs a text-to-image template with an edit recipe of the
// same model (its text route, `text.options`).
//   node tools/cloud_recipes.js            write the recipe files
//   node tools/cloud_recipes.js --check    exit 1 when a file differs from what the exports give (recipes_test.js)
// The widget order of each node comes from the fixtures' node list (tools/refs/comfy_templates/object_info.json).
// A manifest row's `loras` goes into the variant as its `loras` (item 50, docs/PLAN_LORAS.md §3.5: `false` for a graph
// with two model loaders, or `{ model, family }`; electron/main/recipes.js normalize checks it against both graphs).
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const ROOT = path.join(__dirname, "..");
const orig = Module._load;
Module._load = function (request, ...rest) {
    if (request === "electron") return { app: { getPath: () => ROOT } };
    return orig.call(this, request, ...rest);
};
const recipes = require(path.join(ROOT, "electron", "main", "recipes.js"));
Module._load = orig;

const SRC = path.join(ROOT, "tools", "refs", "comfy_cloud");
const INFO = path.join(ROOT, "tools", "refs", "comfy_templates", "object_info.json");
const OUT = path.join(ROOT, "recipes");
const LIVE = "Comfy's template as Comfy Cloud has it; not run on Comfy Cloud from Scumble yet.";
const SIZES = [768, 1024, 1280, 1536, 2048];   // the long sides Generate new offers (the dialog's own go to 4096)

/** The shipped ones: the export, the recipe's id, its name and what it is for. */
const MANIFEST = [
    { file: "edit/image_boogu_image_0_1_edit.json", id: "cloud_boogu_image_edit", name: "Boogu Image 0.1 Edit (Comfy Cloud)",
        about: "Boogu's 10B image editor: objects in, out or replaced, materials, backgrounds, styles and in-picture text, from one picture (the crop)." },
    { file: "edit/image_flux2_klein_image_edit_9b_base_1_image.json", id: "cloud_flux2_klein_9b", name: "Flux.2 Klein 9B base (Comfy Cloud)",
        text: "t2i/image_flux2_text_to_image_9b.json",
        about: "FLUX.2 [klein] 9B base edits the crop from the prompt, one picture; Generate new makes a new image with its text-to-image template." },
    { file: "edit/image_flux2_klein_image_edit_9b_base_multi_image.json", id: "cloud_flux2_klein_9b_multi", name: "Flux.2 Klein 9B base, two pictures (Comfy Cloud)",
        about: "FLUX.2 [klein] 9B base with a second picture: the crop and the Original or your first reference layer." },
    { file: "edit/image_mage_flow_edit_turbo_int8.json", id: "cloud_mage_flow_edit_turbo", name: "Mage Flow Edit Turbo (Comfy Cloud)",
        about: "Mage-Flow-Edit Turbo, a 4B editor in four steps: the crop and a second picture (the Original or your first reference layer)." },
    // MOSS-Image Edit (item 50, docs/PLAN_LORAS.md LR7): the template's edit LoRA is 31 in the edit graph and the text
    // graph has none, so a declared source would warn on the text route (cloud_p_h3_image's precedent): no `loras`, the
    // user's rows chain after the UNETLoader by the generic rule, before the edit LoRA (LoRA deltas add)
    { file: "edit/image_moss_image_edit.json", id: "cloud_moss_image_edit", name: "MOSS-Image Edit (Comfy Cloud)",
        text: "t2i/image_moss_image_t2i.json",
        about: "MOSS-Image with its edit LoRA: an instruction edit of the crop, one picture, which the template scales to 1 MP; the phrasing the edit LoRA was trained on works best: \"Change only the X to Y. Keep the character, face, hair, pose, background and composition unchanged.\" The template's settings: 30 steps, CFG 4, skip-layer guidance on layer 22, both encoders in the Moss-Image-Edit format and the template's negative unless you set one. Generate new makes a new image with MOSS-Image's text-to-image template, whose prompt enhancer (on) expands your prompt first. The edit LoRA is chinoll's Moss-Image-Edit, rehosted by Comfy-Org, whose repository card says Apache-2.0; chinoll's own repository names no licence for the weights (its code is GPL-3.0). MOSS-Image's weights are Apache-2.0." },
    { file: "edit/image_qwen_image_2_1_image_edit.json", id: "cloud_qwen_image_2_1_edit", name: "Qwen Image 2.1 Edit (Comfy Cloud)",
        text: "t2i/image_qwen_image_2_1_t2i.json", refs: "<image{n}>", limits: { step: 32 },
        about: "Qwen Image 2.1 edits the crop with a second picture (the Original or your first reference layer); the template's prompt enhancer stays off for an edit. Generate new makes a new image with its text-to-image template." },
    // P-H3-Image (docs/PLAN_PH3.md): the template's own LoRA on MiniMax H3's FL2VA model; the user's LoRA rows chain after
    // the UNETLoader by the generic rule (the precedent of cloud_anima_base), so no `loras` here; an empty prompt is
    // refused (`promptRequired`: without words the model redraws the crop, or the upsampler invents an edit)
    { file: "edit/image_p_h3_image_edit.json", id: "cloud_p_h3_image", name: "P-H3-Image (Comfy Cloud)", promptRequired: true,
        // Generate new up to the node's own text-to-image size (2912 a side, 8.5 MP; the template asks 4 MP, Pruna AI
        // advises 8): a 16:9 at 2912 x 1632 is 4.8 MP
        text: "t2i/image_p_h3_t2i.json", refs: "<Picture {n}>", limits: { step: 32 }, sizes: [1024, 1536, 2048, 2560, 2912],
        about: "P-H3-Image, Pruna AI's 8-step image model on MiniMax H3 (the template runs its LoRA on MiniMax H3's FL2VA model): edits the crop from the prompt, one picture, at the crop's size; Generate new makes a new image with its text-to-image template. The template's prompt upsampler (on) gets your prompt as you write it, without the template's \"Aspect ratio\" and \"Request\" lines. Powered by MiniMax H3. P-H3-Image is under the MiniMax H3 Community License, which does not cover use in the EU, the UK, South Korea or the US without a separate licence from MiniMax (platform.minimax.io/h3-license). \"MiniMax H3 is licensed under the MiniMax H3 Community License Agreement, Copyright © 2026 MiniMax. All Rights Reserved.\"" },
    // Ming Image 0.1 Design (item 78): the edit template builds its prompt from boxes drawn in the graph and an Ideogram
    // JSON (CreateBoundingBoxes, BuildJsonPromptIdeogram and a subgraph of loops and regexes into Ming's caption); Scumble
    // titles the template's own nodes and cuts Text Encode Ming Image Edit's prompt from that builder, so the prompt goes
    // in as written and the builder is not part of the run. Generate new keeps the t2i template's prompt upsampler (on)
    { file: "edit/image_ming_image_01_design_image_edit.json", id: "cloud_ming_image", name: "Ming Image 0.1 Design (Comfy Cloud)",
        marks: { "49": { title: "Scumble crop" }, "80:57": { title: "Scumble prompt", cut: "prompt" }, "80:26": { title: "Scumble seed" }, "344": { title: "Scumble result" } },
        changed: "Comfy's template without its box and JSON prompt builder: the prompt goes into Text Encode Ming Image Edit as written.",
        text: "t2i/image_ming_image_01_design_t2i.json", limits: { step: 16 }, sizes: [1024, 1536, 2048],
        // boxes as Ming's own caption (main's boxes.js captionMing); on Generate new the upsampler's switch goes off while
        // they go, as it would rewrite the caption
        boxes: "ming", textBoxParams: { "80:76|switch": false },
        about: "Ming Image 0.1 Design, inclusionAI's 6B model for designed pictures with a lot of text in them (posters, interface screens, infographics): renders the crop again from the prompt, one picture, at the crop's size. It was trained for text to image, not on edit instructions: describe the picture you want as a whole, the words to render in quotes. Generate new makes a new image with its text-to-image template, whose prompt upsampler (on, Qwen3.8 27B) writes your request as the model's JSON layout first. With the Boxes switch on, your New, Text and Keep boxes go as that layout instead, and the upsampler is switched off for the run. The template's settings: 12 steps, CFG 1, the LCM sampler for the edit and euler for a new image. ComfyUI decodes RGB only, so no transparent background. Ming Image's weights and code are MIT." },
    { file: "edit/image_qwen_image_edit_2509.json", id: "cloud_qwen_image_edit_2509", name: "Qwen Image Edit 2509 (Comfy Cloud)",
        about: "Qwen Image Edit 2509 with its 4-step Lightning LoRA: the crop and a second picture (the Original or your first reference layer)." },
    // Comfy's "Image Edit (Flux.2 Dev)": the crop is its picture, and the new image takes the crop's size
    { file: "t2i/image_flux2_dev.json", id: "cloud_flux2_dev", name: "Flux.2 dev (Comfy Cloud)",
        about: "FLUX.2 [dev] edits the crop from the prompt (Comfy's Flux.2 dev image-edit template), one picture." },
    // text to image alone: Generate new
    { file: "t2i/image_anima_base_v1.json", id: "cloud_anima_base", name: "Anima base 1.0 (Comfy Cloud)", sizes: [768, 1024, 1280],
        about: "Anima base 1.0, a 2B anime and illustration model: a new image from the prompt (Generate new)." },
    { file: "t2i/image_anima_preview.json", id: "cloud_anima_preview", name: "Anima preview (Comfy Cloud)", sizes: [768, 1024, 1280],
        about: "The Anima preview, a 2B anime and illustration model: a new image from the prompt (Generate new)." },
    // two model loaders (98:23 through CFGOverride into DualModelGuider.model, 98:154 into model_negative): no LoRA rows
    { file: "t2i/image_ideogram4_t2i.json", id: "cloud_ideogram_4", name: "Ideogram 4 (Comfy Cloud)", loras: false,
        about: "Ideogram 4's open weights: a new image from the prompt, strong at lettering (Generate new)." },
    { file: "t2i/image_krea2_turbo_t2i.json", id: "cloud_krea_2_turbo", name: "Krea 2 Turbo (Comfy Cloud)",
        about: "Krea 2 Turbo with the template's prompt enhancer: a new image from the prompt (Generate new)." },
    { file: "t2i/image_mage_flow_t2i_int8.json", id: "cloud_mage_flow", name: "Mage Flow (Comfy Cloud)",
        about: "Mage-Flow, 512 to 2048 px a side: a new image from the prompt (Generate new)." },
    { file: "t2i/image_z_image_turbo.json", id: "cloud_z_image_turbo", name: "Z-Image Turbo (Comfy Cloud)",
        about: "Z-Image Turbo: a new image from the prompt in a few steps (Generate new)." },
];

/**
 * A template export through the import path: the recipe fromCloudGraph makes of it. `marks` (a manifest row's) titles
 * nodes of the flat graph the way a user titles them for Comfy Cloud ("Scumble crop", "Scumble prompt" ...), and the
 * input a "Scumble prompt" node takes the prompt into is cut from what fed it, so what only built that text goes too.
 */
function read(file, name, info, marks = null) {
    const wf = JSON.parse(fs.readFileSync(path.join(SRC, file), "utf8"));
    const flat = recipes.fromWorkflow(wf, info, { file, date: "2026-10-03" }, { noCanvas: true }).prompt;
    for (const [id, m] of Object.entries(marks || {})) {
        const node = flat[id];
        if (!node) throw new Error(`${file}: no node ${id} to title "${m.title}"`);
        node._meta = { ...(node._meta || {}), title: m.title };
        if (m.cut) {
            if (!Array.isArray(node.inputs[m.cut])) throw new Error(`${file}: ${id}.${m.cut} is no link to cut`);
            node.inputs[m.cut] = "";
        }
    }
    return recipes.fromCloudGraph({ output: flat, workflow: wf, name, ids: [], date: "2026-10-03", promoted: recipes.promotedOf(wf) });
}

function build(m, info) {
    const v = read(m.file, m.name, info, m.marks).providers.comfycloud;
    const model = m.name.replace(/ \(Comfy Cloud\)$/, "");
    // a model's own name for its pictures (Qwen Image 2.1: <image1>) and its own size steps, where the reading has none
    const variant = { ...v, model, note: `${m.changed || "Comfy's template, unchanged."} ${v.note}`, ...(m.refs ? { refs: { name: m.refs } } : {}), ...(m.limits ? { limits: { ...v.limits, ...m.limits } } : {}),
        ...(m.loras !== undefined ? { loras: m.loras } : {}) };
    // a graph Scumble titled and cut runs other than the template's UI graph shows: no UI graph, so the ComfyUI window
    // opens the graph that runs (laid out from the API prompt)
    if (m.marks) variant.options = Object.fromEntries(Object.entries(variant.options).filter(([k]) => k !== "workflow"));
    if (m.boxes) variant.options = { ...variant.options, boxes: m.boxes };   // the format the boxes go in (main's boxes.js)
    if (variant.text) variant.text = { ...variant.text, model, sizes: m.sizes || SIZES };   // a text-to-image template
    if (m.text) {
        // the same model's text-to-image template as this recipe's text route (Generate new)
        const t = read(m.text, m.name, info).providers.comfycloud;
        variant.text = { model, options: { ...t.options, ...(m.boxes ? { boxes: m.boxes } : {}), ...(m.textBoxParams ? { boxParams: m.textBoxParams } : {}) }, sizes: m.sizes || SIZES };
        variant.note += ` Generate new: ${t.note}`;
    }
    const stitch = variant.edit === false ? "" : " Scumble crops and stitches.";
    return {
        id: m.id, kind: "provider", task: "edit", name: m.name, family: "Comfy Cloud", ...(m.promptRequired ? { promptRequired: true } : {}),
        description: `${m.about} Runs on your Comfy Cloud key.${stitch} ${LIVE}`,
        default: "comfycloud",
        providers: { comfycloud: variant },
    };
}

function main() {
    const check = process.argv.includes("--check");
    const info = JSON.parse(fs.readFileSync(INFO, "utf8"));
    const stale = [];
    for (const m of MANIFEST) {
        const text = JSON.stringify(build(m, info), null, 2) + "\n";
        const dest = path.join(OUT, `${m.id}.json`);
        if (check) {
            if (!fs.existsSync(dest) || fs.readFileSync(dest, "utf8") !== text) stale.push(m.id);
        } else {
            fs.writeFileSync(dest, text);
            console.log(`wrote recipes/${m.id}.json`);
        }
    }
    if (check) {
        console.log(stale.length ? `stale: ${stale.join(", ")} (node tools/cloud_recipes.js)` : `ok: ${MANIFEST.length} Comfy Cloud recipes match their exports`);
        process.exit(stale.length ? 1 : 0);
    }
}

if (require.main === module) main();
module.exports = { MANIFEST, build };
