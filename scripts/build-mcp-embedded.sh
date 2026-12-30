#!/bin/sh
# Bundles the agent server for QuickJS inside the app (the agents-embedded
# feature): src-tauri/src/mcp_embedded.rs compiles the result in.
set -eu
cd "$(dirname "$0")/.."
mkdir -p src-tauri/binaries
bun build --target browser --format iife --minify mcp-server/embedded.ts \
  --outfile src-tauri/binaries/neurovue-mcp.js
