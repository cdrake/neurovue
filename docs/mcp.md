# AI agents (MCP) — how NeuroVue and NiiVue share one server

NeuroVue runs one [MCP](https://modelcontextprotocol.io) server with two sets
of tools: NiiVue's and NeuroVue's. Each repo maintains its own half, and the
app puts them together at runtime. For setup and the tool list, see the
README's "AI agents (MCP)" section.

## The pieces

```
AI agent (Claude Code, …)
   │  MCP over HTTP: http://127.0.0.1:4242/mcp
   ▼
agent server, inside the app (mcp-server/main.ts on QuickJS)
   │  buildServer() and Bridge from @niivue/nv-mcp/server
   │    ├─ NiiVue core tools (load_volume, where_am_i, …)     ← niivue repo
   │    └─ extension "neurovue" (open_path, load_tracts, …)   ← this repo
   │
   │  WebSocket: ws://127.0.0.1:4242/app, one connection per window
   ├──────────────────┬──────────────────┐
   ▼                  ▼                  ▼
window "main"     window "a1b2c3d4"     …          each window is one nv-mcp tab
   AgentClient: NiiVue core handlers + NeuroVue handlers
   │  Tauri invoke, for anything that touches the disk
   ▼
Rust host: agent_resolve_path, file reads, volumetric server
```

## What NiiVue provides

`@niivue/nv-mcp` is maintained in the niivue repo and has two sides.

- **The server side** (`@niivue/nv-mcp/server`):
  - `buildServer()` makes the MCP server and registers the core tools. They
    drive any NiiVue view: loading, colormaps, crosshair, clipping, meshes,
    screenshots and so on.
  - A **`Bridge`** keeps track of the browser windows that connect. Each connection
    is a **tab** with an id, and every tool takes an optional `tab` argument
    to choose which window it acts on.
  - Apps add tools of their own through an **`Extension`**. An extension gets
    `context.answer(method, params, { tab })`, which sends the call to the
    chosen tab and turns the window's reply into an MCP result.
- **The browser side** (`@niivue/nv-mcp/browser`):
  - `AgentClient` connects a page to the bridge.
  - `coreHandlers({ view })` answers the core tools against a NiiVue
    instance.
  - `sceneState()` reports what the window is showing.

Any NiiVue-based app gets the whole core toolset by hosting the server and
attaching a client.

## What NeuroVue adds

- **`mcp-server/`**:
  - `server.ts` defines one extension named `neurovue`, and `main.ts` passes it
    to `buildServer()`. `quickjs.ts` supplies the few browser functions that
    QuickJS lacks.
  - `bun run build-mcp-server` bundles it into one script,
    `src-tauri/binaries/neurovue-mcp.js`, which is compiled into the app. Bun is
    only a build tool here; the app doesn't ship it.
- **`src-tauri/src/mcp_server.rs`**:
  - Runs that script on [QuickJS](https://github.com/quickjs-ng/quickjs) (through
    `rquickjs`), on a thread of the app, only while View → Allow AI Agents is on.
  - Owns the listener on 127.0.0.1: `/mcp` for agents and `/app` for NeuroVue's
    windows. It refuses `/mcp` calls that come from a web page.
  - Each call gets one JSON answer. There is no progress stream, a client's
    cancel has no effect, and several calls in one request are refused.
- **Tool definitions as NeuroFlow documents**:
  - Each NeuroVue tool is a JSON document in `mcp-server/tools/*.neuroflow.json`.
  - `mcp-server/neuroflow.ts` turns each document into an MCP tool using the
    [NeuroFlow](https://github.com/cdrake/neuroflow-spec) rules (RFC 0009 for
    the MCP binding, RFC 0011 for agent usage):
    - the name, title and hints come from the `neuroflow/mcp` block;
    - every input carries its `x-neuroflow-type`;
    - the description gets "Use when / Avoid when / Requires / Effects" sections;
    - a known failure comes back with its remedy, in the reply text and in
      `structuredContent.remedy`.
  - The server doesn't advertise `com.niivue/neuroflow`, because NeuroVue has
    no `neuroflow_list`/`describe`/`run` tools.
- **`src/hooks/useAgentClient.ts`** (the window side):
  - Every window creates one `AgentClient` whose handlers are NiiVue's
    `coreHandlers` plus `neurovue.*` handlers.
  - The `neurovue.*` handlers call into the app itself, for example opening a
    dataset, adding an overlay or loading meshes.
  - NeuroVue makes a new viewer whenever the dataset or its layers change, so
    the hook sends each core call to the viewer shown at the time.
  - `save` opens the save dialog, because the Mac webview drops downloads. It
    answers with the path, or says the dialog is still open after 10 s.
- **The Rust host (`src-tauri/src/mcp.rs`)**:
  - Starts and stops the server, and saves the on/off setting in `mcp.json`.
  - `open_window` opens a new window that connects as a new tab, and
    `focus_window` brings a window to the front. `use_tab` only picks the tab
    later calls go to; it doesn't raise the window, and `screenshot` refuses
    a hidden one.
  - It is also the **security gate**: every path from an agent goes through
    `agent_resolve_path`. The path must be absolute and, after symlinks are
    resolved, must fall inside an allowed root: `roots` in `mcp.json`, set
    with View ▸ Agent Folders…, or the home folder when none are set
    (NeuroFlow RFC 0009 §5.4). The Mac App Store edition has no default folder,
    because its sandbox shows it only what the person picks. Paths the person
    picks in the native dialogs skip this check.
  - Store builds turn it on with the `agents` Cargo feature. The Mac App Store
    build has it only since the server moved to QuickJS: App Review rejected the
    earlier Bun program for linking the system ICU, a non-public API (guideline
    2.5.1), and `scripts/build-mas.sh` now fails if any program links it.

## How a call flows

Take `open_path { tab: "a1b2c3d4", path: "/Users/…/sub-01" }`:

1. The agent sends the call to the server.
2. The `neurovue` extension calls
   `context.answer('neurovue.open_path', { path }, { tab })`, and the bridge
   sends it to that window over its WebSocket.
3. The window's handler asks Rust to check the path, then opens it the way
   File → Open would.
4. The reply travels back up. If it's an error the document knows, it carries
   the remedy.

A core tool such as `set_colormap` follows the same route but ends in NiiVue's
own handler.

## Why it's split this way

- NiiVue's tools evolve in the niivue repo and arrive here as a version bump of
  `@niivue/nv-mcp`; NeuroVue never forks them. Bump `@niivue/niivue` and
  `@niivue/uikit` to the versions nv-mcp names as its peers.
- NeuroVue's tools, its disk access and its security rules stay in NeuroVue.
  Nothing app-specific leaks into NiiVue.
- One server drives many windows, each with its own dataset, through tab ids.
- Another NiiVue app can reuse the pattern: host the server, add its own
  extension and attach a client.

## Adding a NeuroVue tool

1. Write `mcp-server/tools/<slug>.neuroflow.json`: an `org.neurovue/<slug>`
   id, typed inputs, a `neuroflow/mcp` block, and a `neuroflow/usage` block
   with known failures.
2. Import it in `mcp-server/neuroflow.ts` (`DOCUMENTS`) and add a
   `register(...)` call in `mcp-server/server.ts` that forwards to a
   `neurovue.*` method.
3. Handle that method in `src/hooks/useAgentClient.ts`, and send any disk path
   through `agentPath` so the host checks it.
4. Check the document with neuroflow-spec's validator. CI doesn't run it yet.

## Running NeuroFlow pipelines

The desktop app can run NeuroFlow tools and workflows on a dataset through a
locally installed `neuroflow-mcp`. Nothing is bundled.

- **Settings**: `neuroflow.json` in the app config dir, next to `mcp.json`. The
  app writes a template on first launch. `~` expands to the home folder.
  - `binary`: path to `neuroflow-mcp` (required; Pipelines shows a setup
    screen with "Reveal settings file" until it exists).
  - `registries`: folders of tool/workflow documents, e.g. NeuroFlow's
    `gallery`.
  - `spec`: path to a neuroflow-spec checkout.
  - `interpreters`: name → executable, e.g. `node`, `python3`.
- **Data roots**: `--data-root` is passed once per entry in `mcp.json`'s
  `roots` (home folder when unset), so agents and pipelines see the same
  folders. A target outside them is rejected before it runs.
- **Changing settings**: View ▸ Agent Folders… restarts the agent server
  itself. Hand edits to `mcp.json` roots or `neuroflow.json` take
  effect after Restart in the Pipelines view (or relaunching the app).
- **Run records**: `~/.neuroflow/runs/<runId>/` (`run.json`, params, logs).
- **Pipelines view**: the Dataset | Pipelines switch at the top of the left
  pane (or View ▸ Pipelines). The pipeline's input type picks the target:
  a `neuro:bids-dataset` input runs once on the dataset root; a `neuro:volume`
  or `neuro:label-map` input runs once per filtered volume, or only the
  selected one with "Selected only" (Operations ▸ "Run pipeline on this
  volume…" turns it on).
- **Batches** run one at a time (`neuroflow-mcp` handles requests in order).
  A failed row doesn't stop the rest; Cancel batch cancels the running row and
  the queued ones. Mask (`neuro:mask`, solid red) and label-map NIfTI outputs
  of a single run, or of the row for the shown volume, load as overlays under
  a "Run: …" header in Layers; Show on another row swaps them. Other outputs,
  including intensity volumes, get a Reveal button.
- **Agents**: `list_pipelines`, `run_pipeline` and `pipeline_status` drive the
  same view, and the window shows it while they do. `run_pipeline` targets the
  selected volume (or `target: "filtered"` for every filtered one), fills the
  target input itself, and waits up to 15 minutes, reporting progress, before
  returning each row's status and output paths. One batch runs at a time; a
  run still going after the wait is followed with `pipeline_status`.
- **Desktop only**: none of this exists on iOS.

## Platform notes

- **macOS, Windows and Linux**: the server is part of the app's own program.
- **iOS**: there is no agent server.
- **Hidden windows**: WebKit would pause a covered or hidden window, which
  would then stop answering, so background throttling is off. nv-mcp's
  screenshot tool still refuses while a window is hidden.
