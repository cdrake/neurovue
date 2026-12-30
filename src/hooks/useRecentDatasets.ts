import { useCallback, useEffect, useState } from 'react'

const RECENT_DATASETS_KEY = 'neurovue.recentDatasets.v1'
const MAX_RECENT_DATASETS = 10
const REOPEN_LAST_KEY = 'neurovue.reopenLastDataset.v1'

// On by default, like VS Code restoring its last folder.
function loadReopenLast(): boolean {
  try {
    return window.localStorage.getItem(REOPEN_LAST_KEY) !== 'false'
  } catch {
    return true
  }
}

/** Windows entries saved by older versions start with `\\?\`, which the server no
 *  longer sends; without it they match what reopening them records. */
export function withoutVerbatimPrefix(path: string): string {
  return path
    .replace(/^\\\\\?\\UNC\\/, '\\\\')
    .replace(/^\\\\\?\\(?=[A-Za-z]:)/, '')
}

function loadRecentDatasets(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_DATASETS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const paths = parsed.filter(
      (entry): entry is string => typeof entry === 'string' && entry.length > 0,
    )
    return [...new Set(paths.map(withoutVerbatimPrefix))]
  } catch {
    return []
  }
}

const normalizeSeparators = (path: string): string =>
  path.replace(/\\/g, '/').replace(/\/+$/, '')

/**
 * Bundle import once recorded the bundle's extracted `<cacheRoot>/imports/<stem>/
 * data` dir instead of the `.nvb`. Those entries are dead: the dir sits under
 * the OS temp dir and is deleted on every re-import — and since the label is the
 * last path segment, each one displayed as a bare "data". Matching against the
 * server's real `cacheRoot` (rather than sniffing for temp-looking paths) keeps a
 * user's own `…/neurovue/imports/x/data` directory from being pruned too.
 */
function isExtractedBundleDir(path: string, cacheRoot: string): boolean {
  const root = normalizeSeparators(cacheRoot)
  if (!root) return false
  const prefix = `${root}/imports/`
  const normalized = normalizeSeparators(path)
  if (!normalized.startsWith(prefix)) return false
  const segments = normalized.slice(prefix.length).split('/')
  return segments.length === 2 && segments[1] === 'data'
}

/**
 * iOS moves the app to a new container, a new UUID in every path, on each
 * update or reinstall. The files move with it, so a stored path only needs the
 * current container's prefix, which the server's `cacheRoot` (inside it) gives.
 */
const IOS_CONTAINER =
  /^(?:\/private)?\/var\/mobile\/Containers\/Data\/Application\/[0-9A-Fa-f-]{36}\//

/** `path` in the current iOS container; unchanged anywhere else. */
export function rebaseContainerPath(path: string, cacheRoot: string): string {
  const current = IOS_CONTAINER.exec(cacheRoot)?.[0]
  const stored = IOS_CONTAINER.exec(path)?.[0]
  if (!current || !stored) return path
  return current + path.slice(stored.length)
}

/** Under the iOS container's tmp, which iOS purges (the old Inbox entries). */
export function isInContainerTemp(path: string, cacheRoot: string): boolean {
  const current = IOS_CONTAINER.exec(cacheRoot)?.[0]
  return current !== undefined && path.startsWith(`${current}tmp/`)
}

function persistRecentDatasets(entries: string[]): string[] {
  try {
    window.localStorage.setItem(RECENT_DATASETS_KEY, JSON.stringify(entries))
  } catch {
    // localStorage may be disabled — recents stay in-memory for this session.
  }
  return entries
}

function promoteRecentDataset(entries: string[], path: string): string[] {
  const trimmed = path.trim()
  if (!trimmed) return entries
  const filtered = entries.filter((entry) => entry !== trimmed)
  return [trimmed, ...filtered].slice(0, MAX_RECENT_DATASETS)
}

/** Last path segment, for a compact recent-dataset label. */
export function recentDatasetLabel(path: string): string {
  const stripped = path.replace(/\/+$/, '')
  const segments = stripped.split('/').filter(Boolean)
  return segments[segments.length - 1] ?? path
}

export interface RecentDatasets {
  recentDatasets: string[]
  /** Move `path` to the front of the recents list (and persist). */
  promoteRecent: (path: string) => void
  /** Drop `path` from the recents list (and persist). */
  removeRecent: (path: string) => void
  clearRecents: () => void
  /** One-time cleanup of pre-fix entries pointing into `<cacheRoot>/imports/`. */
  pruneExtractedBundleDirs: (cacheRoot: string) => void
  /** Move iOS entries into the current container and drop ones in its tmp. */
  rebaseContainerPaths: (cacheRoot: string) => void
  /** Reopen the most recent dataset at launch instead of showing Welcome. */
  reopenLast: boolean
  setReopenLast: (reopen: boolean) => void
}

/** Owns the persisted "recent datasets" list. */
export function useRecentDatasets(): RecentDatasets {
  const [recentDatasets, setRecentDatasets] = useState<string[]>(() =>
    loadRecentDatasets(),
  )
  const [reopenLast, setReopenLastState] = useState(loadReopenLast)

  function setReopenLast(reopen: boolean): void {
    setReopenLastState(reopen)
    try {
      window.localStorage.setItem(REOPEN_LAST_KEY, String(reopen))
    } catch {
      // localStorage may be disabled — the choice lasts for this session.
    }
  }

  function promoteRecent(path: string): void {
    setRecentDatasets((previous) =>
      persistRecentDatasets(promoteRecentDataset(previous, path)),
    )
  }

  function removeRecent(path: string): void {
    setRecentDatasets((previous) =>
      persistRecentDatasets(previous.filter((entry) => entry !== path)),
    )
  }

  // Another window changed the list; its own state would otherwise be stale.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === RECENT_DATASETS_KEY)
        setRecentDatasets(loadRecentDatasets())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  function clearRecents(): void {
    setRecentDatasets(persistRecentDatasets([]))
  }

  // Stable identity, and returns `previous` untouched when there's nothing to
  // drop — otherwise the caller's effect would loop on a fresh array each render.
  const pruneExtractedBundleDirs = useCallback((cacheRoot: string): void => {
    setRecentDatasets((previous) => {
      const kept = previous.filter(
        (entry) => !isExtractedBundleDir(entry, cacheRoot),
      )
      return kept.length === previous.length
        ? previous
        : persistRecentDatasets(kept)
    })
  }, [])

  // Same contract as pruneExtractedBundleDirs.
  const rebaseContainerPaths = useCallback((cacheRoot: string): void => {
    setRecentDatasets((previous) => {
      const kept = [
        ...new Set(
          previous.map((entry) => rebaseContainerPath(entry, cacheRoot)),
        ),
      ].filter((entry) => !isInContainerTemp(entry, cacheRoot))
      const unchanged =
        kept.length === previous.length &&
        kept.every((entry, index) => entry === previous[index])
      return unchanged ? previous : persistRecentDatasets(kept)
    })
  }, [])

  return {
    recentDatasets,
    promoteRecent,
    removeRecent,
    clearRecents,
    pruneExtractedBundleDirs,
    rebaseContainerPaths,
    reopenLast,
    setReopenLast,
  }
}
