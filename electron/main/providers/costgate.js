// The price of a run before it is sent (item 91 C2, docs/PLAN_CIVITAI.md "The Buzz estimate"): a provider that can ask
// what a run will cost (Civitai's `whatif`) hands the estimate here before its real submit.
//   - not enough credit on the account: refused with the provider's numbers and where to buy more;
//   - the estimate goes to the run's bar at once (a progress frame with `note`, host_generate.js providerProgress);
//   - at or below the threshold (`limit`, the key row's "Ask above" in Settings › API providers) it runs unasked;
//   - above it, or without an estimate, it asks in the window that started the run (ctx.ask, main.js askForRun: the
//     app's own dialog, "Don't run" focused, no answer within a minute counts as no). A run with no window to ask in
//     (headless, a hidden window) is refused above the threshold with the estimate in the words, so an agent can tell
//     the user.
// Everything it refuses comes before the real submit: nothing is sent, nothing is charged.
"use strict";

const LIMIT_DEFAULT = 100;
const LIMIT_MAX = 10000;

/** A stored threshold made safe: a whole number 0..max, else the default. */
function limitOf(v, def = LIMIT_DEFAULT, max = LIMIT_MAX) {
    const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
    if (typeof n !== "number" || !Number.isFinite(n)) return def;
    return Math.max(0, Math.min(max, Math.round(n)));
}

const aborted = () => Object.assign(new Error("cancelled"), { name: "AbortError" });

/**
 * Lets a run go, or throws why not. `est`: { total (a whole number or null when the provider gave none), insufficient,
 * variable (the price is a cap that may settle lower) }. `o`: { unit ("Buzz"), limit, where (the words naming the
 * threshold's place), buyUrl }. Answers the words for the run's notes ("Civitai's estimate: about 6 Buzz.").
 */
async function costGate(est, ctx, who, o = {}) {
    const unit = o.unit || "credits";
    const limit = limitOf(o.limit);
    const where = o.where || "Settings › API providers";
    const host = o.label || "the provider";
    const total = est && Number.isFinite(+est.total) && est.total !== null ? Math.max(0, Math.round(+est.total)) : null;
    // a LoRA creator's licence fee (Civitai's cost.fees, keyed by AIR; C6): named beside the estimate, never left out
    const fees = est && Number.isFinite(+est.fees) && +est.fees > 0 ? Math.round(+est.fees * 100) / 100 : 0;
    const feeWords = fees ? `, ${fees} ${unit} of it licence fees to LoRA creators` : "";
    const about = (total == null ? `an unknown number of ${unit}` : `about ${total} ${unit}`) + feeWords;
    if (est && est.insufficient) {
        throw new Error(`${who}: the account does not hold enough ${unit} for this run (${about}, ${host}'s estimate).${o.buyUrl ? ` Buy ${unit} at ${o.buyUrl}.` : ""} Nothing was sent.`);
    }
    if (total != null && ctx && typeof ctx.progress === "function") {
        try { ctx.progress({ status: "estimate", note: `about ${total} ${unit}${fees ? ` (${fees} in LoRA fees)` : ""}`, urgent: true }); } catch (_) { /* the bar is optional */ }
    }
    const said = total == null ? null : `${who}: estimated about ${total} ${unit}${feeWords}.`;
    if (total != null && total <= limit) return said;
    const why = total == null ? `${host} gave no estimate for this run` : `${host} estimates about ${total} ${unit}${feeWords} for this run, above the ${limit} ${unit} Scumble runs without asking`;
    if (!ctx || typeof ctx.ask !== "function") {
        throw new Error(`${who}: ${why}, and there is no Scumble window to ask in. Run it from the window, or raise "Ask above" under ${where}. Nothing was sent.`);
    }
    const answer = await ctx.ask({
        title: `Run this on ${o.label || who}?`,
        message: `${why}.`,
        detail: `${who}.${est && est.variable ? ` The price is a cap; what the run does not use is refunded.` : ""} The threshold is "Ask above" under ${where}.`,
        ok: total == null ? "Run" : `Run (about ${total} ${unit})`,
        cancel: "Don't run",
    });
    if (ctx.signal && ctx.signal.aborted) throw aborted();
    if (answer === "yes") return said;
    const how = answer === "timeout" ? "no answer came within a minute" : answer === "no" ? "you chose Don't run" : "the question could not be shown";
    throw new Error(`${who}: not sent (${about}): ${how}. Nothing was charged.`);
}

module.exports = { costGate, limitOf, LIMIT_DEFAULT, LIMIT_MAX };
