import { expect, test } from 'bun:test'
import { fetchLayer } from './useAgentClient'

test('a layer URL with a bare % still names the layer', async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Response('x') })
  try {
    const url = `http://127.0.0.1:${server.port}/top 5%.mgh`
    expect((await fetchLayer(url, {})).layer.name).toContain('%')
    expect((await fetchLayer(url, { name: 'Top' })).layer.name).toBe('Top.mgh')
  } finally {
    server.stop(true)
  }
})
