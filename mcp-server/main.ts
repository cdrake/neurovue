/**
 * NeuroVue's MCP server (server.ts) inside the app, on QuickJS while
 * "Allow AI Agents" is on: the Rust side (src-tauri/src/mcp_server.rs) owns the
 * HTTP and WebSocket listener and calls `neurovueMcp`, and `host` carries text
 * back to a window. Each NeuroVue window connects as one tab.
 */
import './quickjs'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { Bridge, buildServer } from '@niivue/nv-mcp/server'
import { serverOptions } from './server'

declare const host: {
  version: string
  roots: string[]
  pipelines: boolean
  /** Sends text to the window on this socket. */
  send(socket: number, text: string): void
}

type Message = {
  id?: string | number
  method?: string
  params?: { requestId?: string | number }
}

const { bridge: bridgeOptions, ...options } = serverOptions({
  version: host.version,
  roots: host.roots,
  pipelines: host.pipelines,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
})
const bridge = new Bridge(bridgeOptions)
const server = buildServer({ ...options, bridge })

// One server answers every client, so each request gets an id of its own here
// and its answer the client's id back.
const waiting = new Map<
  number,
  { id: string | number; resolve: (text: string) => void }
>()
let lastId = 0

const transport = {
  onmessage: undefined as ((message: JSONRPCMessage) => void) | undefined,
  async start() {},
  async close() {},
  async send(message: JSONRPCMessage) {
    const id = Number((message as Message).id)
    const call = waiting.get(id)
    // Progress and other notifications have no one to go to: the client gets
    // one JSON answer, not a stream.
    if (!call) return
    waiting.delete(id)
    call.resolve(JSON.stringify({ ...message, id: call.id }))
  },
}
const ready = server.connect(transport)

const sockets = new Map<number, { send(text: string): void }>()

Object.assign(globalThis, {
  neurovueMcp: {
    open(socket: number) {
      const app = { send: (text: string) => host.send(socket, text) }
      sockets.set(socket, app)
      bridge.attach(app)
    },
    receive(socket: number, text: string) {
      const app = sockets.get(socket)
      if (app) bridge.receive(app, text)
    },
    close(socket: number) {
      const app = sockets.get(socket)
      if (!app) return
      sockets.delete(socket)
      bridge.detach(app)
    },
    /** One client message: the answer's text, or '' when it takes none. */
    async call(text: string): Promise<string> {
      await ready
      const message = JSON.parse(text) as Message
      if (Array.isArray(message)) throw new Error('Send one message at a time.')
      if (message.id === undefined || message.method === undefined) {
        // A client's cancel names its own id, which another client may share,
        // so it isn't passed on.
        if (message.method !== 'notifications/cancelled')
          transport.onmessage?.(message as JSONRPCMessage)
        return ''
      }
      const id = ++lastId
      const clientId = message.id
      return new Promise((resolve) => {
        waiting.set(id, { id: clientId, resolve })
        transport.onmessage?.({ ...message, id } as JSONRPCMessage)
      })
    },
  },
})
