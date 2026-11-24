// Signed, isolated test build. Notarization is submitted separately so its ID can
// be saved before waiting, and only the stapled app is archived for distribution.
"use strict";

const dev = require("./mac_dev_config.js");
if (!process.env.SCUMBLE_SIGNING_IDENTITY || !process.env.SCUMBLE_SIGNED_TEST_OUTPUT) {
    throw new Error("Set SCUMBLE_SIGNING_IDENTITY and SCUMBLE_SIGNED_TEST_OUTPUT for a signed test build.");
}
module.exports = {
    ...dev,
    forceCodeSigning: true,
    directories: { output: process.env.SCUMBLE_SIGNED_TEST_OUTPUT },
    mac: {
        ...dev.mac,
        identity: process.env.SCUMBLE_SIGNING_IDENTITY,
        entitlements: "build/entitlements.mac.plist",
        entitlementsInherit: "build/entitlements.mac.plist",
    },
};
