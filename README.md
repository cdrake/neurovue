# NeuroVue

NeuroVue is a lightweight viewer app for neuroimaging workflow previews. It is
modeled on the OSD volume desktop and the IIIF volumetric server, but the app
shell and local data server are Rust/Tauri.

The intended split is:

- Rust local server: IIIF desktop manifests, volume metadata, raw NIfTI bytes,
  session patch files, and future OME-Zarr/tract/mesh routes.
- Web viewer: OSD-style dataset browsing plus NiiVue WebGPU/WebGL rendering.
  Surface meshes (GIfTI, MZ3, OBJ, STL, FreeSurfer, …) open with File → Open
  Mesh, alone or over a volume; the host reads their bytes and NiiVue parses
  them, so they skip the local server. FreeSurfer curvature, thickness,
  annotation and label files go on the surface of their hemisphere; Add layer
  on a mesh takes any per-vertex file.
  Open File, Load overlay and dropping files on a window take the other volume
  formats NiiVue reads (MGZ, NRRD, AFNI, ...), converted to NIfTI in the cache;
  the controls sheet (`?`) lists every type. A folder of DICOM opens the same
  way: dcm2niix (WebAssembly, in a worker) converts each series on this device.
  FreeSurfer segmentations (aseg, aparc+aseg) draw in FreeSurfer's label colors.
  Dropped meshes go over the shown volume, and a window already showing a dataset opens new ones in
  a new window.
- Tauri wrapper: native file access, session lifecycle, and app windows.

## Development

Needs [Bun](https://bun.sh) (version in `.bun-version`), a Rust toolchain and
the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
bun install
bun run tauri:dev     # desktop app with live reload
bun run tauri:build   # release installers for this OS
bun run lint          # biome
bun run typecheck
```

`@niivue/niivue` and `@niivue/uikit` come from npm. To try unreleased NiiVue
changes, `bun link` a local checkout of [niivue/mono](https://github.com/niivue/mono)
packages.

`tauri dev` and `tauri build` prepare a Tauri sidecar for
`niimath` by downloading the `rordenlab/niimath` release pinned as
`NIIMATH_RELEASE_TAG` in `.github/workflows/build.yml`. To download it again, run:

```sh
bun run ensure-niimath --force
```

### macOS release build

`bun run tauri:build:mac` builds a universal (Apple silicon + Intel) app and
`.dmg`. Run `rustup target add x86_64-apple-darwin` once first. Signing and
notarization come from the environment, so nothing personal lives in the repo:

```sh
export APPLE_SIGNING_IDENTITY="Developer ID Application: <Name> (<TEAMID>)"
# Notarization (optional; skipped with a warning when unset), either:
export APPLE_ID=... APPLE_PASSWORD=<app-specific password> APPLE_TEAM_ID=<TEAMID>
# or an App Store Connect API key:
export APPLE_API_KEY=... APPLE_API_ISSUER=... APPLE_API_KEY_PATH=...
bun run tauri:build:mac
```

Output lands in `src-tauri/target/universal-apple-darwin/release/bundle/`.
Without notarization, Gatekeeper blocks the app on other Macs.

Tauri can't use a `notarytool` keychain profile, so with one you notarize after
the build instead. Store the profile once (it prompts for an app-specific
password from account.apple.com and keeps it in your keychain):

```sh
xcrun notarytool store-credentials <profile> --apple-id <apple-id> --team-id <TEAMID>
```

Then, for each release, after the signed build:

```sh
scripts/notarize-mac.sh <profile>  # staples the .app, rebuilds the .dmg around it, staples that
```

### Checking a PR on macOS

GitHub's hosted Macs are often unavailable, so CI doesn't build on macOS. From a
checkout on a Mac, with `gh` signed in and rustup installed:

```sh
bun .github/scripts/local-macos.ts <pr-number>
```

It builds the PR's latest commit, runs the Rust tests and posts the result on the
PR as `local-macos`. Run it again after each push. Without a Mac at hand, run the
`Build` workflow on the PR's branch with **macos** ticked:
`gh workflow run build.yml --ref <branch> -f macos=true`.

### Finder Quick Look

The macOS app ships two Quick Look extensions (`src-tauri/quicklook/`). One is
a Space-bar preview showing the axial, coronal and sagittal mid-slices plus a
header summary. The other draws Finder icon thumbnails from the axial mid-slice.
Both work on `.nii` and `.nii.gz` (NIfTI-1 and NIfTI-2) and read only the first
volume's three mid-planes, so large files preview quickly.

- `bun run build-quicklook` compiles them with `swiftc` into
  `src-tauri/target/quicklook/`. `tauri build` runs this automatically on macOS
  (`tauri.macos.conf.json`) and copies them into `Contents/PlugIns/`. They are
  signed with `APPLE_SIGNING_IDENTITY` when it's set, and ad hoc otherwise.
- `tauri dev` doesn't load them. Build the app, then launch it once (or copy it
  to /Applications) so macOS registers the extensions.
- macOS keys file types on the last extension only, so `.nii.gz` arrives as
  generic gzip. The extensions claim gzip, check the header, and decline
  anything that isn't NIfTI.
- To test from a terminal:

  ```sh
  qlmanage -r                                   # reset the Quick Look cache
  qlmanage -x -t -s 256 -o /tmp/thumbs file.nii.gz
  /usr/bin/log stream --predicate 'subsystem == "org.neurovue.app.quicklook"' --level debug
  ```

### iOS (TestFlight)

```sh
rustup target add aarch64-apple-ios
rustup component add llvm-tools   # needed with Xcode 27, see below
APPLE_DEVELOPMENT_TEAM=<TEAMID> bunx tauri ios build --export-method app-store-connect
```

Sign in to your Apple ID in Xcode → Settings → Accounts first: automatic
signing creates the App Store profile. The build writes
`src-tauri/gen/apple/build/arm64/NeuroVue.ipa` and an `.xcarchive` beside it.
Open the archive in Xcode's Organizer and choose Distribute App → TestFlight to
upload it. Raise `bundle.iOS.bundleVersion` in `tauri.conf.json` (an integer
build number, at most three dot-separated parts) for every upload.

iPhone and iPad are both targets (`TARGETED_DEVICE_FAMILY` 1,2). iOS plist keys
live in `src-tauri/Info.ios.plist`, not in `gen/apple`. Files are protected with
`NSFileProtectionComplete`, the class the provisioning profile requires;
`CompleteUnlessOpen` needs a portal change. Extracted bundles live in the cache
and send, receive and bundle export run as background tasks.

Receiving from a Mac is opt-in: nothing listens, and there is no Local Network
prompt, until you choose Receive from a Mac on Welcome or open Share. A
`receive-enabled` marker in the data root remembers it. Transfers are encrypted
(TLS 1.3), and each send shows the same 6-digit code on both ends: accept only
when they match. Sending needs macOS and iOS for now.

App Store blockers: privacy policy and support URLs (#80); a Mac App Store build
(#93: sandbox, security-scoped bookmarks, helpers) is unresolved. macOS ships as
a Developer ID DMG.

Xcode 27's SwiftPM hides the Swift functions Tauri's Rust code calls. swift-rs
1.0.9+ makes them public again with rustup's `llvm-objcopy`; without
`llvm-tools` the link fails with undefined `_register_plugin` and similar.

### Linux and Windows

Tauri doesn't cross-compile installers, so each OS builds on its own machine:
macOS on a Mac (see [Checking a PR on macOS](#checking-a-pr-on-macos)), the
others on GitHub's runners.
The `Build` workflow (`.github/workflows/build.yml`) builds unsigned installers
on Linux (.deb, .rpm) and Windows (.msi, NSIS .exe), and runs lint, typecheck
and the Rust tests. It runs on pushes and PRs to `main` and can also be run
manually. Download the installers from the run's artifacts.

### apt and snap

People install NeuroVue on x86_64 Ubuntu 22.04+ or Debian 12+ with:

```sh
sudo wget -P /etc/apt/sources.list.d https://github.com/cdrake/neurovue/releases/download/apt/neurovue.sources
sudo apt update && sudo apt install neurovue
```

or `sudo snap install neurovue`. The snap leaves out the terminal and Pipelines,
which its sandbox can't run, and doesn't register `.nvb` files with the desktop.

The `Linux packages` workflow (`.github/workflows/release-linux.yml`) builds and
installs both, and publishes them for `v*` tags. The apt repository is the assets
of the `apt` release (`scripts/apt-repo.sh`), so don't delete that release. The
snap goes to the `candidate` channel; after checking it on a real GPU, promote it
to stable with `snapcraft release neurovue <revision> stable`. Each publish step
skips until it is set up. Both need an environment that only `v*` tags may use:

```sh
gh api -X PUT repos/cdrake/neurovue/environments/linux-release \
  -F 'deployment_branch_policy[protected_branches]=false' \
  -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api repos/cdrake/neurovue/environments/linux-release/deployment-branch-policies \
  -f name='v*' -f type=tag
```

For apt, make the signing key, and keep a backup: installed copies trust only it.

```sh
export GNUPGHOME=$(mktemp -d)   # a keyring with nothing else in it
gpg --batch --passphrase '' --quick-gen-key 'NeuroVue apt repository' rsa4096 sign never
gpg --armor --export-secret-keys > ~/neurovue-apt-key.asc   # then into a password manager
gh secret set APT_SIGNING_KEY --env linux-release < ~/neurovue-apt-key.asc
gh variable set PUBLISH_APT --body true
```

For snap, on Linux with `snapcraft` installed:

```sh
snapcraft login && snapcraft register neurovue
snapcraft export-login --snaps neurovue --channels candidate \
  --acls package_access,package_push,package_release - |
  gh secret set SNAPCRAFT_STORE_CREDENTIALS --env linux-release
gh variable set PUBLISH_SNAP --body true
```

### Signed Windows build

The `Release (Windows)` workflow (`.github/workflows/release-windows.yml`) runs
for `v*` tags, or manually. It signs the app, niimath and both installers
with [Azure Artifact Signing](https://learn.microsoft.com/azure/artifact-signing/)
and uploads them as `neurovue-Windows-signed`. GitHub signs in to Azure with
OIDC, so there is no stored password or key. It skips until this is set up:

- A `windows-signing` GitHub environment, limited to `main` and `v*` tags.
- An Entra app registration with a federated credential for that environment
  (subject `repo:cdrake/neurovue:environment:windows-signing`) and the Artifact
  Signing Certificate Profile Signer role.
- Environment secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and
  `AZURE_SUBSCRIPTION_ID`.
- Repository variables `AZURE_SIGNING_ENDPOINT` (such as
  `https://eus.codesigning.azure.net`, for the account's region),
  `AZURE_SIGNING_ACCOUNT` and `AZURE_SIGNING_PROFILE`.

To sign on your own Windows machine, install the Azure CLI, PowerShell 7 and the
Windows 11 SDK, run `az login` with an account that has the same role, set the
three `AZURE_SIGNING_*` variables, then run
`bunx tauri build --config src-tauri/tauri.windows-sign.conf.json`.

### Microsoft Store package

`node scripts/build-msix.cjs` makes the `.msix` for the Microsoft Store, on Windows
with the Windows 11 SDK; the `Microsoft Store package` workflow does the same. This
edition leaves out the terminal and Pipelines. The Store signs it and delivers its
updates, so it needs no certificate. The script's header has the values Partner
Center gives the app and how to test the package first. Its version is the app's
with 1 added to the first number (0.2.21 is 1.2.21.0): the Store refuses a leading 0.

There is no AppImage (`src-tauri/tauri.linux.conf.json`).

The Tauri host starts a local server and the viewer asks the host for its URL.
In browser-only Vite development, the app falls back to
`http://127.0.0.1:8087`, which is the current OSD/IIIF reference server.

## AI agents (MCP)

With View → Allow AI Agents on, NeuroVue runs an [MCP](https://modelcontextprotocol.io)
server at `http://127.0.0.1:4242/mcp`; a dev build (`bun run tauri:dev`) uses
4243, so it can run beside the installed app, and advertises itself to iPads
as "<Mac name> (dev)". Set `NEUROVUE_MCP_PORT` to move either. It
is off by default: while it runs, any program on this machine can drive
NeuroVue and open files through it. The choice persists across launches.

Connect a client to it; Help → Connect AI Agents… in the app shows the
same setup with copy buttons. Start NeuroVue first; a client that connects while
the server is off shows it as failed until you restart the client.

**Claude Code:**

```sh
claude mcp add --transport http neurovue http://127.0.0.1:4242/mcp
```

To allow every NeuroVue tool without asking each time, run `/permissions` in
Claude Code and add `mcp__neurovue` to Allow, or add it to `~/.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__neurovue"] } }
```

**Codex** (CLI, IDE extension and desktop app share `~/.codex/config.toml`):

```sh
codex mcp add neurovue --url http://127.0.0.1:4242/mcp
```

or add to `~/.codex/config.toml`:

```toml
[mcp_servers.neurovue]
url = "http://127.0.0.1:4242/mcp"
```

Set `CODEX_HOME` to write a different Codex profile. To allow every NeuroVue
tool without asking each time, add to the `[mcp_servers.neurovue]` entry:

```toml
default_tools_approval_mode = "approve"
```

**Claude desktop** reaches local servers through
[`mcp-remote`](https://www.npmjs.com/package/mcp-remote). Add to
`~/Library/Application Support/Claude/claude_desktop_config.json` (Windows:
`%APPDATA%\Claude\claude_desktop_config.json`), then quit
and reopen Claude:

```json
{
  "mcpServers": {
    "neurovue": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://127.0.0.1:4242/mcp"]
    }
  }
}
```

Claude asks before it first uses each NeuroVue tool: choose Always allow.

Use port 4243 to drive a dev build. If the port is taken, NeuroVue moves to
the next free one (up to 9 above) and Help → Connect AI Agents… shows it.

The server is `mcp-server/`, which runs inside the app: the NiiVue tools from
[`@niivue/nv-mcp`](https://www.npmjs.com/package/@niivue/nv-mcp), which the
NiiVue repo maintains, plus NeuroVue's own:

| Tool | Does |
| --- | --- |
| `open_path` | Opens a dataset folder, volume, `.nvb` or `.nvd` |
| `add_overlay_path` | Lays a volume over the open dataset |
| `load_surfaces`, `load_tracts` | Add surface meshes (and layers such as `lh.curv`) or tracts (`.trk`, `.tck`, `.trx`, `.tt`, `.niml.tract`, `.jcon`) |
| `dataset`, `select_volume` | List the dataset's volumes and switch between them |
| `open_window` | Opens another window and returns its tab id |
| `focus_window` | Brings a window to the front, which `screenshot` needs |
| `list_devices`, `send_to_device` | Find NeuroVue on an iPad on the same network and send it the volume shown (or the dataset) to draw on; the person there accepts each send |
| `list_pipelines`, `run_pipeline`, `pipeline_status` | Desktop only: list the NeuroFlow pipelines this window can run, run one on the selected (or every filtered) volume in the visible Pipelines view, and follow it; masks and label maps load as overlays |

Agents open files by path, with no file picker, but only inside the allowed
data roots. That is the home folder unless View → Agent Folders… adds others,
saved as `roots` in `mcp.json` (next to the on/off setting, in
`~/Library/Application Support/org.neurovue.app/` on macOS), e.g.
`{"enabled": true, "roots": ["/Volumes/data"]}`. The Mac App Store edition has no
default: agents open nothing until a folder is added there. The app resolves
each path through symlinks and refuses anything outside a root. It reads
`roots` on every call; toggle Allow AI Agents to update the folders the server
names to agents.

NeuroVue's tools are [NeuroFlow](https://github.com/cdrake/neuroflow-spec)
tool documents in `mcp-server/tools/`; the server takes each tool's name,
title, annotations, description and input types from its document, following
the spec's MCP binding (RFC 0009) and agent usage (RFC 0011) rules, so every
path input carries its `x-neuroflow-type` and a known failure comes back with
its remedy. The documents pass neuroflow-spec's validator.

Each NeuroVue window connects to the server as one tab with its own dataset, so
an agent can open several windows and drive each by its tab id. `tauri dev` and
`tauri build` bundle the server into a script that is compiled into the app;
`bun run build-mcp-server` rebuilds it.
[docs/mcp.md](docs/mcp.md) describes how the NiiVue and NeuroVue halves fit
together, and [demo/codex](demo/codex/README.md) has Codex drive two windows.

## Reference Contract

NeuroVue starts with the same core endpoints used by the OSD desktop:

- `GET /api`
- `GET /iiif/desktop`
- `GET /iiif/desktop/neuro/manifest`
- `GET /iiif/image/{volume}/{axis}/{slice}/info.json`
- `GET /iiif/image/{volume}/{axis}/{slice}/{region}/{size}/{rotation}/{quality}.{format}`
- `GET /volumes/{volume}/metadata`
- `GET /volumes/{volume}/raw.nii.gz`

The initial Rust server includes a compatibility shim and serves the bundled MNI152
sample (`src-tauri/resources/mni152.nii.gz`) when no dataset is open.
