// Packaged macOS smoke test, using a fresh profile and local commands only (no API calls or model downloads).
// node tools/mac_dev_smoke.js [path/to/Scumble Dev.app]
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");

const ROOT = path.resolve(__dirname, "..");
const APP = path.resolve(process.argv[2] || path.join(ROOT, "dist/mac-dev/mac-arm64/Scumble Dev.app"));
const EXE = path.join(APP, "Contents/MacOS/Scumble Dev");
const ASAR = path.join(APP, "Contents/Resources/app.asar");

async function main() {
    const parent = path.join(ROOT, "dist/mac-dev/smoke");
    fs.mkdirSync(parent, { recursive: true });
    const out = fs.mkdtempSync(path.join(parent, "run-"));
    // A short profile path also exercises the Unix socket without exceeding macOS's path limit.
    const profile = fs.mkdtempSync("/private/tmp/scumble-mac-smoke-");
    const report = { app: APP, profile, checks: [] };
    const pass = (name) => { report.checks.push(name); console.log("PASS", name); };

    execFileSync("codesign", ["--verify", "--deep", "--strict", APP], { stdio: "pipe" });
    pass("bundle and nested code signatures");
    const probe = execFileSync(EXE, ["-e", `
        const root = ${JSON.stringify(ASAR)};
        const p = require(root + '/package.json');
        const ort = require(root + '/node_modules/onnxruntime-node');
        console.log(JSON.stringify({ development: p.scumbleDevelopmentBuild, name: p.productName,
            arch: process.arch, backends: ort.listSupportedBackends() }));
    `], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8", timeout: 60000 });
    report.native = JSON.parse(probe);
    assert.equal(report.native.development, true);
    assert.equal(report.native.name, "Scumble Dev");
    assert.equal(report.native.arch, "arm64");
    assert(report.native.backends.some((b) => b.name === "cpu" && b.bundled));
    pass("development metadata and packaged ONNX native binding");
    assert(!fs.existsSync(path.join(APP, "Contents/Resources/app-update.yml")));
    pass("no release update feed in development package");

    const client = new Client({ name: "scumble-mac-smoke", version: "1.0" });
    const throughBundle = process.env.SCUMBLE_TEST_MCPB === "1";
    report.transport = throughBundle ? "mcpb-starter" : "packaged-launcher";
    const transport = new StdioClientTransport({
        command: throughBundle ? process.execPath : EXE,
        args: throughBundle
            ? [path.join(ROOT, "mcpb/server/index.js"), "--scumble", APP, "--", `--user-data-dir=${profile}`, "--no-comfy"]
            : [path.join(ASAR, "electron/main/mcp/launch.js"), `--user-data-dir=${profile}`, "--no-comfy", "--mcp"],
        env: throughBundle ? {} : { ELECTRON_RUN_AS_NODE: "1" }, stderr: "pipe",
    });
    const log = fs.createWriteStream(path.join(out, "app.log"));
    transport.stderr.pipe(log);
    const call = async (name, args = {}) => {
        const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 90000 });
        assert(!res.isError, name + ": " + JSON.stringify(res.content));
        return JSON.parse(res.content.filter((c) => c.type === "text").map((c) => c.text).join(""));
    };
    try {
        await client.connect(transport);
        report.ping = await call("ping");
        assert.equal(report.ping.mcp.mode, "headless");
        const tools = await client.listTools();
        assert(tools.tools.some((t) => t.name === "save_document"));
        report.toolCount = tools.tools.length;
        pass("packaged MCP launcher, headless renderer and tool discovery");
        const { id: doc } = await call("new_document");
        await call("new_canvas", { doc, width: 320, height: 180 });
        await call("add_filter", { doc, type: "fill", params: { color: "#c4643a" }, name: "Mac smoke fill" });
        const before = path.join(out, "before.png");
        await call("export", { doc, path: before, format: "png", metadata: false });
        const png = fs.readFileSync(before);
        assert.equal(png.subarray(1, 4).toString(), "PNG");
        assert.equal(png.readUInt32BE(16), 320);
        assert.equal(png.readUInt32BE(20), 180);
        pass("canvas, editable filter layer and PNG export");
        const saved = path.join(out, "smoke.scumble");
        await call("save_document", { doc, path: saved });
        await call("close_document", { doc });
        const reopened = await call("open_document", { path: saved });
        const layers = await call("list_layers", { doc: reopened.id });
        assert(layers.layers.some((l) => l.name === "Mac smoke fill"));
        const after = path.join(out, "after.png");
        await call("export", { doc: reopened.id, path: after, format: "png", metadata: false });
        assert(png.equals(fs.readFileSync(after)), "reopened document must export the same PNG");
        pass("document save/reopen preserves editable layer and exported image");
        await call("close_document", { doc: reopened.id });
        fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
        console.log("Report:", path.join(out, "report.json"));
    } finally {
        await client.close();
        log.end();
    }
}

main().catch((err) => { console.error(err); process.exitCode = 1; });
