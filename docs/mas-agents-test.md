# Testing the agent server in the Mac App Store sandbox

A proof, not for merging. The branch `test/mas-agents` runs the agent server
(`mcp-server/`) inside NeuroVue on QuickJS, instead of as the Bun program that
App Review rejected for its system ICU (guideline 2.5.1, #137). It answers three
questions on a real Mac: is ICU gone from every program in the app, does the
server work in the sandbox with a picked folder that survives a relaunch, and
does a hidden window keep answering.

The build is an app of its own: "NeuroVue Agents Test", `org.neurovue.agentstest`,
port 4262, signed ad hoc. It leaves an installed NeuroVue, its data, ports 4242 and
4243, and App Store Connect alone. No version or build number changes.

Steps marked **Person** need someone at the Mac. The rest are commands. Stop at
the first failure and keep its output.

## 1. Build

From any NeuroVue checkout on the Mac, without touching its branch or files:

```sh
git fetch origin test/mas-agents
git worktree add --detach ../neurovue-agents-test origin/test/mas-agents
cd ../neurovue-agents-test
bun install --frozen-lockfile
sh scripts/build-mas-agents-test.sh
```

The last line it prints is the app's path. The first build compiles everything,
so it takes a while. No signing prompt should appear; if one does, stop.

## 2. Look inside the app

```sh
APP="$PWD/src-tauri/target/$(rustc -vV | sed -n 's/^host: //p')/release/bundle/macos/NeuroVue Agents Test.app"
bun scripts/check-mas-agents.ts scan "$APP"
du -sh "$APP"
```

Every line must say PASS.

## 3. Turn agents on

```sh
mkdir -p ~/neurovue-agents-test-data
cp src-tauri/resources/mni152.nii.gz ~/neurovue-agents-test-data/scan.nii.gz
open "$APP"
```

**Person**, in NeuroVue Agents Test (check the name in the menu bar):

1. View > Allow AI Agents, then Allow.
2. View > Agent Folders…, Add Folder…, and pick `neurovue-agents-test-data` in
   the home folder.

## 4. Drive it

```sh
lsof -nP -iTCP:4262 -sTCP:LISTEN
bun scripts/check-mas-agents.ts drive ~/neurovue-agents-test-data "$PWD/src-tauri/resources/mni152.nii.gz"
```

`lsof` must show 127.0.0.1 only, and every check must say PASS. If 4262 was taken,
put the port `lsof` or Help > Connect AI Agents… shows in `NEUROVUE_MCP_PORT`.

Then once with a real client, which saves nothing to Claude Code's settings:

```sh
claude -p "Use the neurovue-test tools to say which scan is open, then move the crosshair to 0, 0, 0 mm." \
  --mcp-config '{"mcpServers":{"neurovue-test":{"type":"http","url":"http://127.0.0.1:4262/mcp"}}}' \
  --strict-mcp-config --allowedTools "mcp__neurovue-test"
```

## 5. Relaunch

```sh
osascript -e 'quit app "NeuroVue Agents Test"'
sleep 3
lsof -nP -iTCP:4262 -sTCP:LISTEN || echo "stopped with the app"
open "$APP"
sleep 8
bun scripts/check-mas-agents.ts drive ~/neurovue-agents-test-data "$PWD/src-tauri/resources/mni152.nii.gz"
```

It must stop with the app, then pass again with nothing clicked: that is the saved
folder access working. If macOS asks to let the terminal control the app, a person
can quit it with Command-Q instead.

## 6. Hidden window

**Person:** minimize every NeuroVue Agents Test window and use another app.

```sh
bun scripts/check-mas-agents.ts idle 10
```

It calls every 30 seconds for 10 minutes. Every answer must come within 2 seconds.

## What to report

- PASS or the first FAIL line for each step, with its output
- the app's size from step 2, and the call times from steps 4 and 5
- the slowest answer from step 6
- any system prompt that appeared, word for word
- `sw_vers -productVersion` and `uname -m`

## Clean up

Only after the results are in, and when asked: quit the app, remove the worktree
(`git worktree remove ../neurovue-agents-test` from the main checkout) and
`~/neurovue-agents-test-data`. The app's own data is in
`~/Library/Containers/org.neurovue.agentstest`.

## Known gaps

- No access key yet: while the switch is on, any program on the Mac can drive the
  test app, as with the .dmg today.
- A client's cancel is ignored; the call finishes or times out.
- Some text in the app still says the App Store edition has no agents.
