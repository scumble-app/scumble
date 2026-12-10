// Real packaged Mac inference regression (no downloads or API calls).
// node tools/mac_helpers_test.js /path/Scumble\ Dev.app /path/model-folder
// The folder must contain the registered SAM2 tiny and Depth Anything V2 Small weights.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const WebSocket = require("ws");
const root = path.resolve(__dirname, "..");
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(fn, label) {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
        try { const result = await fn(); if (result) return result; } catch (_) { /* starting */ }
        await delay(200);
    }
    throw new Error("Timed out: " + label);
}

async function cdp(url, method, params = {}) {
    const socket = new WebSocket(url);
    try {
        await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
        return await new Promise((resolve, reject) => {
            const finish = (error, result) => { clearTimeout(timer); if (error) reject(error); else resolve(result); };
            const timer = setTimeout(() => finish(new Error("CDP timeout: " + method)), 120000);
            socket.once("close", () => finish(new Error("CDP closed: " + method)));
            socket.once("error", (error) => finish(error));
            socket.on("message", (data) => {
                const message = JSON.parse(data);
                if (message.id === 1) finish(message.error ? new Error(JSON.stringify(message.error)) : null, message.result);
            });
            socket.send(JSON.stringify({ id: 1, method, params }));
        });
    } finally { socket.close(); }
}

async function main() {
    assert.equal(process.platform, "darwin", "Run this test on macOS");
    assert.equal(process.argv.length, 4, "Supply the .app and the model folder");
    const app = path.resolve(process.argv[2]), folder = path.resolve(process.argv[3]);
    const binary = execFileSync("plutil", ["-extract", "CFBundleExecutable", "raw", "-o", "-", path.join(app, "Contents/Info.plist")], { encoding: "utf8" }).trim();
    const parent = path.join(root, "dist/mac-helpers");
    fs.mkdirSync(parent, { recursive: true });
    const out = fs.mkdtempSync(path.join(parent, "run-"));
    const profile = fs.mkdtempSync("/private/tmp/scumble-helpers-");
    const port = Number(process.env.SCUMBLE_HELPERS_TEST_PORT || 19570);
    const url = `http://127.0.0.1:${port}`;
    // Refuse to connect to an existing app: this test may change settings only in its own profile.
    assert(!(await fetch(url + "/json").then(() => true, () => false)), "Test debugging port is already in use");
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(path.join(app, "Contents/MacOS", binary), [`--user-data-dir=${profile}`, "--no-comfy", `--remote-debugging-port=${port}`], { env, stdio: ["ignore", "pipe", "pipe"] });
    const log = fs.createWriteStream(path.join(out, "app.log"));
    child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
    const target = async () => (await (await fetch(url + "/json")).json()).find((page) => page.type === "page" && page.url.includes("index.html"));
    const evaluate = async (expression) => {
        const page = await target();
        const result = await cdp(page.webSocketDebuggerUrl, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
    };
    const report = { app, folder, profile, checks: [] };
    try {
        await until(target, "visible editor");
        for (const device of ["cpu", "auto", "gpu"]) {
            const present = await evaluate(`(async () => {
                const s = await window.scumble.helpers.configure({ dir: ${JSON.stringify(folder)}, sam2: "sam2_tiny", depth: "da2_small", device: ${JSON.stringify(device)} });
                return ["sam2_tiny", "da2_small"].every(id => s.models.some(m => m.id === id && m.present));
            })()`);
            assert(present, "The model folder needs SAM2 tiny (encoder/decoder) and Depth Anything V2 Small");
            let pid = null;
            // Keep the depth session loaded while SAM starts: separate per-model tests missed the native trap.
            for (const kind of ["depth", "sam"]) {
                const result = await evaluate(`(async () => {
                    const H = window.scumble.helpers, n = ${kind === "depth" ? 518 : 1024};
                    const image = new Uint8Array(n * n * 4);
                    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
                        const i = (y * n + x) * 4, shape = x > n / 4 && x < 3 * n / 4 && y > n / 4 && y < 3 * n / 4;
                        image[i] = shape ? 230 : 80; image[i + 1] = image[i + 2] = shape ? 40 : 80; image[i + 3] = 255;
                    }
                    const r = ${kind === "depth" ? 'await H.depth({ model: "da2_small", image, width: n, height: n })' : 'await H.segment({ model: "sam2_tiny", key: "test-" + Date.now(), image, points: [{ x: 512, y: 512, label: 1 }], raw: true })'};
                    const values = r.depth || r.logits, st = await H.status();
                    return { provider: r.provider, length: values.length, finite: values.every(Number.isFinite), positive: values.some(v => v > 0), score: r.score, min: r.min, max: r.max, process: st.runtime.process };
                })()`);
                assert(result.finite && result.positive);
                assert.equal(result.length, kind === "depth" ? 518 * 518 : 256 * 256);
                if (kind === "depth") assert(result.max > result.min); else assert(Number.isFinite(result.score));
                assert.equal(result.provider, device === "cpu" ? "cpu" : "coreml");
                assert.equal(result.process.state, "ready"); assert(result.process.pid); assert.equal(result.process.note, null);
                if (pid !== null) assert.equal(result.process.pid, pid, "Models must share the same healthy process");
                pid = result.process.pid;
                assert.equal(child.exitCode, null);
                report.checks.push({ device, kind, ...result });
                console.log("PASS", device, kind, result.provider);
            }
            await evaluate("window.scumble.helpers.free()");
        }
    } finally {
        if (child.exitCode === null) {
            try {
                const browser = await (await fetch(url + "/json/version")).json();
                await cdp(browser.webSocketDebuggerUrl, "Browser.close").catch(() => {});
                await until(() => child.exitCode !== null, "test app quits");
            } finally { if (child.exitCode === null) child.kill("SIGTERM"); }
        }
        child.stdout.unpipe(log); child.stderr.unpipe(log); log.end();
        report.exitCode = child.exitCode;
        fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2) + "\n");
    }
    assert.equal(report.exitCode, 0, "The app must quit cleanly after inference");
    console.log("Report:", path.join(out, "report.json"));
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
