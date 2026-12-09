// @ts-check
// Item 38's painting commands (docs/PLAN_MCP_COMMANDS.md, package 3): a shape drawn as pixels, a brush stroke along
// points, and the patch / content-aware move of the selection. Each goes through the tool's own code (finishShape, the
// stroke buffer and its commit, patchRun / moveRun), so the clip to the selection, the brush, the undo step and the
// refusals are the ones the canvas gives; the brush and shape settings a call passes hold for that call only.

import { StrokeBuffer } from "./editor/inpaint_strokebuf.js";
import { P, findLayer, layerSummary, touch } from "./commands_util.js";

/** @typedef {import("./commands.js").Command} Command */

/** The handle length of a quarter circle drawn as one cubic Bezier: 4/3 (sqrt 2 - 1). */
const KAPPA = 0.5522847498;
/** The most points a shape or a stroke takes in one call. */
const POINTS_MAX = 10000;
const HEX = /^#[0-9a-f]{6}$/i;

/** `points` as [[x, y, ...rest]] of finite numbers, at least `min` of them, or throws. */
function pointList(v, min, what) {
    const pts = Array.isArray(v) ? v : [];
    if (pts.length < min) throw new Error(`${what} needs at least ${min} point${min > 1 ? "s" : ""} as [[x, y], ...]`);
    if (pts.length > POINTS_MAX) throw new Error(`${what} takes at most ${POINTS_MAX} points, not ${pts.length}`);
    return pts.map((q, i) => {
        const a = Array.isArray(q) ? q.map(Number) : q && typeof q === "object" ? [Number(q.x), Number(q.y), Number(q.hx ?? q.pressure), Number(q.hy)] : [];
        if (a.length < 2 || !Number.isFinite(a[0]) || !Number.isFinite(a[1])) throw new Error(`point ${i + 1} of ${what} is not [x, y]: ${JSON.stringify(q)}`);
        return a;
    });
}

/** A colour as #rrggbb, or throws naming the param. */
function hexColor(v, name) {
    const s = String(v).trim();
    if (!HEX.test(s)) throw new Error(`${name} must be #rrggbb, not ${JSON.stringify(v)}`);
    return s.toLowerCase();
}

/**
 * The shape as the tool's clicked points (`{x, y, hx, hy}`, a Bezier point's handle symmetric) and the kind the tool
 * draws them as: a rectangle is four corners (a polygon), a rounded one and an ellipse are Bezier points with the
 * handles of quarter circles, freehand a polyline (or a polygon when filled).
 */
function shapePoints(kind, a, fill) {
    const box = () => {
        const x = +a.x, y = +a.y, w = +a.w, h = +a.h;
        if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) throw new Error(`a ${kind} takes x, y, w and h (w and h above 0)`);
        return { x, y, w, h };
    };
    const pt = (x, y, hx = 0, hy = 0) => ({ x, y, hx, hy });
    if (kind === "rectangle") {
        const { x, y, w, h } = box();
        const r = Math.max(0, Math.min(+a.radius || 0, w / 2, h / 2));
        if (!r) return { kind: "polygon", pts: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)] };
        const k = KAPPA * r;
        return { kind: "bezier", pts: [
            pt(x + r, y, k, 0), pt(x + w - r, y, k, 0), pt(x + w, y + r, 0, k), pt(x + w, y + h - r, 0, k),
            pt(x + w - r, y + h, -k, 0), pt(x + r, y + h, -k, 0), pt(x, y + h - r, 0, -k), pt(x, y + r, 0, -k),
        ] };
    }
    if (kind === "ellipse") {
        const { x, y, w, h } = box();
        const cx = x + w / 2, cy = y + h / 2, rx = w / 2, ry = h / 2;
        return { kind: "bezier", pts: [pt(cx + rx, cy, 0, KAPPA * ry), pt(cx, cy + ry, -KAPPA * rx, 0), pt(cx - rx, cy, 0, -KAPPA * ry), pt(cx, cy - ry, KAPPA * rx, 0)] };
    }
    if (kind === "bezier") return { kind, pts: pointList(a.points, 2, "a bezier").map((q) => pt(q[0], q[1], Number.isFinite(q[2]) ? q[2] : 0, Number.isFinite(q[3]) ? q[3] : 0)) };
    if (kind === "polygon") return { kind, pts: pointList(a.points, 3, "a polygon").map((q) => pt(q[0], q[1])) };
    if (kind === "polyline") return { kind, pts: pointList(a.points, 2, "a polyline").map((q) => pt(q[0], q[1])) };
    if (kind === "freehand") {
        const pts = pointList(a.points, fill ? 3 : 2, "a freehand shape").map((q) => pt(q[0], q[1]));
        return { kind: fill ? "polygon" : "polyline", pts };
    }
    throw new Error(`kind must be rectangle, ellipse, polygon, polyline, bezier or freehand, not ${JSON.stringify(kind)}`);
}

/**
 * The newest undo step, to tell whether a call made one: the list may be at its cap (MAX_UNDO), where a new step drops
 * the oldest and the length stays the same.
 */
const topStep = (ed) => { const u = ed.undoHistory && ed.undoHistory.undo; return u && u.length ? u[u.length - 1] : null; };

/** The layer a call paints on, made active (as a click on it in the list makes it), or the base (null) for "base". */
function targetLayer(ed, key) {
    if (key == null || key === "" || key === "active") return ed.activeLayer();
    if (String(key) === "base") return null;
    return findLayer(ed, key);
}

/** The editor's brush and shape values a call may set, kept to be put back after it. */
function keepBrush(ed) {
    return { color: ed.color, brushSize: ed.brushSize, hardness: ed.hardness, eraseHardness: ed.eraseHardness, brushOpacity: ed.brushOpacity, brushFlow: ed.brushFlow, shapeOpts: ed.shapeOpts ? { ...ed.shapeOpts } : ed.shapeOpts };
}
function restoreBrush(ed, k) {
    ed.color = k.color; ed.brushSize = k.brushSize; ed.hardness = k.hardness; ed.eraseHardness = k.eraseHardness;
    ed.brushOpacity = k.brushOpacity; ed.brushFlow = k.brushFlow; ed.shapeOpts = k.shapeOpts;
}

/** @satisfies {Record<string, Command>} */
export const PaintCommandsPart = {
    draw_shape: {
        needsImage: true,
        description: "Draw a shape as pixels on a layer, as the Shape tool does: kind rectangle (x, y, w, h; radius rounds its corners) or ellipse (x, y, w, h), or polygon, polyline, bezier and freehand from points ([[x, y], ...]; a bezier point may carry its handle, [x, y, hx, hy], the same both ways). fill (in fill_color, default the paint colour) and / or outline (stroke, in stroke_color, width image pixels wide); a polyline is drawn as a line of width. Clipped to the selection when there is one. On the layer given (a paint or image layer), else the active one; on the base a new paint layer takes it. One undo step.",
        params: {
            kind: P.enum("the shape", ["rectangle", "ellipse", "polygon", "polyline", "bezier", "freehand"], "rectangle"),
            x: P.num("rectangle / ellipse: left"), y: P.num("top"), w: P.num("width"), h: P.num("height"),
            radius: P.num("rectangle: corner radius in image pixels"),
            points: P.arr("polygon / polyline / bezier / freehand: [[x, y], ...] (a bezier point [x, y, hx, hy])", { items: { type: "array", items: { type: "number" } } }),
            fill: P.bool("fill the shape (default true, a polyline false)"),
            fill_color: P.str("the fill's colour #rrggbb (default the paint colour)"),
            stroke: P.bool("draw the outline (default false)"),
            stroke_color: P.str("the outline's colour #rrggbb (default the Shape tool's)"),
            width: P.num("the outline's (or a polyline's) width in image pixels (default 4)"),
            layer: P.str("the layer: id, name, a unique part of it, \"active\" (default) or \"base\" (a new paint layer)"),
        },
        async run(ed, a) {
            const kind = String(a.kind || "rectangle");
            const open = kind === "polyline" || (kind === "freehand" && a.fill !== true && a.fill !== "true" && a.fill != null && a.fill !== "");
            const fill = a.fill == null || a.fill === "" ? kind !== "polyline" : a.fill === true || a.fill === "true";
            const stroke = a.stroke === true || a.stroke === "true";
            const width = a.width != null && a.width !== "" ? Math.max(0.5, Math.min(1000, +a.width || 0)) : null;
            const fillColor = a.fill_color != null && a.fill_color !== "" ? hexColor(a.fill_color, "fill_color") : null;
            const strokeColor = a.stroke_color != null && a.stroke_color !== "" ? hexColor(a.stroke_color, "stroke_color") : null;
            const plan = shapePoints(kind, a, fill && !open);
            if (plan.kind !== "polyline" && !fill && !stroke) throw new Error("neither fill nor stroke is on: nothing to draw");
            const layer = targetLayer(ed, a.layer);
            const keep = keepBrush(ed), active = ed.activeLayerId, t0 = topStep(ed);
            try {
                ed.activeLayerId = layer ? layer.id : null;
                ed.shapeOpts = { ...(ed.shapeOpts || {}), kind: plan.kind, fill, stroke, ...(width != null ? { width } : {}), ...(strokeColor ? { color: strokeColor } : {}) };
                if (fillColor) ed.color = fillColor;
                // a polyline is a line: drawn in the outline's colour when an outline colour is given, else the paint colour
                if (plan.kind === "polyline" && strokeColor && !stroke) ed.shapeOpts.stroke = true;
                ed.shapePoints = plan.pts;
                ed.finishShape(plan.kind !== "polyline");
            } finally {
                restoreBrush(ed, keep);
                ed.shapePoints = null;
            }
            if (topStep(ed) === t0) { ed.activeLayerId = active; throw new Error(ed.status || "the shape was not drawn"); }
            const drawn = ed.activeLayer();
            touch(ed);
            return { ...(drawn ? layerSummary(ed, drawn) : {}), shape: plan.kind, points: plan.pts.length, status: ed.status };
        },
    },
    paint_stroke: {
        needsImage: true,
        description: "Paint or erase a stroke along points ([[x, y], ...] or [[x, y, pressure 0..1], ...] in image pixels), as the brush does with the mouse: on a layer's pixels (target pixels), on its mask (target mask: paint reveals, erase hides; the layer needs a mask), or on the selection (target selection: paint adds, erase takes away). The brush's tip and settings apply; color, size, hardness, opacity and flow (percent) set them for this stroke only. On the layer given, else the active one; paint on the base goes onto a new paint layer, erase there is refused. Clipped to the selection on pixels and mask, as a stroke is. One undo step.",
        params: {
            points: P.arr("[[x, y], ...] or [[x, y, pressure], ...]", { items: { type: "array", items: { type: "number" } }, required: true }),
            target: P.enum("what the stroke paints", ["pixels", "mask", "selection"], "pixels"),
            erase: P.bool("erase instead of paint", { default: false }),
            layer: P.str("the layer: id, name, a unique part of it, \"active\" (default) or \"base\""),
            color: P.str("the paint colour #rrggbb for this stroke"),
            size: P.num("the brush size in image pixels (2..1000)"),
            hardness: P.num("0..100"), opacity: P.num("0..100"), flow: P.num("5..100"),
        },
        async run(ed, a) {
            const target = String(a.target || "pixels");
            if (!["pixels", "mask", "selection"].includes(target)) throw new Error(`target must be pixels, mask or selection, not ${JSON.stringify(a.target)}`);
            const erase = a.erase === true || a.erase === "true";
            const pts = pointList(a.points, 1, "a stroke").map((q) => [q[0], q[1], Number.isFinite(q[2]) ? Math.max(0, Math.min(1, q[2])) : 1]);
            const color = a.color != null && a.color !== "" ? hexColor(a.color, "color") : null;
            const pct = (v, lo) => Math.max(lo, Math.min(1, (+v) / 100));
            const keep = keepBrush(ed);
            const set = () => {
                if (color) ed.color = color;
                if (a.size != null && a.size !== "") ed.brushSize = Math.max(2, Math.min(1000, Math.round(+a.size || 0)));
                if (a.hardness != null && a.hardness !== "") { if (erase) ed.eraseHardness = pct(a.hardness, 0); else ed.hardness = pct(a.hardness, 0); }
                if (a.opacity != null && a.opacity !== "") ed.brushOpacity = pct(a.opacity, 0.01);
                if (a.flow != null && a.flow !== "") ed.brushFlow = pct(a.flow, 0.05);
            };
            const [x0, y0, pr0] = pts[0];
            const rest = pts.slice(1);
            if (target === "selection") {
                try {
                    set();
                    ed.pushUndo({ kind: "selection", label: erase ? "Deselect brush" : "Selection brush" });
                    /** @type {any} */
                    const p = ed.pointer = { kind: "selpaint", last: [x0, y0], path: [[x0, y0]], subtract: erase };
                    ed.selectionDab(x0, y0, x0, y0);
                    for (const [x, y] of rest) { ed.selectionDab(p.last[0], p.last[1], x, y); p.last = [x, y]; p.path.push([x, y]); }
                    ed.pointer = null;
                    ed.markSelectionChanged(p.bounds ? ed.boundsAfter(erase ? "subtract" : "add", p.bounds) : undefined, p.bounds);
                } finally { ed.pointer = null; restoreBrush(ed, keep); }
                ed.draw();
                const b = ed.getBounds();
                return { target, selection: b ? { x: b[0], y: b[1], w: b[2] - b[0], h: b[3] - b[1] } : null };
            }
            let layer = targetLayer(ed, a.layer);
            if (ed.quickMask) throw new Error("Quick mask is on: the brush edits the selection there (target selection), or leave it first");
            if (layer && ed.isLocked(layer)) throw new Error(`${layer.name} is locked.`);
            if (target === "mask") {
                if (!layer) throw new Error("the base has no mask: name a layer with one");
                if (!layer.maskPx) throw new Error(`${layer.name} has no mask: add one first (set_mask)`);
            } else {
                if (layer && layer.alphaLock && erase) throw new Error(`${layer.name} has its alpha locked: nothing to erase. Unlock alpha first.`);
                if (layer && layer.kind === "filter" && !(typeof ed.hasOwnPixels === "function" && ed.hasOwnPixels(layer))) throw new Error(`${layer.name} is a filter layer: it has no pixels (paint its mask with target mask)`);
                if (layer && layer.kind === "text") throw new Error(`${layer.name} is a text layer: it holds text, not pixels`);
                if (!layer && erase) throw new Error("The base layer cannot be erased. Select a layer or add a paint layer.");
            }
            const active = ed.activeLayerId, t0 = topStep(ed);
            try {
                set();
                if (!layer) layer = ed.addPaintLayer();
                ed.activeLayerId = layer.id;
                /** @type {any} */
                let p;
                if (target === "mask") {
                    p = { kind: "maskpaint", layer, stroke: new StrokeBuffer(layer.maskPx, ed.pixels), clip: ed.strokeClip(layer, layer.maskPx), erase, white: true, last: [x0, y0], pressure: pr0, flow: ed.brushFlow, stab: null };
                } else {
                    p = { kind: "layerpaint", layer, stroke: new StrokeBuffer(layer.px, ed.pixels), clip: ed.strokeClip(layer, layer.px), erase, last: [x0, y0], pressure: pr0, flow: ed.brushFlow, stab: null };
                    // Stay on surface: a stroke on a Deep paint layer keeps to the surface it begins on
                    const surf = typeof ed.surfaceClipAt === "function" ? ed.surfaceClipAt(layer, x0, y0) : null;
                    if (surf) p.surf = surf;
                }
                ed.pointer = p;
                ed.layerDab(p, x0, y0, x0, y0);
                if (rest.length) { ed.layerStroke(p, x0, y0, rest); const q = rest[rest.length - 1]; p.last = [q[0], q[1]]; p.pressure = q[2]; }
                ed.pointer = null;
                if (target === "mask") {
                    const box = ed.strokeRect(p, layer.maskPx);
                    ed.commitStroke(p);
                    ed.markMaskChanged(layer, box);
                    ed.releaseStrokeScratch();
                    ed.lastStrokeEnd = { layerId: layer.id, x: p.last[0], y: p.last[1], mask: true };
                } else ed.commitLayerPaint(p);
            } catch (err) {
                ed.pointer = null;
                try { ed.releaseStrokeScratch(); } catch (_) { /* nothing held */ }
                ed.activeLayerId = active;
                throw err;
            } finally { restoreBrush(ed, keep); }
            ed.draw();
            if (topStep(ed) === t0) throw new Error(ed.status || "the stroke changed nothing");
            touch(ed);
            return { ...layerSummary(ed, layer), target, points: pts.length };
        },
    },
    patch_selection: {
        needsImage: true,
        description: "Patch or move the selection by an offset dx, dy (image pixels), as the Patch tool and Content-aware move do when the selection is dragged: mode source repairs the selection with the picture dx, dy away (blended into its surroundings by blend 0..100, default the tool's), destination copies what is selected to dx, dy away; move moves it there and fills its old place with LaMa (the in-app model, downloaded in Settings › Helpers), extend copies it there. On the active layer (a paint or image layer at its own size; on the base a new paint layer takes it). The offset is held so the piece stays inside the picture (and the layer); the answer gives the offset used. One undo step; the selection stays where it is.",
        params: {
            dx: P.int("the offset to the right", { required: true }), dy: P.int("the offset down", { required: true }),
            mode: P.enum("source, destination, move or extend", ["source", "destination", "move", "extend"], "source"),
            blend: P.num("source / destination: 0 (a plain copy) .. 100 (blended)"),
            layer: P.str("the layer: id, name, a unique part of it, \"active\" (default) or \"base\""),
        },
        async run(ed, a) {
            const mode = String(a.mode || "source");
            if (!["source", "destination", "move", "extend"].includes(mode)) throw new Error(`mode must be source, destination, move or extend, not ${JSON.stringify(a.mode)}`);
            const dx = Math.round(+a.dx), dy = Math.round(+a.dy);
            if (!Number.isFinite(dx) || !Number.isFinite(dy)) throw new Error("dx and dy take whole numbers");
            if (!dx && !dy) throw new Error("dx and dy are both 0: the selection would go nowhere");
            const move = mode === "move" || mode === "extend";
            const layer = targetLayer(ed, a.layer);
            const active = ed.activeLayerId;
            ed.activeLayerId = layer ? layer.id : null;
            const plan = ed.patchPlan(move, mode);
            if (plan.why) { ed.activeLayerId = active; throw new Error(plan.why); }
            const E = plan.E, L = plan.lim;
            const d = [Math.min(L[2] - E[2], Math.max(L[0] - E[0], dx)), Math.min(L[3] - E[3], Math.max(L[1] - E[1], dy))];
            if (!d[0] && !d[1]) { ed.activeLayerId = active; throw new Error("the offset is held to 0 by the picture's (or the layer's) edge: nothing would move"); }
            const keepBlend = ed.patchOpts ? { ...ed.patchOpts } : ed.patchOpts;
            const t0 = topStep(ed), n0 = ed.layers.length;
            try {
                if (!move && a.blend != null && a.blend !== "") ed.patchOpts = { ...(ed.patchOpts || {}), blend: Math.max(0, Math.min(100, +a.blend || 0)) };
                const p = { kind: "patchdrag", tool: move ? "contentmove" : "patch", mode, d, moved: true, E, selA: plan.selA, lim: L };
                if (move) ed.moveRun(p); else ed.patchRun(p);
                // a blend in the worker or LaMa's fill holds the gesture; the step lands when it does
                await ed.heldEdit();
            } finally { ed.patchOpts = keepBlend; }
            ed.draw();
            if (topStep(ed) === t0) { if (ed.layers.length === n0) ed.activeLayerId = active; throw new Error(ed.status || "nothing was patched"); }
            touch(ed);
            const on = ed.activeLayer();
            return { mode, offset: { dx: d[0], dy: d[1] }, held: d[0] !== dx || d[1] !== dy, ...(on ? { layer: on.id, name: on.name } : {}), status: ed.status };
        },
    },
};
