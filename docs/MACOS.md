# macOS development build

This is a local Apple Silicon build of Scumble, named **Scumble Dev**. It uses the bundle ID
`app.scumble.desktop.dev` and keeps its data in `~/Library/Application Support/Scumble Dev`.
An explicit `--user-data-dir` takes precedence. It does not claim `.scumble` file associations,
check for updates, download updates, or publish artifacts.

## Build

Use an Apple Silicon Mac, Xcode Command Line Tools (or Xcode), and Node 22.12 or newer with npm.
The current CI uses Node 22. The Rust/WASM kernels are already committed; packaging does not
require rebuilding them.

```sh
npm ci
npm run dist:mac:dev
```

The build creates:

- `dist/mac-dev/mac-arm64/Scumble Dev.app`
- `dist/mac-dev/Scumble-<version>-dev-arm64.dmg`
- `dist/mac-dev/Scumble-<version>-dev-arm64.zip`

For a quicker iteration, `npm run dist:mac:dev -- --dir` builds just the app. Launch the app
from Finder or copy it into Applications. The DMG provides the usual Applications shortcut.

The build is ad-hoc signed, with no Apple Developer certificate or notarization. Its development
entitlements allow JIT and disable library validation for the ad-hoc nested code. These settings
are not a production signing policy. The builder always uses `publish: "never"`; the development
marker is injected into the packaged metadata, leaving the normal Windows and Linux builds on
their existing update policy.

## Verify

```sh
npm run lint
npm run types
node tools/platform_test.js
node tools/updater_test.js
node tools/mac_platform_test.js
node tools/mac_dev_smoke.js
node tools/mac_lifecycle_test.js
```

For real native inference, supply a packaged app and a folder containing the pinned SAM2 tiny
encoder/decoder and Depth Anything V2 Small files from `electron/main/onnx/models.js`:

```sh
node tools/mac_helpers_test.js "/path/to/Scumble Dev.app" "/path/to/models"
```

This uses a fresh profile and loads depth followed by SAM in the same helper process on CPU,
Auto/CoreML and GPU/CoreML. It verifies output, helper survival and clean app exit. It downloads
nothing and writes its report/log to `dist/mac-helpers/run-*`. This sequence exposed a native
CoreML crash that individual model runs missed; macOS sessions now disable the CPU memory arena
for CoreML's CPU fallback as well. Other model families and sizes still need validation.

The smoke test checks the packaged signatures, development metadata, native ONNX binding and
absence of an update feed. Through the packaged MCP launcher it starts a headless renderer,
lists the tools, creates a canvas and fill layer, exports a PNG, and saves/closes/reopens a
`.scumble` file. The editable layer and exported PNG must survive that round trip unchanged.
It uses a fresh temporary profile, disables the ComfyUI connection and calls no paid providers.
Reports and sample files are under `dist/mac-dev/smoke/run-*`; temporary profiles are under
`/private/tmp/scumble-mac-smoke-*`. These paths are printed by the test and may be removed after
the tested app has exited. A custom app location may be supplied as the first argument.

## Signed test package

`tools/mac_signed_test_config.js` builds the same isolated **Scumble Dev** with Developer ID
signing and hardened runtime. It uses `build/entitlements.mac.plist` (JIT only); signed builds
do not need the ad-hoc build's library-validation exception. The ordinary development artifacts
stay ad-hoc signed. This configuration does not publish or enable updates.

Use an installed Developer ID Application certificate with its private key and a notarization
Keychain profile. Supply the certificate name without the `Developer ID Application:` prefix
(electron-builder selects that certificate type). Do not put credentials in the repository.

```sh
export SCUMBLE_SIGNING_IDENTITY='Your Name (TEAMID)'
export SCUMBLE_SIGNED_TEST_OUTPUT="dist/mac-signed-test/$(date +%Y%m%d-%H%M%S)"
npx electron-builder --mac dir --arm64 --publish never --config tools/mac_signed_test_config.js
node tools/mac_dev_smoke.js "$SCUMBLE_SIGNED_TEST_OUTPUT/mac-arm64/Scumble Dev.app"
```

Before notarization, verify every Mach-O code object's Developer ID, matching team, secure
timestamp and hardened runtime, plus `codesign --verify --deep --strict` on the app. Archive
the app with `ditto -c -k --sequesterRsrc --keepParent` into a temporary upload ZIP. Submit once
with `xcrun notarytool submit <upload.zip> --keychain-profile <profile> --output-format json`.
Save the returned submission ID immediately. Use `notarytool info` or `notarytool wait` with
that same ID to resume. An interrupted upload without a saved ID requires checking notarization
history before another submission; it must not silently submit twice.

Only after Apple reports **Accepted**, run `xcrun stapler staple <app>` and
`xcrun stapler validate <app>`. Create a new distribution ZIP from the stapled app. Extract that
final ZIP into a fresh directory, verify `codesign --verify --deep --strict`, `stapler validate`
and `spctl --assess --type execute --verbose=4` on the extracted app, and repeat the smoke test
against it. Produce `SHA256SUMS` for the final ZIP. Distribute only that final ZIP, not the
temporary notarization upload. Keep source provenance, submission responses and test evidence
beside the artifact. CI and signed update testing remain separate work.

On 2026-11-12, the 0.1.55 ARM64 test signed with team `9KXW3KLZ32` completed this process.
The extracted final ZIP passed signature/ticket verification, Gatekeeper (`Notarized Developer
ID`) and the packaged smoke test. The signed visible-editor lifecycle test passed as well.
Artifact and evidence: `dist/mac-signed-test/20261112-test1/`.

The initial build was checked on an Apple Silicon Mac with Node 22.23.5 and Electron 44.2.0.
The bundle declares macOS 13.0 as its minimum; older supported macOS versions still need testing.
The packaged ONNX 1.29.0 binding loads and reports CPU, WebGPU and CoreML as bundled. This check
does not run the helper models or establish their performance.

## MCP registration

The app's **Help > Copy MCP registration** supplies the installed executable and launcher paths.
For a manual registration, the layout is:

```json
{
  "mcpServers": {
    "scumble-dev": {
      "command": "/Applications/Scumble Dev.app/Contents/MacOS/Scumble Dev",
      "args": [
        "/Applications/Scumble Dev.app/Contents/Resources/app.asar/electron/main/mcp/launch.js",
        "--mcp"
      ],
      "env": { "ELECTRON_RUN_AS_NODE": "1" }
    }
  }
}
```

The paths must match where the app is actually installed. Add `--attach-only` to drive an already
running app without starting a headless instance. The `.mcpb` extension supports Windows and macOS. It discovers production Scumble automatically;
select the Scumble Dev executable explicitly to drive this development build.

## Implemented Mac behavior

- Closing the editor hides it in the Dock while preserving documents and active jobs. Reopening
  shows the same editor. Explicit Quit saves and exits, including when an MCP client is attached.
- Mac Edit and Window menus, application-menu Settings, Control+Tab cycling and Command/Option
  tooltip labels. Pointer modifiers use Command; Control-click follows secondary-click behavior.
- Finder document/image events queue until session restoration and use the existing file readers.
- Mac MCP discovery, separate Dev registration names, attach/reconnect and private short socket paths.
- `build-info.json` records source status and toolchain details; `SHA256SUMS` records output hashes.

## Validation and remaining work

The current prioritized work packages and evidence are in [PLAN_MACOS.md](PLAN_MACOS.md).
The user tested the initial development build and reported that it looks and works fine.
Packaged lifecycle tests cover hide/reopen, document retention, Finder document/image events with
Unicode paths, two MCP clients, quit/restart/reconnection and session recovery on both rendering
backends. Socket checks pass 17/17. The generated shared editor's 101 modules parse and resolve.

Native application-menu Settings and Edit Undo, Cmd+T/Cmd+W tab handling and Cmd+Q were verified
interactively. Finder Open With launched the built app and opened the 900 × 600 fixture through
LaunchServices. Automated Finder-event tests additionally cover document/image paths and Unicode.
The user confirmed on 2026-11-12 that closing with the red button and clicking the Dock icon
reopens the editor correctly. Automated hide/reopen and activation checks also pass.

The user deferred hardware validation and CI/distribution. Those later stages include real helper
model inference, Retina/external displays, Keychain persistence, corporate networking, sleep/wake,
macOS CI, production signing/distribution and a signed update test. An isolated signed test is
now authorized separately using the configuration above. The initial release target
is Apple Silicon; the locked ONNX package has only `darwin/arm64` binaries. Supported OS versions
still require a tested policy. Development artifacts remain ad-hoc signed and unpublished.
