/**
 * What the MCP server needs of a browser or Bun that QuickJS lacks, built on
 * the functions the app gives it. Only what the server calls is here; import
 * this first, since the SDK reads some of it as it loads.
 */
declare const host: {
  sleep(ms: number): Promise<void>
  log(text: string): void
  uuid(): string
}

const timers = new Set<number>()
let lastTimer = 0

class Signal {
  aborted = false
  reason: unknown
  private listeners = new Set<() => void>()
  addEventListener(_type: 'abort', listener: () => void) {
    this.listeners.add(listener)
  }
  removeEventListener(_type: 'abort', listener: () => void) {
    this.listeners.delete(listener)
  }
  throwIfAborted() {
    if (this.aborted) throw this.reason
  }
  abort(reason: unknown) {
    if (this.aborted) return
    this.aborted = true
    this.reason = reason
    for (const listener of this.listeners) listener()
  }
}

const log = (...parts: unknown[]) => host.log(parts.map(String).join(' '))

Object.assign(globalThis, {
  setTimeout(run: (...args: unknown[]) => void, ms = 0, ...args: unknown[]) {
    const id = ++lastTimer
    timers.add(id)
    void host.sleep(ms).then(() => {
      if (timers.delete(id)) run(...args)
    })
    return id
  },
  clearTimeout(id: number) {
    timers.delete(id)
  },
  console: { log, info: log, warn: log, error: log, debug: log },
  crypto: { randomUUID: () => host.uuid() },
  AbortController: class {
    signal = new Signal()
    abort(reason: unknown = new Error('Aborted')) {
      this.signal.abort(reason)
    }
  },
})
