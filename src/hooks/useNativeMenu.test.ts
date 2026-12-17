import { expect, test } from 'bun:test'
import { SHORTCUTS } from './useNativeMenu'

// Windows dispatches menu accelerators from SHORTCUTS rather than the menu
// (see the comment there), so the table has to say what lib.rs says. Nothing
// else notices when they drift: the menu item keeps showing the accelerator,
// and the shortcut just stops working on one platform. Read the accelerators
// out of lib.rs and compare.
const source = await Bun.file(
  new URL('../../src-tauri/src/lib.rs', import.meta.url),
).text()

/** `const MENU_OPEN_FILE: &str = "file-open-file";` -> id by const name. */
const idsByConst = new Map<string, string>()
for (const [, name, id] of source.matchAll(
  /const (MENU_[A-Z_]+): &str = "([^"]+)";/g,
)) {
  idsByConst.set(name, id)
}

/** `MenuItem::with_id(handle, MENU_X, "...", true, Some("CmdOrCtrl+..."))`.
 *  Matched one call at a time: a lazy gap across calls pairs an item that has
 *  no accelerator with the next item's. */
const acceleratorsByConst = new Map<string, string>()
for (const [, body] of source.matchAll(/MenuItem::with_id\(([\s\S]*?)\)\?;/g)) {
  const name = body.match(/\b(MENU_[A-Z_]+)\b/)?.[1]
  const accelerator = body.match(/Some\("(CmdOrCtrl\+[^"]+)"\)/)?.[1]
  if (name && accelerator) acceleratorsByConst.set(name, accelerator)
}

/** "CmdOrCtrl+Shift+O" -> the fields SHORTCUTS stores. */
function parse(accelerator: string): {
  code: string
  shift: boolean
  alt: boolean
} {
  const parts = accelerator.split('+')
  const key = parts[parts.length - 1]
  return {
    code: `Key${key.toUpperCase()}`,
    shift: parts.includes('Shift'),
    alt: parts.includes('Alt'),
  }
}

// Close Window and Quit are the host's own: they act on the window rather than
// sending a menu event, so they are handled separately and are not in the
// table. Everything else with an accelerator must be.
const HOST_OWNED = new Set(['MENU_CLOSE_WINDOW', 'MENU_QUIT'])

test('lib.rs accelerators are parsed at all', () => {
  // Guards the regexes above: if they stop matching, every assertion below
  // would pass vacuously and the drift check would be worthless.
  expect(acceleratorsByConst.size).toBeGreaterThan(5)
  expect(idsByConst.size).toBeGreaterThan(5)
  expect(acceleratorsByConst.has('MENU_OPEN_FILE')).toBe(true)
})

test('every menu accelerator is dispatchable on Windows', () => {
  for (const [name, accelerator] of acceleratorsByConst) {
    if (HOST_OWNED.has(name)) continue
    const id = idsByConst.get(name)
    expect(id, `${name} has an accelerator but no id`).toBeDefined()
    const action = id?.replace(/^(file|view|help)-/, '')
    const wanted = parse(accelerator)
    const found = SHORTCUTS.find((shortcut) => shortcut.action === action)
    expect(
      found,
      `${action} (${accelerator}) is missing from SHORTCUTS`,
    ).toBeDefined()
    expect(
      {
        code: found?.code,
        shift: !!found?.shift,
        alt: !!found?.alt,
      },
      `${action} is bound to the wrong chord`,
    ).toEqual(wanted)
  }
})

test('SHORTCUTS invents no chord lib.rs does not have', () => {
  const actions = new Set(
    [...acceleratorsByConst]
      .filter(([name]) => !HOST_OWNED.has(name))
      .map(([name]) => idsByConst.get(name)?.replace(/^(file|view|help)-/, '')),
  )
  for (const shortcut of SHORTCUTS) {
    expect(
      actions.has(shortcut.action),
      `${shortcut.action} is in SHORTCUTS but has no accelerator in lib.rs`,
    ).toBe(true)
  }
})

test('no two shortcuts share a chord', () => {
  const seen = new Set<string>()
  for (const shortcut of SHORTCUTS) {
    const chord = `${shortcut.code}:${!!shortcut.shift}:${!!shortcut.alt}`
    expect(seen.has(chord), `${shortcut.action} duplicates a chord`).toBe(false)
    seen.add(chord)
  }
})

test('nothing claims Ctrl+W, which WebView2 swallows', () => {
  // WebView2 takes Ctrl+W as its own "close tab" accelerator and never
  // delivers a keydown, so an entry here would be a shortcut that silently
  // does nothing (#171). Close Window and Quit act on the host anyway, and
  // are deliberately absent from this table.
  expect(SHORTCUTS.some((shortcut) => shortcut.code === 'KeyW')).toBe(false)
})
