// The contact shadow's coarse grid (renderer/editor/inpaint_shadow.js), in plain Node, no Electron:
//   node tools/shadow_test.js
// Item 73, the Fable review of 2026-11-16, shadow-thin-object-coarsened-away: a long reach or a wide softness makes the
// coverage coarser (coarserCoverage) until the shadow grid fits; a pole or a chair's legs thinner than a block averaged
// below SOLID there, so the layer was refused as having nothing opaque, or the foot jumped up to the seat. The box and
// the foot now come from each block's most opaque pixel (`solid`), the strength stays the mean.
"use strict";

const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");
const results = [];
function check(what, ok, detail) {
    results.push(!!ok);
    console.log(`[${ok ? "ok" : "FAIL"}] ${what}${detail ? ": " + detail : ""}`);
}

async function main() {
    const S = await import(pathToFileURL(path.join(ROOT, "renderer", "editor", "inpaint_shadow.js")).href);
    const W = 16, H = 2048;
    const source = (fn) => {
        const alpha = new Float32Array(W * H);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) alpha[y * W + x] = fn(x, y);
        return { alpha, w: W, h: H, x0: 0, y0: 0, sx: 1, sy: 1 };
    };
    const params = { distance: 300, softness: 100 };

    // a pole 3 px wide over the whole height: a block of 8 averages to at most 3/8
    const pole = source((x) => (x >= 6 && x < 9 ? 1 : 0));
    const cp = S.coarserCoverage(pole, 8);
    let peak = 0;
    for (const v of cp.alpha) peak = Math.max(peak, v);
    check("the coarse pole's mean stays below SOLID (the case of the finding)", peak < 0.5, String(peak));
    const ep = S.shadowExtent(cp.alpha, cp.w, cp.h, params, cp.solid);
    check("the coarse pole still has a box", !!ep && ep.box.y1 === cp.h - 1, JSON.stringify(ep && ep.box));
    const gp = S.contactShadow({ alpha: cp.alpha, w: cp.w, h: cp.h, params, solid: cp.solid });
    check("the coarse pole casts a shadow, its foot at the bottom", !!gp && gp.foot === cp.h - 1 && !!gp.trim, JSON.stringify(gp && { foot: gp.foot, trim: gp.trim }));
    check("without solid the coarse pole has no box (what the fix changes)", S.shadowExtent(cp.alpha, cp.w, cp.h, params) === null);

    // a chair: a seat over the whole width above, two legs 2 px wide below it to the floor
    const chair = source((x, y) => (y < 1024 ? 1 : (x < 2 || x >= W - 2) ? 1 : 0));
    const cc = S.coarserCoverage(chair, 8);
    const gc = S.contactShadow({ alpha: cc.alpha, w: cc.w, h: cc.h, params, solid: cc.solid });
    check("the chair's foot is the floor under its legs, not the seat", !!gc && gc.foot === cc.h - 1, JSON.stringify(gc && gc.foot));
    const old = S.contactShadow({ alpha: cc.alpha, w: cc.w, h: cc.h, params });
    check("without solid the foot was at the seat", !!old && old.foot < cc.h / 2 + 1, JSON.stringify(old && old.foot));

    // twice coarser: solid follows the finer solid, not the finer mean
    const c2 = S.coarserCoverage(cp, 2);
    check("a second coarsening keeps the pole's solid", S.shadowExtent(c2.alpha, c2.w, c2.h, params, c2.solid) !== null);

    // strength: an object that fills its blocks gives the same shadow with and without solid
    const block = source((x, y) => (x < 8 && y >= 1024 ? 1 : 0));
    const cb = S.coarserCoverage(block, 8);
    const a = S.contactShadow({ alpha: cb.alpha, w: cb.w, h: cb.h, params, solid: cb.solid });
    const b = S.contactShadow({ alpha: cb.alpha, w: cb.w, h: cb.h, params });
    let same = !!a && !!b && a.w === b.w && a.h === b.h && a.x === b.x && a.y === b.y;
    if (same) for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) { same = false; break; }
    check("a block-aligned object: the same shadow, no darker", same);
    // the pole's strength under it is its mean coverage, not the max: no darker than the average says
    let poleMax = 0;
    for (const v of gp.data) poleMax = Math.max(poleMax, v);
    check("the pole's shadow is no stronger than its coverage", poleMax <= peak + 1e-6, `${poleMax} <= ${peak}`);

    const failed = results.filter((ok) => !ok).length;
    console.log(`\n${results.length - failed} of ${results.length} checks passed`);
    console.log(failed ? "FAIL" : "PASS");
    process.exit(failed ? 1 : 0);
}

main().catch((err) => { console.log("[FAIL] " + ((err && err.stack) || err)); console.log("FAIL"); process.exit(1); });
