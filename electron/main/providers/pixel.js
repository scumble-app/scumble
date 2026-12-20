// P-Image, Generate new only. Keep the two services' keys and job namespaces separate.
"use strict";

const { randomUUID } = require("node:crypto");
const { closestAspect, downloadImage, pollJob } = require("./util");

function provider(router) {
    const label = router ? "PixelRouter" : "PixelDojo";
    const base = router ? "https://pixelrouter.ai/v1/" : "https://pixeldojo.ai/api/v1/";
    const model = router ? "pruna/p-image" : "p-image";

    async function generate(req, ctx) {
        const key = ctx.key.trim();
        if (!key || key.startsWith("pr_") !== router || (router && !/^pr_(test_[a-f0-9]{48}|live_[a-f0-9]{64})$/.test(key))) {
            throw new Error("Check the API key in the " + label + " row.");
        }
        if (req.model !== model || !req.prompt.trim() || req.references?.length) {
            throw new Error(label + ": P-Image needs a text prompt without references.");
        }
        const sandbox = key.startsWith("pr_test_");
        const headers = { Authorization: "Bearer " + key };
        const body = { prompt: req.prompt.trim(), aspect_ratio: closestAspect(req.width, req.height, ["1:1", "16:9", "9:16"]) };
        const safe = { ...ctx, fetch: (url, init) => ctx.fetch(url, { ...init, redirect: "error", credentials: "omit" }) };

        // Never replay a creation request on a lost response. Only status reads can retry.
        async function post(path, submit) {
            const response = await safe.fetch(base + path, {
                method: "POST",
                headers: { ...headers, "Content-Type": "application/json", ...(submit ? { "Idempotency-Key": randomUUID() } : {}) },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(60000),
            });
            if (!response.ok) throw new Error(label + ": HTTP " + response.status + ". Check your account before retrying.");
            return response.json();
        }

        if (router) {
            Object.assign(body, { type: "image", model, max_cost: 0.25 });
            const q = await post("quotes", false);
            if (q.sandbox !== sandbox || q.model !== model || q.type !== "image" ||
                !Number.isFinite(q.cost_usd) || q.cost_usd < 0 || q.cost_usd > 0.25) {
                throw new Error("PixelRouter: invalid quote or price above US$0.25. Nothing submitted.");
            }
            body.max_cost = q.cost_usd;
        }
        const initial = await post(router ? "generations" : "models/p-image/run", true);
        const id = router ? initial.id : initial.jobId;
        if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(id)) {
            throw new Error(label + ": missing job ID. Check account activity before retrying.");
        }
        const result = await pollJob(safe, {
            who: label, id, headers, initial, delay: 2500, waitMs: 600000,
            url: base + (router ? "generations/" : "jobs/") + id,
            done(row) {
                if (router ? row.id !== id || row.type !== "image" || row.model !== model || row.sandbox !== sandbox : row.jobId !== id) {
                    throw new Error(label + ": mismatched receipt for " + id);
                }
                if (["failed", "cancelled", "canceled", "expired"].includes(row.status)) throw new Error(label + ": job failed " + id);
                return row.status === "completed";
            },
        });

        let url = router ? result.output : result.output?.images?.[0];
        if (sandbox && typeof url === "string" && url.startsWith("/media/")) url = "https://pixelrouter.ai" + url;
        const allowed = router ? /^https:\/\/(?:pixelrouter\.ai\/|im\.runware\.ai\/image\/|api\.pruna\.ai\/v1\/predictions\/delivery\/|cdn\.wavespeed\.ai\/|d2h7xmz5gqybh9\.cloudfront\.net\/output\/)/ : /^https:\/\/(?:(?:cdn|temp)\.)?pixeldojo\.ai\//;
        if (typeof url !== "string" || !allowed.test(url) || /[\\\s#]/.test(url) || new URL(url).href !== url || (sandbox && !url.startsWith("https://pixelrouter.ai/media/"))) {
            throw new Error(label + ": unexpected output URL for " + id);
        }
        return downloadImage(url, safe, { who: label, id });
    }

    return {
        label, generate,
        keyUrl: router ? "https://pixelrouter.ai/dashboard?tab=keys" : "https://pixeldojo.ai/api-platform/api-keys",
    };
}

module.exports = { pixeldojo: provider(false), pixelrouter: provider(true) };
