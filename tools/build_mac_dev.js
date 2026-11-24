// Local Apple Silicon package, separate from the signed release channel.
// npm run dist:mac:dev [-- --dir] (the latter builds only the .app for smoke tests).
"use strict";

const path = require("node:path");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { build, Platform, Arch } = require("electron-builder");

async function main() {
    if (process.platform !== "darwin" || process.arch !== "arm64") {
        throw new Error("Build this development package on an Apple Silicon Mac.");
    }
    const unknown = process.argv.slice(2).filter((a) => a !== "--dir");
    if (unknown.length) throw new Error("Unknown arguments: " + unknown.join(" "));
    const root = path.resolve(__dirname, "..");
    const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
    const provenance = {
        commit: git("rev-parse", "HEAD"),
        changes: git("status", "--porcelain"),
        node: process.version, arch: process.arch, platform: process.platform,
        electron: require("electron/package.json").version,
        builder: require("electron-builder/package.json").version,
        lockSha256: crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "package-lock.json"))).digest("hex"),
        builtAt: new Date().toISOString(),
    };
    const files = await build({
        projectDir: path.resolve(__dirname, ".."),
        targets: Platform.MAC.createTarget(process.argv.includes("--dir") ? ["dir"] : ["dmg", "zip"], Arch.arm64),
        publish: "never",
        config: path.join(__dirname, "mac_dev_config.js"),
    });
    const output = path.join(root, "dist/mac-dev");
    fs.writeFileSync(path.join(output, "build-info.json"), JSON.stringify(provenance, null, 2) + "\n");
    const sums = files.filter((file) => fs.statSync(file).isFile()).map((file) =>
        crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") + "  " + path.basename(file));
    fs.writeFileSync(path.join(output, "SHA256SUMS"), sums.join("\n") + "\n");
    for (const file of files) console.log("built", file);
}

main().catch((err) => { console.error(err); process.exit(1); });
