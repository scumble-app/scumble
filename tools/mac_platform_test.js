// Input and installer discovery checks independent of the UI and paid providers.
"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const starter = require("../mcpb/server/index.js");
const registration = require("../electron/main/mcp/registration.js");
async function main() {
    const source = fs.readFileSync(require("node:path").join(__dirname, "../renderer/editor/inpaint_platform.js"), "utf8");
    for (const platform of ["MacIntel", "Win32", "Linux x86_64"]) {
        Object.defineProperty(globalThis, "navigator", { configurable: true, value: { platform } });
        const input = await import("data:text/javascript;base64," + Buffer.from(source + "\n// " + platform).toString("base64"));
        assert.equal(input.primaryModifier({ metaKey: true }), platform === "MacIntel");
        assert.equal(input.primaryModifier({ ctrlKey: true }), platform !== "MacIntel");
        assert.equal(input.shortcutLabel("Ctrl+Z / Alt+click"), platform === "MacIntel" ? "Cmd+Z / Option+click" : "Ctrl+Z / Alt+click");
        assert.equal(input.shortcutLabel("Ctrl+Tab"), platform === "MacIntel" ? "Control+Tab" : "Ctrl+Tab");
        assert(input.secondaryClick({ button: 2 }));
        assert.equal(input.secondaryClick({ button: 0, ctrlKey: true }), platform === "MacIntel");
    }
    const exe = "/Applications/Scumble.app/Contents/MacOS/Scumble";
    const files = new Set([exe, "/Applications/Scumble.app/Contents/Resources/app.asar"]);
    const deps = { platform: "darwin", env: {}, home: "/Users/test", exists: (p) => files.has(p), lstat: (p) => files.has(p) };
    const found = starter.find("", deps);
    assert.equal(found.exe, exe);
    assert.equal(starter.plan(found).args[0], "/Applications/Scumble.app/Contents/Resources/app.asar/electron/main/mcp/launch.js");
    assert.equal(starter.find("/Applications/Scumble.app", deps).exe, exe);
    assert.deepEqual(starter.find("/missing.app", deps), { missing: "/missing.app" });
    assert.equal(starter.find("", { ...deps, exists: () => false }), null);
    const json = JSON.parse(registration.registration("desktop", { platform: "darwin", exe, launcher: "launch.js", name: "scumble-dev" }));
    assert(json.mcpServers["scumble-dev"]);
    console.log("PASS Mac/Windows/Linux modifiers, secondary clicks, Mac app discovery, launcher and Dev registration");
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
