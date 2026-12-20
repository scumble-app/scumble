// node --test tools/pixel_test.js (no network, keys or Electron needed)
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pixeldojo, pixelrouter } = require("../electron/main/providers/pixel");

const request = { prompt: "snow", model: "pruna/p-image", width: 1200, height: 675 };
const key = "pr_test_" + "a".repeat(48);
const quote = { type: "image", sandbox: true, model: request.model, cost_usd: 0.01 };
const routerJob = { ...quote, id: "gen_123", status: "completed", output: "/media/ocean.png" };
function mock(apiKey, ...answers) {
    const calls = [];
    return {
        calls, key: apiKey, sleep: async () => {},
        async fetch(url, init) {
            calls.push({ url, ...init });
            const answer = answers.shift();
            if (answer === undefined) return new Response("", { status: 400 });
            if (answer === "png") return new Response("image bytes", { headers: { "content-type": "image/png" } });
            return Response.json(answer);
        },
    };
}

test("PixelDojo submits once, polls only its own job and downloads without credentials", async () => {
    const ctx = mock("fixture", { jobId: "j1", status: "queued" },
        { jobId: "j1", status: "completed", output: { images: ["https://cdn.pixeldojo.ai/image.png"] } }, "png");
    const image = await pixeldojo.generate({ ...request, model: "p-image" }, ctx);
    assert.equal(image.bytes.toString(), "image bytes");
    const [post, poll, download] = ctx.calls;
    assert.equal(post.url, "https://pixeldojo.ai/api/v1/models/p-image/run");
    assert.deepEqual(JSON.parse(post.body), { prompt: "snow", aspect_ratio: "16:9" });
    assert.ok(post.headers["Idempotency-Key"]);
    assert.equal(poll.url, "https://pixeldojo.ai/api/v1/jobs/j1");
    assert.equal(poll.headers.Authorization, "Bearer fixture");
    assert.deepEqual(download.headers, {});
    assert.ok(ctx.calls.every(c => c.redirect === "error"));
});

test("PixelRouter pins its quote and uses a separate unauthenticated download", async () => {
    for (const sandbox of [true, false]) {
        const output = sandbox ? "/media/ocean.png" : "https://im.runware.ai/image/out.png";
        const ctx = mock(sandbox ? key : "pr_live_" + "a".repeat(64), { ...quote, sandbox }, { ...routerJob, sandbox, output }, "png");
        const image = await pixelrouter.generate(request, ctx);
        assert.equal(image.mime, "image/png");
        const [price, post, download] = ctx.calls;
        assert.equal(price.url, "https://pixelrouter.ai/v1/quotes");
        assert.equal(JSON.parse(price.body).max_cost, 0.25);
        assert.equal(JSON.parse(post.body).max_cost, 0.01);
        assert.equal(JSON.parse(post.body).model, request.model);
        assert.ok(post.headers["Idempotency-Key"]);
        assert.equal(download.url, sandbox ? "https://pixelrouter.ai/media/ocean.png" : output);
        assert.deepEqual(download.headers, {});
    }
});

test("no creation on a mismatched or overpriced quote", async () => {
    for (const changes of [{ model: "other" }, { sandbox: false }, { cost_usd: 0.26 }, { cost_usd: null }]) {
        const ctx = mock(key, { ...quote, ...changes });
        await assert.rejects(pixelrouter.generate(request, ctx), /quote/);
        assert.equal(ctx.calls.length, 1);
    }
});

test("a mismatched receipt or foreign sample URL never reaches the downloader", async () => {
    for (const changes of [{ sandbox: false }, { output: "https://im.runware.ai/image/file.jpg" }, { output: "/media/../private" }, { id: "../invalid" }]) {
        const ctx = mock(key, quote, { ...routerJob, ...changes });
        await assert.rejects(pixelrouter.generate(request, ctx));
        assert.equal(ctx.calls.length, 2);
    }
});

test("refuse a cross-provider key before any call", async () => {
    const ctx = mock(key);
    await assert.rejects(pixeldojo.generate({ ...request, model: "p-image" }, ctx), /key/);
    assert.equal(ctx.calls.length, 0);
});
