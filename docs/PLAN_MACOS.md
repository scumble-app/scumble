# macOS ownership and release plan

Status: stages 1–4 implemented and verified, 2026-11-12. Based on main `2f8b51ad` (0.1.55) and the local development-build
changes. This plan replaces the unfinished macOS checklist in `PLAN_0_1_24.md`, session B3, for
new work. It does not authorize a release or change existing Windows/Linux behavior.

## Current acceptance snapshot

Update 2026-11-24: local work is checkpointed on `macos/build-support`; upstream main through
`a39c2ce6` (0.1.60) is merged by `4c3ab221`. Four conflicts were combined to retain Mac lifecycle
and input behavior alongside upstream quit-handover and selection-undo changes. Lint (0 errors,
26 warnings), types/68-member host contract, platform/Mac platform, local socket (17/17), quit,
updater (11/11), MCP bundle and selection-state checks pass. All 109 shared editor modules parse
and resolve. The packaged 0.1.60 development app passes document/MCP smoke and Mac lifecycle tests.
The user then reported whole-app exits during SAM/depth use; a CoreML depth-then-SAM native trap
was reproduced and an allocator mitigation added. See `BUGS.md` and `tools/mac_helpers_test.js`
for the real inference regression. This update has not been published or notarized.

The implementation scope is stages 1–4 of the chat roadmap. The user subsequently authorized
an isolated Developer ID signed and notarized test build using their existing Apple account.
Hardware validation, CI, production distribution, signed updates and publication remain deferred.

| Scope | Current evidence |
| --- | --- |
| Development build | DMG/ZIP built and integrity-checked; separate Dev identity/profile and disabled updates. Source patch builds in a fresh clone. |
| Mac lifecycle | Packaged tests pass on both rendering backends: hide/reopen, document retention, two clients, explicit quit, restart/reconnect and session recovery. Native Cmd+Q verified. |
| Input, menus, Finder | Native Settings/Edit Undo and one-action Cmd+T/Cmd+W verified. Finder Open With cold-launches the app and loads the 900×600 fixture. Shared editor: 101 modules/64 host members checked. |
| Operator integration | Socket tests 17/17; Mac bundle discovery and actual starter tested at an alternate app location; Unicode document/image paths and two-client reconnect covered. |
| Final artifact | Latest packaged smoke report: `dist/mac-dev/smoke/run-1V4WY2/report.json`; signatures, native binding and document round trip pass after the visible-label fixes. |
| Native Dock reopening | User confirmed on 2026-11-12: closing with the red button and clicking the Dock icon reopens the editor correctly. |

This table supersedes intermediate pending notes in the chronological implementation log below.

### Authorized signed test — 2026-11-12

Scumble Dev 0.1.55 ARM64 was built separately under
`dist/mac-signed-test/20261112-test1`, using Boris Noll's Developer ID Application certificate
(team `9KXW3KLZ32`) and the existing `frame-notary` Keychain profile. All 17 native code objects
pass strict verification with the same Developer ID team, secure timestamps and hardened runtime.
The signed entitlement is JIT only; library validation remains enabled. Packaged ONNX loading,
MCP tool discovery, editable canvas export and document save/reopen pass on the signed app.

Apple accepted submission `601f2193-9464-479f-beda-3527d1fcf6d2`. The app was stapled and
repackaged as `Scumble-0.1.55-signed-test-arm64.zip`. The final ZIP was extracted into a fresh
directory: strict code-signature verification, stapled-ticket validation, Gatekeeper assessment
(`Notarized Developer ID`), same-team native signatures and the packaged smoke test all passed.
The signed visible-editor lifecycle test also passed (hide/reopen, Finder events, two clients,
quit/restart/reconnect and session recovery). `test-build.json` records
`signed-notarized-verified`; the directory contains submission responses, source provenance,
test evidence and `SHA256SUMS`. This is an isolated local test, with no production bundle ID,
profile, updates or publishing change.

## Starting point

The user tested Scumble Dev and reports that it looks and works fine. We have an ARM64 DMG and
ZIP, ad-hoc signing, a separate development profile, disabled development updates, and a repeatable
packaged MCP smoke test. Lint, types, platform tests, updater tests, signatures and archive integrity
passed. The packaged test creates a canvas/filter layer and saves/reopens a document with identical
PNG output. The editor window was inspected. ONNX loads and reports CPU, CoreML and WebGPU as
bundled; real helper inference remains untested. See `MACOS.md` for build commands.

The baseline changes are still local and uncommitted. Preserve them as the first reviewable change;
build on that baseline rather than mixing all remaining work into one patch.

## Proposed scope

- First release: Apple Silicon, direct DMG/ZIP distribution through the existing GitHub release.
- Keep Scumble Dev separate from production Scumble: app ID, profile and update policy.
- macOS 13 is the bundle's declared minimum, not a tested support promise. Test the oldest OS we
  intend to support and a current OS; raise the declared minimum if that is what we can support.
- Defer Intel/universal builds: the locked ONNX package supplies only `darwin/arm64`. Intel needs
  an explicit dependency/support decision, not just an extra Electron target.
- Defer the Mac App Store, Homebrew distribution and a UI redesign. These are not prerequisites
  for taking over Mac builds.

## Work packages, in recommended order

### MAC-01 — Establish the maintained build baseline

Package the existing development-build changes for upstream review. Keep build instructions and
the smoke test together with the isolated metadata/profile/update behavior. Record build provenance
(commit, dirty-tree status, dependency/toolchain versions and artifact checksums) for each candidate.
Add a Mac build-owner/reviewer entry using the repository's agreed ownership process.

Acceptance: a clean checkout with the documented Node toolchain produces the same named outputs;
the package contains only intended app files and the Mac ARM64 native libraries; development and
production profiles cannot silently overlap; development builds never publish or self-update.

### MAC-02 — Window lifecycle and safe quitting

Evidence: `electron/main/main.js` always quits on `window-all-closed`. An `activate` handler already
exists, but `QuitGuard` is shared and retains its completed state; reopening cannot just reuse it
without reviewing/resetting save state. In agent mode, the close handler hides the window before
checking whether this is an explicit app quit. `mirror.localOnly`, background jobs, ComfyUI and
the local command socket all participate in this lifecycle.

Proposed behavior:

| Action | Intended result |
| --- | --- |
| Red close button | Close/hide the editor view, keep the app available in the Dock, preserve documents and active work. |
| Cmd+W | Close the active document tab using the existing document policy; do not also quit the app. |
| Dock activation with no visible editor | Show one editor with the retained/restored documents. |
| Cmd+Q / application Quit | Finish the existing save/flush path, handle active work consistently, and actually exit even with an MCP connection. |
| MCP client disconnects from an app it started headlessly | Finish pending saves and exit when no other client or visible window needs it. |
| MCP client disconnects from a user-started app | Leave that app running. |

Prefer retaining the editor renderer on ordinary Mac window close initially, because it owns live
documents and provider work. Review memory and background-job behavior before committing to that
implementation. Explicit Quit remains a separate path. Do not add new save semantics accidentally.

Files: `electron/main/main.js`, `quit.js`, `restart.js`, existing quit/document tests.

Acceptance: repeated edit → close → Dock reopen → edit → quit → relaunch preserves the last
edits. Repeat with pending document writes, a mocked job, a connected MCP client and two clients.
No duplicate window, stale save guard, stuck quit, or orphaned headless instance. Because this
touches data safety, exercise existing relevant quit/document tests on both rendering backends.

### MAC-03 — Native input, menus and Finder documents

Evidence: menus already use many `CmdOrCtrl` accelerators, but Next/Previous Tab currently become
Cmd+Tab/Cmd+Shift+Tab. There is no native Edit or Window menu. Several pointer/drag/compare handlers
still read `ctrlKey` alone; many tooltips still say Ctrl. There is no `app.on("open-file")` handler,
and development packages intentionally omit file associations.

Tasks:

- Define keyboard and pointer modifier behavior centrally. On Mac, use Command for primary editor
  actions and preserve Control-click behavior. Avoid blindly replacing every Ctrl with Cmd: text
  navigation, Option characters, pinch events and secondary clicks need individual treatment.
- Use Control+Tab/Control+Shift+Tab for document cycling on Mac. Add conventional Edit/Window menu
  behavior and place Settings appropriately; make cut/copy/paste and undo focus-aware in text fields.
- Update shortcut labels from the same platform rules. Cover canvas drops, square selection, move
  selection, history compare and prompt-token dragging. Keep Windows/Linux and the browser-hosted
  editor working; shared editor changes require the node integration checks.
- Register `open-file` early enough for cold launches, prevent its default, and queue paths until
  the editor is ready. Route through existing document/image open logic, not a second reader.
- Add production `.scumble` associations and a suitable Mac document icon. Verify double-click,
  Open With and Dock drops while stopped, visible and closed-to-Dock; deduplicate already-open files.
  Development builds should not take over users' production associations.

Acceptance: each shortcut fires once, Cmd+Tab remains system app switching, text editing works,
Control-click does not accidentally edit pixels, and cold/warm Finder opens reach the correct
document. Test spaces, Unicode and multiple file paths. Test existing keyboard behavior on Windows
and the shared browser editor for any common-code change.

### MAC-04 — Reliable operator/MCP integration

Evidence: packaged headless MCP works. The registration code already uses `process.resourcesPath`
correctly; it does not need a replacement launcher. The `.mcpb` manifest and installer discovery are
Windows-only. Existing Python MCP/CLI tests assume Windows/Linux executable and resource layouts.
`local.js` puts its Unix socket under the complete profile path, which can become too long.

On 2026-11-12, `tools/local_test.js` passed 13/14 checks on this Mac with both Node 24.22.1 and
Node 22.23.5. The oversized-request connection closes without the expected error response. Ordinary
requests and new connections continue working. Root cause is not yet established.

Tasks:

- Adapt executable/resource path helpers in MCP, attach and CLI tests to `.app/Contents` layouts.
  Extend coverage to attach-only, GUI attachment, reconnect, app restart and multiple clients.
- Reproduce the socket failure with Electron's embedded Node, then fix the response/close sequence
  without weakening the size limit or breaking Windows named pipes.
- Define a short, private Unix socket location keyed by the canonical profile and user. Preserve
  profile isolation and permissions; test long paths, stale sockets and parallel profiles. Do not
  move the socket into a shared writable directory without ownership and stale-file handling.
- Add macOS discovery to the MCP bundle for `/Applications`, `~/Applications`, and explicit paths.
  Resolve `Contents/MacOS` and `Contents/Resources`, update manifest compatibility and test the
  missing-app message. Explicit paths must win; development and production must not be confused.
- Make copied registration names distinguish Dev from production, and verify registration after
  moving the app from the build directory into Applications and after a same-path upgrade.

Acceptance: a real MCP client can discover tools, edit a document, detach and reconnect to the
intended profile without taking over another app. Strict stdio stays clean. Missing installations
produce useful guidance. A normal desktop user need not install Node to use the packaged launcher.

### MAC-05 — Mac runtime validation

This is a targeted verification pass; failures determine which fixes are needed.

| Area | Required evidence |
| --- | --- |
| Helpers | Real SAM2, matting and LaMa runs using small fixtures; record actual execution provider, result and memory. Test CPU fallback and helper-process cancellation/restart. |
| Keychain | Store a synthetic test secret, quit/relaunch, decrypt it, and repeat across a signed upgrade. Check denied/unavailable Keychain behavior without revealing secrets. |
| Retina/input | Built-in Retina and external display transitions, accurate selection/brush coordinates, trackpad zoom/pan, secondary click, fullscreen and window restoration. |
| Files | Save/export to user-selected Documents, external volume and paths with spaces/Unicode; useful errors for denied writes. Verify PNG plus representative PSD/ORA/TIFF round trips. |
| Network | Installed-app curl, direct fetch, ComfyUI HTTP/WebSocket and updater transport are separate paths. Validate corporate proxy/certificate behavior on an actual target Mac; do not infer success from curl alone. |
| Sleep/wake | Sleep/resume with a mock pending request, helper work and MCP attached; cancellation and reconnection remain usable without duplicate provider submissions. |

Use dedicated test profiles and synthetic credentials. Download only the chosen test models.
Paid provider smoke tests need a separately agreed provider and small budget; mocks cover the
ordinary development checks. The user has already confirmed normal visual usability, so focus
manual review on these platform-specific cases.

### MAC-06 — Automated development builds

Add an explicit ARM64 macOS runner job to `.github/workflows/build.yml` with Node 22, `npm ci`,
the relevant checks and the existing dev builder. Upload the DMG, ZIP, checksums and smoke report
as workflow artifacts on PR/manual runs. Keep PR builds independent of signing credentials and
release write permissions. Keep scheduled GUI/model tests separate if hosted runners cannot
provide reliable graphics or hardware coverage; do not label a packaging-only job a full smoke test.

Acceptance: a PR produces installable development artifacts with clear provenance; failed checks
fail the job; Windows/Linux builds retain their current behavior. MAC-06 can start after MAC-01
and run alongside the runtime work.

### MAC-07 — Production signing, updates and handover

Use a separate production configuration: stable Scumble bundle identity and data path, Developer ID
Application signing, Hardened Runtime, reviewed minimal entitlements, notarization and stapling.
Do not carry the development library-validation exception over without proving it necessary.
Keep the `ELECTRON_RUN_AS_NODE` launcher working when reviewing signing/fuse settings.

Add release credentials through the repository maintainer's CI secret/environment management.
Missing signing or failed notarization must stop the Mac release job. Generate the DMG, ZIP,
`latest-mac.yml` and any referenced blockmaps together from the tagged source. Add the Mac job to
the release workflow's dependencies and `sizes` job; update `tools/release_notes.py`, the asset
checklist and `docs/RELEASING.md`. Keep the existing draft-before-publish release process.

Acceptance: a browser-downloaded candidate installs on a clean Mac without a security override;
signature assessment and stapling verification pass; an installed signed version updates to a
second signed version and retains documents, settings and Keychain access. Dev remains isolated
and does not follow the production feed. Users move work from Dev through document files initially;
do not silently copy profiles or encrypted secrets into production.

Document the Mac maintainer, backup release operator, certificate/notarization ownership, runner
maintenance and failed-build procedure. Finish with the exact supported OS/architecture list and
known limitations in the release notes.

## Milestones and decisions

1. **Mac development candidate:** MAC-01 through MAC-04, plus automated development artifacts.
   The next hands-on checkpoint should follow lifecycle and input changes.
2. **Release candidate:** MAC-05 passes on the chosen OS/hardware matrix; signing/notarization
   works and the two-version update test passes.
3. **Public release:** maintainer checks the complete shared draft and approves publication.

Defaults proposed here are Apple Silicon first, GitHub distribution, separate Dev/production and
Mac-style close/reopen. Before release configuration is finalized, agree the signing Apple Team,
CI-secret administrator, oldest supported/tested macOS, release owner and backup. Intel support
and one-click MCP bundle support can be scoped separately if needed; the latter should be ready
before advertising it as a supported Mac installation route.

No calendar estimate is committed yet: helpers on real hardware, corporate network behavior and
Apple account readiness are the largest unknowns. Each work package should remain independently
reviewable and have its acceptance evidence recorded before the next release milestone.

## Reference checks

- [Electron app lifecycle and open-file events](https://www.electronjs.org/docs/latest/api/app):
  Mac file events can arrive before ready; application quit differs from ordinary window closure.
- [electron-builder v26 macOS signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-mac/):
  ad-hoc development signing is distinct from Developer ID distribution.
- [electron-builder v26 auto update](https://www.electron.build/v26/docs/features/auto-update/):
  Mac updates require a signed app and ZIP/update metadata alongside the DMG.

The versioned builder documentation matches the project's 26.15.3 dependency. Revalidate settings
when upgrading dependencies rather than importing options from a newer major version.

## Implementation progress (2026-11-12)

The first implementation pass adds Mac close-to-Dock behavior while retaining the renderer,
explicit Quit handling with agents connected, native Edit/Window menus, Control+Tab cycling,
early queued Finder `.scumble` opens and separate development MCP registration names.
Remaining Ctrl-only pointer gestures now use a shared platform modifier; Control-click follows
the canvas secondary-click behavior on Mac. MCP bundle discovery supports Mac app locations
and explicit `.app` paths; bundle compatibility/wording and full integration are still pending.

The oversized socket-request response is fixed by allowing the peer to receive the final
response before destruction. The local socket checks now pass 14/14 on Node 22. Quit tests,
platform tests, type checking and targeted lint pass. A focused test checks platform modifiers,
Mac installer discovery, launcher paths and development registration names.

These changes are not yet a completed milestone: packaged lifecycle/Finder tests, shortcut
labels, general image opening, socket-location hardening, Mac test-path support, build provenance
and an updated verified development artifact remain required. Stages 5 and 6 of the chat roadmap
(hardware validation and CI/distribution) are explicitly deferred by the user.

The second pass adds explicit `.app/Contents` paths to MCP/attach/CLI Python tests, macOS MCP
bundle compatibility and installer guidance, and short user-private socket paths on macOS.
Socket directories are checked for ownership/type/permissions before binding; unexpected stale
files are refused. Profile identities use canonical paths and preserve case on Unix. The shared
input helper is included in the generated ComfyUI node file list. Development builds now write
`build-info.json` (source commit/status, toolchain versions and lock hash) and artifact checksums.

The rebuilt packaged smoke test caught a headless shutdown regression after asynchronous save:
the first quit had been cancelled by the save guard, so the resumed close must explicitly resume
quitting even on macOS. That path has been corrected and is undergoing packaged verification.
The earlier baseline DMG/ZIP are not yet replacements containing this implementation pass.
Packaged verification after the shutdown fix passed, including normal process exit. Evidence:
`dist/mac-dev/smoke/run-qSXVPi/report.json`. Remaining stage 1–4 work includes native lifecycle
interaction coverage, Finder image handling, shortcut labels, broader attach/reconnect tests,
node integration checks and the final development DMG/ZIP.

The third pass queues Finder image paths until session restoration and routes them through the
existing renderer image loader. Tooltips translate primary/alternate modifiers on Mac, including
dynamically added controls, while user text remains untouched. Observer cleanup follows editor
destruction. The gate runner resolves the installed Electron executable on each platform.

The shared editor was generated into `/private/tmp/scumble-node-macos-check`, then checked:
101 modules parse and resolve; 64 host members are provided by both hosts. Modifier/label tests,
type checks and targeted lint passed. `tools/mac_lifecycle_test.js` now exercises packaged
close/reopen with document preservation and explicit quit while attach-only MCP stays connected;
its first runtime result is being evaluated before marking lifecycle coverage complete.
Packaged lifecycle test now PASS: native window close hides the editor; relaunch activates the
same instance with its document; development updater stays disabled; explicit quit exits with
MCP attached; attach-only then reports disconnection. Profile: `/private/tmp/scumble-lifecycle-lbkda8`.
The test uses the main-process inspector only in its test launch arguments to call the native
BrowserWindow method; renderer `window.close()` is not a valid substitute for the native close event.

The fourth pass extends the packaged test to Finder document and image events with spaces and
Unicode paths, two real MCP clients, explicit quit with a client attached, app restart and
reconnection by the existing attach-only client, and restored session contents. PASS profile:
`/private/tmp/scumble-lifecycle-34m1nE`. Finder events are injected through Electron's application
event, not through LaunchServices; native Open With/Dock delivery remains a separate manual check.
The local socket tests now pass 17/17, including long profile names and stale regular-file refusal.
Settings now lives in the Mac application menu. The common document icon is platform-neutral,
with a generated `build/icon.icns` alongside the existing Windows icon. Production distribution
itself remains deferred. New DMG/ZIP artifacts have been built with provenance and checksums.

Remaining audit items before declaring stages 1–4 complete: final artifact verification and
alternate-backend lifecycle result; native menu/shortcut and LaunchServices delivery checks;
review of multi-client ownership and profile-path regressions against the final source.
Final DMG/ZIP integrity checks PASS. The lifecycle/Finder/MCP test also PASS on the canvas backend
(`SCUMBLE_TEST_TILES=off`), profile `/private/tmp/scumble-lifecycle-akYsRi`. Full lint reports zero
errors and 26 existing unused-variable warnings; type checking passes.

Native UI audit is pending because the Mac was locked when computer access was attempted; the
user has been asked to unlock it. No native-UI pass is claimed. Source review meanwhile found
remaining Control/Command-combined layer/group click handlers and a cancelled headless-quit flag.
Layer/group/compare pointer actions now use the platform primary modifier consistently; a new
session that cancels automatic headless shutdown resets the quitting flag. Quit tests pass.
The native-audit app was started on `/private/tmp/scumble-native-audit` (port 19678), separate
from user profiles. The delivered artifacts need rebuilding after these latest source corrections.

Fresh-checkout audit PASS: `dist/mac-dev/macos-changes.patch` applies to a fresh local clone at
`/private/tmp/scumble-clean-macos-audit`; `npm ci --offline` installs the locked dependencies and
`npm run dist:mac:dev -- --dir` succeeds. Its app.asar SHA-256 exactly matches the workspace build:
`8013947dcf195acaabc17c99a1081fa2445efd1278f1b21ecbb9b2a16def7e78`.
The alternate-location packaged smoke test passes (`dist/mac-dev/smoke/run-jx0GSY/report.json`).
This proves the review patch contains the application sources and assets needed by the build.
Native UI audit remains pending: computer access again reported a locked Mac. No native menu,
keyboard, Open With or Dock-delivery pass is claimed from the automated component tests.
Actual MCP extension starter also PASS against the alternate-location app, including tool
discovery, canvas/filter creation, PNG export and document save/reopen:
`dist/mac-dev/smoke/run-Qf5xGD/report.json`. Set `SCUMBLE_TEST_MCPB=1` when running the smoke script
to reproduce this route. The review patch was regenerated to include the latest test option.

After the permission restart, native Finder verification PASS: Finder → Open With → Other →
the built Scumble Dev app opened `tools/refs/composite_full.png` as a 900 × 600 document.
Native application-menu Settings and Edit Undo were exercised. Cmd+T and Cmd+W changed the tab
count by exactly one; Cmd+Q exited the Finder-started app. The native audit found remaining
visible Ctrl/Alt wording in the empty-canvas prompt, tool hint and bottom keyboard legend;
those now pass through the platform shortcut formatter. Dock-specific clicking is not yet
claimed: the first Dock accessibility request timed out.

Final native audit after permission restart: Finder Open With → Other → built app PASS on a cold
start; the 900 × 600 `composite_full.png` was visibly loaded. Native Settings/Edit Undo and
Cmd+T, Cmd+W and Cmd+Q were verified. Remaining visible shortcut hints were corrected and the
DMG/ZIP rebuilt; shared-editor module/host checks pass. Computer access cannot inspect Dock
(`com.apple.dock` times out), so a user observation of red-close → Dock reopen has been requested.
The latest app is open on `/private/tmp/scumble-native-final`, separate from user profiles.

Final acceptance: the user confirmed “It reopens correctly” for the native red-close → Dock
reopen check on 2026-11-12. Stages 1–4 of the chat roadmap are accepted. Hardware validation
and CI/distribution remain deferred; no public release, CI change or Developer ID signing is
claimed. All implementation changes remain local for review, with the development artifacts
and complete patch under `dist/mac-dev/`.
