// Packaged Mac lifecycle and attach-only MCP, fresh profile, no provider requests.
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const WebSocket = require("ws");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
const root = path.resolve(__dirname, "..");
const app = path.resolve(process.argv[2] || path.join(root, "dist/mac-dev/mac-arm64/Scumble Dev.app"));
const exe = path.join(app, "Contents/MacOS/Scumble Dev");
const profile = fs.mkdtempSync("/private/tmp/scumble-lifecycle-");
const port = 19568;
const inspectPort = 19569;
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label) {
    const end = Date.now() + 30000;
    while (Date.now() < end) { try { const r = await fn(); if (r) return r; } catch (_) { /* starting */ } await delay(200); }
    throw new Error("Timed out: " + label);
}
async function cdp(url, method, params = {}) {
    const socket = new WebSocket(url);
    try {
        await new Promise((resolve, reject) => { socket.once("open", resolve); socket.once("error", reject); });
        return await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("CDP timeout: " + method)), 10000);
            socket.on("message", (data) => { const m = JSON.parse(data); if (m.id !== 1) return; clearTimeout(timer); if (m.error) reject(new Error(JSON.stringify(m.error))); else resolve(m.result); });
            socket.on("error", reject);
            socket.send(JSON.stringify({ id: 1, method, params }));
        });
    } finally { socket.close(); }
}
async function target() {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    return list.find((p) => p.type === "page" && p.url.includes("index.html"));
}
async function evaluate(expression) {
    const p = await target();
    const r = await cdp(p.webSocketDebuggerUrl, "Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
}
async function mainEvaluate(expression) {
    const list = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json();
    const r = await cdp(list[0].webSocketDebuggerUrl, "Runtime.evaluate", { expression, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
}
async function main() {
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    const args = [process.env.SCUMBLE_TEST_TILES === "off" ? "--no-tiles" : "--tiles", `--user-data-dir=${profile}`, "--no-comfy", `--remote-debugging-port=${port}`, `--inspect=127.0.0.1:${inspectPort}`];
    let processApp = spawn(exe, args, { env, stdio: "ignore" });
    const client = new Client({ name: "mac-lifecycle-test", version: "1" });
    const transport = new StdioClientTransport({ command: exe,
        args: [path.join(app, "Contents/Resources/app.asar/electron/main/mcp/launch.js"), `--user-data-dir=${profile}`, "--mcp", "--attach-only"],
        env: { ELECTRON_RUN_AS_NODE: "1" }, stderr: "pipe" });
    transport.stderr.resume();
    let secondClient = null;
    try {
        await until(() => target(), "visible editor");
        await client.connect(transport);
        const call = async (name, arguments_ = {}) => {
            const r = await client.callTool({ name, arguments: arguments_ });
            assert(!r.isError, JSON.stringify(r.content));
            return JSON.parse(r.content.filter((c) => c.type === "text").map((c) => c.text).join(""));
        };
        await until(async () => { const p = await call("ping"); return p.mcp.mode === "proxy"; }, "MCP attachment");
        const { id: doc } = await call("new_document");
        await call("new_canvas", { doc, width: 320, height: 180 });
        await mainEvaluate("process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].close(); true");
        await until(async () => await mainEvaluate("process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].isVisible()") === false, "window close hides editor");
        assert((await call("list_documents")).documents.some((d) => d.id === doc && d.width === 320));
        const second = spawn(exe, args, { env, stdio: "ignore" });
        await until(() => second.exitCode !== null, "second instance hands over");
        await until(async () => await mainEvaluate("process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].isVisible()") === true, "second launch reopens editor");
        const info = await evaluate("window.scumble.updates.status()"); assert.equal(info.mode, "dev");
        const documentPath = path.join(profile, "Finder résumé test.scumble");
        await call("save_document", { doc, path: documentPath });
        await call("close_document", { doc });
        const finderOpen = async (file) => mainEvaluate(`process.mainModule.require('electron').app.emit('open-file', {preventDefault(){}}, ${JSON.stringify(file)}); true`);
        await finderOpen(documentPath);
        await until(async () => (await call("list_documents")).documents.some((d) => d.file === documentPath), "Finder document event");
        const fixture = path.join(profile, "Finder image ü.png");
        fs.copyFileSync(path.join(root, "tools/refs/composite_full.png"), fixture);
        const beforeImages = new Set((await call("list_documents")).documents.map((d) => d.id));
        await finderOpen(fixture);
        await until(async () => (await call("list_documents")).documents.some((d) => !beforeImages.has(d.id) && d.loaded && d.width === fs.readFileSync(fixture).readUInt32BE(16)), "Finder image event");
        // A second real MCP client reaches this same app without taking ownership.
        secondClient = new Client({ name: "mac-second-client", version: "1" });
        const secondTransport = new StdioClientTransport({ command: exe, args: transport._serverParams.args,
            env: { ELECTRON_RUN_AS_NODE: "1" }, stderr: "pipe" });
        secondTransport.stderr.resume();
        await secondClient.connect(secondTransport);
        const secondPing = await secondClient.callTool({ name: "ping", arguments: {} });
        assert(!secondPing.isError);
        await secondClient.close(); secondClient = null;
        assert.equal(processApp.exitCode, null, "disconnecting a client must leave a user-started app running");
        const browser = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
        // Browser.close asks Electron to quit, while the MCP client remains connected.
        await cdp(browser.webSocketDebuggerUrl, "Browser.close").catch(() => {});
        await until(() => processApp.exitCode !== null, "explicit quit with MCP attached");
        const gone = await client.callTool({ name: "ping", arguments: {} });
        assert(gone.isError, "attach-only must report app gone, not start another app");
        processApp = spawn(exe, args, { env, stdio: "ignore" });
        await until(() => target(), "app restart");
        await until(async () => { const r = await client.callTool({ name: "ping", arguments: {} }); return !r.isError; }, "existing MCP client reconnects after restart");
        const restored = await call("list_documents");
        assert(restored.documents.some((d) => d.width === 320), "session must survive app restart");
        const restartedBrowser = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
        await cdp(restartedBrowser.webSocketDebuggerUrl, "Browser.close").catch(() => {});
        await until(() => processApp.exitCode !== null, "restarted app quits");
        console.log("PASS Finder document/image events, Unicode paths, two MCP clients, restart/reconnect and session recovery");
        console.log("PASS Mac hide/reopen preserves document, dev updater stays disabled, explicit quit exits with MCP connected, attach-only reports disconnection");
        console.log("Profile:", profile);
    } finally {
        if (secondClient) await secondClient.close();
        await client.close();
        if (processApp.exitCode === null) processApp.kill("SIGTERM");
    }
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
