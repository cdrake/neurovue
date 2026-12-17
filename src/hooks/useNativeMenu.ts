import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { useEffect, useRef } from 'react'

/** Actions the desktop menus can send (see `neurovue_menu` in lib.rs). */
export type NativeMenuAction =
  | 'express-view'
  | 'open-file'
  | 'open-folder'
  | 'open-mesh'
  | 'open-bundle'
  | 'open-sample'
  | 'export-bundle'
  | 'share'
  | 'pipelines'
  | 'clear-all'
  | 'clear-recent'
  | 'controls'
  | 'agent-setup'
  | 'notices'

export type NativeMenuHandlers = Record<
  NativeMenuAction,
  () => void | Promise<void>
> & { 'open-recent': (path: string) => void | Promise<void> }

// File > Open Recent entries send `recent:<path>` (see `set_recent_menu`).
const RECENT_PREFIX = 'recent:'

/** Every menu accelerator in lib.rs (useNativeMenu.test.ts checks they agree). */
export const SHORTCUTS: ReadonlyArray<{
  code: string
  shift?: boolean
  alt?: boolean
  action: NativeMenuAction
}> = [
  { code: 'KeyO', action: 'open-file' },
  { code: 'KeyO', shift: true, action: 'open-folder' },
  { code: 'KeyO', alt: true, action: 'open-bundle' },
  { code: 'KeyM', shift: true, action: 'open-mesh' },
  { code: 'KeyE', action: 'export-bundle' },
  { code: 'KeyV', alt: true, action: 'express-view' },
  { code: 'KeyK', shift: true, action: 'clear-all' },
]

/**
 * WebView2 keeps menu accelerators from reaching the Windows menu, so they are
 * dispatched from the page there. macOS and Linux fire them natively: binding
 * them here too would run each action twice. Ctrl+W never reaches the page
 * either (#171).
 */
const needsKeyDispatch = (): boolean =>
  isTauri() && /Win/i.test(navigator.platform)

/**
 * Routes clicks in the desktop File and View menus to the same handlers the toolbar
 * uses. The menu bar exists only on desktop, so on iOS (and in a plain
 * browser) no event ever arrives and this is a no-op.
 */
export function useNativeMenu(handlers: NativeMenuHandlers): void {
  // Handlers are recreated every render; read the latest through a ref so the
  // listener is registered once.
  const handlersRef = useRef(handlers)
  handlersRef.current = handlers

  useEffect(() => {
    let cancelled = false
    let unlisten: (() => void) | null = null

    // This window's own: the host sends a menu click to the window in front,
    // and the global `listen` would hear clicks meant for the others too.
    void Promise.resolve()
      .then(() =>
        getCurrentWebviewWindow().listen<string>('neurovue-menu', (event) => {
          if (event.payload.startsWith(RECENT_PREFIX)) {
            void handlersRef.current['open-recent'](
              event.payload.slice(RECENT_PREFIX.length),
            )
            return
          }
          const handler = handlersRef.current[event.payload as NativeMenuAction]
          if (handler) void handler()
        }),
      )
      .then((nextUnlisten) => {
        if (cancelled) nextUnlisten()
        else unlisten = nextUnlisten
      })
      .catch(() => {
        unlisten = null
      })

    // A plain browser has no menu bar, so its one shortcut is bound here; the
    // rest of the menu has no meaning without the host. Windows has the menu
    // but never receives its accelerators, so it binds the lot.
    const inBrowser = !isTauri()
    const dispatchAll = needsKeyDispatch()
    const bound = inBrowser
      ? SHORTCUTS.filter((shortcut) => shortcut.action === 'express-view')
      : dispatchAll
        ? SHORTCUTS
        : []

    const onKeyDown = (event: KeyboardEvent) => {
      if (dispatchAll) {
        // Windows reports AltGr as Ctrl+Alt: AltGr+O types ó in Polish.
        if (!event.ctrlKey || event.getModifierState('AltGraph')) return
      } else if (!event.metaKey && !event.ctrlKey) return
      const match = bound.find(
        (shortcut) =>
          shortcut.code === event.code &&
          !!shortcut.shift === event.shiftKey &&
          !!shortcut.alt === event.altKey,
      )
      if (!match) return
      event.preventDefault()
      void handlersRef.current[match.action]()
    }
    const listening = bound.length > 0
    if (listening) window.addEventListener('keydown', onKeyDown)

    return () => {
      cancelled = true
      unlisten?.()
      if (listening) window.removeEventListener('keydown', onKeyDown)
    }
  }, [])
}

/** The layout switch's shortcut as this platform writes it. */
export const EXPRESS_VIEW_SHORTCUT = /Mac|iPhone|iPad/.test(navigator.platform)
  ? '⌥⌘V'
  : 'Ctrl+Alt+V'

/**
 * Keeps the View menu's switch named for the view it leads to (Dataset View
 * in express, Express View otherwise). The menu bar is shared by every
 * window, so each one renames it when it comes to the front.
 */
export function useExpressMenuLabel(express: boolean): void {
  useFocusedMenuSync('set_express_menu_label', { express })
}

/** Keeps File > Open Recent listing `paths`, as useExpressMenuLabel does its label. */
export function useRecentMenu(paths: string[]): void {
  useFocusedMenuSync('set_recent_menu', { paths })
}

/** Runs a menu command now and whenever this window comes to the front. */
function useFocusedMenuSync(command: string, args: Record<string, unknown>) {
  const key = JSON.stringify(args)
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `args`, a fresh object every render.
  useEffect(() => {
    // No such command on mobile or in a plain browser; nothing to sync.
    const sync = () => invoke(command, args).catch(() => {})
    void sync()
    let unlisten: (() => void) | null = null
    let cancelled = false
    void Promise.resolve()
      .then(() =>
        getCurrentWebviewWindow().onFocusChanged(({ payload: focused }) => {
          if (focused) void sync()
        }),
      )
      .then((next) => {
        if (cancelled) next()
        else unlisten = next
      })
      .catch(() => {})
    return () => {
      cancelled = true
      unlisten?.()
    }
  }, [command, key])
}
