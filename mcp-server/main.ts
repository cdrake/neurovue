/**
 * NeuroVue's MCP server (server.ts) on Bun. The app compiles this with
 * `bun build --compile` (scripts/build-mcp-server.cjs) and runs it as a sidecar
 * while "Allow AI Agents" is on. Each NeuroVue window connects to it as one
 * tab; the server holds no scene of its own.
 */
import { startServer } from '@niivue/nv-mcp/server'
import { serverOptions } from './server'

const PORT = Number(process.env.NEUROVUE_MCP_PORT ?? 4242)
// The app that started us; when it goes (even by crashing) so do we, rather
// than holding the port against its next launch.
const PARENT_PID = Number(process.env.NEUROVUE_PARENT_PID ?? 0)

const options = {
  ...serverOptions({
    version: process.env.NEUROVUE_VERSION ?? '0.0.0',
    // Joined like PATH.
    roots: (process.env.NEUROVUE_MCP_ROOTS ?? '')
      .split(process.platform === 'win32' ? ';' : ':')
      .filter(Boolean),
    pipelines: process.env.NEUROVUE_MCP_PIPELINES !== '0',
    sleep: (ms) => Bun.sleep(ms),
  }),
  port: PORT,
}

// A NeuroVue that just quit (or crashed) leaves its server holding the port
// for up to two seconds, until that server notices its parent is gone.
const BIND_WAIT_MS = Number(process.env.NEUROVUE_MCP_BIND_WAIT_MS ?? 5000)
const bindUntil = Date.now() + BIND_WAIT_MS
for (;;) {
  try {
    startServer(options)
    break
  } catch (error) {
    const busy = (error as { code?: string }).code === 'EADDRINUSE'
    if (!busy || Date.now() > bindUntil) {
      console.error(
        busy
          ? `neurovue-mcp: port ${PORT} is in use by another program.`
          : `neurovue-mcp: ${error instanceof Error ? error.message : error}`,
      )
      // 98 tells NeuroVue to retry on the next port (src-tauri/src/mcp.rs).
      process.exit(busy ? 98 : 1)
    }
    await Bun.sleep(250)
  }
}

if (PARENT_PID > 0) {
  setInterval(() => {
    try {
      process.kill(PARENT_PID, 0)
    } catch {
      process.exit(0)
    }
  }, 2000)
}
