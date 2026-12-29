import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  DatasetOpenResult,
  DesktopItem,
  DesktopManifest,
  StatusTone,
  WarmProgress,
} from '../domain/desktop'
import {
  closeDataset as closeDatasetOnHost,
  fetchDesktopManifest,
  fetchDesktopManifestVersion,
  manifestLoadedStatus,
  openDatasetByPath,
  openDatasetDirectory,
  pickVolumeFile,
  resolveServerInfo,
  resolveServerUrl,
} from '../domain/desktop'
import { asNifti, needsConversion } from '../domain/droppedFiles'

const EMPTY_DESKTOP_ITEMS: DesktopItem[] = []

export interface DatasetManifestState {
  bidsDatasetDoi: string
  bidsName: string
  cacheRoot: string
  datasetRevision: number
  datasetRoot: string
  isOpeningDataset: boolean
  /** The launch-time server/manifest lookup has finished (even if it failed). */
  isStartupResolved: boolean
  items: DesktopItem[]
  /** The status as last set, ahead of the render that shows it. */
  latestStatus: () => { text: string; tone: StatusTone }
  manifest: DesktopManifest | null
  selected: DesktopItem | null
  selectedId: string | null
  serverUrl: string
  status: string
  statusTone: StatusTone
  warmProgress: WarmProgress | null
  openLocalDataset: () => Promise<void>
  openLocalVolumeFile: () => Promise<void>
  /**
   * Resolves false when the open failed (the error is already in the status).
   * `remember: false` keeps the path out of recents.
   */
  openRecentDataset: (
    path: string,
    options?: { promoteAs?: string; remember?: boolean },
  ) => Promise<boolean>
  /** Open the bundled MNI152 sample (never recorded in recents). */
  openSampleDataset: () => Promise<boolean>
  closeDataset: () => Promise<void>
  /** Empty when the build ships no sample (e.g. a plain browser). */
  samplePath: string
  refreshDesktopManifest: (selectId?: string) => Promise<void>
  refreshDesktopManifestData: (
    selectId?: string,
  ) => Promise<DesktopManifest | null>
  setSelectedId: (id: string | null) => void
  /**
   * Replace the status line. Every user action calls this, so it always wins,
   * including over an error.
   */
  setStatus: (status: string, tone?: StatusTone) => void
}

export interface UseDatasetManifestOptions {
  promoteRecent: (path: string) => void
  /** Another dataset is about to take the place of the one open. */
  onReplaceDataset: () => void
}

export function useDatasetManifest({
  promoteRecent,
  onReplaceDataset,
}: UseDatasetManifestOptions): DatasetManifestState {
  const manifestRef = useRef<DesktopManifest | null>(null)
  const manifestVersionRef = useRef<string | null>(null)
  const selectedIdRef = useRef<string | null>(null)
  const isOpeningDatasetRef = useRef(false)
  const promoteRecentRef = useRef(promoteRecent)
  const onReplaceDatasetRef = useRef(onReplaceDataset)
  onReplaceDatasetRef.current = onReplaceDataset
  // The folder the open dataset came from. A converted volume is served from
  // the cache, so for one it is the original's.
  const sourceFolderRef = useRef('')
  const [serverUrl, setServerUrl] = useState('')
  // Callers that just opened a dataset (a bundle import) refresh from a
  // closure made before the new URL rendered; read it at call time.
  const serverUrlRef = useRef(serverUrl)
  serverUrlRef.current = serverUrl
  const [datasetRoot, setDatasetRoot] = useState('')
  const [bidsName, setBidsName] = useState('')
  const [bidsDatasetDoi, setBidsDatasetDoi] = useState('')
  const [cacheRoot, setCacheRoot] = useState('')
  const [samplePath, setSamplePath] = useState('')
  const [isStartupResolved, setIsStartupResolved] = useState(false)
  const [datasetRevision, setDatasetRevision] = useState(0)
  const [warmProgress, setWarmProgress] = useState<WarmProgress | null>(null)
  const [manifest, setManifest] = useState<DesktopManifest | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [statusLine, setStatusLine] = useState<{
    text: string
    tone: StatusTone
  }>({ text: 'Starting NeuroVue.', tone: 'info' })
  // The status as last set, readable before the render that shows it: an
  // agent's open_path reports the error the moment opening fails.
  const latestStatusRef = useRef(statusLine)
  const setStatus = useCallback(
    (text: string, tone: StatusTone = 'info'): void => {
      latestStatusRef.current = { text, tone }
      setStatusLine({ text, tone })
    },
    [],
  )
  const latestStatus = useCallback(() => latestStatusRef.current, [])
  // Routine refreshes (the manifest poll, re-reads after an action) must not
  // wipe an error or success the user hasn't acted on yet; the next real
  // action replaces it.
  const setBackgroundStatus = useCallback((text: string): void => {
    setStatusLine((current) =>
      current.tone === 'info' ? { text, tone: 'info' } : current,
    )
  }, [])
  const [isOpeningDataset, setIsOpeningDataset] = useState(false)

  useEffect(() => {
    promoteRecentRef.current = promoteRecent
  }, [promoteRecent])

  useEffect(() => {
    manifestRef.current = manifest
  }, [manifest])

  useEffect(() => {
    selectedIdRef.current = selectedId
  }, [selectedId])

  const items = useMemo(
    () => manifest?.items ?? EMPTY_DESKTOP_ITEMS,
    [manifest],
  )
  const selected = useMemo(
    () => items.find((item) => item.id === selectedId) ?? items[0] ?? null,
    [items, selectedId],
  )

  useEffect(() => {
    let cancelled = false

    async function load(): Promise<void> {
      try {
        const serverInfo = await resolveServerInfo()
        const resolved = serverInfo?.url ?? (await resolveServerUrl())
        if (cancelled) return
        setServerUrl(resolved)
        setDatasetRoot(serverInfo?.datasetRoot ?? '')
        sourceFolderRef.current = serverInfo?.datasetRoot ?? ''
        setBidsName(serverInfo?.bidsName ?? '')
        setBidsDatasetDoi(serverInfo?.bidsDatasetDoi ?? '')
        setCacheRoot(serverInfo?.cacheRoot ?? '')
        setSamplePath(serverInfo?.samplePath ?? '')
        setWarmProgress(serverInfo?.warmProgress ?? null)
        const nextManifest = await fetchDesktopManifest(resolved)
        const nextVersion = await fetchDesktopManifestVersion(resolved).catch(
          () => null,
        )
        if (cancelled) return
        manifestVersionRef.current = nextVersion
        setManifest(nextManifest)
        setSelectedId(nextManifest.items[0]?.id ?? null)
        setDatasetRevision((revision) => revision + 1)
        setStatus(manifestLoadedStatus(nextManifest))
      } catch (error) {
        if (!cancelled)
          setStatus(
            error instanceof Error ? error.message : String(error),
            'error',
          )
      } finally {
        if (!cancelled) setIsStartupResolved(true)
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [setStatus])

  const refreshDesktopManifestData = useCallback(
    async (selectId?: string): Promise<DesktopManifest | null> => {
      const url = serverUrlRef.current
      if (!url) return null
      const nextManifest = await fetchDesktopManifest(url)
      manifestVersionRef.current = await fetchDesktopManifestVersion(url).catch(
        () => null,
      )
      setManifest(nextManifest)
      if (selectId && nextManifest.items.some((item) => item.id === selectId)) {
        setSelectedId(selectId)
      }
      setBackgroundStatus(manifestLoadedStatus(nextManifest))
      return nextManifest
    },
    [setBackgroundStatus],
  )

  const refreshDesktopManifest = useCallback(
    async (selectId?: string): Promise<void> => {
      await refreshDesktopManifestData(selectId)
    },
    [refreshDesktopManifestData],
  )

  // `promoteAs` overrides which path lands in recents. A bundle import opens the
  // bundle's extracted `data/` dir, but that is an app-internal copy that is
  // re-extracted on every import — so recents must remember the `.nvb`.
  // `remember: false` skips recents entirely (the bundled sample).
  const applyDatasetOpenResult = useCallback(
    async (
      result: DatasetOpenResult,
      promoteAs?: string,
      remember = true,
    ): Promise<void> => {
      const folder =
        promoteAs?.replace(/[\\/][^\\/]*$/, '') ?? result.datasetRoot
      if (sourceFolderRef.current && sourceFolderRef.current !== folder)
        onReplaceDatasetRef.current()
      sourceFolderRef.current = folder
      setManifest(null)
      setSelectedId(null)
      setServerUrl(result.url)
      setDatasetRoot(result.datasetRoot)
      setBidsName(result.bidsName ?? '')
      setBidsDatasetDoi(result.bidsDatasetDoi ?? '')
      setCacheRoot(result.cacheRoot)
      setWarmProgress(result.warmProgress ?? null)
      setDatasetRevision((revision) => revision + 1)
      setStatus(`Loading ${result.datasetRoot}.`)

      const nextManifest = await fetchDesktopManifest(result.url)
      manifestVersionRef.current = await fetchDesktopManifestVersion(
        result.url,
      ).catch(() => null)
      setManifest(nextManifest)
      setSelectedId(nextManifest.items[0]?.id ?? null)
      setStatus(
        [manifestLoadedStatus(nextManifest, result.datasetRoot), result.note]
          .filter(Boolean)
          .join(' '),
        'success',
      )
      // A single volume is remembered as itself: its folder may hold others
      // (Received collects every file handed over on iOS).
      if (remember)
        promoteRecentRef.current(
          promoteAs ?? result.openedFile ?? result.datasetRoot,
        )
    },
    [setStatus],
  )

  const openLocalDataset = useCallback(async (): Promise<void> => {
    if (isOpeningDatasetRef.current) return

    isOpeningDatasetRef.current = true
    setIsOpeningDataset(true)
    setStatus('Choosing dataset directory.')
    try {
      const result = await openDatasetDirectory()
      if (!result) {
        setStatus('Open directory cancelled.')
        return
      }
      await applyDatasetOpenResult(result)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      isOpeningDatasetRef.current = false
      setIsOpeningDataset(false)
    }
  }, [applyDatasetOpenResult, setStatus])

  const openLocalVolumeFile = useCallback(async (): Promise<void> => {
    if (isOpeningDatasetRef.current) return

    isOpeningDatasetRef.current = true
    setIsOpeningDataset(true)
    setStatus('Choosing a volume.')
    try {
      const path = await pickVolumeFile()
      if (!path) {
        setStatus('Open file cancelled.')
        return
      }
      const isConverted = needsConversion(path)
      if (isConverted) setStatus(`Converting ${path} to NIfTI.`)
      // A single file opens as a single-volume dataset, the only kind the iOS
      // picker can give. Recents keep the original, so a reopen converts again.
      await applyDatasetOpenResult(
        await openDatasetByPath(await asNifti(path)),
        isConverted ? path : undefined,
      )
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      isOpeningDatasetRef.current = false
      setIsOpeningDataset(false)
    }
  }, [applyDatasetOpenResult, setStatus])

  const openRecentDataset = useCallback(
    async (
      path: string,
      options?: { promoteAs?: string; remember?: boolean },
    ): Promise<boolean> => {
      if (isOpeningDatasetRef.current) return false

      isOpeningDatasetRef.current = true
      setIsOpeningDataset(true)
      setStatus(`Opening ${options?.promoteAs ?? path}.`)
      try {
        const result = await openDatasetByPath(path)
        await applyDatasetOpenResult(
          result,
          options?.promoteAs,
          options?.remember,
        )
        return true
      } catch (error) {
        setStatus(
          error instanceof Error ? error.message : String(error),
          'error',
        )
        return false
      } finally {
        isOpeningDatasetRef.current = false
        setIsOpeningDataset(false)
      }
    },
    [applyDatasetOpenResult, setStatus],
  )

  const openSampleDataset = useCallback(async (): Promise<boolean> => {
    if (!samplePath) return false
    const opened = await openRecentDataset(samplePath, { remember: false })
    // The default status names the app bundle's Resources folder.
    if (opened) setStatus('Opened the MNI152 sample template.', 'success')
    return opened
  }, [openRecentDataset, samplePath, setStatus])

  const closeDataset = useCallback(async (): Promise<void> => {
    await closeDatasetOnHost()
    sourceFolderRef.current = ''
    // An empty serverUrl stops the manifest poll until the next open.
    manifestVersionRef.current = null
    setManifest(null)
    setSelectedId(null)
    setServerUrl('')
    setDatasetRoot('')
    setBidsName('')
    setBidsDatasetDoi('')
    setCacheRoot('')
    setWarmProgress(null)
    setDatasetRevision((revision) => revision + 1)
    setStatus('Cleared.')
  }, [setStatus])

  useEffect(() => {
    if (!serverUrl) return
    let cancelled = false
    let inFlight = false

    async function refreshChangedManifest(): Promise<void> {
      if (cancelled || inFlight) return
      inFlight = true
      try {
        const nextVersion = await fetchDesktopManifestVersion(serverUrl)
        if (cancelled) return
        if (manifestRef.current && manifestVersionRef.current === nextVersion) {
          return
        }

        const nextManifest = await fetchDesktopManifest(serverUrl)
        if (cancelled) return

        manifestVersionRef.current = nextVersion
        setManifest(nextManifest)
        const currentSelectedId = selectedIdRef.current
        if (
          !currentSelectedId ||
          !nextManifest.items.some((item) => item.id === currentSelectedId)
        ) {
          setSelectedId(nextManifest.items[0]?.id ?? null)
        }
        setBackgroundStatus(manifestLoadedStatus(nextManifest))
      } catch {
        try {
          const serverInfo = await resolveServerInfo()
          if (cancelled || !serverInfo || serverInfo.url === serverUrl) return
          setServerUrl(serverInfo.url)
          setDatasetRoot(serverInfo.datasetRoot ?? '')
          setBidsName(serverInfo.bidsName ?? '')
          setBidsDatasetDoi(serverInfo.bidsDatasetDoi ?? '')
          setCacheRoot(serverInfo.cacheRoot ?? '')
          setWarmProgress(serverInfo.warmProgress ?? null)
          setDatasetRevision((revision) => revision + 1)
        } catch {
          // Server unreachable; keep current state and retry on the next tick.
        }
      } finally {
        inFlight = false
      }
    }

    void refreshChangedManifest()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refreshChangedManifest()
    }, 5000)
    const onFocus = (): void => {
      void refreshChangedManifest()
    }
    window.addEventListener('focus', onFocus)

    return () => {
      cancelled = true
      window.clearInterval(interval)
      window.removeEventListener('focus', onFocus)
    }
  }, [serverUrl, setBackgroundStatus])

  useEffect(() => {
    if (!serverUrl) return
    let cancelled = false
    let inFlight = false

    async function refreshWarmProgress(): Promise<void> {
      if (cancelled || inFlight) return
      inFlight = true
      try {
        const serverInfo = await resolveServerInfo()
        if (!cancelled) setWarmProgress(serverInfo?.warmProgress ?? null)
      } finally {
        inFlight = false
      }
    }

    void refreshWarmProgress()
    const interval = window.setInterval(() => {
      if (!document.hidden) void refreshWarmProgress()
    }, 1000)

    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [serverUrl])

  return {
    bidsDatasetDoi,
    bidsName,
    cacheRoot,
    datasetRevision,
    datasetRoot,
    isOpeningDataset,
    isStartupResolved,
    items,
    latestStatus,
    manifest,
    samplePath,
    selected,
    selectedId,
    serverUrl,
    status: statusLine.text,
    statusTone: statusLine.tone,
    warmProgress,
    openLocalDataset,
    openLocalVolumeFile,
    openRecentDataset,
    openSampleDataset,
    closeDataset,
    refreshDesktopManifest,
    refreshDesktopManifestData,
    setSelectedId,
    setStatus,
  }
}
