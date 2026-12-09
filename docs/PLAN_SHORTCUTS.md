# Plan: one table of shortcuts (item 83, step 1)

The user, 2026-12-08: item 83 (shortcuts the user can change) makes sense later; step 1 now, together with the macOS
build: every shortcut in one central table, **no new UI, no behaviour change**. In one sentence: every key does what
it does today; on a Mac, Cmd stands for Ctrl and Option for Alt, from the same table.

Not in this plan: the Settings page to change keys (item 83 step 2, later, once someone asks or the Mac build is out).

## 1. Where the keys are today (read 2026-12-08)

- **The menu**: 19 accelerators in `electron/main/main.js` `buildMenu` (`CmdOrCtrl+T/O/S/W`, `Ctrl+Tab`, `F1`, `Tab`,
  `Alt+J`, ...). The manual's chapter "Keyboard shortcuts" is held to them by `tools/manual_test.js` (line 86).
  Plugin actions bring their own accelerators (`renderer/plugins.js`, `pluginActions` in main).
- **The editor**: `renderer/editor/inpaint_ed_pointer.js` `onKey`, one chain of about 65 bindings: the Ctrl chords
  (undo, redo, deselect, invert, copy / cut / paste, group, duplicate, merge, layer up / down, upsample, export ...),
  Shift letters (polygon, ellipse, text, fill), the one-letter tools (B R L W O D Q P E S J G Y T C H I X), view keys
  (F, 1, 4 / 5 / 6, `\` held, Space held), Enter / Escape / Delete / arrows by context (a pending transform, a polygon,
  the canvas frame). The AltGr rule sits at its top: on Windows AltGr arrives as Ctrl+Alt, and a German keyboard types
  `[ ] \ @` with it, so such a key is its character, never a Ctrl chord.
- **The shell**: `renderer/shell.js` near 1259 (Ctrl+S, Ctrl+Shift+S, Ctrl+Shift+E while the menu does not reach the
  page) and near 1403 (Tab and Escape for Canvas only).
- **Fields and dialogs**: about 20 more files answer Enter / Escape inside their own fields (the prompt's Ctrl+Enter
  and Ctrl+U in `inpaint_modal.js` 993-995, the layer rename, the segment field, dialogs, the assistant). These are
  field behaviour, not shortcuts, and stay where they are; the prompt's two chords read the table.
- **Mouse modifiers**: Ctrl+click (pick the layer), Ctrl+drag (square marquee, straighten), Ctrl+drop (replace the
  base), Shift / Alt for add / subtract. The friend's Mac build (below) maps these to Cmd.

## 2. The friend's Mac changes come first

The signed test build of 2026-12 (`dist/mac/mac-0.1.60-vs-v0.1.60.patch`, 17 files against v0.1.60) adds
`renderer/editor/inpaint_platform.js` (`isMac`, `primaryModifier(e)`, `secondaryClick(e)`, `shortcutLabel(text)`,
`installShortcutTitles(root)`) and uses it in nine editor files, plus the Mac menu, Finder's open-file, the socket path
and the ONNX arena. This plan builds on `inpaint_platform.js` rather than beside it, so his changes land on `main`
first (S0), as his own commits.

## 3. The table

`renderer/editor/inpaint_keys.js` (an editor module, so the ComfyUI node gets it with the next node build):

```js
// one row per action; "Mod" is Cmd on a Mac and Ctrl elsewhere, "Alt" is Option on a Mac
export const KEYS = [
  { id: "edit.undo",      keys: ["Mod+Z"],             group: "Layers and editing", label: "Undo" },
  { id: "edit.redo",      keys: ["Mod+Shift+Z", "Mod+Y"], group: "Layers and editing", label: "Redo" },
  { id: "tool.brushSel",  keys: ["B"],                 group: "Tools", label: "Selection brush" },
  { id: "view.peek",      keys: ["\\"], hold: true,    group: "View",  label: "Peek at the base picture" },
  { id: "app.newTab",     keys: ["Mod+T"], menu: true, group: "App",   label: "New tab" },
  ...
];
export function match(e)          // -> the action id for a keydown, or null (with the AltGr rule)
export function label(id)         // -> "Ctrl+Shift+Z", on a Mac "Cmd+Shift+Z"
export function accelerator(id)   // -> Electron's "CmdOrCtrl+Shift+Z" for the menu
```

- `match` compares the exact modifier set, so the order of the old chain (Ctrl+Shift+X before Ctrl+X) no longer
  matters. A row says whether it matches `e.key` (letters, brackets, as today) or `e.code` (Alt+J and Ctrl+Alt+G use
  the code today, because Option / AltGr change the character).
- `onKey` keeps every context condition (a pending transform takes Enter first, Delete with or without a selection,
  the gesture guard): only "which key is this" moves to the table, "what happens now" stays in the code.
- **The menu** gets its accelerators from the table: the renderer sends `accelerator(id)` for the `menu: true` rows
  the way it already sends `pluginActions`, and main keeps today's literals as the fallback until they arrive. To
  decide in S1: whether main `require`s the module directly instead (it loads the Comfy SDK through `require(esm)`
  already; the editor folder is plain ES modules without top-level await).
- **Labels**: tooltips, the status hints and the bottom bar take their key text from `label(id)`;
  `shortcutLabel` stays for free text.
- **The manual**: `tools/manual_test.js` checks the chapter's rows against the table instead of against main's
  literals (every row of the table in the chapter, no key in the chapter that is not in the table).

## 4. Sessions

| | What | Test |
|---|---|---|
| S0 | The friend's Mac changes on `main` (§2), rebased onto 0.1.61 | `lint`, `types`, editor gate (tiles), `mcp`, `cli` (the pipe name changes with his `socketPath`) |
| S1 | `inpaint_keys.js` with every row of §1, `match` / `label` / `accelerator`, a plain-Node test of `match` (every row, the AltGr cases, Mac and not Mac) | the new test |
| S2 | `onKey` and the shell's handlers read the table; the menu's accelerators come from it | a new editor gate step that presses every row's key and checks its action ran; the editor gate on tiles |
| S3 | Labels, tooltips and the manual check from the table | `manual_test`, a look in the app |

Tier: **normal** (tools and UI, no pixels or data): one gate step per change on the tiles backend, no mutation round.
The node build follows with the next node version, not before.

## 5. Decided (the user, 2026-12-08)

1. **The friend's changes come as his own pull request** against `main` (0.1.61), his name on his commits. S0 waits
   for it; S1 (the table and its test) does not touch his files and may be built before.
2. **A second key for the brush size:** `,` smaller and `.` larger, beside `[` / `]` (a German keyboard types the
   brackets with AltGr). Both are free in the editor today (`Mod+,` is Settings). Built in S2, in the table, the
   manual's chapter and the tool hints.
3. **Plugin keys stay outside the table** in step 1 (the user's "ok" to the question).
