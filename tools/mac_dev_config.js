// Explicit config file: electron-builder merges arrays when overriding package.json,
// which would otherwise retain the production document association.
"use strict";

const pkg = require("../package.json");

module.exports = {
    ...pkg.build,
    appId: "app.scumble.desktop.dev",
    productName: "Scumble Dev",
    directories: { output: "dist/mac-dev" },
    extraMetadata: { name: "scumble-dev", productName: "Scumble Dev", scumbleDevelopmentBuild: true },
    // Do not claim the production app's document association or produce an update feed.
    fileAssociations: [],
    publish: null,
    mac: {
        category: "public.app-category.graphics-design",
        identity: "-",
        hardenedRuntime: true,
        entitlements: "build/entitlements.mac-dev.plist",
        entitlementsInherit: "build/entitlements.mac-dev.plist",
        gatekeeperAssess: false,
        notarize: false,
        artifactName: "Scumble-${version}-dev-${arch}.${ext}",
        files: [
            ...pkg.build.files,
            "!node_modules/onnxruntime-node/bin/napi-v6/win32/**",
            "!node_modules/onnxruntime-node/bin/napi-v6/linux/**",
            "!node_modules/onnxruntime-node/bin/napi-v6/darwin/x64/**",
        ],
    },
};
