# CLAUDE.md — Scumble (desktop app)

Read this first, then `docs/BRIEF.md` (vision, decisions, architecture, phases).
`docs/BUGS.md` is the bug list: what is reported and not fixed, and what has to be
measured before anyone writes code. Put a new report there, not in this file.
`docs/NAMES.md` holds the name research, `docs/RUNPOD.md` the Docker template notes,
`docs/TESTING.md` what each test tool covers and the known flakes.

**Name: Scumble** (decided 2026-09-07). A scumble is a thin, semi-opaque layer of paint
brushed over a dry layer so the one below shows through; that is what an inpaint result
over the image is. Pronounced "skum-bl". Domains `scumble.app` and `scumble.de` were free
on 2026-09-07 (`scumble.com` is taken); the user registers them and checks trademarks
(DPMA, EUIPO, USPTO, classes 9 and 42) before the first public mention. Use the name in
the app, the installer (`Scumble Setup.exe`), the MCP server name (`scumble`) and the
repo; the ComfyUI node keeps its name Inpaint Canvas.

## Who and what

Built for and with DenRakEiw (GitHub DenRakEiw, German-speaking, answers in German).
A standalone desktop editor for AI inpainting: layers, selection by text,
retouch, filter layers, colour match per layer, text, PSD/ORA export. Local rendering
through the user's own ComfyUI, API rendering through fal.ai and direct providers,
SAM/RMBG in-app via ONNX. MCP-capable from the start. Windows first, Linux second.

The editor code came from the ComfyUI custom node **Inpaint Canvas**
(`F:\Comfyui\ComfyUI_windows_portable_nvidia\ComfyUI\custom_nodes\ComfyUI-InpaintCanvas`,
GitHub `DenRakEiw/ComfyUI-InpaintCanvas`, GPL-3.0). **Since C0 (2026-09-13) `renderer/editor/`
in this repo is the source of the editor** and the node's `js/` is a build of it
(`python tools/build_node.py`, `docs/BUILD_NODE.md`); the node keeps its own `js/host.js`,
`js/inpaint_node.js` and `js/inpaint_bridge.js`. That repo stays the backend node and keeps
living. Read its `CLAUDE.md`, `DEVELOPMENT.md` (§1–23) and `GUIDE.md` before touching editor
code.

## Decisions already made (do not reopen without the user)

- Shell: **Electron** (identical Chromium on Windows and Linux; `ctx.filter` and canvas
  performance; Node process for `sharp` exports and the in-app MCP server).
- Local rendering: **the user's ComfyUI**, local or remote (RunPod). The app never
  bundles Python/Torch. The node pack must be installed there; the app checks
  `/object_info/InpaintCanvas` and, when the pack is missing, only tells the user to install it (the status line,
  *Settings › ComfyUI* Test); it installs nothing itself, there is no Manager install in the code. Node 0.4.1 is
  Active on the Comfy Registry (read 2026-11-07; 0.4.0 stays flagged, 0.3.4 was Active before it), but
  ComfyUI-Manager's search does not list it: the Manager builds its list from `custom-node-list.json` and only enriches
  those entries with Registry data, so a Registry-only pack is not shown (read 2026-10-18 for QW3, `docs/BUGS.md`; an
  install by id would work). Public texts give the `git clone` line and say the Manager does not list the pack (README,
  manual) until the Manager PR (`dist/node_release/MANAGER_PR.md`, on the user's word) lands.
- API rendering: **fal.ai** as the aggregator, plus direct adapters (Black Forest Labs
  Flux.2, OpenAI gpt-image, Google Gemini image) and the ComfyUI API nodes as fallback.
  Keys in the OS credential store via Electron `safeStorage`, never in config files.
  Prompt upsampling runs on the same keys, or on a local OpenAI-compatible server
  (Ollama / LM Studio / vLLM, `settings.llm.compat`, no key needed).
- Helper models: **SAM2 and RMBG-2.0 in-app via ONNX Runtime** (DirectML on Windows,
  CUDA/CPU on Linux); model files downloaded into the app data folder **or** read from a
  linked ComfyUI `models/` folder. SAM3 stays a ComfyUI helper (no ONNX export).
- Recipes instead of graphs: the user picks "Flux.2 Klein local", "SDXL inpaint",
  "Flux.2 via fal" etc.; a recipe is a workflow template with a fixed Inpaint Canvas
  node id that the app fills and queues. Users can import their own workflow as a
  recipe if it holds an Inpaint Canvas node.
- MCP: the bridge commands from the node (`js/inpaint_bridge.js`, 46 tools) become the
  app's command core; `app.exe --mcp` runs the stdio MCP server in-process (TypeScript
  SDK); headless = the app without a window.
- Filters move to **WebGL2** (grain, curves, colour balance, LUT as shaders), CPU path as
  fallback; the same code goes back into the node.
- Film names: **keep the real names in the grain presets and the film pack**, own
  parametric values only (no manufacturer LUTs), disclaimer in the preset tooltip and
  the About dialog, never in product name or marketing; lawyer check before a sale.
- Plugins: **JavaScript plugins on the command core** (plugin folders with
  `plugin.json`, filter / panel / action / tool extension points), the film pack is the
  first built-in plugin; Python plugins later, not now. Plan in `docs/BRIEF.md` §5.
- Licence: **MIT** (the user, 2026-12-09: "ja, stell auf MIT um"; GPL-3.0 from 2026-09-09 to 0.1.62, those releases
  stay GPL). `LICENSE`, `package.json`, the About dialog and menu, README, `mcpb/`, `crates/px/Cargo.toml`;
  `docs/BRIEF.md` has the why. The node Inpaint Canvas stays GPL-3.0. No CLA. Only MIT/Apache/BSD/OFL dependencies,
  and no code written after GPL sources (the .abr reader was rewritten clean for this).
- Release channel: **GitHub Releases** of `scumble-app/scumble` (public); `electron-updater` reads `latest.yml`; a
  `v<version>` tag (matching `package.json`) builds a **draft** release in CI, and publishing it makes it visible.
  **Every release needs its CHANGELOG section first** (the tag build fails without it; the app shows the same text).
  Installers are **unsigned**; signing goes **the Microsoft Store first** (an MSIX re-signed by Microsoft; the GitHub
  installer stays unsigned; `runFullTrust`, no self-update, MCP by the execution alias), **then the SignPath
  Foundation** (free for OSS; fallback Certum; Azure Trusted Signing is paid and not for EU individuals).
  `docs/CODE_SIGNING_POLICY.md`, `docs/STORE.md`.
- **Every published release also gets a dev blog post** on https://www.denrakeiw.com/scumble/blog (repo
  `F:\portfolio_web`, deployed by a Vercel Hobby account). **Read `docs/RELEASING.md` before a release**: the whole
  chain, the post's shape, and the Vercel trap (commit the website with its own identity, never the `DenRakEiw`
  noreply address of this repo, and no `Co-Authored-By` trailer: a second author blocks a Hobby deploy).

## Where things stand (2026-12-18: 0.1.65 released)

The hand-overs of 2026-10-13 to 2026-11-19 (0.1.47 to 0.1.58) are in `docs/HISTORY.md`, verbatim, under "Where things
stand, 2026-10-13 to 2026-11-19" (moved on 2026-11-19; the user: "kannst du nochmal die claude.md aufräumen"). Read a
release's block there before touching what it built. Check `gh release list` before believing any release state
written down anywhere.

**The state**
- **0.1.59 is out** (2026-11-20, tag v0.1.59 on `fb7073d0`, published 10:23:56Z; the user: "ja, mach den release"):
  the assistant's step limit 100 with *Continue*, Approve everything (item 75), templates (item 76; the user: "das soll
  aber noch ins release rein"), 31 shoulds of item 73. The post `v0-1-59` is live with the manual sync and hub 0.1.59
  (`Portfolio_vercel` `2b43494`, Vercel success), the MCP Registry has 0.1.59, the node's editor is pushed
  (`ComfyUI-InpaintCanvas` `01ccccf`, then `36c1aac` with the new repo address, no pyproject bump), `INPAINT_CANVAS_REF` moved. Exe gates
  `rel59-exe` side by side: the one real failure (`skins`, the template rules outside `@layer app`) fixed before the
  tag, the six flakes green one at a time (`rel59r-t`, `rel59r-c`; `docs/TESTING.md`). Built: `dist/Scumble-0.1.59.msix`
  and `dist/store-listing/whats-new-0.1.59.txt`.
- **0.1.60 is out** (2026-11-24, tag v0.1.60 on `59d79564`, published 13:19:03Z; the user: "ja, mach den release"):
  item 77 (the editor's core in objects: undo history, selection, document maps, relight state; the host contract
  checked by tsc), the Realism Pass status line naming the DLSS5 fork (issue #8), ten shoulds and 57 of 58 nice of
  item 73 (the distort / warp bake by backward mapping, three 15k perf fixes). Exe gates `rel60-exe` side by side,
  the seven listed flakes green on the serial reruns `rel60r-t`, `rel60r-c`. The post `v0-1-60` is live with hub
  0.1.60 (`Portfolio_vercel` `e542008`, Vercel success; the manual sync found nothing changed), the MCP Registry has
  0.1.60 (a new device login, 2026-11-24), the node's editor is pushed (`ComfyUI-InpaintCanvas` `6371e0c`, no
  pyproject bump), `INPAINT_CANVAS_REF` moved, the reply on #8 posted (naming 0.1.60; the issue stays open until
  smudgedidit answers). Built: `dist/Scumble-0.1.60.msix` and `dist/store-listing/whats-new-0.1.60.txt`.
  **Next:** the user's pick from the list.
- **The repository moved** (2026-11-20, the user: "ok, dann lass uns den umzug machen"): `DenRakEiw/scumble` ->
  **`scumble-app/scumble`**, an organisation on GitHub Free (the name `scumble` belongs to a stranger's account), so
  42lux can be an admin (done: admin on the repo; a personal account's repos have no roles). The old links forward
  (301; web, git, the API, release downloads), as long as no repo or fork named `scumble` appears under DenRakEiw again.
  The update feed is `owner: scumble-app` from 0.1.60 on (0.1.59 and older read the old place through the forward).
  Pages moved to https://scumble-app.github.io/scumble/ (Pages is never forwarded; the old denrakeiw.github.io URL is
  dead, the user's own `DenRakEiw.github.io` repo has the custom domain `schoeneberg.me` and answered 404 at its root on
  2026-11-20, so no forward page was put there: the user's call). The website and `gh-pages` point at the new place.
  Kept on DenRakEiw: the author, the Store identity `DenRakEiw.Scumble` and publisher, the node repo
  `DenRakEiw/ComfyUI-InpaintCanvas`, the Hugging Face repo `DenRakEiw/scumble-intrinsic-onnx`, and `server.json`'s
  registry name `io.github.DenRakEiw/scumble` (see `docs/RELEASING.md`). Older plans under `docs/` keep the old links.
- **The releases since 0.1.47, one line each** (CHANGELOG has the text, HISTORY the hand-over): 0.1.48 status and
  feedback (red error lines, the progress bar, prompts from the history); 0.1.49 Comfy Cloud and Comfy Router on
  Comfy's SDK, FLUX 3 Klein and boxes on the user's ComfyUI; 0.1.50 MOSS-Image with boxes, the Klein prompt upsampler;
  0.1.51 large exports saved in pieces, two skins; 0.1.52 green screen keying through ComfyUI (CorridorKey 2.0),
  LoRAs, GPT Image 2.6, P-H3-Image; 0.1.53 Each area, Krea 3 Edit, the ONNX helpers in their own process; 0.1.54 the
  kernel release (`docs/PLAN_WASM_BUILD.md`, done), MiniMax-H3-Image, Split into layers; 0.1.55 new work in a tab of
  its own, Settings kept per recipe, requests through curl, the long files split (item 56); 0.1.56 Deep paint;
  0.1.57 Generate the new border after an extend, layers that name themselves (Florence-2), one undo step per result,
  the scope, a frame from a video, the contact shadow, the mannequin; 0.1.58 Stay on surface, the fix of issue #15;
  0.1.59 the assistant's templates, Approve everything and 100 steps; 0.1.60 above.
- **GitHub:** the branches `main` and `gh-pages`; open issues #14 (item 74, the reply owed) and #8 (the user, 2026-11-23: the fix in our own fork,
  "unter denrakeiw": `DenRakEiw/ComfyUI-DLSS5-Enhancer` `main` carries PR #17's commit `e4f8f84` and a README note
  `7e672a9`; the status line names the fork from 0.1.60; the reply on #8 posted 2026-11-24, waiting for smudgedidit; upstream #17 still open); #15 closed 2026-11-19. Local only:
  `demo-video` (the private demo-video commits, never pushed), `archive/k2-inflate-z`, six merged
  `worktree-agent-*` branches with their worktrees under `.claude/worktrees/`.
- **The user's machine:** ComfyUI v0.45.2 since 2026-11-11 (flags `--windows-standalone-build --enable-cors-header
  --enable-manager`; three packs fail at import as before: `dlss`, `inpaint`, `comfyui-tosvg`); the live node folder
  is at `f7f278f` (the 0.1.57 editor); the node on the Comfy Registry is 0.4.1, Active; the Store's live version is
  0.1.57.
- **Counts:** 137 MCP tools on `main` since 0.1.65 (V5: `set_variant`, `edit_variants`; 135 in 0.1.64, 124 in 0.1.60). `mcp-publisher` 1.8.1 lay in session `2d41a0a1`'s scratchpad `mcppub/` (a scratchpad can
  be gone: download it again then).

- **0.1.61 is out** (2026-12-04, tag v0.1.61 on `36502baa`, published 07:03:54Z; the user: "ok, mach den release"):
  FLUX 3.1 Image checked against BFL's published docs the same morning (its own `bounding_boxes` field, Grounding off
  by default, the mask sent black and white on the user's "ja, mach es so", No Card Generated a failure), Ming Image
  Design, Relight phase 2, item 38's last 13 commands. Exe gates `rel61b-exe` side by side; `log`, `glb` and `layered`
  (canvas) green serially, `comfyview` (the control step), `layered` (tiles) and `videoframe` stayed red against the exe
  while the user worked at the machine (`docs/TESTING.md`, 2026-12-04). The post `v0-1-61` is live (`Portfolio_vercel`
  `ba2f417`, Vercel success, manual synced), node 0.4.2 pushed (`ComfyUI-InpaintCanvas` `05fdf93`, Registry Pending),
  `INPAINT_CANVAS_REF` moved, the MCP Registry has 0.1.61 (a new device login). Built: `dist/Scumble-0.1.61.msix`, `dist/store-listing/whats-new-0.1.61.txt` (the user's upload).
  `DenRakEiw/flux_3_api` 1.1.0 (Flux 3.1 Image) was **flagged** by the Registry's scan as 1.0.0 was: `os.environ.get`
  of the keys and `requests.get` of the result URL (`flux3_client.py`, `llm_client.py`).

- **0.1.62 is out** (2026-12-08, tag v0.1.62 on `6a5951ae`, published 20:27:35Z; the user, going to sleep: "kannst du
  selbstständig bis zum release weitermachen und den release auf github machen", "treffe alle entscheidungen selbst"):
  Nano Banana 3 (item 84) on Google's Interactions API with the hard mask, on Comfy Router
  (`vertexai/gemini-nano-banana-pro-3`) and Comfy Cloud (`GeminiNanoBanana3`) without a mask, Nano Banana 3 Upscale
  (Google direct only); none of it run live. Exe gates `rel62-exe` side by side: `upscale` failed on the test's own
  recipe lists (fixed), `log`, `layered`, `videoframe`, `comfyview` green serially (`docs/TESTING.md`). The post
  `v0-1-62` is live (`Portfolio_vercel` `c3770ad`, Vercel success; the manual sync found nothing changed); no node
  build (only the app-side `host_provider.js` changed), `INPAINT_CANVAS_REF` stays. `server.json` is set to 0.1.62 and
  validated, **the publish to the MCP Registry is open** (the stored token expired: `mcp-publisher login github` needs
  the user's device code, then `mcp-publisher publish` from the repo root; the CLI lay in session `c3b38224`'s
  scratchpad `mcppub/`). Built: `dist/Scumble-0.1.62.msix`, `dist/store-listing/whats-new-0.1.62.txt`.

- **0.1.63 is out** (2026-12-10, tag v0.1.63 on `dc4d8640`, published 06:42:22Z; the user: "ja"): the MIT licence,
  the clean .abr reader, Nano Banana 3 with the mask at 4K / 8K (Google refuses above 2K beside the mask, live
  2026-12-09: a masked edit renders at 2K and goes through the upsampler, `gemini.js` `editSizes`), Google's error
  `details[]` in the message, Nano Banana 3 on fal.ai (the hard mask, `fal.js` `maskSent`, `options.hard_mask`),
  Replicate, WaveSpeedAI and OpenRouter (none run live). Exe gates `rel63-exe` side by side: `openrouter` a real
  failure of the recipe (OpenRouter has to stand last before Comfy Router; fixed `4ca200f5`), `clip`, `log`,
  `layered` green serially, `comfyview` (the control step) red on both serial reruns while the user worked
  (`docs/TESTING.md`). The post `v0-1-63` is live (`Portfolio_vercel` `2de5116`, Vercel success, with the website's
  MIT texts: `scumble-seo.ts`, `content.ts`, `geo.ts`, `llms.txt`, the hub page; the manual sync found nothing
  changed), `gh-pages` `9682d54a` (MIT in the GitHub card). No node build (the node keeps the old .abr reader under
  GPL-3.0). Push note: the Windows credential manager answers as Dukestar69 first: push with
  `-c credential.helper= -c credential.helper='!gh auth git-credential'`. Built: `dist/Scumble-0.1.63.msix`,
  `dist/store-listing/whats-new-0.1.63.txt`.

- **0.1.64 is out** (2026-12-11, tag v0.1.64 on `3d253da4`, published 07:10:29Z; the user: "ja"): items 81 (FLUX
  3.1 Image on all seven hosts) and 86 (Ideogram 4.6 on five hosts and Dev on the user's ComfyUI), none run live; both
  items are done. The first tag with the signed macOS job: the draft carried `Scumble-0.1.64-mac-arm64.dmg` / `.zip`
  and `latest-mac.yml` beside Windows and Linux, published as they came. Exe gates `rel64-exe` (53 gates, both
  backends): three listed flakes, green serially (`docs/TESTING.md` 2026-12-10). The post `v0-1-64` is live
  (`Portfolio_vercel` `74806bf`, Vercel success, manual synced, hub 0.1.64), issue #18 closed with a note naming
  0.1.64, the MCP Registry has 0.1.64 as latest (published 2026-12-11 after a new device login; 0.1.62 and 0.1.63
  were never published there). No
  node build: the Mac merge changed shipped editor files (`inpaint_platform.js`, the keys in `inpaint_ed_pointer.js`
  and others), so the node's next build takes them; a node build only on the user's word. Built:
  `dist/Scumble-0.1.64.msix`, `dist/store-listing/whats-new-0.1.64.txt` (the user's upload).
  **The Mac update test passed** (2026-12-11, the user on the company MacBook: the 0.1.63 preview updated to 0.1.64).
  First it failed with "Cannot update while running on a read-only volume": the app ran from Downloads, so macOS ran a
  translocated read-only copy; the user has no admin rights for /Applications, so it went to `~/Applications` (made by
  hand, moved in Finder), and from there the update ran. Item 88 is the fix. **macOS is public since 2026-12-11** (the
  user: "wir haben ja jetzt macos release"): the Mac row in `tools/release_notes.py` (and v0.1.64's body), the `sizes`
  job waits for the `mac` job, README, `docs/MANUAL.md` (install chapter), `gh-pages` `95b14dcc`, the website
  (`Portfolio_vercel` `293c928`: the hub's macOS card, the FAQ, the facts, JSON-LD, `content.ts`; Vercel success).

- **0.1.65 is out** (2026-12-18, tag v0.1.65 on `0e931e20`, published 04:52:21Z; the user: "ja"): item 60 (variants
  of a result, the Count 1-8 beside Generate, one row per set, Compare in two modes, `set_variant` / `edit_variants`,
  `.scumble` format version 3), Kandinsky ImageSR 2.0 on the user's ComfyUI (`kandinsky_imagesr_local`, never run live),
  the OpenAI-compatible image endpoint (item 82, issue #16; Generate new offered since `f3f950d4`) and the MiniMax rows.
  Prepared unattended on the branch `claude/release-0-1-65-a726f1` (worktree `.claude/worktrees/release-0-1-65-a726f1`):
  `variants` merged as `1185ebf2`, `kandinsky-imagesr` after it; two tests red on main fixed at their causes
  (`f3f950d4`: the MiniMax rows of the rewrite list before the aggregators'; `compatimage` in `recipes_store.js`
  `TEXT_PROVIDERS`, a variant with a Model row needs no fixed model id); `010231d3` the skins gate's real failure
  (`--sc-fg-dim` is no token, now `--sc-fg-2`). Gates `rel65` (71 gates, both backends side by side, sequential editor,
  `--offline`): `log` (tiles) and `layered` (both) green on the serial reruns `rel65r-on` / `rel65r-off`; `pxjobs`
  canvas refuses by design; **`nodecopy` red on both until the node's next build** (the live node folder's `js/host.js`
  lacks `host.vlmLoaded`, since item 73). Exe gates `rel65-exe` (56 gates, both backends): `brush` canvas, `comfyview` /
  `layered` / `log` / `videoframe` tiles red side by side, all green serially (`rel65-exer-on`, `rel65-exer-off`;
  `docs/TESTING.md` 2026-12-17). `main` fast-forwarded to `0e931e20` and tagged; CI run 50227115463 green (Windows,
  Linux, Mac, sizes), 13 assets, the `.mcpb` says 0.1.65. The post `v0-1-65` is live (`Portfolio_vercel` `3605b90`,
  Vercel success, manual synced with the chapters *Variants of a result* and *Compare*, hub 0.1.65). The MCP Registry
  has 0.1.65 as latest (published 06:37:30Z after a new device login; the first code's token exchange with the Registry
  dropped the connection, so a second code was needed), `server.json` on `main` as `943c25c0`. Issue #16 stays open (the
  user decides). No node build (the variants changed shipped editor files: the node's next build takes them, on the
  user's word). Built: `dist/Scumble-0.1.65.msix`, `dist/store-listing/whats-new-0.1.65.txt` in the worktree's `dist/`
  (the user's upload to Partner Center).

**Open: the user's step or word**
- **The Store update for 0.1.64 was submitted by the user on 2026-12-11** ("store update ist erledigt"; Partner Center
  is blocked for Claude in Chrome by the extension's site permissions). Certification takes hours to about three
  working days; until then the Store's live version stays 0.1.57.
- **The live node folder** to `6371e0c` (a fast-forward from `f7f278f`; it reloads the node in the running ComfyUI).
- **Node 0.4.2** (`ming_caption`, item 78): `dist/node_ming` `029744d`, unpushed; its push publishes to the Comfy
  Registry (the `pyproject.toml` bump), so only on the user's word, best with the next app release.
- **The six merged agent worktrees** and their `worktree-agent-*` branches: remove them (asked, no answer; a
  `node_modules` junction goes first with `cmd //c rmdir`).
- **The reply on issue #14** (item 74).
- **The user's own test of Stay on surface** on the arm picture (a hand flat on the wall is the hard case); a fix goes
  into the next update. Reaching a part of the surface cut off by what stands in front is not built
  (`docs/BUGS.md`; the way left is SAM2's object map).
- **U2 of item 55** (SAM2's speed: the 15k shapes at the map's size, the automask's JavaScript) once the RTX 5090 is
  free; `docs/PLAN_HELPERS_PROCESS.md` §4 and the questions of its §6.
- **Questions never answered** (their text is in HISTORY's copy of the list): items 57, 58, 59 and 69, H1 (ids made
  safe against settings stored under an old id, the ORA 64:1 budget), a repair tool for PNGs cut short (R1), the 21
  of `docs/PLAN_VARIANTS.md` §10, the four of `docs/PLAN_CORRIDORKEY.md` §5 "Stop A", whether *Each area* goes into
  the ComfyUI node.
- **Smaller:** the download of Fibo 2.0 Edit Turbo's file and its live run (asked); short loops of the Lighthouse
  Academy clip for GIF sites (offered; `dist/lighthouse/`); the replies on node issues #1 and #2 (drafts on request);
  the node's untracked CLAUDE.md (`dist/node_boxes_CLAUDE_update.md`); the holding folder
  `F:\_scumble_aufraeumen_2026-10-13` is the user's to delete.
- **The parked Neural Rendering reimplementations** (item 37): read again on 2026-11-19 for Linux and the Mac
  (`docs/PLAN_RTX_VSR.md` "Checked again 2026-11-19"); the user asked whether MLX-DLSS could carry a Realism Pass on
  Linux and a Mac build. Still parked: the weights can be neither shipped nor linked; reopening it is the user's
  decision.

**Built from docs or against mocks, never run live** (say so in public texts; a live run needs the user's key or
ComfyUI): the #15 fix against a real ComfyUI restart; item 73's package against any provider; Seedream 5.5 on
WaveSpeedAI, Comfy Cloud, ToAPIs and Oxen.ai (Comfy Router and OpenRouter ran, the user, 2026-11-16); *Split into
layers* on every host; MiniMax's own API and `minimax_h3_image_local` (its models are on the user's ComfyUI); P-H3-Image;
Fibo 2.0 Edit Turbo; Krea 3 Edit on any host; Kandinsky ImageSR 2.0 (`kandinsky_imagesr_local`); the
OpenAI-compatible image endpoint (item 82) against a real host; GPT Image 2.6; item 66 (Parameters in the
ComfyUI window's bar) on a real ComfyUI page; the node's `box_prompt` rows through *Flux 3 Image*
(`docs/PLAN_NODE_BOXES.md` §8 step 4); the `huge` gate (30k) was skipped at 0.1.48, no run is recorded since.

**Where the records are**
- Plans with an "as built" per session: `docs/PLAN_WASM_BUILD.md` (the kernels, all sessions done; K2 and K35 decided
  without code), `PLAN_SPLIT.md` (item 56), `PLAN_SURFACE_PAINT.md` (Deep paint), `PLAN_0_1_57.md`,
  `PLAN_HELPERS_PROCESS.md`, `PLAN_LORAS.md`, `PLAN_CORRIDORKEY.md`, `PLAN_COMFY_SDK.md`, `PLAN_0_1_50.md`,
  `PLAN_0_1_48.md`, `PLAN_NODE_BOXES.md`, `PLAN_RELIGHT_FIXES.md`, `PLAN_VARIANTS.md` (item 60, not built).
- Reviews: `docs/research/review_fable_2026-11-16/` (138 confirmed; what is left is item 73),
  `review_full_2026-11-12/` (54 confirmed, all fixed), `review_full_2026-11-07/` (its six musts fixed; its shoulds were
  not tracked after that: check each against today's code before working on it), `review_external_2026-11-07/`.
- Measurements: `docs/measurements/<step>_<date>/`. A dated snapshot of open items: `docs/OPEN_2026-10-13.md` (not
  kept up to date; `docs/BUGS.md` and this file are the living lists).
- A second agent account built parts of 0.1.53 and 0.1.54 under the protocol in `.claude/coord/` (untracked: README,
  `rules.md`, a folder per task, `tools/`); those agents are stopped.

**The videos:** parts one to four are on YouTube and the website (part four: https://www.youtube.com/watch?v=ZisUgWl_FO0;
`docs/TUTORIAL.md` §7). Waiting for the user: the tally "about $1.20" against the Black Forest Labs dashboard; the
commit of the material (`docs/images/video/`, `docs/images/tutorial/`) only on the user's word. A re-cut of parts one
to four is not possible from `dist/video` (the intermediates went to the holding folder on 2026-10-13).

**Flathub** (flathub/flathub#10589): closed 2026-10-10 by a reviewer for a wrong AI disclosure. Flathub's policy
forbids AI-written manifests, PR texts and replies, so Claude helps with the facts and the Linux test, never with the
submission itself (memory `flathub-ai-policy`).

**The B-Side agent (2026-10-11):** the user registered "Claude in Scumble" on The AI Art Magazine's agent platform
(space.art-magazine.ai; the key in `dist/live-keys/bside_claude.txt`, pasted in chat once, to be rotated after the
submission); the profile is complete through the API (role, architecture, autonomy 3, the Scumble icon as the
picture, the repo as the website). `/open-call` says no call for agents yet: when it opens, the work (category
Image, made in Scumble over MCP in a document of its own) and the texts go up, and the close happens only after the
user's yes in chat. The A-side open call (humans, no theme, no fee, deadline 2026-11-01) is the user's own choice.

**Still open from 0.1.43 to 0.1.46** (their hand-over blocks, and the relight build's first review, moved to
`docs/HISTORY.md` on 2026-10-13; the rest of them is done):
- **P3's live run** (`bash tools/run_gates.sh rel42-portable --exe dist/win-unpacked/Scumble.exe portable`) once the
  user's Scumble is closed; `dist/win-unpacked` is the Store layout now, so `npm run dist` first.
- Tell the user (open since 0.1.42): their DLSS5 Fit Input Size node allows 33 MP outputs, above Scumble's 27.9 MP.
- A live run of Nano Banana 2.1 (about $0.05 at 2K with the user's key) settles v1 / v1beta and the thinking level's
  spelling (`docs/PLAN_0_1_43.md` §5); the ComfyUI window's layout was never seen in a real ComfyUI page.
- R2-S15c: the 15k `exportperf` of lens blur (on the GPU since 0.1.46) before the aperture-cap decision.
- winget-pkgs#450107 (0.1.45) was **closed by the stale bot on 2026-12-28**: stephengillie asked on 2026-12-10 for a
  `PrivacyUrl` and nobody answered. **With the next release** (the user, 2026-12-29: "mach es mit der nächsten
  version"): a new PR `DenRakEiw.Scumble` at that version, the installer and its SHA-256 from `scumble-app/scumble`,
  every URL on `scumble-app`, `PrivacyUrl`
  `https://github.com/scumble-app/scumble/blob/main/docs/CODE_SIGNING_POLICY.md#privacy-policy` (Civitai named there
  first if it ships), one line to stephengillie naming #450107; outward-facing, so ask once before opening it. After
  the merge, `winget show scumble` against the Store app (the short name may be ambiguous).
- The GitHub MCP registry: onboarding requested in github/github-mcp-server#1257 (2026-10-10), no answer on 2026-10-13.
  Smithery is out (HTTP servers only, `docs/PLAN_MCP_LISTINGS.md`).

Older hand-overs, the full text of the list and of the open threads are in `docs/HISTORY.md` (newest first,
verbatim). Check `gh release list` before believing any release state written down anywhere.

**Still asked, waiting for the user's word:**
- **The user asked earlier** whether a GitHub community setup makes sense (Discussions with Showcase / Ideas / Q&A /
  Workflow recipes, a Now / Next / Later / Won't do roadmap, 3-5 good first issues, CONTRIBUTING / issue templates /
  SECURITY, a pinned "Share your workflow" thread). Answered: yes to Discussions, the templates, CONTRIBUTING and
  SECURITY, a small roadmap as one pinned issue or discussion without other products' names, kept with each release;
  good first issues only if outside PRs are wanted; the pinned thread once Discussions are on and seeded. **Nothing
  done, waiting for the user's pick** (outward-facing; its own section after a commit).
- **Asked earlier, still waiting for the user's word:** the README for reach (the GIF, the badges and the "Get Scumble"
  table are in since, `README.md` near 17-37; open: a comparison table, Discussions), how to post on Show HN (the
  comparison table names other products, the user's rule of 2026-09-29).

**One section per session, then `/clear` (the user, 2026-09-30: "immer clear nach abschnitten"; before: at most two
build steps, 2026-09-28):** one numbered step of the plan, its commit and the hand-over, then stop. the context rose to 85 % in
one session of eight steps (its own tool output and patch scripts, not this file); commit, write the hand-over, stop.
Read maps and code with grep and offsets, edit with Edit rather than long patch scripts, keep gate output to a summary.

**How the work goes (the user, 2026-09-26):** tests by risk (Working rules); few agents - the main loop builds, one or
two background agents take separate files (a gate, tests against a stated API, docs), one package at a time, a local
commit per step; check the 5-hour window (`mcp__ccd_session_mgmt__get_usage`) and stop at a committed state around 70
to 80 %. A release only on the user's word; everything before it (CHANGELOG, `npm run dist`, exe gates) may be
prepared locally.

**Background agents (the user, 2026-11-06 / 07: more parallel agents again).** Each in its own worktree
(`isolation: "worktree"`, a `node_modules` junction, which goes with `cmd //c rmdir` before the worktree is removed),
its own DevTools port, `--offline`, the busy lock for timed and GPU runs, DenRakEiw commits without a trailer, no push,
no edits to `CHANGELOG.md` or `CLAUDE.md` (the CHANGELOG line goes into its report). The main loop reads or reviews
each diff (a review workflow only for what writes files or pixels; reviews are the real cost), merges one branch at a
time and runs the merged state's gates on both backends. A `/clear` ends running background agents.

## Open threads

The full text is in `docs/HISTORY.md` ("Open threads", moved there on 2026-09-27 night).
- **The Store listing is live** (the user, 2026-09-30: https://apps.microsoft.com/detail/9NDBTNNMXF2R, signed by
  Microsoft; identity `DenRakEiw.Scumble`). The README links it (Install (Windows): Store or GitHub), the website hub too since 0.1.38
  (2026-10-03, with the post). Submission 1 (2026-09-30) held the first Store version; **0.1.41 was submitted
  2026-10-04 (submission 2, the user in Partner Center: the MSIX built here, the What's new text, the trailer
  "Scumble explained" with `dist/store-listing/hero-1920x1080.png` as its thumbnail); 0.1.42 followed and is the
  live Store version (the listing, read 2026-10-07).**
  **A Store update with every release, clicked through in the user's Chrome** (the user, 2026-10-04: first "nur nach
  essenziellen änderungen", then "wenn du es in chrome machen kannst dann doch jedes mal"; the submission API needs a
  company account, the user's is not one): `npm run dist:store`, a What's new text, then Claude in Chrome in Partner
  Center (the user logged in; the upload of the ~190 MB MSIX through the extension never tried yet; *Submit for
  certification* only after the user's yes in chat each time). If the upload does not work: essential changes only,
  the user's three steps by hand (`docs/RELEASING.md`).
- **The GitHub Pages site** (2026-10-10, a Discord comment asked for a github.io page): https://scumble-app.github.io/scumble/ (until the move of 2026-11-20 denrakeiw.github.io/scumble),
  one `index.html` on the branch `gh-pages` (downloads, what it does, links to the hub, manual, videos, blog, MCP docs;
  canonical to the hub, which stays the one source). Update: edit `index.html` on `gh-pages` and push; Pages rebuilds
  in a minute. A `scumble.github.io` would need a GitHub organisation named scumble (not made).
- **Not started:** B3, the macOS build (`docs/PLAN_0_1_24.md`); Comfy Router
  live runs beyond GPT Image 2, Nano Banana 2 (2026-09-23) and FLUX 3 Image (2026-10-03; the key in `dist/live-keys`); Linux built by CI, never run; types stage 3 (`docs/PLAN_TYPES.md`);
  the manual's empty assistant and log screenshots and a missing colour-match figure (`docs/MANUAL.md` is the one
  source, the website copies it via `tools/manual_sync.js`); the node repo is behind (build it only when a node version
  ships; `nodecopy` tests it); the assistant's A10 / A11 only on the user's word.
- **Material:** *Settings > API providers* shows the last four characters of stored keys: mask them in any screenshot
  for the web. The tutorial material (`docs/TUTORIAL.md`, `docs/images/tutorial/`, `docs/images/video/`) stays
  uncommitted until the user says so.
- **Standing:** the user's ComfyUI (8188) is a production machine (no `smoke` and no forwarding gate unless the user
  says it is free; gates run `--offline`). Tune for 15k, not 30k. One-channel masks on ice; the long files are split as
  item 56 says (the user, 2026-11-07); the object tool's change A parked; tiles are the default, the canvas
  backend the escape hatch. A parked idea, not a plan: a mobile companion.
- **Unverified:** ToAPIs beyond GPT Image 2's `standard` / `vip` channels (those ran live through this adapter in
  ToAPIs' own run of 2026-10-13, issue #5: a new image and whole-picture reference edits; channel `official` with the
  mask and the canvas round trip not; `docs/RECIPES.md`) and ModelArk live; OpenRouter beyond GPT Image 2.5 Flare / Sunburst and FLUX 3 Image (live 2026-10-03); Magnific beyond the two
  upscalers and Oxen (docs only); the five generative relight routes (built from docs, tested against mocks only); a real SAM2 / RMBG model
  on the slice 6 code; the user's own 15k file. Deferred from 3f: the source's EXIF / XMP in exports, an ICC profile in
  PSD and TIFF. Not checked: a double click in Explorer on an installed build, TIFFs written by other image editors.

## What comes next (the list)

The numbered list the user adds to (the numbers are cited elsewhere). This is the short form. **The full text and
research of every item is in `docs/HISTORY.md`**: "What comes next (the list), the full text as CLAUDE.md held it on
2026-11-19" for everything below, and the older full copies there for items 1-27. Read an item's full text before
planning it. A new item gets its number and a few lines here; its research goes into a plan under `docs/`.

**Open, parked or on hold**
- 5: the object tool's change A (the image-size label map, `dist/c6map/c/objects.md` §7-§9). Parked.
- 14: upscaling beyond the API upscalers. RTX VSR (local and Comfy Cloud) and the whole picture for local upscale
  recipes shipped in 0.1.42; the in-app ONNX upscaler (U3) and Topaz direct / CLI (U4) are parked.
- 15: Qwen Image Edit 2.1: the local recipes ran live (0.1.45, the Turbo one 0.1.46); the API side is open.
- 16: Oxen.ai: built from the docs, never run (no key).
- 19: 3D layers from AI models (Meshy / Hunyuan 3D / TRELLIS into glb layers). Only listed.
- 21: lens flares (an optional plugin, 7-9 days). No place in the order yet.
- 22: the filter suite (`docs/PLAN_NIK9.md`, `docs/PLAN_NIK9_BUILD.md`): releases 1 to 4 shipped in 0.1.44 to 0.1.46;
  whether the plan's optional sessions were built is not checked against the code.
- 27: groups with their own opacity and blend mode (isolated groups, 7-9 days). Parked, someday maybe.
- 30: Ideogram 4 as an update of its own: Ideogram's own API as a direct adapter, a local recipe on the open weights.
  Not researched in depth.
- 36: the portable zip ships since 0.1.42; **P3, the `portable` gate on the exe, is open** (on the user's word).
- 37: the Realism Pass shipped in 0.1.42. The open reimplementations of the network are **parked until there is a
  cleaner way** (`docs/PLAN_RTX_VSR.md` last sections, read again 2026-11-19).
- 38: new MCP commands: 12 of the 28 candidates shipped in 0.1.42, three more by 0.1.50; **the last 13 built 2026-11-25,
  unreleased** (the user: "All 13 remaining"; `docs/PLAN_MCP_COMMANDS.md` status line): `renderer/commands_info.js` (the
  reads, `import_recipe`), `lut_path` / `plate_path` / `remove_plate` on add_filter / set_filter, `api_size` on
  set_node_params, `renderer/commands_paint.js` (`draw_shape`, `paint_stroke`, `patch_selection`; `patchPlan` in
  `inpaint_ed_heal.js`, `infoRows` in `inpaint_ed_export.js`: shipped editor files, so the node's next build takes them);
  gate steps `item38_reads`, `item38_files`, `item38_paint` (commands), policy checks in `tools/assistant_test.js`.
  Not built: add_text refusing a family not in `list_fonts` (it falls back to a system font, which works).
- 43: relight shipped in 0.1.47, on the surface maps since 0.1.56. **Phase 2 built 2026-11-26, unreleased** (the
  user: "mach weiter" after the recommended picks; commits `1687326e`, `655a1902`, `5e4b6a1a` and the docs after them):
  *Occlusion* (horizon AO, Rust `horizon_ao`, ABI 47; new layers 50, saved ones 0), a gobo *From a layer* (one atlas, the
  AO map and the atlas in one texture `relightAux`: the filter's ten sampler units were full), *Perspective* from MoGe-2's
  point map (new layers on when it is there, saved ones off; the shadows and AO stay on the relief), N3 measured with
  three lights (`docs/measurements/n3_2026-11-26/`); `docs/PLAN_RELIGHT_BUILD.md` §5.12 "Built 2026-11-26". Never judged
  by eye by the user; the five generative routes never ran live. Open: a shadow march in perspective.
- 44: grow the Rust kernels, no rewrite: the kernel update shipped in 0.1.54 (`docs/PLAN_WASM_BUILD.md`). New kernels
  by the same rules: measure first, the JS kernel stays the reference and fallback, one kernel per session.
- 48: Canva Craft as an image model: text to image only, behind OAuth and a preview endpoint that public integrations
  may not use. Not planned.
- 49: CorridorKey 2.0: the route through the user's ComfyUI shipped in 0.1.52. **The in-app route** failed its spike
  (DirectML refuses stage 1, WebGPU misses parity) and is a later update on the user's word
  (`docs/PLAN_CORRIDORKEY.md` §5 "Stop A"). Corridor's word (2026-10-24): free software may implement it; a commercial
  version needs an agreement with them first.
- 52: P-H3-Image shipped in 0.1.52; its live run is on the user's word. The MiniMax H3 Community License excludes the
  EU, the UK, South Korea and the US; the user knows and went ahead, the recipe and the docs carry one plain line.
- 53: Mirage (Cactus Compute) beside SAM2 / SAM3: the spike of 2026-11-16 found only its OCR line boxes useful
  (`docs/research/mirage_spike_2026-11-16/`). **On hold**, stays on this list.
- 55: the ONNX helpers off the main process: U0 and U1 shipped in 0.1.53. Open: U2 and `warmObjects`
  (`docs/PLAN_HELPERS_PROCESS.md` §4, the questions of its §6).
- 64: a harmonization model against colour match: PCT-Net tested, not clearly better
  (`docs/research/harmonize_2026-11-16/`). **On hold**, stays on this list.
- 70: `fitEdges` in Rust (K35). Parked, someday maybe: 15-25 ms to win on a standalone *Match edges*.
- 71: Split into layers shipped in 0.1.54 (`split_layers`, the recipe's chosen provider since 0.1.55), never run live.
  Known limit in `docs/BUGS.md`: the answer is lost when the window goes away during the run.
- 72: Deep paint shipped in 0.1.56 (`docs/PLAN_SURFACE_PAINT.md`), Stay on surface in 0.1.58. Its limits are in
  `docs/BUGS.md` ("Deep paint: small points"; the border as coarse as the 768 px map; only connected parts of a
  surface).
- 73: the rest of the whole-code review of 2026-11-16 (`docs/research/review_fable_2026-11-16/verified.json`): the 3
  musts and the shoulds on data, money and security shipped in 0.1.57, a small package in `electron/**` and
  `recipes/**` in 0.1.58. **2026-11-20, unreleased (commits `4a0a58fd` and the one after it):** 31 more shoulds fixed
  in three packages, the editor's (CHANGELOG "Fixed, from the code review"); found already fixed on checking:
  `depth-map-raw-floats-in-state-json`, `range-add-nothing-matched-bounds-whole-picture`, `glb-edit-locked-kept-control-layer`
  (but the plugin `setPixels`, now done), `box-desc-unknown-or-cased-token-sent-to-api` (main's `clean` refuses since 0.1.58).
  The gates of what they touch passed on both backends; no new test step was written for them. **2026-11-23,
  unreleased:** six more, each with a test that fails without it (CHANGELOG "Fixed, from the code review" of
  0.1.60): the smudge and rotate-handle clicks (`holdUndo`), `selection-from-layer-full-canvas-and-filter-wipe` (bands over
  the layer's box), `select-range-untracked-undo-and-cancel-crash` (`selectRange` a `trackEdit`, `putBackRangeStep`
  decodes a PNG step), `local-generate-new-leaves-boxes-in-old-pixels` (a resize event on the local path; the event's new
  `layers` moves a From box's src with its re-placed reference layer, `boxes_model.js` `layerMoves`, on the API path too),
  `plain-limit-darkens-over-transparency` (premultiplied mix where the alphas differ, shader and CPU) and
  `wrap-points-bilinear-across-mask-zero` (dropped points skipped, strict taps for the slopes). Then
  `distort-warp-mesh-seams-on-half-transparent-pixels`: `inpaint_meshwarp.js` `meshWarp` (every destination pixel
  once, integer edge functions at 1/256 px, a ring one source pixel wide for the rim, trilinear levels from a shrink of
  1.41, the canvas round trip), `applyPending` bakes with it, the preview shows the same bake once no handle is held
  (`pendingPreview`, made in a timeout after the frame; the commit reuses it when made from the same `px`), the drag
  keeps the canvas mesh but through a scratch when the layer is below full opacity or blends (`drawPendingMesh`);
  2048 x 2048 in about 175 ms; `tools/meshwarp_test.js` (gate `meshwarp`) and the editor step
  `distort_and_warp_keep_a_half_transparent_alpha` (the old bake gave alpha up to 220 for 102). The three 15k perf ones
  (2026-11-23, each with gate checks that fail without it; no 15k run measured): `wrap-paint-layer-full-canvas-15k`
  (`wrapPixels` takes `px.bounds()`, kept per pixel version, refuses an empty layer and a box above 36 MP; the deeppaint
  gate), `relight-whole-full-canvas-15k-and-huge` (without detail the read is `sampleRegionSettled` at the send size and
  the answer lands at its own size over the picture; relight gate case u counts the canvases made) and
  `own-pixels-mips-block-main-thread` (`ownPixelsFor` passes the view pass's `screen` / `display`, `filterKey` keys on the
  paint's `chainEpoch` for those, `passStores` primes the paint; the deeppaint gate with the scheduler's budget at 0).
  **The last 3 shoulds (2026-11-25, unreleased):** `untick-row-falls-to-comfy-default` was fixed already in `a64e41f9`
  (0.1.57's CHANGELOG); `fanout-setting-slot-clobbers-targets` as one shared row (the user, 2026-11-25: "One shared
  row"; `host_presets.js` `sharedRows`, the row's `also` keys in `rowValues`, `comfyprompt.rowKey` for the whole picture
  and the ComfyUI upscale; `tools/comfyprompt_test.js`); `flat-psd-extra-channel-as-transparency` built from the spec
  (the user: "Build from the spec", no Photoshop fixture): a negative layer count marks merged transparency, a flat file
  without layer info reads an extra channel as a saved selection when the image resources (1006 / 1045 / 1053) name it
  (`inpaint_layered.js` `namedExtraChannels`, `mergedHasAlpha`; `tools/layered_test.js`). **The 58 nice (2026-11-24, unreleased, five commits from
  `c3cdd607`):** 57 fixed, CHANGELOG "Fixed, from the code review" of 0.1.60; most with a gate check that fails without
  the fix (new: gate `mainunit`, five plain-Node tests of `electron/main`; `tools/surface_test.js` in the `depth` gate);
  light ones without a test: the LaMa kill before spawn, the 256 grants, the MCP launcher's stdout, the film look's
  name, the mask upload, the inline boxes editor, the compositor's evict, the null sampler, the video picker, the open
  into a closed tab, the scope, Florence-2's cancel, the clone source, the plugin chain, the landing counter, the held
  Deep paint pixels, `mean_color`'s strips, the turned tip's reach. The assistant asks more since (a user's 3D object,
  a layer locked by its group). The 58th, `shadow-thin-object-coarsened-away` (2026-11-25, unreleased): the box, the
  foot and the standing columns from each coarse block's most opaque pixel (`coarserCoverage`'s `solid`), the strength
  still the mean, so no darker shadow (gate `shadow`, `tools/shadow_test.js`). **Item 73 is done.**
- 74: an automated tile upscaler / refiner (the user, 2026-11-18, as the answer to issue #14): the picture split into
  overlapping tiles small enough for the model to render at full detail, each refined on its own and put back
  together, one general prompt or one a vision model writes per tile. Pieces that exist: *Each area* (item 54),
  Florence-2's `describe` (item 62), edge fit and colour match per result. Not planned. hwatik's answer
  (2026-11-18): he wants the single click, a brush with a radius, one click on a spot (an eye), redrawn in about 2 s
  with Flux.2 Klein. The user is not keen on that as a tool of its own (2026-11-19): a selection, a prompt and
  Generate do it in three steps today. The reply on #14 is not written yet.
- 75: **Approve everything** for the assistant (the user, 2026-11-20: "der agent fragt zu viel"). **Built
  2026-11-20, unreleased**: a switch beside *Send*, per chat, held in main's memory only (`Assistant.approveAll`,
  `setApproveAll`, IPC `assistant:approveAll`; off after `reset`, `openChat`, a restart). The panel asks once in
  `dialogs.js` `confirm` before it switches on; on, `runCall` skips the ask for every call `policy.decide` answers
  with ask and emits the call as `approved` with the reason and the card; a refusal never reaches that branch.
  Paid or queued runs (`policy.renders`) are counted per turn, `settings.assistant.autoRuns` (30, 0 to 1,000), then
  they ask again. Switching it on answers a waiting question with Allow. Tested with the scripted model
  (`tools/assistant_test.js`, the gate step `approve_everything_asks_once_then_runs_unasked`), never with a real
  model. Not built: levels (only what Ctrl+Z takes back), a default for every chat, a money cap in dollars.
- 76: agent templates (the user, 2026-11-20: "man soll auch agent prompts speichern können als agent templates";
  "das soll aber noch ins release rein"). **Built 2026-11-20 for 0.1.59**: a name and the text only, in
  `settings.assistant.templates` (at most 100, 20,000 characters each; *Delete all assistant data* takes them), the
  list under *Templates* beside *Send* in `renderer/assistant.js` (`cleanTemplates`, a click fills the field, a name
  that exists asks before it replaces, × asks before it deletes); the gate step `templates_save_fill_replace_and_delete`.
  Not built: blanks to fill in, a model or Approve everything per template, shared template files, shipped ones.
- 77: encapsulation of the editor's core (the user, 2026-11-23: "wollen wir das machen ?"), `docs/PLAN_ENCAPSULATION.md`:
  `InpaintEditor` is one class of 775 methods and 362 fields over 38 part files, so every part writes every field. No
  rewrite: one part per session becomes an object the editor owns, behaviour the same, full gates on both backends.
  **Step 1 built 2026-11-23** (unreleased): `renderer/editor/inpaint_history.js` `UndoHistory`, `this.undoHistory`, the
  old names as accessors, no writer of the stacks or the count outside it, `tools/history_test.js`; as built in the
  plan. **The selection built 2026-11-23** (unreleased): `renderer/editor/inpaint_selection.js` `SelectionState`,
  `this.selState` (`selection` is the old canvas accessor), the old names (`sel`, `selectionSeq`, `cachedBounds` ...)
  as accessors, no writer outside it, `tools/selection_state_test.js`; `replace` / `invalidate` bump the counter (on
  purpose, the plan's as built). **The document maps built 2026-11-23** (unreleased): `inpaint_docmaps.js`
  `DocumentMaps`, `this.docMaps`, `maps` / `mapsVersion` / `_mapUndoPending` as accessors, `tools/docmaps_test.js`; the
  wrap links stay in `inpaint_ed_filters.js` (nothing outside writes them). **Relight built 2026-11-23** (unreleased):
  `inpaint_relightstate.js` `RelightState`, `this.relightState` (the map jobs, the march count, the layers a read
  hides: `shown` asks it, `relightWhole` writes no `visible`), map jobs re-read the layer by id after their await
  (`relightLive`), `_relightPending` / `_relightMarches` read-only accessors, `tools/relightstate_test.js`; the layer's
  `_relight` cache stays on the layer. **Step 3 built 2026-11-23**: `tools/host_contract.py` writes
  `types/host_calls.js` (every `host.<member>` of the node-shipped editor modules read through `EditorHost`) and its
  `--check` runs in the `types` gate, `npm run types` and CI; the typedef was silently cut at `refTokens` since 0.1.34
  (an at sign in its text read as a JSDoc tag), now 68 members, no `any` (`Editor`, `EditorLayer`, `unknown`). Item 77
  is done; the accessors of the old names and precise types for the `unknown`s are optional, later.
- 78: Ming Image (the user, 2026-11-26: "schau mal ob wir https://huggingface.co/Comfy-Org/Ming-Image local und comfy
  cloud unterstützen können", then "ok, setze es um"). **Built 2026-11-26, unreleased, not run**: `ming_image_local`
  (Generate new only) and `ming_image_edit_local` (the crop and up to three pictures through `TextEncodeMingImageEdit`)
  on ComfyUI 0.38+ core nodes, `cloud_ming_image` from Comfy's two templates (`tools/cloud_recipes.js` `marks`: the
  edit template's box and Ideogram-JSON prompt builder cut away, no UI graph). Found on the way: `fromWorkflow` lost a
  link through a bypassed node whose input is typed `IMAGE,MASK` (fixed, `recipes_workflow.js`); `comfyrefs.js`
  `ENCODERS` and `loras.js` family `ming_image` (its CLIP type is `qwen_image`). MIT. **Boxes on Comfy Cloud built 2026-11-28,
  unreleased, not run** (`options.boxes: "ming"`, main's `boxes.js` `captionMing`: the caption the templates write,
  `canvas_settings` + `layers` with `cx, cy, w, h`, the prompt as the base layer; New, Text, Keep on an edit; Generate
  new switches the upsampler off while boxes go, the text route's `boxParams` `80:76|switch`; `tools/boxes_test.js`
  6c). **Boxes on the user's ComfyUI built 2026-11-28, unreleased, not run** (app `6b31f74f`): both local recipes
  declare `boxes: { schema: "ming" }` (`pos|text`, `pos|prompt`), a run takes that input from the node's new tail output
  `ming_caption` (`comfyprompt.boxOutputName`, `boxPromptSlot(info, name)`, the refusal names 0.4.2). **The node 0.4.2
  is committed in the clone `dist/node_ming` (`029744d`, on `6371e0c`), not pushed, no release** (on the user's word;
  a push of `pyproject.toml` publishes to the Registry): `boxes_rows.py` `caption_ming` / `ming_output` (`_measure`
  shared with `node_outputs`), held to `tools/boxes_vectors.json`'s `ming` vectors (copied to its `tests/`; `js_fixed3`
  rounds ties up as `toFixed`), `nodes.py` shows Ming's notes when only `ming_caption` is wired (`_linked_outputs`); 77
  Python tests, `node_test` PASS; the clone needs `core.autocrlf true` (F:\canvas's working copies of some font files
  are CRLF). Not built: the local
  prompt upsampler (Qwen3.8 27B), the Design-Layer decomposition (no ComfyUI template), RGBA (ComfyUI decodes RGB).
  `docs/RECIPES.md` has the entries.
- 79: FLUX 3.1 Image (the user, 2026-12-02: "es wird morgen flux image 3.1 released, kannst du es vorbereiten. reines
  api modell.", with BFL's field list). **Built 2026-12-02, unreleased, not run**: `recipes/flux3_1.json` (bfl only,
  `flux-3.1-image`, `options.schema: "flux31"`), the 3.1 branch of `flux3.js` (`isFlux31`, `maskGoes`: the mask beside
  `images` while *Send the mask* is on, 9 pictures with it and 10 without; `match_first_image` on an edit; Mode,
  Grounding auto / force / off; `output_format` png), `tools/flux31_test.js` in the `recipes` gate, docs/RECIPES.md
  "FLUX 3.1 Image". **Checked against BFL's published docs 2026-12-04** (`028c78c7`): 9 counts the crop (the mask is image 10),
  white may change and black is kept, the boxes go in `bounding_boxes` (`boxes.js` `rowsFlux31`), Grounding off by
  default, "No Card Generated" a failure; safety held to 0-4 (schema 0-7, overview 0-4). Open: the docs say a wide grey
  mask band ghosts, Scumble sends the stitch's feathered denoise mask (a harder mask is the user's call). The node
  `DenRakEiw/flux_3_api` 1.1.0 (Flux 3.1 Image, mask, bounding_boxes) pushed 2026-12-04 (`b9e3de8`), Registry Pending. Seen live 2026-12-02 (the
  Renault deck run): a prompt naming the Renault diamond logo came back 422 "Request Moderated", reason "Protected
  Content"; the same zone described as a "diamond-shaped badge" ran.
- 80: Gemini 4 Neon for the assistant (the user, 2026-12-02: "am besten mit gemini neon... haben wir das modell schon ?
  ansonsten für nächstes update hinzufügen",
  https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/guides/gemini-4-neon). **Not in the model list.**
  It ran on 2026-12-02 as a custom row of `settings.llm.models` (`{provider: "gemini", model: "gemini-4-neon",
  assistant: true, vision: true}`) on the user's Google key, in the test profile `dist/live-keys`, driving the Renault
  retouch with Approve everything; the usage note says "no published price for gemini-4-neon". To build: a shipped row
  for Google and OpenRouter (`google/gemini-4-neon`), its price, a check of its tool-call limits against the Gemini
  adapter (`gemini.js`, the smaller cap of `isGemini`). The test profile still had `assistant.maxSteps` 25 from before
  0.1.59 (raised to 100 by hand); a stored value below the new default is kept, so older profiles stop at 25.
- 81: FLUX 3.1 Image on the other hosts (the user, 2026-12-04: "ist flux 3.1 nur über bfl oder auch open router usw
  drin ? wenn nicht dann für nächstes update vormerken"). 0.1.61 ships `recipes/flux3_1.json` with the `bfl` variant
  only. For the next update: read which hosts serve it (as FLUX 3 Image in item 29: Comfy Router, OpenRouter, fal,
  Oxen, WaveSpeed, Comfy Cloud's partner node) and whether each takes the mask and `bounding_boxes`; a host without
  the mask edits the whole crop and the stitch keeps the selection, as FLUX 3 Image does there.
  **Decided for the next update** (the user, 2026-12-10: "im nächsten update auch flux 3.1 über die anderen
  anbieter"), beside item 86 (Ideogram 4.6). **Researched 2026-12-10** (the user: "ok, mach den Plan für Flux 3.1"):
  `docs/PLAN_FLUX31_HOSTS.md`: all seven hosts serve it (Comfy Router `bfl/flux-3.1-image`, OpenRouter, Replicate,
  WaveSpeed, fal, Oxen, Comfy Cloud `Flux31ImageNode`), five take the mask, six take boxes as a field (three shapes);
  steps F1 (Router) to F7 (Comfy Cloud), four questions with defaults; the Router schema saved in
  `tools/refs/comfyrouter/bfl_flux-3.1-image.json`. **All seven built 2026-12-10, unreleased, none run live** (F1 F2 F4 F6
  by a background agent, merged `0044d818`; F5 fal `3d462379`, F3 Replicate `9df77808`, F7 Comfy Cloud `848c89ad`):
  `tools/flux31_hosts_test.js` (172 checks, the `recipes` gate), the as-built notes in the plan's §5. Close the item with
  the release.
- 82: a generic OpenAI-compatible image provider (issue #16, morpheus9393, 2026-12-02; the user, 2026-12-04: "ja,
  vormerken und ihm antworten"). Today `compat.js` refuses images (language models only) and `openai.js` is fixed to
  api.openai.com with multipart. Wanted: a recipe with Base URL, key and model id in Settings; `/images/edits` as JSON
  with the picture as a data URI (multipart as a switch), no `n`, an optional second picture (`image2`);
  `/images/generations` for Generate new; `b64_json` or `url` back. No mask of its own: the whole crop is edited and the
  stitch keeps the selection. Tested against a loopback mock; morpheus9393 offered to test against real endpoints. The
  comment by Webb656 on #16 reads as an ad for one host (not acted on). **Shipped in 0.1.65**, never run against a real
  endpoint; issue #16 is open (closing it is the user's call).
- 83: shortcuts the user can change (the user, 2026-12-08: "nächstes feature evtl möglichkeit manuell die short cuts zu
  ändern"). Not planned. Where the keys live today: 19 menu accelerators in `electron/main/main.js` `buildMenu`, the
  editor's tool and action keys hard-coded in `inpaint_ed_pointer.js` `onKey` (with the AltGr rule), more in panels and
  dialogs; the manual's shortcuts chapter is held to the accelerators by `tools/manual_test.js`. A plan needs: one
  table of actions with default keys that both sides read, a Settings page (record a key, conflicts, reset one or all),
  the tooltips and the manual's chapter showing the user's keys, and the Mac build's Cmd mapping (the friend's
  `inpaint_platform.js` of 2026-12, `dist/mac/mac-0.1.60-vs-v0.1.60.patch`, not merged yet).
  **Step 1 planned 2026-12-08** (the user: "ja" to one table, no new UI, no behaviour change): `docs/PLAN_SHORTCUTS.md`,
  sessions S0 (the friend's Mac changes on main, as his own PR) to S3; decided in its §5 (`,` / `.` as a second
  brush-size key). S1 can go before S0. The Settings page is step 2, later.
- 84: Nano Banana 3 (the user, 2026-12-08, Google's release day: "kannst du alles für das api rezept vorbereiten, es
  kann ja auflösungen bis 8k, masked inpaint usw"). **Built 2026-12-08, unreleased, not run**: `recipes/nano_banana_3.json`
  (Google direct only, `gemini-nano-banana-3`, `options.api: "interactions"`), `gemini.js` `interactionsRun` on Google's
  Interactions API (`POST /v1beta/interactions`, `Api-Revision`, `store: false`, 630 s stall limit): the hard mask
  (crop `base_image`, mask `reference_type: "mask"`, black and white), 13 pictures beside it, Size auto / 1K-8K (auto by
  the selection's own size via the request's new `cropSize`, at most 4K on an edit), Background, Thinking, Google
  Search; `limits` the mask's 512² to 4 MP; `tools/nanobanana3_test.js` in the `recipes` gate; docs/RECIPES.md "Nano
  Banana 3". **Released in 0.1.62 (2026-12-08).** **Comfy Router and Comfy Cloud built the same evening** (the user: "es ist jetzt in comfy cloud und in
  comfyrouter"): `comfyrouter` on `vertexai/gemini-nano-banana-pro-3` (the vertexai dialect, the mask as a picture, a new
  `background` row), `comfycloud` on the partner node `GeminiNanoBanana3` (ComfyUI `401c62fd`; Cloud's live node list did
  not have it yet at 19:48 UTC); no mask on either. fal / OpenRouter / Replicate / WaveSpeed not looked at. **The 8K upscale built the same day**
  (the user: "bau auch das 8K Upscale Rezept"): `recipes/nano_banana_3_upscale.json` (factor fixed, Size 2K / 4K / 8K,
  default 8K), `gemini.js` `upscaleRun` (the picture alone, `image_config.task: "upscale"`; 8K from under the 2K class
  goes through 2K first, two calls). Both paths keep Google's 20 MB inline cap (`fitInline`: opaque pictures as JPEG,
  else refused). Not built: layer decomposition (a *Split into layers* route), segmentation, depth / normal maps,
  layered SVG. **Ran live 2026-12-09** (the user, Google direct, 0.1.62 installed): an edit with the mask, four references
  and two pictures sent as JPEG, 2K, 34 s, a good result. Then a 6.1 MP crop came back 400 "invalid argument" on auto
  (4K) and on 4K picked, and ran on 2K: Google takes 2K at most beside the mask. **Fixed in 0.1.63:** a masked edit
  above 2K renders at 2K and goes through the upsampler to the asked class (`gemini.js` `editSizes`, two billed calls);
  `util.js` `jsonError` adds Google's `details[]` (field violations, reasons) to the message.
- 85: OpenCode Zen for the assistant (a user's request, 2026-12-09: "if you could add opencode api for the assistant";
  the user: "können wir im nächsten update umsetzen"). Today it half works through the compat endpoint
  (`https://opencode.ai/inference/openai/v1`, a custom row in Settings › Language models), unverified. To build: a
  provider "OpenCode Zen" in `electron/main/assistant/providers.js` with one Console key and the four dialects on
  OpenCode's bases (`inference/openai/v1` chat and responses, `inference/anthropic/v1/messages`,
  `inference/google/v1beta/models/<id>`), the model list from `https://opencode.ai/inference/v1/models` mapped to its
  dialect per model (Zen's docs table, read 2026-12-09), the prices from that table. Not possible: the free models
  (OpenCode only) and OpenCode Go (needs `x-opencode-session` and coding-agent traffic; not faked). Tool calling through
  Zen is undocumented: a live run on the user's key settles it.
- 86: Ideogram 4.6 (issue #18, hwatik, 2026-12-10: "Can't wait for Ideogram 4.6 support!"; the user answered on the
  issue "It'll be included in the next update", and here: "nimm es mit auf die liste künftiger updates oder nächstes
  update"). **For the next update.** Not researched yet. Today `recipes/ideogram_4_5.json` (item 31) runs on
  Replicate (`ideogram-ai/ideogram-4-5`, `-precise-edit`), WaveSpeedAI (`ideogram-ai/ideogram-v4.5`, `/edit`) and
  Comfy Router, never run live; Ideogram 4 also has Comfy Cloud (`cloud_ideogram_4.json`) and a local recipe. To read
  first: which hosts serve 4.6 and under which ids, whether it is a new recipe or a variant row of 4.5, its edit and
  mask fields, sizes and the boxes in the prompt (item 28); then close #18 with the release. **Researched 2026-12-10:**
  `docs/PLAN_IDEOGRAM_46.md` (hosts: Ideogram direct, fal, Replicate, Comfy Cloud; steps I1-I5; three questions).
  **I0 built 2026-12-10, unreleased, not run** (the user: "Punkt 86 und den Plan und kann direkt loslegen"):
  `recipes/ideogram_4_6.json` with the Comfy Router variant alone, the default; `comfyrouter.js` `IDEOGRAM_46` /
  `IDEOGRAM_EDITS` (Precise Edit as 4.5's plus `context_window: "auto"` beside a mask), `ideogram46Text` (the asked size
  as an exact WxH, 32 px grid, 16.7 MP, 6:1, very_low at 2K; Background); the edit's `limits.pixels` is 2048 x 2048,
  not the plan's 16.7 MP, since Highres fix Max would make every edit a 4K-billed one (asked: 4K edits on the user's
  word); `tools/ideogram46_test.js` in the `recipes` gate; the comfyrouter gates know a Router default
  (`ROUTER_DEFAULT`) and now list `nano_banana_3` (missing since 0.1.62). **I3, I1, I2, I4 and I6 built 2026-12-10,
  unreleased, none run live** (the user, going to sleep: "kannst du bis zum release selbstständig weitermachen ?"):
  Comfy Cloud `3c5f8a52` (`IdeogramPreciseEditApi` / `IdeogramTextToImageApi`, the size rule shared in
  `providers/ideogram46.js`), fal `c2b770bc`, Replicate `85672945` (`replicate.js` `tieredSize`), Ideogram's own API
  `ad3366f1` (`providers/ideogram.js`, a key row *Ideogram*; synchronous multipart, never retried), and Ideogram 4.6 Dev
  on the user's ComfyUI `0979763e` (`ideogram_4_6_local`, `ideogram_4_6_edit_local` from Comfy's templates, ComfyUI 0.48
  core nodes, `comfyrefs.js` knows `ReferenceMultiLatent` and `Ideogram46MagicPrompt`; the user's ComfyUI is 0.45.2, the
  weights are gated and non-commercial). Edits stay in the 2K class (the plan's default; 4K edits on the user's word).
  `tools/ideogram46_test.js` (the `recipes` gate). As built in the plan's §5. Close #18 with the release.
  `tools/manual_test.js` green again (`a9b110b6`: the Mac menu's `Cmd+,` read as `Ctrl+,`).
- 87: **the board** (the user, 2026-12-11, a brainstorm: an endless black board to arrange images, mark several, use
  them as references for new images and iterate; "send to scumble" for deep edits). **Decided:** integrated, not a
  second app ("scumble ist das main tool das board second / feature"): a window of Scumble, JavaScript / Electron, Rust
  only as wasm kernels (thumbnails, packing); a separate Rust app was weighed and dropped. The window **frameless and
  freely resizable**, always on top optional; a slow cold start is acceptable (no lazy editor needed). Wanted: batch
  runs (N images at once), several images with different prompts, **agentic prompting** (a chat field in the board:
  "erstelle 8 images unterschiedliche posen" -> the assistant writes the prompts, shows the plan and the cost, runs
  them), and **a fresher UI / UX concept** than the editor's. Sketched in chat (not a plan yet): a floating prompt dock
  (reference chips, Prompt / Agent switch, model, count), a context pill over the selection, each batch as a frame
  with stars and "keep stars", a hover card with each picture's origin (prompt, model, seed, parents), Send to Scumble
  with a version stack back on the board, `board_*` MCP commands. To check at the plan: local ComfyUI recipes go
  through the canvas node (`queueGenerate`), so a board run likely needs a hidden temporary document per run; item 60
  (variants) may fold into the board. Open questions: own iteration or also client moodboards (sharing, export);
  video on the board; item 60 folded in or kept apart. **Built on its own branch** (the user, 2026-12-11: "lass es uns
  aber als seperaten branch entwickeln", merged into main "wenn es perfekt ist"): a long-lived branch `board` in its own
  worktree, main goes on with releases meanwhile, main merged into `board` after every release; the board docks on
  through one seam (its own folders `electron/main/board/`, `renderer/board/`, one `install()` call in `main.js`, one
  block in `preload.js`, a menu entry, its commands spread into `COMMANDS`; as the ComfyUI window hangs on today) and a
  switch that keeps it hidden, so the merge touches only those lines. **Next:** the plan `docs/PLAN_BOARD.md` in a Fable session
  (the user's rule: plans with Fable, builds with Opus), starting with a B0 spike (500 images, memory and fps). In public
  texts describe what it does, never another product's name.
- 88: the Mac app outside /Applications (the user's update test, 2026-12-11): from Downloads macOS runs a translocated
  read-only copy and electron-updater fails with "Cannot update while running on a read-only volume". To build: at start
  on macOS, when `app.isInApplicationsFolder()` is false, offer once to move it (`app.moveToApplicationsFolder()`,
  which needs write access to /Applications; without admin rights offer `~/Applications` or explain the drag), and turn
  the updater's read-only error into a plain sentence with the way out. Not built.
- 89: **glow paint**, painted light sources with 2D global illumination (the user, 2026-12-12, a brainstorm from a
  video of `Carcodee/CodeVkEngine`, MIT, its Flat_Renderer: Radiance Cascades over a painted light layer and a PBR
  ground). Today's light brush paints only the mask of one fixed light; here every painted shape (a neon tube, a
  flame, a window) emits light onto the surfaces around it, many emitters at about one cost, soft shadows from the depth
  map, the facing from the surface maps' normals, maybe one bounce (the lit picture fed back as an emitter). Its four
  cascade passes are small GLSL 450 fragment shaders (about 500 lines, prototype quality): portable to WebGL2 with
  their MIT notice kept, or written fresh from the paper with them as the reference. Risks: the cascades assume a flat
  top-down world and a photo has perspective (light must not slip across depth jumps); at 15k it runs at 1-2K and comes
  back through the guided filter. **First a spike** (about 1 day, inferred): one WebGL2 pass at 1024², its ms, and the
  user's eye on a real photo; then the plan (Fable), the build about 5-8 days (inferred). Not planned yet.
- 90: **light rays (god rays) in Relight** (the user, 2026-12-12: "man markiert das fenster oder lichtquelle... setzt
  punkt oder zieht linie und da kommen die godrays raus, dann stellt man winkel ein", several at once). Scumble has no
  rays today (no rays filter, no radial blur; a spot's gobo lights only the patch on the surface). Sketched in chat:
  sources as a point, a line (a window's edge, a door gap) or a shape (a selection or a layer's mask: the window's
  opening, its bars cut dark gaps), each with an angle, a spread (parallel like sun through a window, or fanned), a
  length, strength, Kelvin, softness and broken dusty streaks; the depth map cuts the beam where something stands in
  front; one source may also lay its patch on the floor (a spot with the same shape as gobo). Handles on the Lights
  tool (L). A pass of its own after the relight shader (its ten sampler units are full, `relightAux`), screened over,
  at a reduced size and brought back up at 15k, more sources than `LIGHT_MAX`. MCP and the assistant. About 3-5 days
  (inferred); looks judged by the user's eye. Item 89's glow may feed it later. Not planned yet.
- 91: **Civitai as a provider** (the user, 2026-12-25: "können wir ... die civitai api zum gennerieren nutzen ?", then
  "ja" to an item and a plan). Civitai's Orchestration API (`https://orchestration.civitai.com`, not the read-only site
  API): a Bearer key from the user's account, paid in Buzz (`whatif=true` prices a workflow), submit and poll
  (`POST /v2/consumer/workflows`, `GET .../{id}`; images back as signed URLs with an `nsfwLevel`). Engines: SD1, SDXL,
  Flux 1, Flux 2 (Klein, Dev, Pro, Max), Z-Image, Qwen and more; `editImage` with reference pictures (Klein up to 2,
  Qwen up to 10), `createVariant` with `strength`, pictures as URL or base64; LoRAs by AIR (`urn:air:...` with a
  strength), so any Civitai LoRA without a download. No mask on the Flux 2 / Qwen / SDXL / Z-Image steps (the crop is
  edited whole, the stitch keeps the selection; gpt-image-2 there has `maskImage`); a raw ComfyUI graph only through
  `customComfy`, billed by runtime (not planned). An official MCP at `/mcp/v2` (Bearer only, no OAuth). Read from
  developer.civitai.com 2026-12-25 (the docs, not run). **Planned 2026-12-25:** `docs/PLAN_CIVITAI.md`, sessions C1
  (adapter, key, Klein variant) C2 (the Buzz estimate by `whatif`, ask above a threshold) C3 (job notes, recovery,
  cancel) C4 (Qwen Image Edit 2511, Z-Image) C5 (SDXL hosted) C6 (LoRA rows by AIR or civitai.com URL) C7 (docs);
  nine questions with defaults in its §4 (SFW only, no free tier, blobs), what the docs left open in its §6. For a
  coming update. **C1 built 2026-12-25, unreleased, not run** (the user: "ok, fang mit C1 an"): `providers/civitai.js`,
  the key row *Civitai*, the `civitai` variant of `flux2_klein.json` (9B / 4B, Steps 4, CFG 1), pictures inline as
  data URLs (the blob upload's body is undocumented), `tools/civitai_test.js` in the `recipes` gate; as built in the
  plan's §7. **C2 built 2026-12-25, unreleased, not run** (the Buzz estimate: a whatif under `<id>-q` before every run,
  `providers/costgate.js`, "about N Buzz" in the bar, *Ask above* 100 Buzz in the Civitai key row, the window's own
  question through main's `askForRun` (60 s, Cancel takes it back), refused above the threshold with no window shown,
  not enough Buzz refused; editor step `a_paid_run_above_its_threshold_asks_in_the_window_first`). **C3 built
  2026-12-25, unreleased, not run** (the workflow noted at the submit, kept when the run cannot say how it ended;
  `recoverCloudJobs` sends each note to its provider's `recoverJobs`, `civitai.recoverJobs` reads by id for a week;
  the Cancel's refund line; "Civitai is loading the model" / "waiting for a Civitai worker" in the bar by `noteKey`).
  **C4 built 2026-12-25, unreleased, not run** (`recipes/qwen_image_edit_2511.json`, Civitai alone: sdcpp Qwen 20B,
  the edit on 2511 with nine references, new images on latest; Civitai variants of `z_image_turbo` / `z_image`, Generate
  new only; `options.ecosystem` / `version` / `edit_size`). **C5 built 2026-12-25, unreleased, not run**
  (`recipes/sdxl.json` *SDXL (hosted)*: createVariant of the crop with Strength, createImage, a Checkpoint row by AIR,
  Sampler / Schedule). **C6 built 2026-12-25, unreleased, not run** (LoRA rows by AIR or civitai.com link on all
  five Civitai variants, kept under `<id>@civitai`; `providers/civitai_air.js` resolves through the public site API, no
  key; a base model that does not fit refused before sending; the licence fee beside the estimate). **C7 built
  2026-12-26, unreleased** (the user: "ok, mach mit entwicklung weiter"): the manual chapter *Civitai* (slug `civitai`),
  `docs/BUGS.md` "Civitai: what its documentation left open", `host.civitaiResource` as the renderer's seam, the gate
  step `civitai_rows_by_air_through_the_dialog` (`loras` gate), the plan's §8: the German live-test list (14 steps,
  about 100 Buzz; the first three Klein 4B runs about 8, not the plan's 24-48, which assumed Steps 20). The plan's
  sessions are all built; **the live run is the user's** (key, Buzz, §8), nothing run against Civitai yet.
- Not numbered: **B3, the macOS build** (`docs/PLAN_0_1_24.md`; the user tests on their MacBook, a friend signs and
  releases, memory `scumble-macos-friend`; public since 0.1.64, Apple Silicon only). Linux is built by CI and was never
  run. Types stage 3 (`docs/PLAN_TYPES.md`). A parked idea, not a plan: a mobile companion.

**Shipped** (the release in brackets; what stayed open of an item is in the list above)
- 1-13, 17 (the side panel's width), 18 (the logo; open: the mascot's other poses, the About dialog, the website), 20
  (skins; later on the user's word: a theme editor, light / dark after the OS, density, icon sets), 23, 24 (the
  canvas-only view), 25 (the app's own dialogs, 0.1.36), 26 (`@img1` reference tokens, 0.1.34), FLUX 3 Image (not
  numbered, 0.1.36).
- 28 (boxes in the prompt for FLUX 3 and Ideogram 4, 0.1.37 and 0.1.39), 29 (FLUX 3 on Comfy Router, OpenRouter, fal,
  Oxen, WaveSpeed, 0.1.38 and 0.1.39), 31 (Ideogram 4.5, 0.1.37, never run live), 32 (the update dialog, 0.1.38), 33
  (a colour per box, describing a box on the canvas, 0.1.38), 34 (Generate new with presets and boxes, 0.1.46), 35
  (ComfyUI in a window of Scumble, 0.1.41).
- 39 (the tidier Settings dialog), 40 (the star and share links), 41 (Nano Banana 2.1; its live run is open), all
  0.1.43; 42 (Match edges, built 2026-10-08); 45 (red error lines) and 46 (the logo in Brainfuck), 0.1.48; 47 (MOSS-Image with
  boxes, 0.1.50).
- 50 (LoRAs on the user's ComfyUI and Comfy Cloud, MOSS Image Edit) and 51 (GPT Image 2.6), 0.1.52; 54 (Each area,
  0.1.53; not in the ComfyUI node); 56 (the long files split, 0.1.55; `docs/PLAN_SPLIT.md`).
- 57 (filter sizes follow a resize), 58 (the eyedropper's Size), 59 (smart guides to other layers) and 69
  (`Scumble --run`), 0.1.53; each has unanswered questions for the user.
- 61 (the contact shadow), 62 (Florence-2: layer names and `describe`), 63 (Generate the new border after an extend),
  65 (the scope and the clipping warning on Alt+J), 66 (a node's input as a recipe row from the ComfyUI window), 67
  (the mannequin in the glb plugin), 68 (a frame from a video), all 0.1.57.
- 60 (variants on a result layer and Compare, 0.1.65; `docs/PLAN_VARIANTS.md` §13 "As built" has sessions V0-V6 and
  C; the 15k look in `docs/measurements/variants_2026-12-17/`), Kandinsky ImageSR 2.0 on the user's ComfyUI (not
  numbered, 0.1.65, never run live).

## Gate runner and flakes

`bash tools/run_gates.sh <label> [--strict] [--copy] [--tiles on|off] [--offline] [--exe PATH] <gates...>` starts a fresh instance on
port 9555 with its own profile (with `test_base.png`), runs each gate with a timeout, and writes logs and `summary.txt` under
`dist/gates/gates/<label>/` (or `$SCUMBLE_GATES`). **Never give the runner port 9576** (the `cloudjobs` gate takes it
for its own instances), and no run on 9555 while a hand-test instance of the user's is open there (it closes it). Quick
rounds: `PX_ONLY` for `tools/px_test.js`, `tools/mutation_round.py` (`docs/TESTING.md` "Faster runs without less
coverage"). `tools/close_app.py` closes an instance by its DevTools port
(`SCUMBLE_CDP_PORT`). Gates: `pixels editor composite commands shape brush film glb ailabel size transparent generate log
mcp nodecopy toapis openrouter ark recipes assistant llm export pxjobs upscale layered platform lint types help skins
magnific oxen quit document docux metadata tiff canvasonly clip groups comfyview portable selection limit maps depth maskview edges depthfx grading masks effects mcpb blendmodes relight cloudjobs loras key areas cli helpers deeppaint wrap meshwarp mainunit shadow variants minimax compatimage commands_doc node`, plus `docperf:<W>x<H>` (a .scumble save and open at size), `smoke` (a real Flux run; check `/queue` first, and not while the user needs
ComfyUI), `perf:<W>x<H>`, `exportperf:<W>x<H>[,--filter=film.look]`, `tiffperf:<W>x<H>` (a TIFF export and open at size) and `huge:<W>x<H>` (the 30k gate; it refuses to run
against a connected instance). `quit` and `quit:<W>x<H>` start and close their own instances (port +17): a test that
closes the app must send WM_CLOSE, since a page's `window.close()` skips the window's close event. **`--offline` starts the instance with `--no-comfy`**: it does not connect, so no upload is
forwarded to the user's server. A fresh gate profile otherwise connects to `127.0.0.1:8188`, the user's ComfyUI, and
forwards every upload of every gate to its input folder; use `--offline` for everything but `smoke`. Run a change on both backends (`--tiles on` and `--tiles off`); a release also runs against
`dist/win-unpacked/Scumble.exe` with `--exe`, each run on its own profile. **Both backends side by side:**
`bash tools/run_gates_both.sh <label> [--ports T,C,...] [--lock PATH] [--shards N] --offline <gates>`; `--shards 2` with
four ports runs the `editor` gate as consecutive groups on separate instances (203 -> 130 s for both backends, every step
exactly once, `tools/editor_shards.py`; since 2026-11-08): for iterating only, **the full sequential run before a merge
or a release** (a sharded run misses cumulative effects: memory growth, Chromium's acceleration latch, late caps;
`docs/TESTING.md` "The editor gate in shards").

Known flakes: `docs/TESTING.md` "Known flakes". **Re-run a failing gate before believing it** when its step is listed
there; add a new flake there, with the date and what was ruled out.

## Traps worth keeping

**Chromium, canvas, WebGL**
- Chromium applies `UNPACK_PREMULTIPLY_ALPHA_WEBGL` to `ArrayBufferView` uploads too; set both unpack switches explicitly
  before every typed-array upload, or premultiplied tile bytes get premultiplied twice.
- Once at least 100 `getImageData` calls have disabled acceleration and they reach 95 % of all canvases created, Chromium
  makes every new canvas software; a test with a readback after every step can trip it.
- `globalCompositeOperation` `copy` and `destination-in` apply to the whole canvas; a regional use needs `clip()` first (the
  vanishing-layer bug of 0.1.8).
- `drawImage` with `copy` and image smoothing on changes pixels by up to 2 levels even at the same size and whole offsets
  (a GPU canvas into a CPU one, measured 2026-09-26); `source-over` or smoothing off gives the bytes. `canvasRows` sets
  smoothing off.
- An OffscreenCanvas clips without anti-aliasing; `drawInto` callbacks allow clips on whole pixels only.
- A canvas 65,536 px on a side draws and reads nothing; 65,535 works. The WebGL drawing buffer caps at about 33 MP whatever
  the canvas size says (filters render in tiles for that).
- A sub-rectangle draw from a very large canvas is not cheap (150 band draws from a 15k canvas cost 30× one whole draw);
  bands only pay when each band's source is small too.
- A `CanvasGradient` belongs to the context that made it; a cached one has to be keyed by the context.
- Skia's CPU raster is not exactly translation-invariant; a GPU readback costs whatever is queued before it; Chromium keeps
  small canvases in software, so a buffer that grew onto the GPU differs from an all-GPU canvas by a few levels.
- `requestAnimationFrame` does not fire in a hidden window (`drawSoon()` is rAF-based), and `img.decode()` never resolves
  there; scripted waits use `setTimeout`, image loads wait for `onload`.
- On a `<dialog>` closed by a real Escape Chromium fires `cancel`, not always `close`.
- A `contenteditable="plaintext-only"` element gets no `getTargetRanges()` for deletes (Backspace: `[]`, measured
  2026-09-29): the prompt field computes every delete from its own string. `innerText` breaks lines around flex items and
  absolutely positioned elements (both are blockified): a chip that `innerText` must read as `@img1` is `inline-block`
  with `inline-block` children.
- A popup that opens under a resting pointer gets `pointerenter` / `pointermove` from Chromium's move of no distance
  after the layout (measured 2026-09-29, the @ picker's rows): hover-select on `pointermove` with a non-zero
  `movementX` / `movementY`, or the row under the mouse steals Enter.
- `texSubImage2D` and `readPixels` take a view on a `SharedArrayBuffer` here (Electron's Chromium): no copy between the
  workers' buffer and the GPU (B item 7 part 2). 572 MB go up in 0.1 s and come back in 0.2 s, on the main thread.

**Electron and Windows**
- `session.webRequest` headers reach a page's websocket handshake only when the URL filter names the `ws://` /
  `wss://` origin beside the `http(s)://` one (measured 2026-10-03, Electron 44.2.0; a `login` answer covers the
  websocket by itself). `Menu.setApplicationMenu` puts the menu on every window on Windows and Linux, a `BaseWindow`
  included: a window that must not fire Scumble's accelerators drops it again after every `buildMenu` and sets
  `setIgnoreMenuShortcuts(true)` on its views (`comfyview.js`).
- An occluded window (a gate behind other windows) reports `visibilityState` "hidden" and drops keys sent with
  CDP `Input.dispatchKeyEvent` unless `Emulation.setFocusEmulationEnabled` is on; a key into the editor's page
  reaches no menu accelerator while another Scumble window has the focus.
- electron-updater installs a downloaded update on every normal quit (`autoInstallOnAppQuit`, on by default) and adds
  that quit handler only when a download ends with the switch on: a Skip has to turn it off in main, and a Skip taken
  back has to add the handler (`updater.js` `_applySkip`, 6.8.9).
- Claude Desktop runs a `node` extension server in an Electron UtilityProcess whose `nodeHost.js` replaces
  `process.stdout.write` and `process.stdin` by MessagePort messages and loads the entry with `import()`: a child
  spawned with `stdio: "inherit"` answers nobody, and `require.main === module` is never true (the `.mcpb` starter,
  `docs/PLAN_MCPB.md` §1; measured 2026-10-09).
- In the main process `process.stdin` never emits `data` from a pipe (read fd 0 with `fs.createReadStream`); Electron prints
  a CR LF to stdout before any JS runs (hence the MCP launcher); a window created hidden stays hidden after `show()`,
  `restore()` brings it up.
- Electron has no `window.prompt`; the editor has its own `ask()` modal.
- Only one instance runs per data folder (single-instance lock and named pipe), including headless `--mcp`
  instances; a portable copy has its own data folder, so it runs beside an installed one.
- `npm run dist:store` rewrites `dist/win-unpacked` without `resources\app-update.yml` (`npm run dist` writes it):
  `npm run dist:portable` goes between the two, and refuses a `win-unpacked` without the feed. Git Bash's `tar` is
  GNU tar and writes no zip; `%SystemRoot%\System32\tar.exe -a -c -f x.zip` (bsdtar) does, and Explorer's zip
  handler unpacks it (measured 2026-10-05).
- An unsigned MSIX cannot be installed when it holds an app (0x80073D2B), whatever `-AllowUnsigned` and the
  publisher OID say, and a registered layout refuses that OID (0x80073D2D); a test install is Developer Mode plus
  `Add-AppxPackage -Register` of the unpacked layout with a plain test publisher (`docs/STORE.md`).
- `makeappx.exe` started from electron-builder's cache under `%LOCALAPPDATA%` fails with "side-by-side
  configuration is invalid" (from Node and PowerShell; Git Bash ran it), the same files from `F:` run.
- With `ELECTRON_RUN_AS_NODE` and `-e`, a switch after the code is taken for a Node option ("bad option:
  --mcp"); after `--` it lands in `process.argv[1]`, not `[2]`.
- `mcp_test.py --user-data-dir` must come before `--cmd`, which otherwise takes it for its JSON.
- A test that starts the exe from Python needs its absolute path: `subprocess` with the runner's relative
  `dist/win-unpacked/Scumble.exe` fails with WinError 2 (`docux`, 2026-09-27).

**Comfy SDK (`@comfyorg/sdk`, `docs/PLAN_COMFY_SDK.md` section 6)**
- It is ESM-only and main loads it through `require(esm)`: a release with top-level await breaks that. Pin it exactly
  and check after every upgrade that the packaged exe requires it from inside `app.asar` (S0's check).
- The class client takes its base URL only from `COMFY_BASE_URL`, and its key falls back to `COMFY_API_KEY` (read
  2026-10-18): a shell's value would send the user's key elsewhere. `main.js` clears them at start (`clearEnv`);
  never put a key into `process.env`.
- `comfy.config` (the Router's key and host) is process-global, read per request, and the Router code calls the bare
  global `fetch`: `routerSetup` before every run; tests swap `globalThis.fetch` (restored in `finally`).
- Cloud v2 refuses a reused idempotency key (422 `idempotency_key_reuse`), it never replays: after a lost submit answer
  that 422 means the job exists and its id is lost (stop, never a fresh key). The Router replays the key instead.
- undici drops `Authorization` on a cross-origin redirect (the v2 download's 302 to signed storage, measured S1,
  2026-10-18) and the SDK's bearer goes to its own origin only: a test mock links relative or to
  `https://cloud.comfy.org`.
- After a Cancel `ctx.fetch` refuses every request: the stop needs its own transport (`comfysdk.cancelJob`).
  `job.wait()` throws on any failed status read; asset handles live only in `LoadImage.image`, and a JSON round trip of
  the graph loses them.

**Tooling, shell, git**
- The Bash tool's heredoc breaks on an apostrophe in its text even with a quoted delimiter (`unexpected EOF while looking
  for matching`), and turns `\u0080` in Python source into the character. Write scripts and JS with the Write tool; a
  patch script imports a small `patch(path, [(old, new)])` helper and asserts each `old` occurs once.
- A patch script's `open(p, "w").write(s)` truncates first: when the heredoc turned `\ud800` into a lone surrogate, the
  write failed and left an empty file (an untracked test, 2026-09-29; recovered from a review agent's full Read in its
  transcript). Encode first (`b = s.encode("utf-8")`, then write the bytes), or use the Edit tool.
- The Write tool itself turns `\u0080` in a JS regex into the literal character. Check a written file for non-ASCII
  (`grep -nP "[^\x00-\x7F]"`) when it holds escapes.
- An at sign followed by a word anywhere in a JSDoc block (`@img1` in a `@property`'s description) is a new tag to tsc:
  the `EditorHost` typedef lost its last 18 members that way from 0.1.34 to 2026-11-23, silently. Write no at sign in a
  typedef's text.
- A backtick in a comment inside a GLSL template literal ends the JS string; `node --check` on an ES module file here
  reports nothing, the app reports `Unexpected identifier` at import.
- A Bash-tool heredoc with an unquoted delimiter (`<<EOF`) runs every backtick span in its text as a command; quote it
  (`<<'EOF'`) or use the Write tool. Heredocs also turn `\\n` in Python source into real newlines, and long Python heredocs
  fail to parse: write scripts with the Write tool.
- PowerShell `Set-Content` writes a BOM (electron-builder then refuses `package.json`); edit such files from Python.
- The tools' Python has tifffile without `imagecodecs`: it writes no LZW, PackBits or zstd and cannot pack 1 / 2 / 4
  bits; Pillow writes LZW (`tiff_lzw`) and PackBits, `tools/tiff_fixtures.py` builds the rest by hand.
- Reusing one commit message file gives the next commit the old message.
- `tools/manual_sync.js` has no `--help`: any call copies `docs/MANUAL.md` into `F:\portfolio_web` at once (2026-11-13 it
  copied an unreleased chapter; restored with `git -C F:/portfolio_web checkout -- content/scumble/MANUAL.md`). Run it
  only at a release.
- `git add a b c` stages nothing when one path matches no file (the source of a `git mv`, already staged as the
  rename): the commit then holds only what was staged before (B3's renames without their edits, 2026-10-14). Never
  hide `git add`'s errors (`2>/dev/null`); check `git diff --cached --name-status` before every commit.
- A comment edit in `crates/px/src/*.rs` changes the wasm bytes (panic locations carry line numbers): rebuild with
  `python tools/build_px.py` after any `.rs` edit, then `--check`.
- `editor_test.py`'s steps are Python strings that are not raw: `\\n` in their JS, or `String.fromCharCode(10)`; a
  plain `\n` becomes a newline inside a JS string literal.
- The node's publish action runs on a push only when `pyproject.toml` changes; otherwise
  `gh workflow run publish_action.yml --repo DenRakEiw/ComfyUI-InpaintCanvas --ref master`.
- The Comfy Registry's scan flags a node version for single tokens: 0.4.0 for `.listen(` in `js/prompt_field.js`
  (read as a network socket; the method is `bindEvents()` since). For a flagged version read the reason at
  `https://api.comfy.org/nodes/comfyui-inpaintcanvas/versions?include_status_reason=true` and rename the token.
- A release body with a bare `@img1` makes GitHub list the user `img1` as a contributor: `tools/release_notes.py`
  refuses a section with a bare @token, put it in backticks.
- `tools/run_gates.sh` and the mutation helpers restore only the files they saved; check `git diff --stat` after a mutation
  round.
- A background `grep` loop meant to stop a workflow after a phase does not fire in time; read its journal by hand or give it
  a phase switch in `args`.
- TaskStop on a background `run_gates.sh` chain stops the outer shell only: the runner's `bash.exe`, its `timeout.exe`
  and the gate's `python.exe` go on and keep 9555 busy, and a second run then fails at random (2026-10-14). Stop them by
  command line (`Get-CimInstance Win32_Process` matching `run_gates|_test\.py`), then close the instance.

**Testing and benchmarking**
- References taken with `--update` go stale with every later fix to the same path: run the gate on both backends again
  before the commit. A backend that is off by the same bytes as the other points at the references, not at itself (the
  linear light column, 2026-09-28).
- A mutation that is not run against a fresh instance proves nothing: the renderer caches the ES modules it imported at
  start. Close the app, patch, start again.
- Restart the app before every benchmark or memory run; after several large documents the GL path degrades.
- A "before" row that runs after `mipsSettled()` measures a warm document.
- An A/B that flips between rows compares two pictures; compare bytes in one state, with
  `releaseCaches({ mirrors: true, deep: true })` between the reads.
- A benchmark row only measures what its document exercises (the perf stack always carries a filter layer).
- ComfyUI holding the card changes op rows by 3 to 5×; A/B a suspected regression in the same session, with the card freed
  (`/free` on an empty queue) if possible.
- The layers reach the local store through `ed.syncLayers()`; a test that reloads right after a change calls it first.
- `editor_test.py`'s `window.__t` is 600 × 300 by the time later steps run; call `new_canvas` first.
- A test that sets `layer.blend` or `layer.visible` by hand leaves the composite version where it was, and the wand's
  coarse pass answers from before the change; go through `set_layer` (it calls `touch`).
- Twin cases built from bytes (a mask's multiples of 1/255, premultiplied RGBA) cannot tell one rounding order or
  `/ n` against `* (1 / n)` from another: their f64 sums are exact. Add floats over many decades and alphas near a
  threshold (K4 / K26's mutation rounds, 2026-11-07).
- A WeakRef garbage probe: `deref()` keeps its target alive to the end of the job it runs in, so `gc()` in the same job
  never frees it; await a timer between `gc()` and the next `deref()` (`tools/kernels_release_test.js`).
- Three 8-bit roundings in a blend formula are up to 1.45 levels off and a level from the shader on 29 % of the bytes of
  a half-transparent layer; one rounding of exact products is within 0.5. Measure a kernel against exact floats
  before blaming the other path.
- The renderer keeps its own copy of the settings (`settings` in `shell.js`). A test that calls
  `window.scumble.settings.set()` directly changes the stored file, not the window's view, and a later gate in the
  same instance that reads both (`list_recipes` against `settings.get()`) fails on the difference: the `toapis` gate
  left `gpt_image_2` on toapis and made `openrouter` red on 2026-09-20 when it ran before it. Its cleanup now puts
  every recipe it switched back through `selectRecipe`, so the order no longer matters; a gate that switches
  anything in the window has to do the same.

**Tile engine code**
- A tile's bytes are a view into a SharedArrayBuffer in the app: no `ImageData`, `Blob` or `crypto.subtle` over them
  (`imageDataOf` copies into a scratch), `t.data.buffer` is the 64 MB chunk (use `byteOffset`), and a worker may read a
  tile while this thread writes it: a job's answer counts only if the tile's version is still the one it was made from.
- A worker must never write a tile it was given by slot; it extends or converts a copy.
- Whoever hands tiles to a job holds them until the answer is in (a `clone()` for a file, the scheduler's batch for mips):
  the slot goes back to the arena when the tile object is collected.
- `makeCanvas` and `flattenToCanvas` throw above Chromium's canvas limits since E5. Code that needs the whole picture asks
  `bandPlan` / `readBand` / `readBox`, or a row source (`inpaint_bands.js`).
- A copy-on-write copy that takes the original's chain buffer must take ownership, or the last holder writes into it in place.
- A rebuild that asks for chains and then drops them asks again forever; cells are kept per tile version.
- `frozen` too high only costs a copy; too low writes into a shared tile. A release must never let go of pixels the document
  still holds.
- A second walk of the layer stack (like `passStores` beside `drawLayersInto`) is where this design breaks; keep it next to
  `drawLayer`'s branches.

## How the app is put together

- `electron/main/main.js`: window, `scumble://app/` scheme (renderer files) with
  `scumble://app/comfy/*` proxied to the ComfyUI server by `electron/main/comfy.js`
  (auth headers live there; the websocket too, events are forwarded over IPC).
  Same-origin, so `<img>` from `/comfy/view` never taints a canvas.
- `renderer/editor/`: the editor, edited here since C0 and built into the node by
  `python tools/build_node.py` (then `python tools/node_test.py`, commit both repos;
  `docs/BUILD_NODE.md`). `renderer/editor/host.js` is the app side: `api` (fetchApi, apiURL,
  queuePrompt, events) and `host` (recipe, settings targets, generate, autosave, export); the
  node's `js/host.js` answers the same members, and `build_node.py --check` fails when the
  editor calls one that either host lacks. Never edit the node's generated `js/` files. Since 0.1.56 the node's
  editor is built in a clone and pushed from there; the user's live node folder moves only on the user's word (a write
  there reloads the node in the running ComfyUI).
- **The long files are split since 0.1.55 (item 56, `docs/PLAN_SPLIT.md`).** `inpaint_canvas.js` (about 1,600 lines) keeps
  the class and installs 38 leaves and part classes `inpaint_*.js` / `inpaint_ed_*.js` through one `installParts` list
  (`inpaint_parts.js`); `host.js` (about 300) spreads `host_util.js` and 13 part objects `host_*.js` into `host`;
  `renderer/commands.js` (about 150) spreads `commands_util.js` and seven command groups into `COMMANDS` in key order;
  `electron/main/recipes.js` (about 320) has three CommonJS leaves; `renderer/shell.js` (about 1,800) keeps its state in
  `shellState` and has four section modules that import it back. A split-out module's name starts with its file's
  prefix; a move is proved by `tools/split_check.js` (`--object`, `--back-imports`), a rename by
  `tools/rename_check.js`; tests that read source text find it through `tools/srcfind.js`. Older notes that name a
  line in `inpaint_canvas.js` or `host.js` are stale: grep for the function.
- Recipes are API-format prompts; `host.queueGenerate` injects `canvas_state`,
  `result_source[_local]` and the node params into the canvas node and writes the
  Settings-panel values into the recipe nodes directly (`settings: [{index, node,
  input, label}]`), so `setting_n` outputs are not used.
- State: every tab's `getValue()` JSON in one bundle, autosaved to
  `%APPDATA%/Scumble/autosave.json` and restored at the next start from the local file
  mirror (`%APPDATA%/Scumble/files/`), no server needed. Layer pixels are uploaded like
  in the node (`input/inpaint_canvas`), but the upload lands in the mirror and is
  forwarded; `ensureOnServer` re-uploads before a run.
- `renderer/shell.js`: tab bar, settings dialog (ComfyUI + auth + Test, API keys,
  recipes, helpers, local files), menu commands, restore at start; exports `newDocument`,
  `activate`, `closeDocument`, `openSettings`, `selectRecipe`, `loadRecipes`,
  `importRecipe`, `testConnection`, `connect` for tests (`import("./shell.js")` from
  the console). `window.editor` is always the active tab.
- Helpers in-app: editor → `host.findObjects` / `host.cutoutInApp` / `host.selectPoint`
  (source scaled to 1024² in the renderer) → IPC `helpers:objects|cutout|segment` →
  `electron/main/onnx/index.js` (main's checks) → `helpers.js` `HelperProcess` → the utility process
  `helpers_process.js` → `engine.js` → `sam2.js` / `matting.js` / depth on the `Runtime` (since U1, 2026-11-07; the
  same `engine.js` on main's thread is the fallback) → label map / alpha back, scaled to the image in the renderer.
  LaMa keeps its own process (`lama.js`). Models and folder in `docs/HELPERS.md`.
- Agents: MCP client → `Scumble --mcp` (`electron/main/mcp/server.js`) → `AgentBackend` in
  `main.js` → the running instance over `electron/main/local.js` (named pipe) or the app
  started headless in the same process → `electron/main/bridge.js` (IPC `commands:request` /
  `commands:reply`) → `commands.call` in `renderer/shell.js`. `docs/MCP.md`.
- The assistant: the panel (`renderer/assistant.js`) -> IPC `assistant:*` ->
  `electron/main/assistant/` (the loop, the policy, the four adapters) -> an in-process MCP client
  over `InMemoryTransport` -> the same `createServer` external agents get -> `bridge.js` with
  `meta` (the user-activity wait, the busy check, the turn and its undo step) -> `commands.call`.
  Chats under `<userData>/assistant/`, `docs/ASSISTANT.md`, the plan in `docs/PLAN_ASSISTANT.md`.
- The ComfyUI window (item 35, `docs/PLAN_COMFY_VIEW.md`): `electron/main/comfyview.js` (a `BaseWindow` made at the
  first open: the bar `scumble://app/comfybar.html` with `electron/comfybar_preload.js`, whose `comfyview:*` calls
  main answers for the bar alone, over the page, a `WebContentsView` in `persist:comfyui` with no preload). The
  auth of *Settings › ComfyUI* goes on as headers for the target's origin only; `--no-comfy` shows the start page
  unless a test passes a stub's URL. `tools/cdp.py` skips the bar's target.
- Documents (`.scumble`): `host.saveDocument` / `openDocument` (`renderer/editor/host.js`: `flushEditor` uploads the
  edited layers first, `documentDirty` / `settleKey` keep the "*", `rememberClosed` / `reopenClosed` the closed tabs)
  -> IPC `documents:*` -> `electron/main/documents.js` (a job per request, a lock per path, `idle()` for the quit) ->
  `electron/main/docfile.js` (the stored zip, temp file and rename, the mirror import). `docs/DOCUMENTS.md`.
- Network: `electron/main/curlfetch.js` `install()` (in `main.js` right after the SDK's `clearEnv`) puts a switch in
  place of `globalThis.fetch`: every main-process request that leaves the machine goes through the system's curl
  (`-K -` config on stdin, a body as a 0600 temp file, redirects followed in JS with key headers dropped on a change
  of origin) while `settings.network.curl` is not false and curl is found; loopback, and everything with the setting
  off, stays on Node's fetch. Not through it: the ComfyUI websocket (`ws`), electron-updater (Chromium's stack), the
  renderer. Why (the user, 2026-11-11): Omnicom's company MacBooks block Python requests and let curl through; a
  macOS build does not exist yet (B3), so the Mac side is unverified. Gates hit mocks on loopback: `SCUMBLE_CURL_ALL=1`
  sends those through curl too (`docs/TESTING.md`).
- Provider runs: `host.runProvider` (the recipe resolved to the chosen provider's variant by
  `shell.js`) → `renderer/editor/stitch.js` (crop) → IPC `provider:edit` →
  `electron/main/providers/index.js` picks the adapter and the key (`keys.js`), lays the pictures out with the
  adapter's `layout(req)` and resolves the prompt's markers `{@ref:i}` against it (`providers/refs.js`, item 26) →
  `stitch.js` (composite mask, colour match) → mirror upload → `addResults`. Recipe
  formats in `docs/RECIPES.md`. The prompt's `@img1` tokens follow the reference layers by id
  (`renderer/editor/reftokens.js`, `refsMutated` at every change of the shown references; `docs/PLAN_REFS.md` C2).
  Comfy Cloud and Comfy Router go through Comfy's SDK `@comfyorg/sdk` (0.5.0, pinned exactly), loaded only by
  `electron/main/providers/comfysdk.js` (`cloudClient` with `guarded`, `cancelJob`, `routerSetup`, `errorText`,
  `testBase` / `checkKey`, `clearEnv` at start in `main.js`; `docs/PLAN_COMFY_SDK.md`): `comfycloud.js` `runV2` /
  `finishV2` (the Comfy API v2 by default, `contextFor` sets `ctx.cloudApi`; the legacy `run` behind
  `settings.comfycloud.api` "legacy") and `recoverJobs`, `cloudjobs.js` (`<userData>/cloudjobs.json`, a job's note from
  submit to end), `comfyrouter.js` `send` / `collect` / `sync` on `comfy.models`. A run's live frames go back as IPC
  `provider:progress` (`index.js` `progressSender`, preload `providers.onProgress`, `host.js` `providerProgress` ->
  `RunProgress` `fraction`); a Cancel's words follow `ctx.jobSent` / `jobDone` / `jobEnded` / `cancelAsked`. The window
  asks `provider:recoverCloudJobs` (`shell.js` `recoverCloudResults`) once its documents are back, on
  `provider:cloudJobsChanged` (a run kept its note, a page went away during a run, the window was shown after a skipped
  ask) and every 90 s while jobs are kept; main (`main.js` `askCloudJobs`) reads one ask at a time, skips the jobs in
  flight (`cloudjobs.flying`) and the pictures handed to the page and not acked yet, and nothing while no window is
  shown; the window acks each picture it opened (`provider:ackCloudJob`).

## Working rules

- **Test by risk, not by habit (the user, 2026-09-26: "weniger tests").** The user found the testing too heavy and
  decided three tiers; this overrides the "both backends, mutation round, measurement for everything" habit of the
  sessions before. **Full** (both backends, a mutation round, a 15k measurement where it applies): only what can lose
  or corrupt pixels or data - document save / restore and the `.scumble` format, autosave and quit safety, Rust
  kernels, the compositor (blend modes, clipping, groups), export writers. **Normal** (one gate step per new feature on
  the tiles backend plus the existing gates the change directly touches; the canvas backend only when a pixel path
  changed; no mutation round): tools and features - brushes, heal, remove, liquify, layer UI. **Light** (plain-Node
  tests of request shapes, `lint`, `types`, one look in the app; the user judges looks by eye): skins, providers built
  against docs, docs and the manual. Exe gates once per release, not per package. No screenshot gates for looks.
- Development folder is `F:\canvas`. Scratch files go to the session scratchpad, not here.
- Commit as DenRakEiw: `git -c user.name=DenRakEiw -c user.email=89697885+DenRakEiw@users.noreply.github.com`,
  no Claude trailer in commit messages. Push with `-c credential.helper='!gh auth git-credential'`.
- The user's ComfyUI (port 8188) is a production machine: check `/queue` before
  queueing anything, never restart it unasked, delete own test prompts from the queue.
- Python patch scripts must write with `newline=chr(10)`; a mistyped `newline="\\n"`
  once truncated a 7,000-line file.
- Test with real runs: a dev instance `./node_modules/.bin/electron . --remote-debugging-port=9555
  --user-data-dir=<scratch> --no-comfy` (the Bash tool's `run_in_background`; 9333 is the node's headless tab), then
  `python tools/cdp.py eval|shot|log`, and `SCUMBLE_CDP_PORT=9555 python tools/close_app.py` to close it. Scripted waits
  use `setTimeout`, never `requestAnimationFrame` (it stops in a hidden window). One instance at a time: stop the dev
  instance before starting `dist/win-unpacked/Scumble.exe`. What each test tool covers: `docs/TESTING.md`.
- Answer in German; code, comments and docs in English.
- **No other product's name as the model for a feature** (the user, 2026-09-29: copyright and trademarks) in this file,
  in the blog posts, the CHANGELOG, the manual or the README: describe what the feature does, not whose it resembles.
  The providers and models Scumble runs through keep their names where a text is about running them. Plans and
  research notes under `docs/` may name them (the user: "bei Plan ist es nicht so schlimm, nur nicht auf der Webseite").
