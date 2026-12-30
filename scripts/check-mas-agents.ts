/**
 * Checks for the App Store build with the agent server inside it
 * (scripts/build-mas-agents-test.sh). Each prints what it saw and exits 1 on
 * the first thing wrong.
 *
 *   bun scripts/check-mas-agents.ts scan <NeuroVue.app>
 *   bun scripts/check-mas-agents.ts drive <allowed folder> <file outside it>
 *   bun scripts/check-mas-agents.ts idle [minutes]
 *
 * NEUROVUE_MCP_PORT picks another port than the test build's 4262.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const PORT = Number(process.env.NEUROVUE_MCP_PORT ?? 4262)
const TOOLS = 86

function check(ok: boolean, what: string, seen = ''): void {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}${seen ? `: ${seen}` : ''}`)
  if (!ok) process.exit(1)
}

function run(command: string, ...args: string[]): string {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  })
  return `${result.stdout ?? ''}${result.stderr ?? ''}`
}

function scan(app: string): void {
  const programs = readdirSync(app, { recursive: true })
    .map((name) => join(app, String(name)))
    .filter((path) => statSync(path).isFile())
    .filter((path) => run('file', '-b', path).includes('Mach-O'))
  check(programs.length > 0, 'found the programs in the app')
  for (const path of programs) {
    const name = path.slice(app.length + 1)
    const libraries = run('otool', '-L', path)
    const undefinedSymbols = run('nm', '-u', path)
    const icu = undefinedSymbols.match(
      /^\s*_(ubrk|ucal|ucol|udat|udatpg|ulistfmt|uloc|unorm2|unum|unumf|uplrules|ureldatefmt|ures|uscript|utext|u)_\w+/gm,
    )
    check(
      undefinedSymbols.length > 0 && libraries.includes('libSystem'),
      `${name} could be read`,
    )
    check(!/icucore|icui18n|icuuc/.test(libraries), `${name} links no ICU`)
    check(
      !icu,
      `${name} imports no ICU symbol`,
      icu?.slice(0, 5).join(' ').replace(/\s+/g, ' ') ?? '',
    )
  }
  check(
    !programs.some((path) => path.includes('neurovue-mcp')),
    'the Bun agent program is not in the app',
  )
  const entitlements = run('codesign', '-d', '--entitlements', '-', app)
  check(
    entitlements.includes('com.apple.security.app-sandbox'),
    'the app is signed for the sandbox',
  )
}

type Reply = {
  isError?: boolean
  content: { type: string; text?: string; data?: string }[]
}

async function connect() {
  const client = new Client({ name: 'check-mas-agents', version: '1' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${PORT}/mcp`)),
  )
  return {
    client,
    call: async (name: string, args: Record<string, unknown> = {}) =>
      (await client.callTool({ name, arguments: args })) as Reply,
  }
}

const words = (reply: Reply) =>
  reply.content.map(({ text }) => text ?? '').join('\n')
const short = (reply: Reply) => words(reply).split('\n')[0].slice(0, 160)

async function drive(folder: string, outside: string): Promise<void> {
  const { client, call } = await connect()
  const { tools } = await client.listTools()
  check(tools.length === TOOLS, `${TOOLS} tools offered`, `${tools.length}`)

  const tabs = JSON.parse(words(await call('list_tabs'))) as {
    tabs: { id: string }[]
  }
  check(tabs.tabs.length > 0, 'a window is connected')
  const tab = tabs.tabs[0].id

  const refused = await call('open_path', { tab, path: outside })
  check(
    !!refused.isError,
    'a file outside the folder is refused',
    short(refused),
  )

  const file = readdirSync(folder).find((name) => /\.nii(\.gz)?$/.test(name))
  check(!!file, `${folder} holds a NIfTI file`)
  const opened = await call('open_path', { tab, path: join(folder, `${file}`) })
  check(!opened.isError, 'a file inside it opens', short(opened))

  const where = await call('where_am_i', { tab })
  check(!where.isError, 'the viewer reports where it is')
  const moved = await call('go_to_point', { tab, mm: [10, -20, 30] })
  check(!moved.isError, 'the crosshair moves', short(moved))

  const front = await call('focus_window', { tab })
  check(!front.isError, 'the window comes to the front')
  const shot = await call('screenshot', { tab })
  const picture = shot.content.find(({ type }) => type === 'image')?.data
  check(!!picture, 'a screenshot arrives', picture ? '' : short(shot))
  const png = join(tmpdir(), 'neurovue-agents-check.png')
  writeFileSync(png, Buffer.from(picture ?? '', 'base64'))
  console.log(`      saved as ${png}`)

  const second = await call('open_window', { title: 'Agent check' })
  check(!second.isError, 'a second window opens and connects', short(second))

  const times: number[] = []
  for (let i = 0; i < 100; i++) {
    const start = performance.now()
    await call('where_am_i', { tab })
    times.push(performance.now() - start)
  }
  times.sort((a, b) => a - b)
  console.log(
    `      100 calls: ${times[50].toFixed(1)} ms typical, ${times[99].toFixed(1)} ms slowest`,
  )
  await client.close()
}

async function idle(minutes: number): Promise<void> {
  const { client, call } = await connect()
  const { tabs } = JSON.parse(words(await call('list_tabs'))) as {
    tabs: { id: string }[]
  }
  check(tabs.length > 0, 'a window is connected')
  const until = Date.now() + minutes * 60_000
  let slowest = 0
  do {
    const start = performance.now()
    const reply = await call('dataset', { tab: tabs[0].id })
    const took = performance.now() - start
    slowest = Math.max(slowest, took)
    console.log(
      `${new Date().toLocaleTimeString()}  ${took.toFixed(0)} ms${reply.isError ? `  ${short(reply)}` : ''}`,
    )
    check(!reply.isError, 'the hidden window answered')
    await Bun.sleep(30_000)
  } while (Date.now() < until)
  check(
    slowest < 2000,
    'every answer came within 2 s',
    `${slowest.toFixed(0)} ms slowest`,
  )
  await client.close()
}

const [mode, ...rest] = process.argv.slice(2)
if (mode === 'scan' && rest[0]) scan(rest[0].replace(/\/$/, ''))
else if (mode === 'drive' && rest[0] && rest[1]) await drive(rest[0], rest[1])
else if (mode === 'idle') await idle(Number(rest[0] ?? 10))
else {
  console.error('See the top of this file for how to run it.')
  process.exit(2)
}
