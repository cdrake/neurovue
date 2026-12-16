import { afterEach, describe, expect, test } from 'bun:test'
import { invoke } from './core'

const realFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = realFetch
})

function recordFetches(): string[] {
  const urls: string[] = []
  globalThis.fetch = (async (url: string) => {
    urls.push(url)
    return new Response(JSON.stringify({ ok: true }), {
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch
  return urls
}

describe('web invoke', () => {
  test('desktop-only commands reject without a request', async () => {
    const urls = recordFetches()
    for (const command of [
      'set_recent_menu',
      'set_express_menu_label',
      'mcp_status',
    ]) {
      await expect(invoke(command, {})).rejects.toBe(
        `${command} isn't available in the web version.`,
      )
    }
    expect(urls).toEqual([])
  })

  test('other commands go to rpc/', async () => {
    const urls = recordFetches()
    expect(await invoke('list_dir', { path: '/data' })).toEqual({ ok: true })
    expect(urls).toEqual(['rpc/list_dir'])
  })
})
