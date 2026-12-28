import { invoke, isTauri } from '@tauri-apps/api/core'
import { ask, open } from '@tauri-apps/plugin-dialog'
import { convertDicom, DICOM_EXTENSIONS } from './dicom'
import { asNifti, type PathCheck, VOLUME_DIALOG_FILTER } from './droppedFiles'
import { keepPickedFile } from './openedFiles'

export type Backend = 'webgl2' | 'webgpu'

/** How the footer status line presents a message. */
export type StatusTone = 'info' | 'success' | 'error'
export type Axis = 'axial' | 'coronal' | 'sagittal'

export interface WorldRect {
  x: number
  y: number
  width: number
  height: number
}

export interface DesktopVolumeLevel {
  level: number
  factor?: number
  shape: [number, number, number]
  spacing?: [number, number, number]
  ready?: boolean
  bytes?: number | null
  raw?: string
}

export interface DesktopItem {
  id: string
  type: string
  label: string
  role?: 'source' | 'overlay' | 'derived'
  index: number
  bounds: WorldRect
  format: string
  shape: [number, number, number]
  spacing: [number, number, number]
  dtype: string
  /** 'freesurfer' marks a segmentation in FreeSurfer's label codes. */
  intentName?: string
  manifest: string
  metadata: string
  preview: {
    axis: Axis
    slice: number
    service: string
    image: string
  }
  levels: DesktopVolumeLevel[]
  brickTemplate?: string
  sliceServices?: Record<Axis, string>
  derivedFrom?: string | null
  derivation?: VolumeDerivation | null
}

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue }

export interface JsonSidecar {
  kind: 'json'
  name: string
  path?: string
  metadata: JsonValue
}

export interface VolumeMetadata {
  id: string
  label?: string
  role?: 'source' | 'overlay' | 'derived'
  format?: string
  shape?: [number, number, number]
  spacing?: [number, number, number]
  dtype?: string
  sourcePath?: string | null
  derivedFrom?: string | null
  derivation?: VolumeDerivation | null
  sidecars?: JsonSidecar[]
  [key: string]: JsonValue | JsonSidecar[] | VolumeDerivation | undefined
}

export interface VolumeDerivation {
  operation: string
  sourcePath: string
  outputPath: string
}

export interface DesktopManifest {
  type: 'VolumeDesktop'
  id: string
  label: string
  profile: string
  tileSize: number
  gap: number
  world: {
    width: number
    height: number
    units: string
    columns: number
    rows: number
  }
  itemCount: number
  /** NIfTI files found in the dataset (excludes overlays and derivatives). */
  totalDiscovered?: number
  /** True when the volume cap left some of `totalDiscovered` out of `items`. */
  truncated?: boolean
  items: DesktopItem[]
}

/**
 * Plain-language notice when the dataset has more volumes than NeuroVue shows,
 * e.g. "Showing 512 of 1,284 volumes". Null when nothing was left out.
 */
export function truncationNotice(manifest: DesktopManifest): string | null {
  if (!manifest.truncated || manifest.totalDiscovered === undefined) return null
  const shown = manifest.items.filter(
    (item) => (item.role ?? 'source') === 'source',
  ).length
  return `Showing ${shown.toLocaleString()} of ${manifest.totalDiscovered.toLocaleString()} volumes`
}

/**
 * True while the only dataset is the MNI152 template NeuroVue ships (or falls
 * back to): every source volume is the `mni152` entry and the dataset root is
 * inside an app bundle (`….app/…`, macOS and iOS), is a `resources` dir (the
 * `tauri dev` resource dir), or is unresolved. niimath
 * derivatives of the sample don't count, so it keeps its plain label.
 */
export function isBundledSampleDataset(
  items: readonly DesktopItem[],
  datasetRoot: string,
): boolean {
  const sources = items.filter((item) => (item.role ?? 'source') === 'source')
  if (sources.length === 0 || sources.some((item) => item.id !== 'mni152')) {
    return false
  }
  return datasetRoot === '' || /(\.app(\/|$)|\/resources\/?$)/.test(datasetRoot)
}

/** Status-line text for a freshly loaded manifest. */
export function manifestLoadedStatus(
  manifest: DesktopManifest,
  datasetRoot?: string,
): string {
  if (manifest.itemCount === 0) return 'No dataset open.'
  const from = datasetRoot ? ` from ${datasetRoot}` : ''
  const notice = truncationNotice(manifest)
  return notice
    ? `${notice}${from}. Only the first ones by file path are loaded.`
    : `${volumeCountLabel(manifest.itemCount)} loaded${from}.`
}

/** "1 volume" / "265 volumes". */
export function volumeCountLabel(count: number): string {
  return `${count.toLocaleString()} ${count === 1 ? 'volume' : 'volumes'}`
}

export interface DesktopManifestVersion {
  id: string
  version: string
}

export interface WarmProgress {
  active: boolean
  completed: number
  total: number
}

export interface ServerInfo {
  url: string
  port: number
  volumeCount: number
  datasetRoot?: string | null
  cacheRoot?: string
  bidsName?: string | null
  bidsVersion?: string | null
  bidsDatasetDoi?: string | null
  warmProgress?: WarmProgress
  /** The bundled MNI152 sample, offered on the Welcome screen. */
  samplePath?: string | null
}

export interface DatasetOpenResult {
  url: string
  port: number
  volumeCount: number
  datasetRoot: string
  /** What was opened, when datasetRoot isn't it: a single volume (datasetRoot
   *  is its folder) or DICOM (datasetRoot is the converted copy). */
  openedFile?: string | null
  /** What the conversion did, for the status line. */
  note?: string
  cacheRoot: string
  bidsName?: string | null
  bidsVersion?: string | null
  bidsDatasetDoi?: string | null
  warmProgress?: WarmProgress
}

export interface OverlayAddResult {
  id: string
  label: string
  volumeCount: number
  warmProgress?: WarmProgress
}

export interface RuntimeCapabilities {
  terminalAvailable: boolean
  nativeNiimathAvailable: boolean
  airdropAvailable: boolean
  fileDialogsAvailable: boolean
  /** The sandboxed Mac App Store build: no terminal or pipelines. */
  appStoreEdition: boolean
}

export interface ClipPlane {
  id: string
  label: string
  enabled: boolean
  depth: number
  azimuth: number
  elevation: number
}

const BROWSER_REFERENCE_SERVER = 'http://127.0.0.1:8087'
const BROWSER_RUNTIME_CAPABILITIES: RuntimeCapabilities = {
  terminalAvailable: false,
  nativeNiimathAvailable: false,
  airdropAvailable: false,
  fileDialogsAvailable: true,
  appStoreEdition: false,
}

let runtimeCapabilities: Promise<RuntimeCapabilities> | undefined

export function resolveRuntimeCapabilities(): Promise<RuntimeCapabilities> {
  runtimeCapabilities ??= invoke<RuntimeCapabilities>(
    'neurovue_runtime_capabilities',
  ).catch(() => BROWSER_RUNTIME_CAPABILITIES)
  return runtimeCapabilities
}

export async function resolveServerInfo(): Promise<ServerInfo | null> {
  try {
    const info = await invoke<ServerInfo>('neurovue_server_info')
    return {
      ...info,
      url: trimTrailingSlash(info.url),
    }
  } catch {
    return null
  }
}

export async function resolveServerUrl(): Promise<string> {
  const queryUrl = new URLSearchParams(window.location.search).get('server')
  if (queryUrl) return trimTrailingSlash(queryUrl)

  return (await resolveServerInfo())?.url ?? BROWSER_REFERENCE_SERVER
}

// A stalled local server must surface as a retryable error, not a hung spinner.
// Generous because the first manifest of a large BIDS dataset is built on demand.
export const SERVER_REQUEST_TIMEOUT_MS = 30_000

/** AbortSignal.timeout, which WebKit lacks before Safari 16 (iOS 15, macOS 10.15 WebView). */
export function timeoutSignal(ms: number): AbortSignal {
  if ('timeout' in AbortSignal) return AbortSignal.timeout(ms)
  const controller = new AbortController()
  setTimeout(
    () =>
      controller.abort(new DOMException('signal timed out', 'TimeoutError')),
    ms,
  )
  return controller.signal
}

export async function fetchDesktopManifest(
  serverUrl: string,
): Promise<DesktopManifest> {
  const response = await fetch(
    `${trimTrailingSlash(serverUrl)}/iiif/desktop/neuro/manifest`,
    { signal: timeoutSignal(SERVER_REQUEST_TIMEOUT_MS) },
  )
  if (!response.ok) {
    throw new Error(
      `Desktop manifest request failed with HTTP ${response.status}.`,
    )
  }
  return absolutizeServerUrls(
    await response.json(),
    serverBaseHref(serverUrl),
  ) as DesktopManifest
}

// The web server (neurovue-web) describes its routes relative to itself
// ("./volumes/..."). Resolve them against the page's base, not
// `location.href`: behind a path-prefix proxy (Neurodesk) the page carries a
// <base href> for the prefix and the proxy rewrites the address bar to drop
// it, and NiiVue's loader resolves string URLs against `location.href`.
// `document.baseURI` honours <base>, so absolute URLs reach NiiVue intact.
export function serverBaseHref(serverUrl: string): string {
  const base = typeof document === 'undefined' ? undefined : document.baseURI
  if (!base) return `${trimTrailingSlash(serverUrl)}/`
  return new URL(`${trimTrailingSlash(serverUrl)}/`, base).href
}

// Prefix-concatenate rather than `new URL()` each value: URL templates such as
// `brickTemplate` carry `{level}` placeholders a URL parser would
// percent-encode.
export function absolutizeServerUrls(
  value: unknown,
  baseHref: string,
): unknown {
  if (typeof value === 'string') {
    return value.startsWith('./') ? baseHref + value.slice(2) : value
  }
  if (Array.isArray(value)) {
    return value.map((entry) => absolutizeServerUrls(entry, baseHref))
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        absolutizeServerUrls(entry, baseHref),
      ]),
    )
  }
  return value
}

export async function fetchDesktopManifestVersion(
  serverUrl: string,
): Promise<string> {
  const response = await fetch(
    `${trimTrailingSlash(serverUrl)}/iiif/desktop/neuro/version`,
    { signal: timeoutSignal(SERVER_REQUEST_TIMEOUT_MS) },
  )
  if (!response.ok) {
    throw new Error(
      `Desktop manifest version request failed with HTTP ${response.status}.`,
    )
  }
  const payload = (await response.json()) as DesktopManifestVersion
  return payload.version
}

export async function fetchVolumeMetadata(
  item: DesktopItem,
): Promise<VolumeMetadata> {
  const response = await fetch(item.metadata, {
    signal: timeoutSignal(SERVER_REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(
      `Volume metadata request failed with HTTP ${response.status}.`,
    )
  }
  return response.json() as Promise<VolumeMetadata>
}

export function rawVolumeUrl(item: DesktopItem): string {
  return (
    item.levels.find((level) => level.level === 0)?.raw ??
    item.levels[0]?.raw ??
    item.manifest
  )
}

export async function openDatasetDirectory(): Promise<DatasetOpenResult | null> {
  const selected = await open({
    directory: true,
    multiple: false,
    title: 'Open NeuroVue dataset folder',
  })
  if (!selected || Array.isArray(selected)) return null
  return openDatasetByPath(selected)
}

/** The path of the volume picked, or null when cancelled. */
export async function pickVolumeFile(): Promise<string | null> {
  const selected = await open({
    directory: false,
    multiple: false,
    title: 'Open volume',
    filters: [
      {
        ...VOLUME_DIALOG_FILTER,
        extensions: [...VOLUME_DIALOG_FILTER.extensions, ...DICOM_EXTENSIONS],
      },
    ],
  })
  if (!selected || Array.isArray(selected)) return null
  return keepPickedFile(selected)
}

export async function openOverlayVolume(): Promise<OverlayAddResult | null> {
  const selected = await open({
    directory: false,
    multiple: false,
    title: 'Open NeuroVue overlay volume',
    filters: [VOLUME_DIALOG_FILTER],
  })
  if (!selected || Array.isArray(selected)) return null
  return addOverlayVolumeByPath(await keepPickedFile(selected))
}

export async function openDatasetByPath(
  path: string,
): Promise<DatasetOpenResult> {
  await offerFolderGrant(path)
  try {
    return await openNiftiDataset(path)
  } catch (error) {
    // Nothing the server reads there; it may be DICOM.
    const converted = await convertDicom(path)
    if (!converted) throw error
    // Recents keep the original, so a reopen converts it again.
    return {
      ...(await openNiftiDataset(converted.folder)),
      openedFile: path,
      note: converted.note,
    }
  }
}

async function openNiftiDataset(path: string): Promise<DatasetOpenResult> {
  const result = await invoke<DatasetOpenResult>('open_dataset_path', { path })
  return { ...result, url: trimTrailingSlash(result.url) }
}

// The Mac App Store sandbox grants a picked or dropped file alone; its JSON
// sidecars beside it stay hidden until the person picks the folder too.
async function offerFolderGrant(path: string): Promise<void> {
  if (!isTauri()) return
  const folder = await invoke<string | null>('folder_to_grant', { path })
  if (!folder) return
  const name = path.split(/[\\/]/).pop()
  const allow = await ask(
    `NeuroVue can open ${name}, but not the files beside it, such as its JSON sidecar. Choose its folder to let NeuroVue read them.`,
    {
      title: 'Allow the folder',
      okLabel: 'Choose Folder',
      cancelLabel: 'Not Now',
    },
  )
  if (!allow) return
  const picked = await open({
    directory: true,
    multiple: false,
    defaultPath: folder,
    title: 'Allow NeuroVue to read this folder',
  })
  if (typeof picked === 'string') await invoke('grant_folder', { path: picked })
}

export async function closeDataset(): Promise<void> {
  await invoke('close_dataset')
}

/**
 * Cuts the block with these world-mm corners out of a volume at full
 * resolution; the server adds it as a derived volume and returns its id.
 */
export async function cropVolumeBlock(
  volumeId: string,
  corners: [number, number, number][],
): Promise<string> {
  return invoke<string>('crop_volume_block', { volumeId, corners })
}

export async function addOverlayVolumeByPath(
  path: string,
  allowed?: PathCheck,
): Promise<OverlayAddResult> {
  return invoke<OverlayAddResult>('add_overlay_volume_path', {
    path: await asNifti(path, allowed),
  })
}

// All planes start off: 3D opens as a whole brain, and the user turns on the
// cut they want. Bundles store only enabled planes and merge onto these, so a
// saved view restores exactly the planes it had.
export function defaultClipPlanes(): ClipPlane[] {
  return [
    {
      id: 'anterior',
      label: 'Anterior',
      enabled: false,
      depth: 0,
      azimuth: 180,
      elevation: 0,
    },
    {
      id: 'inferior',
      label: 'Inferior',
      enabled: false,
      depth: 0,
      azimuth: 0,
      elevation: -90,
    },
    {
      id: 'right',
      label: 'Right',
      enabled: false,
      depth: 0,
      azimuth: 90,
      elevation: 0,
    },
  ]
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '')
}
