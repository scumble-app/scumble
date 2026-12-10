// The production macOS build (docs/PLAN_MACOS.md MAC-07): "Scumble", app id app.scumble.desktop, its own data folder
// (Electron's default), Developer ID signed, notarized and stapled, the GitHub update feed (latest-mac.yml).
// Apple Silicon only: the locked ONNX package ships no darwin/x64 binding.
// CI only: .github/workflows/build.yml job `mac` runs
//   npx electron-builder --mac dmg zip --arm64 --config tools/mac_release_config.js --publish always|never
// with CSC_LINK / CSC_KEY_PASSWORD (the Developer ID Application certificate) and APPLE_ID /
// APPLE_APP_SPECIFIC_PASSWORD / APPLE_TEAM_ID (notarization) from the `macos-signing` environment.
// electron-builder skips notarization with a warning when its credentials are missing; this file refuses instead.
"use strict";

const pkg = require("../package.json");

const missing = ["CSC_LINK", "CSC_KEY_PASSWORD", "APPLE_ID", "APPLE_APP_SPECIFIC_PASSWORD", "APPLE_TEAM_ID"]
    .filter((k) => !process.env[k]);
if (missing.length) throw new Error("the signed Mac release needs " + missing.join(", ") + " (the macos-signing environment)");

module.exports = {
    ...pkg.build,
    forceCodeSigning: true,
    mac: {
        target: [{ target: "dmg", arch: ["arm64"] }, { target: "zip", arch: ["arm64"] }],
        category: "public.app-category.graphics-design",
        icon: "build/icon.icns",
        hardenedRuntime: true,
        // allow-jit only (V8); no library-validation exception: every native library is signed with the same team
        entitlements: "build/entitlements.mac.plist",
        entitlementsInherit: "build/entitlements.mac.plist",
        gatekeeperAssess: false,
        notarize: true,
        minimumSystemVersion: "13.0",
        artifactName: "Scumble-${version}-mac-${arch}.${ext}",
        files: [
            ...pkg.build.files,
            "!node_modules/onnxruntime-node/bin/napi-v6/win32/**",
            "!node_modules/onnxruntime-node/bin/napi-v6/linux/**",
            "!node_modules/onnxruntime-node/bin/napi-v6/darwin/x64/**",
        ],
    },
    dmg: { artifactName: "Scumble-${version}-mac-${arch}.${ext}" },
};
