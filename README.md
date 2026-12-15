# Context Tower

**See what goes into your next [Pi](https://github.com/earendil-works/pi) request.** Inspect messages, forget a noisy tool exchange, or summarize earlier turns while keeping your original conversation intact.

![Pi and Context Tower in a sample CSV import session. The selected turn has actions for inspection, protection, forgetting, editing and summarization.](docs/preview.png)

*Pi running in xterm.js with a local test provider. The sidebar estimates token usage from message size, so its percentage can differ from Pi’s footer.*

**F4** opens the tower. **Enter** inspects a block. **Esc** returns to Pi.

[Quick start](#getting-started) · [Keyboard controls](#controls) · [Reading the tower](#reading-the-tower) · [Limitations](#limitations)

**Status:** experimental developer preview. Verified with Pi 1.10.0 in Ubuntu WSL and a local streaming test provider. Hosted providers have not been tested.

## Getting started

Use Node.js 22.19+ on Linux, macOS or Ubuntu under WSL. From the project directory, you can try the standalone preview without Pi or a provider account.

```sh
npm run demo
```

For the full CLI, install Pi if you don't already have it. The launcher uses Pi's bundled UI components, so the checkout needs no local npm dependencies.

```sh
npm install --global @earendil-works/pi-coding-agent@1.10.0
npm start
```

### Install as a Pi package

To load the sidebar automatically in Pi, run this from a local checkout and restart Pi in fullscreen mode.

```sh
pi install .
pi
```

Choose either the installed package or the launcher. Using both can load the extension twice. No npm registry release is required.

### Windows

On Windows, run `pi-tower.cmd` in the project folder or use `npm start`. Both use the Ubuntu WSL distribution. Install Node and Pi inside Ubuntu. The launcher also recognizes a private Node installation in `~/.local/share/context-tower/bin` and Pi in `~/.local/share/context-tower/pi/node_modules/.bin`.

### Using Pi

Type `/login` in Pi if you need to connect a provider. Click a block or press **F4** to manage context. Press **Esc** to return to Pi. Below 90 columns the tower opens full-width on F4.

To work in a different project, run `npm link` once in this checkout, then run `pi-tower` from the project's directory. Pass Pi arguments directly (for example, `pi-tower --continue`). Set `PI_BIN` to override the Pi executable. The launcher loads the extension automatically. Avoid loading another copy.

For just the dashboard with no persistent sidebar, run

```sh
pi -e ./extensions/context-manager.ts
```

Open `/context-tower` (formerly `/context-manager`, still supported) or press Ctrl+Alt+M while idle.

## Controls

Use these controls in the sidebar, dashboard and demo. The Pi prompt keeps its own bindings.

| Key | Action |
| --- | --- |
| Up/Down or k/j | Select a block in the tower or a turn in the dashboard |
| Enter or v | Inspect |
| f twice | Forget the whole turn, including tool calls and results |
| Tab | Switch between Active and Forgotten |
| r twice | Restore the selected forgotten turn |
| p | Protect or unprotect a turn. Protection uses the original messages and suspends edits. |
| e | Edit plain user or tool result text |
| o twice | Restore original text |
| s | Summarize eligible turns through the selection |
| u | Undo the last context change |
| ? | Help |
| Esc | Back or cancel |

The previous x and c bindings still work for Forget and Summarize. Space is also an alias for Forget. The dashboard uses g for Skills, t for Tools, n for Snapshots, b for Remove summary and z for Reset settings. Undo covers the last 50 changes in the current process. Changing skills, tools or snapshots clears undo.

The standalone demo uses an external editor. Press i to simulate a request or q to quit.

## Reading the tower

The colored column fills from the bottom against the model's full context window. The dark area above it represents remaining space. The scale stays fixed when you scroll. Labels move to keep small blocks selectable even when they are too small to color a half-cell. Click a label to select a specific block or click the colored column to select a block at that height. Forgotten turns do not use active space.

The panel flags over-capacity estimates and leaves the chart unfilled when capacity is unknown. P marks protected turns and * marks edited blocks. Locked blocks are read-only. The matching prefix is an estimate. Last cache read comes from provider usage when available.

The ≈ total uses UTF-8 bytes divided by four for plain text, a small per-message allowance, and serialized size for structured data. Image payloads are excluded and the panel labels those totals “text only”. Prefix matching is based on logical block fingerprints, not serialized provider requests. System/tool ordering is a display convention. Cache reuse depends on provider behavior, settings, expiry and other extensions. No cost savings are claimed.

## Implementation

- `src/core.mjs`: non-destructive projection and skill options.
- `src/tower.mjs`: block identity, rendering data, prefix comparison and validated mutations.
- `extensions/context-manager.ts`: Pi lifecycle hooks, dashboard and session persistence.
- `extensions/agent.ts` and `src/panel.mjs` integrate a native Pi TUI component using the same session state and validation as the dashboard.
- `src/session.mjs` records settings changes and rebuilds the active branch.
- `bin/`: launcher and terminal renderer, including a synthetic demo.

Both the sidebar and dashboard use the same validation path for context changes. Forget and Protect operate on whole historical turns to preserve tool-call/result pairs. Only plain-text user messages and tool results can be edited. The latest turn, ambiguous exchanges and protected turns are locked. Original history is not rewritten.

## Upgrading from 0.2

Version 0.3 reads existing session settings and snapshots. New entries store changes under `context-tower/v2`. Named snapshots mark positions in the branch history. Earlier versions cannot read new changes. Existing history stays on disk and is never rewritten. Native Pi compaction clears in-memory undo and drops unavailable targets from active settings. A warning identifies missing protected turns.

The native panel replaces the legacy socket connection. The standalone demo still works without Pi.

## Limitations

- Compaction is a reversible request-time projection, not native Pi compaction. Its draft uses excerpts, not an LLM. Applying another compaction replaces the previous boundary. Restoring a turn can duplicate material in a retained summary. Native compaction can remove previously protected or forgotten turns from the projection and may summarize forgotten content. The extension cannot recover those entries yet.
- Skill controls require Pi's structured prompt options. Off removes discovery metadata and the extension's own loaded text, not historical copies or filesystem access. Tool selection changes declarations, not permissions. Other extensions may override settings. Loaded skills are read from registered paths (up to 256 KiB).
- Snapshots restore context settings only, not files, executed commands or the native session tree. The sidebar samples streaming updates about every 120 ms. Mouse selection requires a terminal that forwards SGR mouse events.
- No external telemetry is added. Session settings and summaries are stored unencrypted in local, append-only Pi history. The native panel runs in process. The standalone demo uses temporary editor files that may survive a crash. Forgetting context is not an access-control or secret-erasure mechanism.
- The layout adapter reads Pi 1.10’s internal `layoutRoot` to wrap its existing transcript. If that changes, use `/context-manager` while the adapter is updated.

## Verification

Run `npm test` for projection, tool integrity, cache prediction, panel interaction and lifecycle tests. The unit tests also run on Windows.

Before relying on the extension, try a disposable Pi session:

1. Launch the CLI, send several harmless prompts, and check that the tower updates.
2. Forget an older turn, inspect the next outgoing model request locally, then restore it. Confirm the CLI transcript is unchanged.
3. Protect, edit, summarize and undo; check that the latest turn and active generation are protected.
4. Resume the session, change models and trigger native compaction. Verify persistence, cache reporting and warnings.

Pi API reference: https://github.com/earendil-works/pi/tree/main/packages/coding-agent/docs

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) for local checks and compatibility notes. Released under the [MIT License](LICENSE).
