import { expect, test } from 'bun:test'
import { agentClients } from './AgentSetupHelp'

test('every snippet targets the given server', () => {
  const url = 'http://127.0.0.1:4243/mcp'
  for (const client of agentClients(url)) expect(client.snippet).toContain(url)
})

test('the Claude desktop snippet is valid config JSON', () => {
  const desktop = agentClients('http://x/mcp').find(
    (client) => client.title === 'Claude desktop',
  )
  expect(JSON.parse(desktop?.snippet ?? '').mcpServers.neurovue.args).toEqual([
    '-y',
    'mcp-remote',
    'http://x/mcp',
  ])
})
