import type { RunStructured } from '@medview/neuroflow-react'
import type { NiiVueLocation } from '@niivue/niivue'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { ask } from '@tauri-apps/plugin-dialog'
import {
  AlertTriangle,
  Boxes,
  Brain,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDot,
  Columns2,
  Copy,
  Crosshair,
  Database,
  Download,
  Eye,
  EyeOff,
  FileJson,
  FolderOpen,
  GripHorizontal,
  GripVertical,
  Keyboard,
  Layers,
  LayoutGrid,
  LayoutPanelLeft,
  LoaderCircle,
  Maximize2,
  Minimize2,
  Mouse,
  PackageOpen,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Save,
  Scan,
  Send,
  Shapes,
  Share2,
  SlidersHorizontal,
  SquareTerminal,
  Table2,
  Tablet,
  Workflow,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import {
  type CSSProperties,
  Fragment,
  type JSX,
  lazy,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'
import neurovueIconUrl from '../src-tauri/icons/neurovue-icon.svg?url'
import { Acknowledgements } from './components/Acknowledgements'
import { AgentSetupHelp } from './components/AgentSetupHelp'
import {
  ControlsHelp,
  isEditableTarget,
  useControlsHelpKey,
  WheelBadge,
} from './components/ControlsHelp'
import {
  DatasetDesktop,
  MAX_DESKTOP_ZOOM,
  MIN_DESKTOP_ZOOM,
  zoomBy,
} from './components/DatasetDesktop'
import { DeckPanel, PresentBar } from './components/DeckPanel'
import { NiimathOperationsPanel } from './components/NiimathOperationsPanel'
import {
  DEFAULT_VIEW_MODE,
  loadRememberedViewMode,
  type NiiVueLike,
  type NiivueRenderLayer,
  NiivueStage,
  type StageSnapshot,
  type StageViewTarget,
  type ViewModeId,
} from './components/NiivueStage'
import { PaneViewer } from './components/PaneViewer'
import { RenderShadingSection } from './components/RenderShadingSection'
import {
  type SlideCapture,
  SlideStage,
  type SlideWork,
} from './components/SlideStage'
import { TerminalPanel } from './components/TerminalPanel'
import { VolumeFilterPanel } from './components/VolumeFilterPanel'
import { VolumeTable } from './components/VolumeTable'
import { WelcomeScreen } from './components/WelcomeScreen'
import { type BlockSelection, blockSizeMM } from './domain/blockPick'
import {
  BLOCK_GRID_OPTIONS,
  type BlockSettings,
  blockGridLabel,
  blocksAreTiled,
  DEFAULT_BLOCK_SETTINGS,
  MAX_EXPLODE,
  MIN_EXPLODE,
} from './domain/blocks'
import {
  applyBundleView,
  attachDrawing,
  type BundlePane,
  type BundleReadResult,
  buildBundlePane,
  bundleSlide,
  bundleVerifyFailures,
  bundleViewsReadable,
  bundleVolumeIds,
  clearStoredData,
  type DrawingBase,
  type ExportBundleResult,
  enableReceiving,
  exportDatasetBundle,
  focusedPane,
  formatBundleBytes,
  isBundlePath,
  isDocumentPath,
  isReceiving,
  listSendTargets,
  pickBundle,
  readBundle,
  type SendTarget,
  sendDrawingToDevice,
  sendViewToDevice,
  shareViewViaAirDrop,
  stageBundleBytes,
} from './domain/bundle'
import {
  type DeckStep,
  followView,
  gzip,
  MAX_PANES,
  once,
  type PaneLayout,
  paneOrder,
  remapBundleView,
  stageDeck,
} from './domain/deck'
import type {
  Backend,
  ClipPlane,
  DesktopItem,
  JsonValue,
  OverlayAddResult,
  VolumeMetadata,
  WarmProgress,
} from './domain/desktop'
import {
  addOverlayVolumeByPath,
  cropVolumeBlock,
  defaultClipPlanes,
  fetchVolumeMetadata,
  isBundledSampleDataset,
  openOverlayVolume,
  resolveRuntimeCapabilities,
  SERVER_REQUEST_TIMEOUT_MS,
  timeoutSignal,
  truncationNotice,
  volumeCountLabel,
} from './domain/desktop'
import {
  convertToNifti,
  needsConversion,
  onFilesDropped,
  type PathCheck,
  planDrop,
  savePastedFile,
} from './domain/droppedFiles'
import { fileKey, type KeptWork } from './domain/keptWork'
import {
  type ResolvedWindow,
  resolveColormap,
  thresholdMax,
} from './domain/layerWindow'
import {
  currentLayoutTier,
  type LayoutTier,
  panelsForTierChange,
} from './domain/layoutTier'
import {
  isTract,
  type MeshLayer,
  meshColorFromHex,
  meshColorHex,
  type PlacedSurfaces,
  pickSurfaceFiles,
  readBundleMeshes,
  readSurfaceFiles,
  type SurfaceLayer,
  type SurfaceLayerAuto,
} from './domain/meshes'
import {
  createNeuroflowClient,
  isAvailable,
  isNifti,
  outputArtifacts,
} from './domain/neuroflowClient'
import { onFilesOpened, takeOpenedFile } from './domain/openedFiles'
import {
  groupOverlaysByRun,
  type OverlayRun,
  type RunTag,
  supersededRunOverlays,
} from './domain/overlayRuns'
import type { BatchTarget } from './domain/pipelineTargets'
import { readMaskFile } from './domain/saveFile'
import { DEFAULT_RENDER_SHADING, type RenderShading } from './domain/shading'
import { packInk, unpackInk } from './domain/slideFiles'
import { openSlideUrl, type SlideFrame, slideName } from './domain/slides'
import { COARSE_POINTER } from './domain/stageControls'
import { pushCut, stackLevels } from './domain/subvolumeStack'
import {
  type DatasetView,
  loadRememberedDatasetView,
  loadRememberedUiMode,
  rememberDatasetView,
  rememberUiMode,
  type UiMode,
} from './domain/uiMode'
import {
  formatVoxelSpacing,
  volumeFacetCounts,
  volumeFolderLabel,
  volumeImageTypeDisplay,
  volumeImageTypeLabel,
  volumeRoleLabel,
  volumeSession,
  volumeSubject,
  volumeSummary,
} from './domain/volumeFacets'
import { resolveAgentPath, useAgentClient } from './hooks/useAgentClient'
import { useClipPlanes } from './hooks/useClipPlanes'
import { useDatasetManifest } from './hooks/useDatasetManifest'
import { useLayoutTier } from './hooks/useLayoutTier'
import {
  EXPRESS_VIEW_SHORTCUT,
  useExpressMenuLabel,
  useNativeMenu,
  useRecentMenu,
} from './hooks/useNativeMenu'
import {
  isInContainerTemp,
  rebaseContainerPath,
  recentDatasetLabel,
  useRecentDatasets,
} from './hooks/useRecentDatasets'
import { useSendOffer } from './hooks/useSendOffer'
import { useTerminalDock } from './hooks/useTerminalDock'
import { filterVolumes, useVolumeFilters } from './hooks/useVolumeFilters'
import { useVolumeMetadata } from './hooks/useVolumeMetadata'

const MIN_SPLIT = 34
const MAX_SPLIT = 80
const DEFAULT_BASE_COLORMAP = 'gray'
const DEFAULT_ATLAS_COLORMAP = 'actc'
const DEFAULT_OVERLAY_COLORMAPS = ['magma', 'viridis', 'actc'] as const
// Default layer opacities (used when a layer has no explicit opacity setting).
const DEFAULT_OVERLAY_OPACITY = 0.48
const DEFAULT_ATLAS_OPACITY = 0.34
const MASK_OVERLAY_OPACITY = 0.4
// Listed first; the rest of NiiVue's continuous maps follow alphabetically.
const COMMON_COLORMAPS = [
  { value: 'gray', label: 'Gray' },
  { value: 'bone', label: 'Bone' },
  { value: 'viridis', label: 'Viridis' },
  { value: 'magma', label: 'Magma' },
  { value: 'actc', label: 'ACTC' },
  { value: 'warm_cool', label: 'Warm/Cool (diverging)' },
  { value: 'red', label: 'Red' },
]
type ColormapOption = { value: string; label: string }
// A label table, so NiiVue leaves it out of the continuous maps.
const FREESURFER_COLORMAP = { value: 'Freesurfer', label: 'FreeSurfer labels' }

function colormapOptions(builtin: readonly string[]): ColormapOption[] {
  const common = new Set(COMMON_COLORMAPS.map((option) => option.value))
  return [
    ...COMMON_COLORMAPS,
    ...builtin
      // NiiVue capitalizes its names and matches them case-insensitively.
      .filter((name) => !common.has(name.toLowerCase()))
      .sort()
      .map((name) => ({ value: name, label: name.replace(/_/g, ' ') })),
  ]
}

// Prefer WebGPU when the platform exposes it, falling back to WebGL2 otherwise.
function preferredBackend(): Backend {
  if (typeof navigator === 'undefined') return 'webgl2'
  // iOS WebKit exposes `navigator.gpu`, but NiiVue's WebGPU path renders
  // unreliably in the iOS WKWebView (black canvas). WebGL2 is the guaranteed
  // baseline on iOS — see AGENTS.md — so force it there regardless of gpu.
  if (isAppleMobile()) return 'webgl2'
  return 'gpu' in navigator ? 'webgpu' : 'webgl2'
}

// `navigator.gpu` can exist with no usable adapter (e.g. Chrome on Linux, where
// WebGPU is off by default, or a GPU-less Neurodesk session). Confirm one is
// available so those cases fall back to WebGL2 instead of failing to render.
async function hasWebGpuAdapter(): Promise<boolean> {
  const gpu = (
    navigator as Navigator & {
      gpu?: { requestAdapter(): Promise<unknown> }
    }
  ).gpu
  if (!gpu) return false
  try {
    return (await gpu.requestAdapter()) != null
  } catch {
    return false
  }
}

function isAppleMobile(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/iPad|iPhone|iPod/.test(ua)) return true
  // iPadOS 13+ presents a desktop (Macintosh) UA; disambiguate via touch.
  return ua.includes('Macintosh') && navigator.maxTouchPoints > 1
}

const FLIPPED_CLIP_ORIENTATIONS: Record<
  string,
  Pick<ClipPlane, 'azimuth' | 'elevation'>
> = {
  anterior: { azimuth: 0, elevation: 0 },
  inferior: { azimuth: 0, elevation: 90 },
  right: { azimuth: 270, elevation: 0 },
}
type MouseContext = 'desktop' | 'niivue' | null
type SidePanelTab = 'inspect' | 'operations'

// Per-layer display settings, keyed by item id. An absent entry (or absent
// field) means "use the default": NiiVue's robust auto range for `window`, the
// role-based fallback for `colormap`. Opacity/hidden/threshold land in later
// phases of the layer-controls redesign.
// A layer's world-space (mm) axis-aligned bounding box, as reported by NiiVue.
interface LayerExtent {
  min: number[]
  max: number[]
}

interface LayerSettings {
  colormap?: string
  opacity?: number
  // Visibility override. `hidden` renders the layer at opacity 0 without
  // touching `opacity`, so toggling it back on restores the stored value.
  hidden?: boolean
  window?: { min: number; max: number }
}

/** Resolves after `count` animation frames, once React's updates have laid out. */
function nextFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => {
      if (left === 0) return resolve()
      // WebKit pauses rAF while the window is offscreen; the timer keeps agent calls from hanging.
      let done = false
      const next = () => {
        if (done) return
        done = true
        clearTimeout(timer)
        step(left - 1)
      }
      const timer = setTimeout(next, 100)
      requestAnimationFrame(next)
    }
    step(count)
  })
}

// A window an agent opened with open_window (see src-tauri/src/mcp.rs). It
// starts empty rather than reopening the last dataset, which the launch
// window shows already.
const isViewerWindow = (() => {
  try {
    return getCurrentWebviewWindow().label.startsWith('viewer-')
  } catch {
    // Not under Tauri (browser-only development).
    return false
  }
})()

/** A send an agent started (send_to_device), as send_status reports it. */
interface AgentSend {
  state: 'sending' | 'sent' | 'failed'
  device: string
  volumes?: number
  bytes?: number
  error?: string
}

import type { PipelineAgent } from './components/PipelineViewHost'

// Lazy: keeps @xyflow/react and the package CSS out of the initial (and iOS) bundle.
const PipelineViewHost = lazy(() =>
  import('./components/PipelineViewHost').then((m) => ({
    default: m.PipelineViewHost,
  })),
)

const NO_MESHES: MeshLayer[] = []

export function App(): JSX.Element {
  const splitRef = useRef<HTMLElement | null>(null)
  const [backend, setBackend] = useState<Backend>(preferredBackend)
  // A microscopy slide shown in place of the Welcome screen.
  const [slideUrl, setSlideUrl] = useState<string | null>(null)
  // A saved slide view to open on; null fits the slide.
  const [slideFrame, setSlideFrame] = useState<SlideFrame | null>(null)
  // Set by SlideStage: the view on show, for Share and Export.
  const slideCaptureRef = useRef<SlideCapture | null>(null)
  // What's drawn on each slide this session, by URL, so closing one keeps it.
  const slideWorkRef = useRef(new Map<string, SlideWork>())
  const keptWorkRef = useRef<KeptWork>({
    annotations: new Map(),
    drawings: new Map(),
    changed: new Set(),
    view: null,
  })
  // Probe once at startup, from the initial choice rather than state, so a
  // downgrade doesn't re-trigger it.
  useEffect(() => {
    if (preferredBackend() !== 'webgpu') return
    let cancelled = false
    void hasWebGpuAdapter().then((ok) => {
      if (!ok && !cancelled) setBackend('webgl2')
    })
    return () => {
      cancelled = true
    }
  }, [])
  const {
    recentDatasets,
    promoteRecent,
    removeRecent,
    clearRecents,
    pruneExtractedBundleDirs,
    rebaseContainerPaths,
    reopenLast,
    setReopenLast,
  } = useRecentDatasets()
  const onReplaceDatasetRef = useRef(() => {})
  const {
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
    openLocalDataset,
    openLocalVolumeFile,
    openRecentDataset,
    openSampleDataset,
    closeDataset,
    samplePath,
    refreshDesktopManifest,
    refreshDesktopManifestData,
    selected,
    serverUrl,
    setSelectedId,
    setStatus,
    status,
    statusTone,
    warmProgress,
  } = useDatasetManifest({
    promoteRecent,
    onReplaceDataset: () => onReplaceDatasetRef.current(),
  })
  // An error or a request keeps the bar until the next action, so the passing notes give way.
  const statusHoldsBar = statusTone === 'error' || statusTone === 'action'
  // What researchers call this dataset: its BIDS name, else its folder name.
  // The bundled sample gets a plain label instead of its path inside the app.
  const isSampleDataset = useMemo(
    () => manifest !== null && isBundledSampleDataset(items, datasetRoot),
    [manifest, items, datasetRoot],
  )
  const datasetName = isSampleDataset
    ? 'Sample: MNI152 template'
    : bidsName || (datasetRoot ? recentDatasetLabel(datasetRoot) : '')
  const datasetNotice = useMemo(
    () => (manifest ? truncationNotice(manifest) : null),
    [manifest],
  )
  // Drop recents left over from when a bundle import recorded its extracted
  // `data/` dir. Needs the server's real cacheRoot, so it runs once that arrives.
  useEffect(() => {
    if (cacheRoot) pruneExtractedBundleDirs(cacheRoot)
  }, [cacheRoot, pruneExtractedBundleDirs])
  // On iOS, point recents at the current container (it changes on every
  // update) and drop ones left in its purged tmp.
  useEffect(() => {
    if (cacheRoot) rebaseContainerPaths(cacheRoot)
  }, [cacheRoot, rebaseContainerPaths])
  const [layerSettings, setLayerSettings] = useState<
    Record<string, LayerSettings>
  >({})
  // Effective intensity window NiiVue applied per layer (incl. auto-seeded
  // thresholds), reported back from NiivueStage so the UI can show the real
  // cutoff instead of a bare "auto".
  const [resolvedWindows, setResolvedWindows] = useState<
    Record<string, ResolvedWindow>
  >({})
  const handleResolvedWindows = useCallback(
    (next: Record<string, ResolvedWindow>) => {
      setResolvedWindows((prev) => {
        const prevKeys = Object.keys(prev)
        const nextKeys = Object.keys(next)
        const unchanged =
          prevKeys.length === nextKeys.length &&
          nextKeys.every(
            (id) =>
              prev[id] &&
              prev[id].min === next[id].min &&
              prev[id].max === next[id].max &&
              prev[id].robustMax === next[id].robustMax &&
              prev[id].dataMax === next[id].dataMax &&
              prev[id].showAll?.min === next[id].showAll?.min &&
              prev[id].showAll?.max === next[id].showAll?.max,
          )
        return unchanged ? prev : next
      })
    },
    [],
  )
  // Per-layer world-space bounding boxes, reported from NiivueStage after load,
  // used to flag overlays that land in a different space than the base.
  const [layerExtents, setLayerExtents] = useState<Record<string, LayerExtent>>(
    {},
  )
  const handleLayerExtents = useCallback(
    (next: Record<string, LayerExtent>) => {
      setLayerExtents((prev) => (extentsEqual(prev, next) ? prev : next))
    },
    [],
  )
  const [overlayIds, setOverlayIds] = useState<Set<string>>(() => new Set())
  // The base volume an agent removed: nothing is shown until a volume is
  // picked again, rather than falling back to the dataset's first.
  const [removedBaseId, setRemovedBaseId] = useState<string | null>(null)
  const shownBase = selected?.id === removedBaseId ? null : selected
  // Phones land on a 2D axial slice (clearer on a small screen); desktop/iPad
  // reopen the view the user last picked, else the multiplanar default.
  const [viewMode, setViewMode] = useState<ViewModeId>(() =>
    currentLayoutTier() === 'compact'
      ? 'axial'
      : (loadRememberedViewMode() ?? DEFAULT_VIEW_MODE),
  )
  const [uiMode, setUiMode] = useState<UiMode>(() =>
    loadRememberedUiMode(
      isAppleMobile() && currentLayoutTier() === 'compact' ? 'full' : 'express',
    ),
  )
  const isExpress = uiMode === 'express'
  const [shading, setShading] = useState<RenderShading>(DEFAULT_RENDER_SHADING)
  const [atlasId, setAtlasId] = useState<string | null>(null)
  // The viewer's load progress (which preview level is showing), kept for the
  // viewer-title tooltip rather than shown on the stage.
  const [renderStatus, setRenderStatus] = useState('')
  const [locationReadout, setLocationReadout] = useState<NiiVueLocation | null>(
    null,
  )
  // One-shot crosshair "go-to" request handed to NiivueStage; a fresh object per
  // request re-fires the move even for a repeated coordinate.
  const [crosshairTarget, setCrosshairTarget] = useState<{
    mm: [number, number, number]
  } | null>(null)
  // A bundle's saved view (annotations, camera, legend, tools), restored by the stage.
  const [viewTarget, setViewTarget] = useState<StageViewTarget | null>(null)
  // Reads the stage's own scene state (camera, legend, annotations, tools) for export.
  const stageSnapshotRef = useRef<(() => StageSnapshot) | null>(null)
  // The deck belongs to the dataset it was made on; another one hides it.
  const [deck, setDeck] = useState<{
    root: string | null
    steps: DeckStep[]
  }>({ root: null, steps: [] })
  const [deckStep, setDeckStep] = useState(-1)
  // Viewers side by side; like the deck, they belong to the dataset they were made on.
  const [panes, setPanes] = useState<{
    root: string | null
    layout: PaneLayout | null
  }>({ root: null, layout: null })
  const paneBusyRef = useRef(false)
  const [isPresenting, setIsPresenting] = useState(false)
  // Block (volume-chunk explode) settings, applied across every loaded layer and
  // persisted into the bundle/session.
  const [blocks, setBlocks] = useState<BlockSettings>(DEFAULT_BLOCK_SETTINGS)
  // The brick picked in the exploded view, and whether it's being cut out.
  const [blockSelection, setBlockSelection] = useState<BlockSelection | null>(
    null,
  )
  const [isCuttingBlock, setIsCuttingBlock] = useState(false)
  // Volumes cut one from another, the whole first (see subvolumeStack), and
  // the grid and explode each was left at, restored on the way back so the
  // next brick is one tap away.
  const [subvolumeStack, setSubvolumeStack] = useState<string[]>([])
  const [stackBlocks, setStackBlocks] = useState<Record<string, BlockSettings>>(
    {},
  )
  // Levels whose volumes have gone (dataset closed or changed) drop out.
  const stackLevelList = stackLevels(
    subvolumeStack.filter((id) => items.some((item) => item.id === id)),
    shownBase?.id,
  )
  const goToCoordinate = useCallback((x: number, y: number, z: number) => {
    setCrosshairTarget({ mm: [x, y, z] })
  }, [])
  const {
    clipPlanes,
    activeClipPlaneId,
    renderWheelMode,
    activeClipPlane,
    setRenderWheelMode,
    bindActiveClipPlane,
    updateClipPlane,
    changeClipPlaneDepth,
    cycleClipPlanes,
    resetClipPlanes,
    applyClipPlanes,
  } = useClipPlanes()
  // Dataset view: the grid is the hero, the viewer a preview at its side.
  const [splitPercent, setSplitPercent] = useState(66)
  const [desktopZoom, setDesktopZoom] = useState(1)
  const [mouseContext, setMouseContext] = useState<MouseContext>(null)
  const [hasPipelines, setHasPipelines] = useState(false)
  const [leftPane, setLeftPane] = useState<'dataset' | 'pipelines'>('dataset')
  const [pipelinesMounted, setPipelinesMounted] = useState(false)
  // The Operations button bumps this to open Pipelines with "Selected only".
  const [preferSelected, setPreferSelected] = useState(0)
  // Overlay item id -> the pipeline run that produced it; App state only.
  const [neuroflowRuns, setNeuroflowRuns] = useState<
    Record<string, OverlayRun>
  >({})
  useEffect(() => {
    void isAvailable().then(setHasPipelines)
  }, [])
  function revealPath(path: string): void {
    // The browser can't show a file manager: a NIfTI loads as an overlay, anything else copies its path.
    if (!isTauri() && isNifti(path)) {
      void addOverlayFromPath(path).catch((error) => setStatus(String(error)))
      return
    }
    if (!isTauri()) {
      // Outside a secure context `navigator.clipboard` is undefined; fall back to the status bar.
      void Promise.resolve()
        .then(() => navigator.clipboard.writeText(path))
        .then(
          () => setStatus(`Copied ${path}`),
          () => setStatus(path),
        )
      return
    }
    void createNeuroflowClient()
      .reveal(path)
      .catch((error) => setStatus(String(error)))
  }
  const [datasetView, setDatasetView] = useState(loadRememberedDatasetView)
  function showDatasetView(view: DatasetView): void {
    setDatasetView(view)
    rememberDatasetView(view)
  }
  function showLeftPane(pane: 'dataset' | 'pipelines'): void {
    setLeftPane(pane)
    if (pane === 'pipelines') setPipelinesMounted(true)
  }
  const pipelineAgentRef = useRef<PipelineAgent | null>(null)
  /** Shows the Pipelines view (agents drive it visibly) and waits for its handle. */
  async function pipelineAgent(): Promise<PipelineAgent> {
    if (!hasPipelines) throw new Error('Pipelines need the desktop app.')
    showDatasetPane()
    showLeftPane('pipelines')
    // ~10 s at 60 fps: the view is lazy-loaded on first use.
    for (let i = 0; i < 600 && !pipelineAgentRef.current; i++)
      await nextFrames(1)
    if (!pipelineAgentRef.current)
      throw new Error('The Pipelines view did not open.')
    return pipelineAgentRef.current
  }
  // On a phone both side panels start collapsed (off-screen drawers) so the
  // viewer is the landing surface; on desktop/iPad they start open.
  const [isFileListCollapsed, setIsFileListCollapsed] = useState(
    () => currentLayoutTier() === 'compact',
  )
  const [isControlsCollapsed, setIsControlsCollapsed] = useState(
    () => currentLayoutTier() === 'compact',
  )
  const [isRenderMaximized, setIsRenderMaximized] = useState(false)
  const [sidePanelTab, setSidePanelTab] = useState<SidePanelTab>('inspect')
  const [isOpeningOverlay, setIsOpeningOverlay] = useState(false)
  const [isExportingBundle, setIsExportingBundle] = useState(false)
  const [isImportingBundle, setIsImportingBundle] = useState(false)
  // Mirrors `isImportingBundle` for re-entrancy: the state value a handler closes
  // over is stale within the same tick, so the button's `disabled` reads state
  // while the handlers guard on the ref.
  const isImportingBundleRef = useRef(false)
  const reopenAttemptedRef = useRef(false)
  const [reopeningPath, setReopeningPath] = useState<string | null>(null)
  // Stays true while one dataset is swapped for another (the manifest is
  // briefly empty then), so only "nothing open" brings back Welcome.
  const [isWorkspaceVisible, setIsWorkspaceVisible] = useState(false)
  // Surface meshes, in draw order. They keep the workspace open on their own,
  // as Surfice shows a mesh with no volume, and go when another dataset
  // replaces the one open.
  const [meshes, setMeshes] = useState<MeshLayer[]>([])
  const meshesRef = useRef(meshes)
  meshesRef.current = meshes
  // Set while an agent's own meshes are in a viewer with no volume.
  const [hasAgentMeshes, setHasAgentMeshes] = useState(false)
  onReplaceDatasetRef.current = () => {
    meshesRef.current = []
    setMeshes([])
    setHasAgentMeshes(false)
  }
  const [surfaceAutos, setSurfaceAutos] = useState<
    Record<string, SurfaceLayerAuto>
  >({})
  const [isOpeningMesh, setIsOpeningMesh] = useState(false)
  const isBusyOpening = isOpeningDataset || isImportingBundle
  // Between two datasets the stage waits, rather than build a viewer for the
  // surfaces alone that an agent's open_path would take for the new one.
  const isSwappingDataset =
    isOpeningDataset && datasetRoot !== '' && manifest === null
  useEffect(() => {
    if (items.length > 0 || meshes.length > 0 || hasAgentMeshes)
      setIsWorkspaceVisible(true)
    else if (!isBusyOpening) setIsWorkspaceVisible(false)
  }, [items.length, meshes.length, hasAgentMeshes, isBusyOpening])
  const [isTerminalAvailable, setIsTerminalAvailable] = useState(false)
  const [isAppStoreEdition, setIsAppStoreEdition] = useState(false)
  const [isNiimathAvailable, setIsNiimathAvailable] = useState(false)
  const [isAirdropAvailable, setIsAirdropAvailable] = useState(false)
  const [isFileDialogsAvailable, setIsFileDialogsAvailable] = useState(false)
  // The web version browses the server's folders but has no export dialog.
  const canOpenFolder = isFileDialogsAvailable || !isTauri()
  const [isSharingBundle, setIsSharingBundle] = useState(false)
  // iPad only: Macs can send here once the person turns it on (#88).
  const [canTurnOnReceiving, setCanTurnOnReceiving] = useState(false)
  const [isRecentMenuOpen, setIsRecentMenuOpen] = useState(false)
  const recentMenuRef = useRef<HTMLDivElement | null>(null)
  const [isShareMenuOpen, setIsShareMenuOpen] = useState(false)
  const shareMenuRef = useRef<HTMLDivElement | null>(null)
  // Devices running NeuroVue nearby, looked for each time the share menu
  // opens; null while looking.
  const [sendTargets, setSendTargets] = useState<SendTarget[] | null>(null)
  const { isTerminalOpen, terminalHeight, toggleTerminal, setTerminalHeight } =
    useTerminalDock()
  // The express view has no dock; the terminal keeps its state for the
  // workbench.
  const isTerminalDockOpen = isTerminalAvailable && isTerminalOpen && !isExpress

  useEffect(() => {
    let favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!favicon) {
      favicon = document.createElement('link')
      favicon.rel = 'icon'
      document.head.appendChild(favicon)
    }
    favicon.type = 'image/svg+xml'
    favicon.href = neurovueIconUrl
  }, [])

  useEffect(() => {
    let cancelled = false
    void resolveRuntimeCapabilities().then((capabilities) => {
      if (cancelled) return
      setIsTerminalAvailable(capabilities.terminalAvailable)
      setIsNiimathAvailable(capabilities.nativeNiimathAvailable)
      setIsAirdropAvailable(capabilities.airdropAvailable)
      setIsFileDialogsAvailable(capabilities.fileDialogsAvailable)
      setIsAppStoreEdition(capabilities.appStoreEdition)
      if (capabilities.airdropAvailable && !capabilities.fileDialogsAvailable) {
        void isReceiving().then(
          (receiving) => !cancelled && setCanTurnOnReceiving(!receiving),
        )
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  // Panel defaults follow the layout tier live (rotation, Split View, window
  // resize), but only when the tier changes, so a panel the user opened stays.
  const layoutTier = useLayoutTier()
  const previousTierRef = useRef<LayoutTier | null>(null)
  useEffect(() => {
    const previous = previousTierRef.current
    if (!layoutTier || layoutTier === previous) return
    previousTierRef.current = layoutTier
    // Phones land on a 2D axial slice; later entries keep the user's view.
    if (previous === null && layoutTier === 'compact') setViewMode('axial')
    const panels = panelsForTierChange(previous, layoutTier)
    if (panels.fileList !== undefined) setIsFileListCollapsed(panels.fileList)
    if (panels.controls !== undefined) setIsControlsCollapsed(panels.controls)
  }, [layoutTier])

  // iPadOS 26 draws a window's controls over its top-left corner without
  // reporting them as a safe area, so the header clears them in a window.
  useEffect(() => {
    if (!isAppleMobile()) return
    const root = document.documentElement
    const observer = new ResizeObserver(() =>
      root.classList.toggle(
        'is-windowed',
        root.clientWidth + root.clientHeight <
          screen.width + screen.height - 20,
      ),
    )
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  useDismissableMenu(isRecentMenuOpen, recentMenuRef, () =>
    setIsRecentMenuOpen(false),
  )
  useEffect(() => {
    if (!isShareMenuOpen || !isAirdropAvailable) return
    let cancelled = false
    setSendTargets(null)
    void listSendTargets().then((targets) => {
      if (!cancelled) setSendTargets(targets)
    })
    return () => {
      cancelled = true
    }
  }, [isShareMenuOpen, isAirdropAvailable])
  useDismissableMenu(isShareMenuOpen, shareMenuRef, () =>
    setIsShareMenuOpen(false),
  )

  const {
    query,
    selectedRoles,
    selectedImageTypes,
    selectedFormats,
    selectedDtypes,
    selectedFolders,
    filteredItems,
    setQuery,
    toggleRole,
    toggleImageType,
    toggleFormat,
    toggleDtype,
    toggleFolder,
    clearFilters,
    setFilters,
  } = useVolumeFilters(items)

  // Dataset view re-fits whenever the shown set changes (open or filter); a
  // user/agent zoom only lasts until then. Adjusted during render so the new
  // layout commits once at the fit size, which the tile animation relies on.
  const shownKey = useMemo(
    () => filteredItems.map((item) => item.id).join('\n'),
    [filteredItems],
  )
  const [fittedKey, setFittedKey] = useState(shownKey)
  if (fittedKey !== shownKey) {
    setFittedKey(shownKey)
    setDesktopZoom(1)
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: datasetRevision is the trigger; dataset-scoped filters reset only when the backing dataset changes.
  useEffect(() => {
    clearFilters()
  }, [datasetRevision])
  // biome-ignore lint/correctness/useExhaustiveDependencies: datasetRevision is the trigger; overlay ids are path-derived, so a new dataset can reuse them.
  useEffect(() => setNeuroflowRuns({}), [datasetRevision])

  const { metadata, metadataStatus, metadataFailed, retryMetadata } =
    useVolumeMetadata(selected)
  const renderLayers = useMemo<NiivueRenderLayer[]>(
    () =>
      !selected || selected.id === removedBaseId
        ? []
        : buildRenderLayers(
            selected,
            items,
            overlayIds,
            atlasId,
            layerSettings,
          ),
    [atlasId, items, layerSettings, overlayIds, removedBaseId, selected],
  )

  // A new dataset, or the same one reopened, shows its base again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: items is the trigger.
  useEffect(() => {
    setRemovedBaseId(null)
  }, [items])

  useEffect(() => {
    const validIds = new Set(items.map((item) => item.id))
    setOverlayIds((current) => {
      let changed = false
      const next = new Set<string>()
      for (const id of current) {
        if (validIds.has(id) && id !== selected?.id && id !== atlasId) {
          next.add(id)
        } else {
          changed = true
        }
      }
      return changed ? next : current
    })
    setAtlasId((current) => (current && validIds.has(current) ? current : null))
    setLayerSettings((current) => {
      let changed = false
      const next: Record<string, LayerSettings> = {}
      for (const [id, settings] of Object.entries(current)) {
        if (validIds.has(id)) {
          next[id] = settings
        } else {
          changed = true
        }
      }
      return changed ? next : current
    })
  }, [atlasId, items, selected?.id])

  function changeLayerColormap(itemId: string, nextColormap: string): void {
    setLayerSettings((current) => {
      if (current[itemId]?.colormap === nextColormap) return current
      return {
        ...current,
        [itemId]: { ...current[itemId], colormap: nextColormap },
      }
    })
  }

  function changeLayerWindow(itemId: string, min: number, max: number): void {
    setLayerSettings((current) => {
      const existing = current[itemId]?.window
      if (existing && existing.min === min && existing.max === max)
        return current
      return {
        ...current,
        [itemId]: { ...current[itemId], window: { min, max } },
      }
    })
  }

  function resetLayerWindow(itemId: string): void {
    setLayerSettings((current) => {
      const existing = current[itemId]
      if (!existing || existing.window === undefined) return current
      const { window: _removed, ...rest } = existing
      const next = { ...current }
      // Drop the whole entry once no other settings remain, so the map stays
      // a clean "only non-default layers" record.
      if (Object.keys(rest).length === 0) {
        delete next[itemId]
      } else {
        next[itemId] = rest
      }
      return next
    })
  }

  function changeLayerOpacity(itemId: string, opacity: number): void {
    const clamped = Math.min(1, Math.max(0, opacity))
    setLayerSettings((current) => {
      const existing = current[itemId]
      if (existing?.opacity === clamped && !existing?.hidden) return current
      // Adjusting opacity implies the layer should be visible, so clear hidden.
      return {
        ...current,
        [itemId]: { ...existing, opacity: clamped, hidden: false },
      }
    })
  }

  function setLayerHidden(itemId: string, hidden: boolean): void {
    setLayerSettings((current) => {
      if (!!current[itemId]?.hidden === hidden) return current
      return { ...current, [itemId]: { ...current[itemId], hidden } }
    })
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: renderLayers is the trigger; a new layer stack invalidates the crosshair readout.
  useEffect(() => {
    setLocationReadout(null)
  }, [renderLayers])

  function showVolume(itemId: string): void {
    setRemovedBaseId(null)
    setSelectedId(itemId)
  }

  // Makes the picked brick the volume being viewed: the server cuts it out of
  // the full-resolution source as a derived volume, which is then shown whole.
  async function viewSelectedBlock(selection = blockSelection): Promise<void> {
    if (!selection || isCuttingBlock) return
    setIsCuttingBlock(true)
    setStatus('Cutting out the block…')
    try {
      const id = await cropVolumeBlock(selection.itemId, selection.cornersMM)
      await refreshDesktopManifestData()
      setStackBlocks((current) => ({ ...current, [selection.itemId]: blocks }))
      setSubvolumeStack((current) => pushCut(current, selection.itemId, id))
      setBlocks((current) => ({ ...current, grid: 1 }))
      showVolume(id)
      setStatus('Viewing the block at full resolution.', 'success')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setIsCuttingBlock(false)
    }
  }

  /** Shows another level of the sub-volume stack, as its blocks were left. */
  function showStackLevel(itemId: string): void {
    if (itemId === shownBase?.id) return
    if (shownBase) {
      const leaving = shownBase.id
      setStackBlocks((current) => ({ ...current, [leaving]: blocks }))
    }
    setBlocks(stackBlocks[itemId] ?? { ...blocks, grid: 1 })
    setBlockSelection(null)
    showVolume(itemId)
  }

  /** View ▸ Clear All: closes the dataset, overlays and meshes, back to the welcome screen. */
  async function clearAll(): Promise<void> {
    setOverlayIds(new Set())
    setAtlasId(null)
    setMeshes([])
    setHasAgentMeshes(false)
    setNeuroflowRuns({})
    try {
      await closeDataset()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  async function clearStoredFiles(): Promise<void> {
    const confirmed = await ask(
      'Delete the copies NeuroVue keeps of opened, received and bundled files, its cache, and saved drawings and derivatives? Your own folders are not touched.',
      { title: 'Clear stored data', kind: 'warning', okLabel: 'Delete' },
    )
    if (!confirmed) return
    try {
      const cleared = await clearStoredData()
      // Windows paths come back with backslashes.
      const slashed = (path: string) => path.replace(/\\/g, '/')
      const dirs = cleared.map((dir) => `${slashed(dir)}/`)
      for (const path of recentDatasets) {
        if (dirs.some((dir) => slashed(path).startsWith(dir)))
          removeRecent(path)
      }
      setStatus('Stored data cleared.', 'success')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    }
  }

  function toggleOverlayLayer(itemId: string): void {
    setOverlayIds((current) => {
      const next = new Set(current)
      if (next.has(itemId)) {
        next.delete(itemId)
      } else {
        next.add(itemId)
      }
      return next
    })
  }

  function changeAtlasLayer(itemId: string): void {
    const nextAtlasId = itemId || null
    setAtlasId(nextAtlasId)
    if (!nextAtlasId) return
    setLayerHidden(nextAtlasId, false)

    setOverlayIds((current) => {
      if (!current.has(nextAtlasId)) return current
      const next = new Set(current)
      next.delete(nextAtlasId)
      return next
    })
  }

  async function loadOverlayVolume(): Promise<void> {
    if (isOpeningOverlay) return

    setIsOpeningOverlay(true)
    setStatus('Choosing overlay volume.')
    try {
      const result = await openOverlayVolume()
      if (!result) {
        setStatus('Overlay load cancelled.')
        return
      }
      await placeOverlay(result)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setIsOpeningOverlay(false)
    }
  }

  /** Shows an overlay the host just registered: as the atlas when it has a label sidecar. */
  async function placeOverlay(result: OverlayAddResult): Promise<void> {
    const nextManifest = await refreshDesktopManifestData()
    const overlayItem = nextManifest?.items.find(
      (item) => item.id === result.id,
    )
    // Without its manifest entry the overlay would land with no settings or
    // atlas check, so say so instead of showing it half-configured.
    if (!overlayItem) {
      throw new Error(
        `${result.label} was registered, but the volume list didn't refresh. Try loading it again.`,
      )
    }
    const isAtlas = await volumeHasAtlasLabelSidecar(overlayItem)
    if (isAtlas) {
      setAtlasId(result.id)
      setLayerHidden(result.id, false)
      setOverlayIds((current) => {
        if (!current.has(result.id)) return current
        const next = new Set(current)
        next.delete(result.id)
        return next
      })
      setStatus(`Atlas ${result.label} added with label sidecar.`, 'success')
    } else {
      setOverlayIds((current) => {
        const next = new Set(current)
        next.add(result.id)
        return next
      })
      setStatus(`${result.label} added to every volume.`, 'success')
    }
  }

  async function addOverlayFromPath(
    path: string,
    allowed?: PathCheck,
  ): Promise<{ id: string; label: string }> {
    if (items.length === 0) {
      throw new Error('No dataset is open to overlay; call open_path first.')
    }
    const result = await addOverlayVolumeByPath(path, allowed)
    // A path already registered keeps its id; a layer already shown won't reload the viewer.
    if (overlayIds.has(result.id) || result.id === atlasId) {
      return { id: result.id, label: result.label }
    }
    await untilNextViewer(() => placeOverlay(result))
    return { id: result.id, label: result.label }
  }

  /** Loads a run's NIfTI outputs in sequence; returns the paths to offer as Reveal instead. */
  async function handleRunOutputs(
    structured: RunStructured,
    tag: RunTag,
    _target: BatchTarget,
    isShown: boolean,
  ): Promise<string[]> {
    if (!isShown) return []
    const reveal: string[] = []
    const loaded: Array<[id: string, output: string]> = []
    for (const { path, type, output } of outputArtifacts(structured)) {
      // Only masks/label maps overlay cleanly; a colour-mapped intensity volume over the base bands like ringing.
      const isMask = type === 'neuro:mask'
      if (!isNifti(path) || !(isMask || type === 'neuro:label-map')) {
        reveal.push(path)
        continue
      }
      try {
        const { id } = await addOverlayFromPath(path)
        if (isMask) {
          setLayerSettings((current) => ({
            ...current,
            [id]: {
              colormap: 'red',
              opacity: MASK_OVERLAY_OPACITY,
              window: { min: 0, max: 1 },
            },
          }))
        }
        setNeuroflowRuns((runs) => ({ ...runs, [id]: { ...tag, output } }))
        loaded.push([id, output])
      } catch (error) {
        setStatus(String(error))
        reveal.push(path)
      }
    }
    // A rerun of the same workflow on the same target replaces its overlays (#67),
    // output by output, so one that failed this time keeps its earlier result.
    const superseded = supersededRunOverlays(neuroflowRuns, tag.source, loaded)
    if (superseded.length > 0) {
      setOverlayIds((current) => {
        const next = new Set(current)
        for (const id of superseded) next.delete(id)
        return next
      })
      setNeuroflowRuns((runs) => {
        const next = { ...runs }
        for (const id of superseded) delete next[id]
        return next
      })
    }
    return reveal
  }

  /** Picks surfaces, tracts or surface layers; with `target`, layers for it. */
  async function loadMeshes(target?: MeshLayer): Promise<void> {
    if (isOpeningMesh) return

    setIsOpeningMesh(true)
    setStatus(
      target ? `Choosing a layer for ${target.name}.` : 'Choosing meshes.',
    )
    try {
      const paths = await pickSurfaceFiles(
        target ? `Add a layer to ${target.name}` : 'Open surface mesh',
      )
      if (!paths) {
        setStatus(target ? 'Layer load cancelled.' : 'Mesh load cancelled.')
        return
      }
      await showSurfaceFiles(paths, target?.id)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setIsOpeningMesh(false)
    }
  }

  /** Adds surfaces, and layers onto them; returns what was added and why the
   *  rest was left out. */
  async function showSurfaceFiles(
    paths: readonly string[],
    targetId?: string,
  ): Promise<Omit<PlacedSurfaces, 'meshes'>> {
    const addTo = await readSurfaceFiles(paths, targetId)
    // No await from here to the ref: another add may be finishing too.
    const { meshes: next, added, left } = addTo(meshesRef.current)
    meshesRef.current = next
    // A mesh on its own is a 3D object; slices of nothing would be blank.
    if (items.length === 0) setViewMode('render')
    setMeshes(next)
    setStatus(
      [
        added.length === 1
          ? `${added[0]} added.`
          : `${added.length} files added.`,
        // Only the first reason: the status bar grows with its text.
        ...left.slice(0, 1),
        ...(left.length > 1 ? [`${left.length - 1} more left out.`] : []),
      ].join(' '),
      left.length > 0 ? 'error' : 'success',
    )
    return { added, left }
  }

  // Who waits for a layer to be painted, by layer id.
  const layerWaitersRef = useRef(
    new Map<string, (result: SurfaceLayerAuto | Error) => void>(),
  )

  const handleSurfaceLayers = useCallback(
    (loaded: Record<string, SurfaceLayerAuto | Error>) => {
      for (const [id, result] of Object.entries(loaded))
        layerWaitersRef.current.get(id)?.(result)
      for (const { id, layers = [] } of meshesRef.current) {
        const error = loaded[id]
        if (error instanceof Error)
          for (const layer of layers)
            layerWaitersRef.current.get(layer.id)?.(error)
      }
      const failed = Object.values(loaded).flatMap((result) =>
        result instanceof Error ? [result.message] : [],
      )
      setSurfaceAutos((current) => {
        const next = { ...current }
        for (const [id, result] of Object.entries(loaded))
          if (!(result instanceof Error)) next[id] = result
        return next
      })
      if (failed.length === 0) return
      const hasLoaded = ({ id }: { id: string }) =>
        !(loaded[id] instanceof Error)
      setMeshes((current) =>
        current.filter(hasLoaded).map((mesh) => ({
          ...mesh,
          layers: mesh.layers?.filter(hasLoaded),
        })),
      )
      setStatus(failed.join(' '), 'error')
    },
    [setStatus],
  )

  const handleMeshesFailed = useCallback(
    (failed: readonly MeshLayer[], error: Error) => {
      for (const { layers = [] } of failed)
        for (const { id } of layers) layerWaitersRef.current.get(id)?.(error)
    },
    [],
  )

  // A layer that went with its surface will never be painted. The ref, because
  // an agent may have added a layer since the render this effect belongs to.
  // biome-ignore lint/correctness/useExhaustiveDependencies: meshes is the trigger, not the value read.
  useEffect(() => {
    const ids = new Set(
      meshesRef.current.flatMap(({ layers = [] }) =>
        layers.map(({ id }) => id),
      ),
    )
    for (const [id, settle] of layerWaitersRef.current)
      if (!ids.has(id))
        settle(new Error('The surface was removed before its layer showed.'))
  }, [meshes])

  function updateMesh(id: string, patch: Partial<MeshLayer>): void {
    setMeshes((current) =>
      current.map((mesh) => (mesh.id === id ? { ...mesh, ...patch } : mesh)),
    )
  }

  /** Changes the meshes; resolves to where the viewer then has `id`, or -1. */
  async function changeMeshes(
    id: string,
    change: (current: MeshLayer[]) => MeshLayer[],
  ): Promise<number> {
    // Flushed, so the viewer's update is queued before it is waited for.
    flushSync(() => {
      // The viewer's own report may still be on its way, and without it this
      // could close the viewer an agent just loaded a mesh into.
      setHasAgentMeshes(stageSnapshotRef.current?.()?.hasAgentMeshes() ?? false)
      setMeshes(change)
    })
    return (await stageSnapshotRef.current?.()?.meshIndex(id)) ?? -1
  }

  const withoutLayer =
    (meshId: string, layerId: string) => (current: MeshLayer[]) =>
      current.map((mesh) =>
        mesh.id === meshId
          ? { ...mesh, layers: mesh.layers?.filter(({ id }) => id !== layerId) }
          : mesh,
      )

  function removeMesh(id: string): void {
    setMeshes((current) => current.filter((mesh) => mesh.id !== id))
  }

  // Compose the current view for a deck step or an export. Volume order is
  // base → overlays → atlas, which the importer replays.
  function composeCurrentView(base: DesktopItem): BundlePane {
    // The viewer, not the readout: a layer change clears the readout while the
    // crosshair stays put.
    const crosshairMm = stageViewer?.getCrosshairPos?.() ?? locationReadout?.mm
    const snapshot = stageSnapshotRef.current?.()
    return buildBundlePane({
      document: snapshot?.document ?? null,
      baseId: base.id,
      overlayIds: Array.from(overlayIds),
      atlasId,
      layerSettings,
      viewMode,
      clipPlanes,
      crosshairMm:
        Array.isArray(crosshairMm) && crosshairMm.length >= 3
          ? [crosshairMm[0], crosshairMm[1], crosshairMm[2]]
          : null,
      blocks,
      annotations: Object.fromEntries(
        items.flatMap((item) => {
          const shapes = snapshot?.annotations[fileKey(item)]
          return shapes ? [[item.id, shapes]] : []
        }),
      ),
      controls: snapshot?.controls,
      shading,
      // The levels still loaded, and only while one of them is shown.
      stack: subvolumeStack.includes(base.id)
        ? {
            levels: subvolumeStack.filter((id) =>
              items.some((item) => item.id === id),
            ),
            blocks: { ...stackBlocks, [base.id]: blocks },
          }
        : undefined,
    })
  }

  // What's on screen as a deck step. The drawing, meshes and picture are
  // taken now, since the screen moves on.
  async function captureStep(base: DesktopItem): Promise<DeckStep> {
    const [step, png] = await Promise.all([
      capturePane(base),
      stageSnapshotRef.current?.()?.thumbnail(),
    ])
    return { ...step, thumbnail: png ? URL.createObjectURL(png) : null }
  }

  // The view without its picture: what a pane held off the stage keeps.
  async function capturePane(base: DesktopItem): Promise<DeckStep> {
    const snapshot = stageSnapshotRef.current?.()
    const view = composeCurrentView(base)
    const captured = meshes.map((mesh) => ({
      ...mesh,
      layers: mesh.layers?.map((layer) => snapshot?.liveLayer(layer) ?? layer),
    }))
    const drawing = await snapshot?.drawing?.()
    return {
      key: crypto.randomUUID(),
      title: '',
      notes: '',
      view,
      thumbnail: null,
      drawing: once(async () => (drawing ? gzip(drawing) : null)),
      meshes: async () => captured,
    }
  }

  const deckSteps = deck.root === datasetRoot ? deck.steps : []
  const paneLayout = panes.root === datasetRoot ? panes.layout : null

  // The panes beside `step`, following its crosshair and camera as the synced viewers did.
  function withPanes(step: DeckStep): DeckStep {
    if (!paneLayout) return step
    const others = Object.fromEntries(
      Object.entries(paneLayout.others).map(([id, other]) => [
        id,
        followView(other, step.view),
      ]),
    )
    return { ...step, layout: { ...paneLayout, others } }
  }

  // Puts a held pane on the stage, and waits for the stage to load it when its
  // layers differ, so the next capture doesn't read a half-loaded viewer.
  async function showPane(id: string, step: DeckStep): Promise<void> {
    const apply = () => applyPane(step, items, true)
    const next = paneViews.find((pane) => pane.id === id)
    if (next && layersKey(next.layers) !== layersKey(renderLayers)) {
      await untilNextViewer(apply)
    } else {
      await apply()
    }
  }

  // Runs one pane change at a time: each captures the stage before it moves on.
  async function changePanes(change: () => Promise<void>): Promise<void> {
    if (paneBusyRef.current) return
    paneBusyRef.current = true
    try {
      await change()
    } finally {
      paneBusyRef.current = false
    }
  }

  // A second viewer starts as a copy of this one, beside it.
  function splitPane(): Promise<void> {
    return changePanes(async () => {
      if (!selected) return
      const layout = paneLayout ?? { order: ['a'], focus: 'a', others: {} }
      if (layout.order.length >= MAX_PANES) return
      const id = 'abcd'
        .split('')
        .find((candidate) => !layout.order.includes(candidate))
      if (!id) return
      const held = await capturePane(selected)
      const order = [...layout.order]
      order.splice(order.indexOf(layout.focus) + 1, 0, id)
      setPanes({
        root: datasetRoot ?? null,
        layout: {
          order,
          focus: id,
          others: { ...layout.others, [layout.focus]: held },
        },
      })
    })
  }

  function focusPane(id: string): Promise<void> {
    return changePanes(async () => {
      const layout = paneLayout
      const target = layout?.others[id]
      if (!layout || !target || !selected) return
      const held = await capturePane(selected)
      const { [id]: _shown, ...others } = layout.others
      setPanes({
        root: datasetRoot ?? null,
        layout: {
          ...layout,
          focus: id,
          others: { ...others, [layout.focus]: held },
        },
      })
      await showPane(id, followView(target, held.view))
    })
  }

  // Closes the stage's viewer; its neighbour takes the stage.
  function closePane(): Promise<void> {
    return changePanes(async () => {
      const layout = paneLayout
      if (!layout || !selected) return
      const order = layout.order.filter((id) => id !== layout.focus)
      const focus =
        order[Math.min(layout.order.indexOf(layout.focus), order.length - 1)]
      const { [focus]: target, ...others } = layout.others
      const drawing = await stageSnapshotRef.current?.()?.drawing?.()
      // A pane on another scan leaves this one's drawing kept with it.
      if (
        drawing &&
        target?.view.app.layers.base === selected.id &&
        !(await ask('Close this viewer? Its drawing is discarded.', {
          title: 'Close viewer',
          kind: 'warning',
          okLabel: 'Close',
        }))
      )
        return
      setPanes({
        root: datasetRoot ?? null,
        layout: order.length > 1 ? { order, focus, others } : null,
      })
      if (target)
        await showPane(focus, followView(target, composeCurrentView(selected)))
    })
  }

  // What each unfocused pane draws, from the view it held when focus left it.
  const paneViews = useMemo(() => {
    if (!paneLayout) return []
    const loaded = new Set(items.map((item) => item.id))
    return paneLayout.order.flatMap((id, order) => {
      const step = paneLayout.others[id]
      if (!step) return []
      const applied = applyBundleView(step.view, (recorded) =>
        loaded.has(recorded) ? recorded : undefined,
      )
      const base = items.find((item) => item.id === applied.baseId)
      if (!base) return []
      const layers = buildRenderLayers(
        base,
        items,
        applied.overlayIds,
        applied.atlasId,
        applied.layerSettings,
      )
      return [
        {
          id,
          order,
          step,
          base,
          layers,
          camera: applied.camera,
          crosshairMm: applied.crosshairPos,
          shapes: applied.annotations[base.id] ?? [],
        },
      ]
    })
  }, [paneLayout, items])

  const setPaneViewer = useCallback((id: string, nv: NiiVueLike | null) => {
    setPaneViewers((current) => {
      const { [id]: _gone, ...rest } = current
      return nv ? { ...rest, [id]: nv } : rest
    })
  }, [])

  // The unfocused panes' viewers, for sync with the stage.
  const [paneViewers, setPaneViewers] = useState<Record<string, NiiVueLike>>({})
  const [stageViewer, setStageViewer] = useState<NiiVueLike | null>(null)
  useEffect(() => {
    const others = Object.values(paneViewers)
    if (!stageViewer || others.length === 0) return
    // Pane canvases take no input, so only the stage moves. The crosshair goes
    // in mm, so panes showing other volumes still point at the same place.
    stageViewer.broadcastTo?.(others, {
      crosshair: true,
      '2d': true,
      '3d': true,
    })
    // broadcastTo clears what each pane was sent; a frame resends the stage's
    // current view, so a pane that loaded after the stage moved catches up.
    stageViewer.drawScene()
    return () => stageViewer.broadcastTo?.()
  }, [paneViewers, stageViewer])

  // The deck, or else what's on screen, handed to the host for an export.
  // `wholeDataset` carries every volume, not only the ones the views show.
  // Work the deck doesn't hold goes too, after its steps.
  async function stageExport(base: DesktopItem, wholeDataset = false) {
    const { annotations, drawings, changed } = keptWorkRef.current
    const onScreen = [base.id, ...paneBases()]
    const isShown = (item: DesktopItem) => onScreen.includes(item.id)
    const live =
      deckSteps.length === 0 ||
      items.some((item) => isShown(item) && changed.has(fileKey(item)))
        ? withPanes(await captureStep(base))
        : null
    const elsewhere: DeckStep[] = []
    for (const item of items) {
      const key = fileKey(item)
      if (isShown(item) || (deckSteps.length > 0 && !changed.has(key))) continue
      const drawing = await drawings.get(key)
      const shapes: unknown[] = JSON.parse(annotations.get(key) ?? '[]')
      if (!drawing && shapes.length === 0) continue
      elsewhere.push({
        key,
        title: item.label,
        notes: '',
        view: buildBundlePane({
          document: null,
          baseId: item.id,
          overlayIds: [],
          atlasId: null,
          layerSettings: {},
          viewMode,
          clipPlanes: [],
          crosshairMm: null,
          annotations: { [item.id]: shapes },
        }),
        thumbnail: null,
        drawing: async () => drawing ?? null,
        meshes: async () => [],
      })
    }
    try {
      const staged = await stageDeck([
        ...deckSteps,
        ...(live ? [live] : []),
        ...(wholeDataset ? elsewhere : []),
      ])
      const loaded = items.map((item) => item.id)
      const left = wholeDataset ? 0 : elsewhere.length
      return {
        ...staged,
        // Adding their scans unasked could share more than was meant.
        note: left
          ? ` Drawings and shapes on ${left} other scan${left === 1 ? '' : 's'} aren't included: add ${left === 1 ? 'it' : 'each'} to the deck to include ${left === 1 ? 'it' : 'them'}.`
          : '',
        volumeIds: wholeDataset
          ? loaded
          : staged.volumeIds.filter((id) => loaded.includes(id)),
      }
    } finally {
      if (live?.thumbnail) URL.revokeObjectURL(live.thumbnail)
    }
  }

  /** The scans under the viewers beside the stage. */
  function paneBases(): string[] {
    return Object.values(paneLayout?.others ?? {}).flatMap(
      (other) => other.view.app.layers.base ?? [],
    )
  }

  async function addDeckStep(): Promise<void> {
    if (!selected) return
    const held = [selected.id, ...paneBases()]
    for (const item of items)
      if (held.includes(item.id))
        keptWorkRef.current.changed.delete(fileKey(item))
    const step = withPanes(await captureStep(selected))
    const at = Math.min(deckStep + 1, deckSteps.length)
    setDeck({
      root: datasetRoot ?? null,
      steps: [...deckSteps.slice(0, at), step, ...deckSteps.slice(at)],
    })
    setDeckStep(at)
  }

  function removeDeckStep(key: string): void {
    const step = deckSteps.find((candidate) => candidate.key === key)
    if (step?.thumbnail?.startsWith('blob:')) {
      URL.revokeObjectURL(step.thumbnail)
    }
    const steps = deckSteps.filter((candidate) => candidate !== step)
    setDeck((current) => ({ ...current, steps }))
    setDeckStep((index) => Math.min(index, steps.length - 1))
    if (steps.length === 0) void leavePresent()
  }

  // Present fills the screen with the controls collapsed (still expandable);
  // leaving restores the panel as it was.
  const controlsBeforePresentRef = useRef(false)
  function setPresenting(on: boolean): void {
    if (on === isPresenting) return
    if (on) controlsBeforePresentRef.current = isControlsCollapsed
    setIsControlsCollapsed(on || controlsBeforePresentRef.current)
    setIsPresenting(on)
    // Not every platform can go full screen (iOS is already); the app still presents.
    getCurrentWindow()
      .setFullscreen(on)
      .catch(() => {})
  }

  // What was on screen and kept when Present began, for leaving to put back.
  const beforePresentRef = useRef<{
    root: string | null
    step: DeckStep
    work: KeptWork
  } | null>(null)

  async function present(): Promise<void> {
    if (!selected || isPresenting) return
    const kept = keptWorkRef.current
    if (kept.changed.size > 0) {
      const step = withPanes(await capturePane(selected))
      const key = fileKey(selected)
      const drawing = await step.drawing()
      const shapes = stageSnapshotRef.current?.()?.annotations[key] ?? []
      beforePresentRef.current = {
        root: datasetRoot ?? null,
        step,
        work: {
          ...kept,
          annotations: new Map(kept.annotations).set(
            key,
            JSON.stringify(shapes),
          ),
          drawings: new Map(kept.drawings).set(
            key,
            drawing && Promise.resolve(new File([drawing], 'drawing.nii.gz')),
          ),
          changed: new Set(kept.changed),
        },
      }
      kept.changed.clear()
    }
    setPresenting(true)
    await showDeckStep(Math.max(deckStep, 0))
  }

  async function leavePresent(): Promise<void> {
    const before = beforePresentRef.current
    if (
      before &&
      keptWorkRef.current.changed.size > 0 &&
      !(await ask(
        'Stop presenting? Drawings and shapes made while presenting are discarded.',
        { title: 'Stop presenting', kind: 'warning', okLabel: 'Stop' },
      ))
    )
      return
    beforePresentRef.current = null
    setPresenting(false)
    if (!before) return
    await showStep(before.step, items, before.root ?? undefined, before.work)
    keptWorkRef.current.changed = before.work.changed
  }

  // Another dataset opened, or this one closed, while presenting.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new dataset ends it.
  useEffect(() => {
    const before = beforePresentRef.current
    if (before?.root === (datasetRoot ?? null)) return
    setPresenting(false)
    if (!before) return
    beforePresentRef.current = null
    const kept = keptWorkRef.current
    for (const [key, shapes] of before.work.annotations)
      kept.annotations.set(key, shapes)
    for (const [key, drawing] of before.work.drawings)
      kept.drawings.set(key, drawing)
    for (const key of before.work.changed) kept.changed.add(key)
  }, [datasetRoot])

  // Asks before `step` replaces work no step holds: on its own scan, or in a
  // viewer it closes whose scan another viewer also shows.
  async function mayReplaceWork(
    step: DeckStep,
    loaded: readonly DesktopItem[],
  ): Promise<boolean> {
    const bases = [selected?.id ?? null, ...paneBases()]
    const replaced = [
      step.view.app.layers.base,
      ...bases.filter((id, index) => bases.indexOf(id) !== index),
    ]
    return (
      !loaded.some(
        (item) =>
          replaced.includes(item.id) &&
          keptWorkRef.current.changed.has(fileKey(item)),
      ) ||
      ask(
        "Show this step? Drawings and shapes on its scan that aren't in the deck are replaced.",
        { title: 'Show step', kind: 'warning', okLabel: 'Show step' },
      )
    )
  }

  function moveDeckStep(index: number, by: -1 | 1): void {
    const steps = [...deckSteps]
    const [step] = steps.splice(index, 1)
    steps.splice(index + by, 0, step)
    setDeck((current) => ({ ...current, steps }))
    if (deckStep === index) setDeckStep(index + by)
    else if (deckStep === index + by) setDeckStep(index)
  }

  async function showDeckStep(index: number): Promise<void> {
    const step = deckSteps[index]
    if (!step || !(await mayReplaceWork(step, items))) return
    setDeckStep(index)
    await showStep(step, items)
  }

  async function showStep(
    step: DeckStep,
    loaded: readonly DesktopItem[],
    root = datasetRoot ?? null,
    work?: StageViewTarget['work'],
  ): Promise<void> {
    setPanes({ root, layout: step.layout ?? null })
    await applyPane(step, loaded, false, work)
    const base = loaded.find((item) => item.id === step.view.app.layers.base)
    if (base) keptWorkRef.current.changed.delete(fileKey(base))
  }

  // Puts one pane's view on the stage.
  async function applyPane(
    step: DeckStep,
    loaded: readonly DesktopItem[],
    isHeld = false,
    work?: StageViewTarget['work'],
  ): Promise<void> {
    const { app, controls } = step.view
    const keys = new Map(loaded.map((item) => [item.id, fileKey(item)]))
    const applied = applyBundleView(step.view, (id) =>
      keys.has(id) ? id : undefined,
    )
    const baseKey = keys.get(applied.baseId ?? '')
    const [drawing, stepMeshes] = await Promise.all([
      step.drawing(),
      step.meshes(),
    ])
    setMeshes(stepMeshes)
    setLayerSettings(applied.layerSettings)
    setOverlayIds(applied.overlayIds)
    setAtlasId(applied.atlasId)
    if (app.viewMode) setViewMode(app.viewMode as ViewModeId)
    setBlocks(app.blocks ?? DEFAULT_BLOCK_SETTINGS)
    if (app.shading) setShading(app.shading)
    setSubvolumeStack(applied.stack?.levels ?? [])
    setStackBlocks(applied.stack?.blocks ?? {})
    applyClipPlanes(app.clipPlanes ?? [])
    if (applied.baseId) setSelectedId(applied.baseId)
    setViewTarget({
      drawings: baseKey
        ? {
            [baseKey]:
              drawing instanceof File || !drawing
                ? drawing
                : new File([drawing], 'drawing.nii.gz'),
          }
        : {},
      annotations: {
        ...(baseKey ? { [baseKey]: '[]' } : {}),
        ...Object.fromEntries(
          Object.entries(applied.annotations).map(([id, shapes]) => [
            keys.get(id),
            JSON.stringify(shapes),
          ]),
        ),
      },
      // Panes on one scan can differ; a pane coming back to another scan takes
      // whatever was last drawn there.
      own: isHeld && applied.baseId !== selected?.id ? null : (baseKey ?? null),
      work,
      camera: applied.camera,
      hiddenLabels: applied.hiddenLabels,
      controls: controls?.values ?? null,
    })
    if (applied.crosshairPos) setCrosshairTarget({ mm: applied.crosshairPos })
  }

  async function handleExportBundle(): Promise<void> {
    if (isExportingBundle) return
    if (slideUrl) return shareSlide(slideUrl, 'file')
    if (!selected) {
      setStatus('Select a volume before exporting a bundle.', 'error')
      return
    }

    setIsExportingBundle(true)
    setStatus('Preparing bundle…')
    try {
      const { volumeIds, parts, views, note } = await stageExport(selected)
      setStatus(
        `Exporting bundle (${volumeIds.length} volume${volumeIds.length === 1 ? '' : 's'})…`,
      )
      const result = await exportDatasetBundle({
        defaultName: selected.label ?? 'neurovue-bundle',
        volumeIds,
        parts,
        views,
      })
      if (!result) {
        setStatus('Bundle export cancelled.')
        return
      }
      setStatus(
        `Exported ${result.volumeCount} volume${result.volumeCount === 1 ? '' : 's'} ` +
          `(${formatBundleBytes(result.totalBytes)}) to ${result.bundlePath}.${note}`,
        'success',
      )
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setIsExportingBundle(false)
    }
  }

  // The slide on show travels alone: its view, the slide linked by URL.
  async function shareSlide(
    url: string,
    to: 'file' | 'airdrop' | SendTarget,
  ): Promise<void> {
    const capture = slideCaptureRef.current
    const frame = capture?.frame()
    if (!capture || !frame) {
      setStatus('Wait for the slide to load before sharing it.', 'error')
      return
    }
    const setBusy = to === 'file' ? setIsExportingBundle : setIsSharingBundle
    const name = slideName(url)
    setBusy(true)
    try {
      // Without a picture the bundle still opens; Quick Look shows an icon.
      const thumbnail = await capture
        .thumbnail()
        .then(async (png) =>
          stageBundleBytes(new Uint8Array(await png.arrayBuffer())),
        )
        .catch(() => undefined)
      const work = slideWorkRef.current.get(url)
      const bundle = {
        volumeIds: [],
        parts: [],
        views: [
          {
            title: '',
            notes: '',
            pane: {
              app: {
                slide: {
                  url,
                  ...frame,
                  shapes: work?.shapes,
                  ink: work?.drawing ? await packInk(work.drawing) : undefined,
                },
              },
            },
            thumbnail,
          },
        ],
      }
      if (to === 'airdrop') {
        await shareViewViaAirDrop({ name, ...bundle })
        setStatus('AirDrop sheet opened for the slide view.', 'success')
      } else if (to !== 'file') {
        await sendViewToDevice({
          target: to,
          name,
          ...bundle,
          onOffered: (code) =>
            setStatus(`Waiting for ${to.name} to accept (code ${code})…`),
        })
        setStatus(`Sent the slide view to ${to.name}.`, 'success')
      } else {
        const result = await exportDatasetBundle({
          defaultName: name,
          ...bundle,
        })
        if (!result) setStatus('Bundle export cancelled.')
        else if (!isFileDialogsAvailable)
          setStatus('Share sheet opened for the slide view.', 'success')
        else
          setStatus(`Saved the slide view to ${result.bundlePath}.`, 'success')
      }
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setBusy(false)
    }
  }

  // A whole-dataset share carries every volume, so the recipient can browse
  // and pick any of them; the views still open to a sensible default.
  function datasetShareName(selected: DesktopItem): string {
    return (
      bidsName ||
      datasetRoot?.split('/').pop() ||
      selected.label ||
      'neurovue-dataset'
    )
  }

  // Sends what's on screen (the selected volume and the layers over it) or,
  // with `wholeDataset`, every volume, like an AirDrop share. Resolves once
  // the person there has accepted it and it has arrived; rejects with a
  // status-line sentence otherwise. The status line follows along.
  async function sendToDevice(
    target: SendTarget,
    wholeDataset: boolean,
  ): Promise<ExportBundleResult> {
    if (isSharingBundle) throw new Error('A send is already in progress.')
    if (!selected || items.length === 0) {
      throw new Error('Open a dataset before sending.')
    }
    // Named after what it holds, so it doesn't evict the other's staged copy.
    const shareName = wholeDataset ? datasetShareName(selected) : selected.label
    setIsSharingBundle(true)
    setStatus(
      `Preparing ${wholeDataset ? 'dataset' : selected.label} for ${target.name}…`,
    )
    try {
      const { volumeIds, parts, views, note } = await stageExport(
        selected,
        wholeDataset,
      )
      setStatus(
        `Sending ${volumeIds.length} volume${volumeIds.length === 1 ? '' : 's'} to ${target.name}…`,
      )
      const result = await sendViewToDevice({
        target,
        name: shareName,
        volumeIds,
        parts,
        views,
        onOffered: (code) =>
          setStatus(`Waiting for ${target.name} to accept (code ${code})…`),
      })
      setStatus(
        `Sent ${result.volumeCount} volume${result.volumeCount === 1 ? '' : 's'} ` +
          `(${formatBundleBytes(result.totalBytes)}) to ${target.name}.${note}`,
        'success',
      )
      return result
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
      throw error
    } finally {
      setIsSharingBundle(false)
    }
  }

  async function handleSendToDevice(
    target: SendTarget,
    wholeDataset: boolean,
  ): Promise<void> {
    if (isSharingBundle) return
    if (slideUrl) return shareSlide(slideUrl, target)
    try {
      await sendToDevice(target, wholeDataset)
    } catch (error) {
      // sendToDevice reported it, unless it refused before starting.
      if (latestStatus().tone !== 'error') {
        setStatus(
          error instanceof Error ? error.message : String(error),
          'error',
        )
      }
    }
  }

  async function handleShareBundle(): Promise<void> {
    if (isSharingBundle) return
    if (slideUrl) return shareSlide(slideUrl, 'airdrop')
    if (!selected || items.length === 0) {
      setStatus('Open a dataset before sharing.', 'error')
      return
    }

    setIsSharingBundle(true)
    setStatus('Preparing dataset for AirDrop…')
    try {
      const { volumeIds, parts, views } = await stageExport(selected, true)
      const result = await shareViewViaAirDrop({
        name: datasetShareName(selected),
        volumeIds,
        parts,
        views,
      })
      setStatus(
        `AirDrop sheet opened — ${result.volumeCount} volume${result.volumeCount === 1 ? '' : 's'} ` +
          `(${formatBundleBytes(result.totalBytes)}).`,
        'success',
      )
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setIsSharingBundle(false)
    }
  }

  const toggleUiMode = () => {
    const next: UiMode = isExpress ? 'full' : 'express'
    setUiMode(next)
    rememberUiMode(next)
  }

  useExpressMenuLabel(isExpress)
  const [isControlsHelpOpen, setIsControlsHelpOpen] = useState(false)
  const [isAgentSetupOpen, setIsAgentSetupOpen] = useState(false)
  const [isNoticesOpen, setIsNoticesOpen] = useState(false)
  useControlsHelpKey(() => setIsControlsHelpOpen((open) => !open))
  useRecentMenu(recentDatasets)
  useNativeMenu({
    'express-view': toggleUiMode,
    'open-file': openLocalVolumeFile,
    'open-folder': openLocalDataset,
    'open-mesh': loadMeshes,
    'open-bundle': handleImportBundle,
    'open-sample': async () => {
      if (samplePath) await openSampleDataset()
      else setStatus('This build has no sample dataset.')
    },
    'export-bundle': handleExportBundle,
    share: () =>
      isAirdropAvailable
        ? handleShareBundle()
        : setStatus('AirDrop is not available on this Mac.'),
    pipelines: () => {
      if (!hasPipelines) return
      showDatasetPane()
      showLeftPane('pipelines')
    },
    'clear-all': clearAll,
    'clear-recent': clearRecents,
    controls: () => setIsControlsHelpOpen(true),
    'agent-setup': () => setIsAgentSetupOpen(true),
    notices: () => setIsNoticesOpen(true),
    'open-recent': (path) => void openRecentEntry(path),
  })

  // The live NiiVue instance for agent tools, set once its volumes load.
  // Agent calls that reload the viewer wait here for the next one.
  const viewerRef = useRef<unknown>(null)
  const viewerWaitersRef = useRef(new Set<(isReady: boolean) => void>())
  const viewerGoneWaitersRef = useRef<Array<() => void>>([])
  const [builtinColormaps, setBuiltinColormaps] = useState<string[]>([])
  const colormaps = useMemo(
    () => colormapOptions(builtinColormaps),
    [builtinColormaps],
  )
  const handleViewer = useCallback((nv: unknown) => {
    viewerRef.current = nv
    setStageViewer((nv as NiiVueLike | null) ?? null)
    // The registry is NiiVue-wide, so the first viewer's list is the list.
    if (nv)
      setBuiltinColormaps((current) =>
        current.length
          ? current
          : (
              nv as { colormapNames(kind: 'continuous'): string[] }
            ).colormapNames('continuous'),
      )
    for (const tell of viewerWaitersRef.current) tell(Boolean(nv))
    if (!nv)
      for (const resolve of viewerGoneWaitersRef.current.splice(0)) resolve()
  }, [])
  /** Runs `change`, then waits (up to 5 s) for the viewer it ends to go. */
  async function untilViewerGone(change: () => Promise<void>): Promise<void> {
    if (!viewerRef.current) return change()
    const gone = new Promise<void>((resolve) => {
      viewerGoneWaitersRef.current.push(resolve)
      setTimeout(resolve, 5_000)
    })
    await change()
    await gone
  }
  /** Runs `change`, then waits (up to 30 s) for the viewer it causes to load. */
  async function untilNextViewer(change: () => Promise<void>): Promise<void> {
    // A viewer that comes and goes during `change` was the last dataset's.
    let isReady = false
    let wake = (): void => {}
    const onViewer = (ready: boolean): void => {
      isReady = ready
      if (ready) wake()
    }
    viewerWaitersRef.current.add(onViewer)
    try {
      await change()
      if (isReady) return
      await new Promise<void>((resolve) => {
        wake = resolve
        setTimeout(resolve, 30_000)
      })
    } finally {
      viewerWaitersRef.current.delete(onViewer)
    }
  }
  // Express and a maximized viewer hide the dataset pane; an agent browsing
  // the dataset shows it, so the person sees what it does.
  function showDatasetPane(): void {
    setUiMode('full')
    setIsRenderMaximized(false)
    setIsFileListCollapsed(false)
  }
  /** A volume as agents see it, with the facets filter_dataset takes. */
  function agentVolume(item: DesktopItem) {
    return {
      id: item.id,
      label: item.label,
      imageType: volumeImageTypeLabel(item),
      subject: volumeSubject(item),
      shape: item.shape,
      spacing: item.spacing,
      shown: item.id === shownBase?.id,
    }
  }
  // The send an agent started, which send_status reports on (the person on
  // the device takes longer to accept than one agent call may wait).
  const agentSendRef = useRef<AgentSend | null>(null)
  const agent = useAgentClient({
    viewer: () => viewerRef.current,
    title: () => (datasetName ? `NeuroVue: ${datasetName}` : 'NeuroVue'),
    actions: {
      openPath: (path) =>
        untilNextViewer(async () => {
          if (!(await openRecentEntry(path, resolveAgentPath))) {
            const last = latestStatus()
            throw new Error(
              last.tone === 'error'
                ? last.text
                : `Couldn't open ${path}: another dataset is still opening.`,
            )
          }
        }),
      dataset: () => ({
        name: datasetName || null,
        root: datasetRoot ?? null,
        volumes: items.map(agentVolume),
      }),
      filterDataset: (filters) => {
        if (items.length === 0) {
          throw new Error('No dataset is open to filter; call open_path first.')
        }
        const facets = {
          imageTypes: volumeFacetCounts(items, volumeImageTypeLabel),
          roles: volumeFacetCounts(items, volumeRoleLabel),
          folders: volumeFacetCounts(items, volumeFolderLabel),
        }
        const facetNames = {
          imageTypes: 'image type',
          roles: 'role',
          folders: 'folder',
        }
        for (const [key, counts] of Object.entries(facets)) {
          const unknown = filters[key as keyof typeof facets]?.filter(
            (value) => !counts.has(value),
          )
          if (unknown?.length) {
            throw new Error(
              `No volume has ${facetNames[key as keyof typeof facets]} ${unknown.join(', ')}; ` +
                `this dataset has ${[...counts.keys()].join(', ')}.`,
            )
          }
        }
        setFilters(filters)
        showDatasetPane()
        return {
          listed: filterVolumes(items, filters).map(agentVolume),
          of: items.length,
          imageTypes: Object.fromEntries(facets.imageTypes),
          roles: Object.fromEntries(facets.roles),
          folders: Object.fromEntries(facets.folders),
        }
      },
      zoomDataset: async ({ zoom, volume }) => {
        if (
          volume !== undefined &&
          !filteredItems.some((item) => item.id === volume)
        ) {
          throw new Error(
            items.some((item) => item.id === volume)
              ? `Volume ${volume} is filtered out; change the filter with filter_dataset first.`
              : `No volume ${volume} in this dataset; dataset lists them.`,
          )
        }
        const next =
          zoom === undefined
            ? desktopZoom
            : Math.min(Math.max(zoom, MIN_DESKTOP_ZOOM), MAX_DESKTOP_ZOOM)
        showDatasetPane()
        // Not remembered: the person's own choice returns next launch.
        setDatasetView('grid')
        setDesktopZoom(next)
        if (volume !== undefined) {
          // Center the tile once the pane and the new zoom have laid out.
          await nextFrames(3)
          document
            .querySelector(`[data-volume-id="${CSS.escape(volume)}"]`)
            ?.scrollIntoView({ block: 'center', inline: 'center' })
        }
        return { zoom: next }
      },
      setWindowMode: async (mode) => {
        if (mode === 'dataset') showDatasetPane()
        else setUiMode('express')
        // Let the viewer resize before a screenshot.
        await nextFrames(3)
        return { mode }
      },
      selectVolume: async (id) => {
        if (!items.some((item) => item.id === id)) {
          throw new Error(
            `No volume ${id} in this dataset; dataset lists them.`,
          )
        }
        if (id === shownBase?.id) return
        await untilNextViewer(async () => showVolume(id))
      },
      addOverlay: (path) => addOverlayFromPath(path, resolveAgentPath),
      listDevices: async () => ({
        devices: (await listSendTargets()).map((target) => target.name),
      }),
      sendToDevice: async ({ device, wholeDataset }) => {
        if (agentSendRef.current?.state === 'sending' || isSharingBundle) {
          throw new Error('A send is already in progress.')
        }
        if (!selected || items.length === 0) {
          throw new Error('No dataset is open to send; call open_path first.')
        }
        const targets = await listSendTargets()
        const names = targets.map((target) => target.name).join(', ')
        const target = device
          ? targets.find((candidate) => candidate.name === device)
          : targets.length === 1
            ? targets[0]
            : undefined
        if (!target) {
          throw new Error(
            targets.length === 0
              ? 'No device is on the network; ask the person to open NeuroVue on it, and check Local Network is allowed for NeuroVue in Settings → Privacy & Security.'
              : device
                ? `No device ${device} on the network; these are: ${names}.`
                : `Several devices are on the network; pass device, one of: ${names}.`,
          )
        }
        const send: AgentSend = { state: 'sending', device: target.name }
        agentSendRef.current = send
        sendToDevice(target, wholeDataset).then(
          (result) => {
            send.state = 'sent'
            send.volumes = result.volumeCount
            send.bytes = result.totalBytes
          },
          (error) => {
            send.state = 'failed'
            send.error = error instanceof Error ? error.message : String(error)
          },
        )
        return { state: send.state, device: send.device }
      },
      sendStatus: () => {
        const send = agentSendRef.current
        if (!send) throw new Error('Nothing has been sent from this window.')
        if (send.state === 'failed') throw new Error(send.error)
        return { ...send }
      },
      removeVolumes: async (index) => {
        const layers = index === 'all' ? renderLayers : [renderLayers[index]]
        if (layers.some((layer) => !layer)) {
          throw new Error(
            `No volume ${index} is shown; there are ${renderLayers.length}.`,
          )
        }
        // Overlays and the atlas are drawn over the base, so they go with it.
        const removesBase = layers.some((layer) => layer.kind === 'base')
        const removed = removesBase ? renderLayers : layers
        const takeOff = async () => {
          for (const layer of removed) {
            if (layer.kind === 'base') setRemovedBaseId(layer.item.id)
            else if (layer.isAtlas) changeAtlasLayer('')
            else toggleOverlayLayer(layer.item.id)
          }
        }
        // An empty stack makes no viewer to wait for, only the old one to go.
        await (removesBase ? untilViewerGone : untilNextViewer)(takeOff)
        return { removed: removed.map((layer) => layer.item.label) }
      },
      addMeshes: (paths) => showSurfaceFiles(paths),
      ownMesh: (index) => {
        const id = stageSnapshotRef.current?.()?.meshId(index)
        return meshesRef.current.find((mesh) => mesh.id === id)
      },
      removeMeshes: async (id) => {
        await changeMeshes(id, (current) =>
          id === 'all' ? [] : current.filter((mesh) => mesh.id !== id),
        )
      },
      removeMeshLayer: (meshId, layerId) =>
        changeMeshes(meshId, withoutLayer(meshId, layerId)),
      addMeshLayer: async (meshId, layer) => {
        if (!meshesRef.current.some(({ id }) => id === meshId))
          throw new Error(`The surface for ${layer.name} was removed.`)
        const painted = new Promise<void>((resolve, reject) => {
          const settle = (result: unknown) => {
            clearTimeout(timer)
            layerWaitersRef.current.delete(layer.id)
            if (result instanceof Error) reject(result)
            else resolve()
          }
          const timer = setTimeout(
            () => settle(new Error(`${layer.name} took too long to show.`)),
            30_000,
          )
          layerWaitersRef.current.set(layer.id, settle)
        })
        const next = meshesRef.current.map((mesh) =>
          mesh.id === meshId
            ? { ...mesh, layers: [...(mesh.layers ?? []), layer] }
            : mesh,
        )
        meshesRef.current = next
        setMeshes(next)
        try {
          await painted
        } catch (error) {
          // Reported as failed, so it must not show later or be saved.
          setMeshes(withoutLayer(meshId, layer.id))
          throw error
        }
        const index = await stageSnapshotRef.current?.()?.meshIndex(meshId)
        if (index === undefined || index < 0)
          throw new Error(`The surface for ${layer.name} was removed.`)
        return index
      },
      listPipelines: async () => (await pipelineAgent()).list(),
      runPipeline: async (request) => (await pipelineAgent()).run(request),
      pipelineStatus: () => {
        if (!pipelineAgentRef.current)
          throw new Error(
            'No pipeline has run in this window; start one with run_pipeline.',
          )
        return pipelineAgentRef.current.status()
      },
    },
  })
  const agentError = agent.status?.error
  useEffect(() => {
    if (agentError) setStatus(agentError, 'error')
  }, [agentError, setStatus])

  // Hold the importing flag across the file dialog too, so the button stays
  // disabled while the picker is open.
  async function handleImportBundle(): Promise<void> {
    if (isImportingBundleRef.current || isOpeningDataset) return

    isImportingBundleRef.current = true
    setIsImportingBundle(true)
    setStatus('Choosing bundle to open.')
    try {
      const path = await pickBundle()
      if (!path) {
        setStatus('Bundle open cancelled.')
        return
      }
      await runBundleImport(path)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      isImportingBundleRef.current = false
      setIsImportingBundle(false)
    }
  }

  // A bundle must be re-verified and its view replayed, not opened as a plain
  // directory. A NiiVue document opens the same way.
  /** False when the dataset or bundle failed to open; the status line says why. */
  async function openRecentEntry(
    stored: string,
    allowed?: PathCheck,
  ): Promise<boolean> {
    // The rebasing effect may not have rewritten the list yet at startup.
    const path = rebaseContainerPath(stored, cacheRoot)
    if (needsConversion(path)) return openConvertedVolume(path, allowed)
    if (!isBundlePath(path) && !isDocumentPath(path)) {
      return openRecentDataset(path)
    }
    return importBundleFromPath(path)
  }

  // Recents keep the original, so a reopen converts it again.
  async function openConvertedVolume(
    path: string,
    allowed?: PathCheck,
  ): Promise<boolean> {
    setStatus(`Converting ${path} to NIfTI.`)
    try {
      return await openRecentDataset(await convertToNifti(path, allowed), {
        promoteAs: path,
      })
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
      return false
    }
  }

  // Like VS Code reopening its last folder: once startup finds nothing to open
  // (a dataset named by env or NeuroFlow wins), reopen the most recent one. A
  // failure (moved, deleted) lands on Welcome with the error in the status line
  // and keeps the entry, in case the drive is just unmounted.
  // A file handed over by another app (AirDrop, Open in) beats both: it is what
  // the person just asked for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, when startup resolves; later recents/pref changes must not trigger a reopen.
  useEffect(() => {
    if (!isStartupResolved || reopenAttemptedRef.current) return
    reopenAttemptedRef.current = true
    if (isViewerWindow) {
      // A window opened for a drop (see openDropped) opens what was dropped.
      const dropped = sessionStorage.getItem('neurovue.open')
      sessionStorage.removeItem('neurovue.open')
      if (dropped) void openRecentEntry(dropped)
      return
    }
    void takeOpenedFile().then((received) => {
      if (received) {
        void openRecentEntry(received)
        return
      }
      const last = recentDatasets.find(
        (entry) =>
          !isInContainerTemp(rebaseContainerPath(entry, cacheRoot), cacheRoot),
      )
      if (!reopenLast || !last || items.length > 0) return
      setReopeningPath(last)
      void openRecentEntry(last)
        .then((opened) => {
          if (opened) return
          setStatus(
            `Couldn't reopen ${recentDatasetLabel(last)}. It may have been moved, or be on a drive that isn't connected.`,
            'error',
          )
        })
        .finally(() => setReopeningPath(null))
    })
  }, [isStartupResolved])

  // A Mac offering a file over the network waits on the person's answer.
  const sendOffer = useSendOffer(!isViewerWindow, setStatus)
  // Each volume that arrived in a bundle → its entry there, which a drawing
  // made on it names so the Mac that sent it can find the original.
  const drawingBasesRef = useRef(new Map<string, DrawingBase>())
  // A block cut from one of them counts too: the Mac pads the drawing back out.
  let drawingBase: DrawingBase | undefined
  for (
    let item = selected ?? undefined;
    item && !drawingBase;
    item =
      item.derivation?.operation === 'block'
        ? items.find((candidate) => candidate.id === item?.derivedFrom)
        : undefined
  ) {
    drawingBase = drawingBasesRef.current.get(item.id)
  }

  // Files that arrive once the page is up. Until startup has looked, they wait
  // for the effect above, which takes them first.
  const openRecentEntryRef = useRef(openRecentEntry)
  openRecentEntryRef.current = openRecentEntry
  useEffect(() => {
    if (isViewerWindow) return
    return onFilesOpened(() => {
      if (!reopenAttemptedRef.current) return
      void takeOpenedFile().then((received) => {
        if (received) void openRecentEntryRef.current(received)
      })
    })
  }, [])

  // Anything NiiVue reads, dropped on the window. One that shows nothing opens
  // the first dataset; each other one opens in a new window, so a drop never
  // replaces what is shown. Meshes go over this window's volume.
  async function openDropped(paths: string[]): Promise<void> {
    const plan = planDrop(paths)
    const isEmpty =
      items.length === 0 &&
      meshes.length === 0 &&
      !hasAgentMeshes &&
      !isOpeningDataset
    const here = isEmpty ? plan.datasets[0] : undefined
    try {
      for (const path of plan.datasets.slice(here ? 1 : 0)) {
        await invoke('open_viewer_window', {
          tab: `drop-${crypto.randomUUID()}`,
          title: path.split(/[\\/]/).pop(),
          open: path,
        })
      }
      if (here) await openRecentEntry(here)
      if (plan.meshes.length > 0) await showSurfaceFiles(plan.meshes)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    }
    if (plan.unknown.length > 0) {
      const names = plan.unknown.map((path) => path.split(/[\\/]/).pop())
      setStatus(
        `NeuroVue can't open ${names.join(', ')}. The controls sheet (?) lists the file types it opens.`,
        'error',
      )
    }
  }
  const openDroppedRef = useRef(openDropped)
  openDroppedRef.current = openDropped
  useEffect(
    () => onFilesDropped((paths) => void openDroppedRef.current(paths)),
    [],
  )

  // Files pasted on the window (copied in Finder, or a screenshot) open like
  // drops. The server opens paths, so they go through the cache first.
  async function openPasted(pasted: Promise<string[]>): Promise<void> {
    try {
      const paths = await pasted
      if (paths.length > 0) await openDropped(paths)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    }
  }
  const openPastedRef = useRef(openPasted)
  openPastedRef.current = openPasted
  useEffect(() => {
    if (!isTauri()) return
    function onPaste(event: ClipboardEvent): void {
      if (isEditableTarget(event.target)) return
      const files = [...(event.clipboardData?.files ?? [])]
      if (files.length > 0) {
        event.preventDefault()
        void openPastedRef.current(Promise.all(files.map(savePastedFile)))
        return
      }
      // WebKitGTK hides copied files and images from the page (no files, an
      // empty uri-list), so Linux reads them natively; elsewhere this is [].
      if (event.clipboardData?.types.includes('text/plain')) return
      void openPastedRef.current(invoke<string[]>('read_clipboard_files'))
    }
    // iOS WebKit fires no paste event unless a text field has focus, so Cmd+V
    // on an iPad keyboard reads the clipboard itself (iOS asks to allow it).
    function onKeyDown(event: KeyboardEvent): void {
      if (!event.metaKey || event.key !== 'v' || isEditableTarget(event.target))
        return
      navigator.clipboard.read().then(
        async (items) => {
          const files: File[] = []
          for (const item of items) {
            const type = item.types.find((t) => /^image\/(png|jpeg)$/.test(t))
            if (type)
              files.push(
                new File([await item.getType(type)], `image.${type.slice(6)}`),
              )
          }
          if (files.length > 0)
            void openPastedRef.current(Promise.all(files.map(savePastedFile)))
        },
        () => {}, // declined at the iOS prompt
      )
    }
    const mobile = isAppleMobile()
    window.addEventListener('paste', onPaste)
    if (mobile) window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('paste', onPaste)
      if (mobile) window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  /** Re-open a bundle straight from recents, skipping the file dialog. */
  async function importBundleFromPath(path: string): Promise<boolean> {
    if (isImportingBundleRef.current || isOpeningDataset) return false

    isImportingBundleRef.current = true
    setIsImportingBundle(true)
    try {
      return await runBundleImport(path)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
      return false
    } finally {
      isImportingBundleRef.current = false
      setIsImportingBundle(false)
    }
  }

  // Verify a `.nvb`, open its extracted volumes as the working dataset, and
  // replay the recorded view. Throws; callers own the importing flag. False
  // when nothing opened, with the reason in the status line.
  async function runBundleImport(path: string): Promise<boolean> {
    const bundle = await readBundle(path)
    if (bundle.manifest?.nvbundle == null) {
      setStatus('This file is not a NeuroVue bundle.', 'error')
      return false
    }
    // A drawing sent back goes over the volume it was drawn on, in the
    // dataset already open, rather than replacing it.
    if (bundle.manifest.kind === 'drawing') return attachReceivedDrawing(bundle)

    // A slide bundle holds a view of a slide streamed from its URL, not a
    // dataset, so it isn't kept in recents either.
    const slide = bundleSlide(bundle)
    if (slide) {
      if (bundleVerifyFailures(bundle.verification).length > 0) {
        setStatus('⚠ This slide bundle failed the integrity check.', 'error')
        return false
      }
      // Opening it fetches the slide, so the person decides whether its host
      // may see their address. Only a network send names who sent it.
      const host = new URL(slide.url).host
      const from = /[\\/]received[\\/][^\\/]+$/.test(path) && sendOffer.lastFrom
      const consent = await ask(
        `${from ? `${from} sent a view` : 'This bundle links a view'} of a slide hosted at ${host}. Opening it downloads the slide from ${host}, which can see your network address.`,
        { title: 'Open a linked slide?', kind: 'warning', okLabel: 'Open' },
      )
      if (!consent) {
        setStatus('Slide not opened: its host was not allowed.', 'error')
        return false
      }
      // Reach the slide before closing what's open, so a dead link loses
      // nothing. shortcut: SlideStage fetches the metadata again; pass the
      // opened slide through if that second fetch ever matters.
      setStatus(`Reaching ${host}…`)
      let drawing: SlideWork['drawing'] = null
      try {
        if (slide.ink) drawing = await unpackInk(slide.ink)
      } catch {
        setStatus("This slide bundle's drawing can't be read.", 'error')
        return false
      }
      try {
        const probe = await openSlideUrl(slide.url, timeoutSignal(30_000))
        probe.dispose()
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        setStatus(`Couldn't reach the slide at ${host}: ${reason}`, 'error')
        return false
      }
      // Unconditionally: this may run from a stale closure (#115).
      await clearAll()
      // A view with nothing drawn leaves the session's own on the slide.
      if (slide.shapes.length > 0 || drawing)
        slideWorkRef.current.set(slide.url, { shapes: slide.shapes, drawing })
      setSlideFrame(slide.frame)
      setSlideUrl(slide.url)
      setStatus(`Opening a slide from ${host}.`, 'success')
      // A slide has no NiiVue viewer: release an agent waiting for one.
      for (const tell of viewerWaitersRef.current) tell(true)
      return true
    }

    if (!bundleViewsReadable(bundle)) {
      setStatus(
        "This bundle was made by a pre-release NeuroVue and can't be opened.",
        'error',
      )
      return false
    }
    // Load the bundle's copied volumes as the working dataset (the data/ dir
    // opens like any dataset; each volume's new id is its filename stem), but
    // record the bundle itself in recents — `dataDir` is a temp extraction.
    // A failed open already put its error in the status line; stop here so the
    // previous dataset isn't reported as "imported" over it.
    if (!(await openRecentDataset(bundle.dataDir, { promoteAs: path }))) {
      return false
    }
    const nextManifest = await refreshDesktopManifestData()
    const loaded = nextManifest?.items ?? []
    const loadedIds = new Set(loaded.map((item) => item.id))
    if (loadedIds.size === 0) {
      // openRecentDataset already surfaced the failure via setStatus.
      return false
    }

    // Map each recorded (original-dataset) id → its freshly-registered id.
    const remap = new Map<string, string>()
    const volumes = bundle.manifest.resources.filter(
      (resource) => resource.kind === 'volume',
    )
    const newIds = bundleVolumeIds(volumes.map((resource) => resource.data))
    drawingBasesRef.current.clear()
    for (const volume of volumes) {
      const newId = newIds.get(volume.data) ?? volume.id
      remap.set(volume.id, newId)
      if (volume.sha256) {
        drawingBasesRef.current.set(newId, {
          id: volume.id,
          sha256: volume.sha256,
          label: volume.label ?? volume.id,
        })
      }
    }

    const idFor = (recordedId: string) => {
      const id = remap.get(recordedId) ?? recordedId
      return loadedIds.has(id) ? id : undefined
    }
    const meshResources = bundle.manifest.resources.filter(
      ({ kind }) => kind === 'mesh' || kind === 'mesh-layer',
    )
    // Each pane reads its drawing and meshes when first shown.
    const paneStep = (recorded: BundlePane): DeckStep => {
      const drawing = bundle.manifest.resources.find(
        (resource) =>
          resource.kind === 'drawing' && resource.id === recorded.app.drawing,
      )
      return {
        key: crypto.randomUUID(),
        title: '',
        notes: '',
        thumbnail: null,
        view: remapBundleView(recorded, idFor),
        drawing: once(async () =>
          drawing ? readMaskFile(`${bundle.bundlePath}/${drawing.data}`) : null,
        ),
        meshes: once(() =>
          readBundleMeshes(
            bundle.bundlePath,
            meshResources,
            (recorded.document.meshes ?? []).flatMap((mesh) =>
              mesh.url
                ? [
                    {
                      id: mesh.url,
                      color: [
                        mesh.color?.[0] ?? 1,
                        mesh.color?.[1] ?? 1,
                        mesh.color?.[2] ?? 1,
                      ] as [number, number, number],
                      opacity: mesh.opacity ?? 1,
                      visible: mesh.visible !== false,
                      layers: (mesh.layers ?? []).flatMap((layer) =>
                        layer.url
                          ? [
                              {
                                url: layer.url,
                                name: layer.name,
                                opacity: layer.opacity ?? 1,
                                visible: layer.visible !== false,
                                colormap: layer.colormap,
                                window:
                                  layer.calMin !== undefined &&
                                  layer.calMax !== undefined
                                    ? { min: layer.calMin, max: layer.calMax }
                                    : undefined,
                              },
                            ]
                          : [],
                      ),
                    },
                  ]
                : [],
            ),
          ),
        ),
      }
    }
    const steps = (
      bundle.views ?? [
        { id: '', title: '', notes: '', thumbnail: null, view: bundle.view },
      ]
    ).flatMap((read): DeckStep[] => {
      const recorded = focusedPane(read.view)
      if (!read.view || !recorded) return []
      const step = {
        ...paneStep(recorded),
        title: read.title ?? '',
        notes: read.notes ?? '',
        thumbnail: read.thumbnail,
      }
      const view = read.view
      const focus = Object.keys(view.panes).find(
        (id) => view.panes[id] === recorded,
      )
      if (!focus) return [step]
      // The focused pane and those beside it, MAX_PANES in all.
      const beside = paneOrder(view)
        .filter((id) => id !== focus)
        .slice(0, MAX_PANES - 1)
      const order = paneOrder(view).filter(
        (id) => id === focus || beside.includes(id),
      )
      if (order.length < 2) return [step]
      const others = Object.fromEntries(
        order
          .filter((id) => id !== focus)
          .map((id) => [id, paneStep(view.panes[id])]),
      )
      return [
        {
          ...step,
          layout: { order, focus, others },
        },
      ]
    })
    if (steps[0] && (await mayReplaceWork(steps[0], loaded)))
      await showStep(steps[0], loaded, bundle.dataDir)
    // One view is just what's on screen; more are a deck.
    setDeck({ root: bundle.dataDir, steps: steps.length > 1 ? steps : [] })
    setDeckStep(steps.length > 1 ? 0 : -1)

    const failures = bundleVerifyFailures(bundle.verification)
    const integrity =
      failures.length > 0
        ? ` ⚠ ${failures.length} file(s) failed the integrity check`
        : ''
    const source = isDocumentPath(path) ? 'document' : 'bundle'
    setStatus(
      `Imported ${volumeCountLabel(volumes.length)} from ${source}.${integrity}`,
      failures.length > 0 ? 'error' : 'success',
    )
    return true
  }

  async function attachReceivedDrawing(
    bundle: BundleReadResult,
  ): Promise<boolean> {
    const base = bundle.manifest.base
    const drawing = bundle.manifest.resources[0]
    if (!base || !drawing || !bundle.allVerified) {
      setStatus("The drawing arrived damaged, so it wasn't added.", 'error')
      return false
    }
    // Checking it's the same file reads the whole base volume.
    setStatus(`Adding the drawing over ${base.label}…`)
    const { id: volumeId, focusMm } = await attachDrawing({
      drawingPath: `${bundle.bundlePath}/${drawing.data}`,
      base,
    })
    await refreshDesktopManifestData()
    // Opaque, like the pen: the stage colors a drawing by its pens' own
    // palette (DRAW_LABEL_COLORMAP).
    setLayerSettings((current) => ({
      ...current,
      [volumeId]: {
        ...current[volumeId],
        opacity: 1,
      },
    }))
    setOverlayIds((current) => new Set(current).add(volumeId))
    setSelectedId(base.id)
    if (focusMm) setCrosshairTarget({ mm: focusMm })
    setStatus(`Added the drawing over ${base.label}.`, 'success')
    return true
  }

  // Sends the drawing over a volume that arrived from a Mac back to that Mac:
  // the one that sent the last file accepted here, and no other.
  async function handleSendDrawing(drawing: Uint8Array): Promise<void> {
    if (!drawingBase || isSharingBundle) return
    const mac = sendOffer.lastFrom
    if (!mac) {
      setStatus(
        'Send the volume from the Mac again: the drawing goes back to the Mac that sent it.',
        'error',
      )
      return
    }
    setIsSharingBundle(true)
    setStatus(`Looking for ${mac}…`)
    try {
      const target = (await listSendTargets()).find(
        (candidate) => candidate.name === mac,
      )
      if (!target) {
        setStatus(
          `Couldn't find ${mac} running NeuroVue on this network. If it's running, allow Local Network for NeuroVue in Settings → Privacy & Security.`,
          'error',
        )
        return
      }
      setStatus(`Sending the drawing to ${target.name}…`)
      await sendDrawingToDevice({
        target,
        base: drawingBase,
        drawing,
        onOffered: (code) =>
          setStatus(
            `Waiting for ${target.name} to accept the drawing (code ${code})…`,
          ),
      })
      setStatus(`Sent the drawing to ${target.name}.`, 'success')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      setIsSharingBundle(false)
    }
  }

  useEffect(() => {
    if (!isRenderMaximized) return
    function onKeyDown(event: KeyboardEvent): void {
      // A tool in hand takes the first press.
      if (event.key === 'Escape' && !event.defaultPrevented)
        setIsRenderMaximized(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isRenderMaximized])

  const warmStatus = warmProgressLabel(warmProgress)
  // The atlas layer's display name, used to bind the region readout to the named
  // atlas (only atlas/label volumes carry per-voxel region labels). Without an
  // atlas, a FreeSurfer segmentation on show names the region.
  const atlasName = useMemo(
    () =>
      items.find((item) =>
        atlasId
          ? item.id === atlasId
          : item.intentName === 'freesurfer' &&
            (item.id === selected?.id || overlayIds.has(item.id)),
      )?.label ?? null,
    [atlasId, items, overlayIds, selected?.id],
  )
  const locationStatus = useMemo(
    () => locationStatusLabel(locationReadout, atlasName),
    [locationReadout, atlasName],
  )
  const slicePosition = useMemo(
    () => slicePositionLabel(locationReadout, viewMode),
    [locationReadout, viewMode],
  )

  // Starting up or reopening the last dataset shows only what's pending, so a
  // relaunch that restores a dataset doesn't flash the full Welcome screen.
  const welcomeOpeningLabel = !isStartupResolved
    ? 'Starting NeuroVue…'
    : reopeningPath
      ? `Reopening ${recentDatasetLabel(reopeningPath)}…`
      : null
  const showWelcome = welcomeOpeningLabel !== null || !isWorkspaceVisible
  // Opening a dataset replaces the slide.
  useEffect(() => {
    if (!showWelcome) setSlideUrl(null)
  }, [showWelcome])

  return (
    <main
      className={`nv-app ${isTerminalDockOpen ? 'has-terminal' : ''} ${isExpress ? 'is-express' : ''} ${isPresenting ? 'is-presenting' : ''}`}
      style={{ '--terminal-height': `${terminalHeight}px` } as CSSProperties}
    >
      <header className="nv-topbar">
        <div className="nv-brand">
          <div className="nv-mark">
            <img alt="" src={neurovueIconUrl} />
          </div>
          <div>
            <h1>
              NeuroVue
              {isAppStoreEdition ? (
                <button
                  className="nv-edition"
                  popoverTarget="nv-edition-note"
                  type="button"
                >
                  App Store
                </button>
              ) : null}
            </h1>
            {isAppStoreEdition ? (
              <div
                className="nv-edition-note"
                id="nv-edition-note"
                popover="auto"
              >
                <h2>App Store edition</h2>
                <p>
                  This edition runs in Apple's app sandbox, so it leaves out the
                  Python terminal and pipelines. NeuroVue and the AI agents you
                  allow open only the files and folders you choose.
                </p>
              </div>
            ) : null}
            <p
              title={
                [datasetRoot, bidsDatasetDoi && `DOI: ${bidsDatasetDoi}`]
                  .filter(Boolean)
                  .join(' · ') || undefined
              }
            >
              {showWelcome
                ? 'No dataset open'
                : isSampleDataset
                  ? datasetName
                  : bidsName || datasetRoot || 'Untitled workspace'}
            </p>
            {datasetNotice && !showWelcome ? (
              <p className="nv-dataset-notice" role="status">
                {datasetNotice}
              </p>
            ) : null}
          </div>
        </div>

        <fieldset className="nv-toolbar" aria-label="Viewer controls">
          {showWelcome ? null : (
            <button
              aria-label={
                isFileListCollapsed
                  ? 'Open dataset panel'
                  : 'Close dataset panel'
              }
              aria-expanded={!isFileListCollapsed}
              className={`nv-icon-button nv-mobile-only ${!isFileListCollapsed ? 'is-active' : ''}`}
              onClick={() => {
                setIsFileListCollapsed((collapsed) => !collapsed)
                setIsControlsCollapsed(true)
              }}
              title="Dataset panel"
              type="button"
            >
              <Database size={16} />
            </button>
          )}
          <div className="nv-open-group" ref={recentMenuRef}>
            <button
              className="nv-tool-button"
              disabled={isOpeningDataset}
              onClick={() => setIsRecentMenuOpen((open) => !open)}
              title={
                cacheRoot ? `Datasets. Temp cache: ${cacheRoot}` : 'Datasets'
              }
              type="button"
              aria-haspopup="menu"
              aria-expanded={isRecentMenuOpen}
            >
              <Database size={15} />
              <span>{isOpeningDataset ? 'Opening' : 'Datasets'}</span>
              <ChevronDown size={14} />
            </button>
            {isRecentMenuOpen ? (
              <div className="nv-recent-menu" role="menu">
                <button
                  className="nv-recent-item nv-recent-open"
                  disabled={isOpeningDataset}
                  onClick={() => {
                    setIsRecentMenuOpen(false)
                    void openLocalVolumeFile()
                  }}
                  type="button"
                  role="menuitem"
                >
                  <FileJson size={14} />
                  <span className="nv-recent-item-name">Open volume…</span>
                </button>
                {canOpenFolder && (
                  <button
                    className="nv-recent-item nv-recent-open nv-desktop-only"
                    disabled={isOpeningDataset}
                    onClick={() => {
                      setIsRecentMenuOpen(false)
                      void openLocalDataset()
                    }}
                    type="button"
                    role="menuitem"
                  >
                    <FolderOpen size={14} />
                    <span className="nv-recent-item-name">
                      Open dataset directory…
                    </span>
                  </button>
                )}
                <button
                  aria-label="Open bundle"
                  className="nv-recent-item nv-recent-open"
                  disabled={isImportingBundle || isOpeningDataset}
                  onClick={() => {
                    setIsRecentMenuOpen(false)
                    void handleImportBundle()
                  }}
                  title="Open a NeuroVue bundle (.nvb) — loads its volumes and restores the saved view"
                  type="button"
                  role="menuitem"
                >
                  {isImportingBundle ? (
                    <LoaderCircle className="nv-spin" size={14} />
                  ) : (
                    <PackageOpen size={14} />
                  )}
                  <span className="nv-recent-item-name">Open bundle…</span>
                </button>
                {showWelcome ? null : (
                  <button
                    className="nv-recent-item nv-recent-open"
                    disabled={isBusyOpening}
                    onClick={() => {
                      setIsRecentMenuOpen(false)
                      void clearAll()
                    }}
                    title="Close the dataset, overlays and meshes and return to the Welcome screen"
                    type="button"
                    role="menuitem"
                  >
                    <X size={14} />
                    <span className="nv-recent-item-name">Close dataset</span>
                  </button>
                )}
                {samplePath ? (
                  <button
                    className="nv-recent-item nv-recent-open"
                    disabled={isBusyOpening}
                    onClick={() => {
                      setIsRecentMenuOpen(false)
                      void openSampleDataset()
                    }}
                    title="Open the MNI152 template that ships with NeuroVue"
                    type="button"
                    role="menuitem"
                  >
                    <Brain size={14} />
                    <span className="nv-recent-item-name">
                      Open sample data
                    </span>
                  </button>
                ) : null}
                {recentDatasets.length > 0 ? (
                  <>
                    <hr className="nv-recent-divider" />
                    {recentDatasets.map((path) => (
                      <div key={path} className="nv-recent-row">
                        <button
                          className="nv-recent-item"
                          onClick={() => {
                            setIsRecentMenuOpen(false)
                            void openRecentEntry(path)
                          }}
                          title={path}
                          type="button"
                          role="menuitem"
                        >
                          <span className="nv-recent-item-name">
                            {recentDatasetLabel(path)}
                          </span>
                          <span className="nv-recent-item-path">{path}</span>
                        </button>
                        <button
                          className="nv-recent-remove"
                          onClick={() => removeRecent(path)}
                          title="Remove from recents"
                          type="button"
                          aria-label={`Remove ${path} from recents`}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ))}
                  </>
                ) : (
                  <p className="nv-recent-empty">No recent datasets yet.</p>
                )}
              </div>
            ) : null}
          </div>

          {/* With AirDrop there are two ways to share, so group them under one
              menu; without it, export is the only one, so skip the menu. */}
          {/* The web build has neither, so nothing to share with. */}
          {(showWelcome && !slideUrl) ||
          !(
            isAirdropAvailable || isFileDialogsAvailable
          ) ? null : isAirdropAvailable ? (
            <div className="nv-open-group" ref={shareMenuRef}>
              <button
                className="nv-tool-button"
                onClick={() => setIsShareMenuOpen((open) => !open)}
                title="Export this dataset as a bundle, or send it via AirDrop"
                type="button"
                aria-haspopup="menu"
                aria-expanded={isShareMenuOpen}
              >
                {isExportingBundle || isSharingBundle ? (
                  <LoaderCircle className="nv-spin" size={15} />
                ) : (
                  <Share2 size={15} />
                )}
                <span>Share</span>
                <ChevronDown size={14} />
              </button>
              {isShareMenuOpen ? (
                <div className="nv-recent-menu nv-share-menu" role="menu">
                  <button
                    aria-label="Export bundle"
                    className="nv-recent-item nv-recent-open"
                    disabled={(!selected && !slideUrl) || isExportingBundle}
                    onClick={() => {
                      setIsShareMenuOpen(false)
                      void handleExportBundle()
                    }}
                    title={
                      slideUrl
                        ? 'Save this slide view as a bundle; it links the slide, which stays online'
                        : selected
                          ? 'Export dataset bundle (volumes + this view) — one file you can share'
                          : 'Select a volume to export a bundle'
                    }
                    type="button"
                    role="menuitem"
                  >
                    <Download size={14} />
                    <span className="nv-menu-item-text">
                      <span className="nv-recent-item-name">
                        Export bundle…
                      </span>
                      <span className="nv-recent-item-path">
                        {slideUrl
                          ? 'This slide view, as a .nvb file'
                          : selected
                            ? 'Volumes plus this view, as a .nvb file'
                            : 'Select a volume first'}
                      </span>
                    </span>
                  </button>
                  {isAirdropAvailable ? (
                    <button
                      aria-label="Share dataset via AirDrop"
                      className="nv-recent-item nv-recent-open"
                      disabled={(!selected && !slideUrl) || isSharingBundle}
                      onClick={() => {
                        setIsShareMenuOpen(false)
                        void handleShareBundle()
                      }}
                      title={
                        slideUrl
                          ? 'AirDrop this slide view'
                          : selected
                            ? 'AirDrop the whole dataset — recipient can browse and pick any volume'
                            : 'Open a dataset to share via AirDrop'
                      }
                      type="button"
                      role="menuitem"
                    >
                      <Send size={14} />
                      <span className="nv-menu-item-text">
                        <span className="nv-recent-item-name">
                          Send via AirDrop…
                        </span>
                        <span className="nv-recent-item-path">
                          {slideUrl
                            ? 'This slide view'
                            : selected
                              ? 'The whole dataset; the recipient picks any volume'
                              : 'Open a dataset first'}
                        </span>
                      </span>
                    </button>
                  ) : null}
                  {sendTargets === null ? (
                    <div className="nv-recent-item nv-share-looking">
                      <LoaderCircle className="nv-spin" size={14} />
                      <span className="nv-recent-item-path">
                        Looking for devices running NeuroVue…
                      </span>
                    </div>
                  ) : sendTargets.length === 0 ? (
                    <div className="nv-recent-item nv-share-looking">
                      <span className="nv-recent-item-path">
                        No device found. On an iPad, choose Receive from a Mac.
                        Allow Local Network for NeuroVue in Settings → Privacy &
                        Security.
                      </span>
                    </div>
                  ) : (
                    sendTargets.flatMap((target) => {
                      const key = `${target.name}@${target.host}:${target.port}`
                      // A slide has no dataset to send whole.
                      return (slideUrl ? [false] : [false, true]).map(
                        (wholeDataset) => (
                          <button
                            aria-label={
                              wholeDataset
                                ? `Send dataset to ${target.name}`
                                : `Send this view to ${target.name}`
                            }
                            className="nv-recent-item nv-recent-open"
                            disabled={
                              (!selected && !slideUrl) || isSharingBundle
                            }
                            key={`${key}:${wholeDataset}`}
                            onClick={() => {
                              setIsShareMenuOpen(false)
                              void handleSendToDevice(target, wholeDataset)
                            }}
                            title={
                              wholeDataset
                                ? `Send every volume straight into NeuroVue on ${target.name}`
                                : `Send the selected volume and its overlays straight into NeuroVue on ${target.name}`
                            }
                            type="button"
                            role="menuitem"
                          >
                            <Tablet size={14} />
                            <span className="nv-menu-item-text">
                              <span className="nv-recent-item-name">
                                {wholeDataset
                                  ? `Send dataset to ${target.name}`
                                  : `Send ${slideUrl ? 'slide' : (selected?.label ?? 'volume')} to ${target.name}`}
                              </span>
                              <span className="nv-recent-item-path">
                                {slideUrl
                                  ? 'This slide view; opens there once accepted'
                                  : !selected
                                    ? 'Open a dataset first'
                                    : wholeDataset
                                      ? `All ${items.length} volume${items.length === 1 ? '' : 's'}; opens there once accepted`
                                      : 'This view; opens there once accepted'}
                              </span>
                            </span>
                          </button>
                        ),
                      )
                    })
                  )}
                </div>
              ) : null}
            </div>
          ) : (
            <button
              aria-label="Export bundle"
              className="nv-tool-button"
              disabled={(!selected && !slideUrl) || isExportingBundle}
              onClick={handleExportBundle}
              title={
                slideUrl
                  ? 'Save this slide view as a bundle'
                  : selected
                    ? 'Export dataset bundle (volumes + this view) — one file you can share'
                    : 'Select a volume to export a bundle'
              }
              type="button"
            >
              {isExportingBundle ? (
                <LoaderCircle className="nv-spin" size={15} />
              ) : (
                <Download size={15} />
              )}
              <span>Export</span>
            </button>
          )}
          <button
            className="nv-tool-button nv-desktop-only"
            onClick={toggleUiMode}
            title={
              isExpress
                ? `Back to the dataset workbench (${EXPRESS_VIEW_SHORTCUT})`
                : `Express view: one viewer and one tool panel (${EXPRESS_VIEW_SHORTCUT})`
            }
            type="button"
          >
            <LayoutPanelLeft size={15} />
            <span>{isExpress ? 'Dataset' : 'Express'}</span>
          </button>
          <button
            aria-label="Controls"
            className="nv-icon-button"
            onClick={() => setIsControlsHelpOpen(true)}
            title="Controls (?)"
            type="button"
          >
            <Keyboard size={16} />
          </button>
          {isTerminalAvailable && !isExpress ? (
            <button
              aria-label="Python terminal"
              aria-pressed={isTerminalOpen}
              className={`nv-icon-button ${isTerminalOpen ? 'is-active' : ''}`}
              title={
                isTerminalOpen ? 'Hide Python terminal' : 'Show Python terminal'
              }
              onClick={toggleTerminal}
              type="button"
            >
              <SquareTerminal size={16} />
            </button>
          ) : null}
          {showWelcome ? null : (
            <button
              aria-label={
                isControlsCollapsed
                  ? 'Open controls panel'
                  : 'Close controls panel'
              }
              aria-expanded={!isControlsCollapsed}
              className={`nv-icon-button nv-mobile-only ${!isControlsCollapsed ? 'is-active' : ''}`}
              onClick={() => {
                setIsControlsCollapsed((collapsed) => !collapsed)
                setIsFileListCollapsed(true)
              }}
              title="Controls panel"
              type="button"
            >
              <SlidersHorizontal size={16} />
            </button>
          )}
        </fieldset>
      </header>
      <ControlsHelp
        filesFirst={showWelcome && !slideUrl}
        isSlide={slideUrl !== null}
        open={isControlsHelpOpen}
        onClose={() => setIsControlsHelpOpen(false)}
      />
      <AgentSetupHelp
        open={isAgentSetupOpen}
        onClose={() => setIsAgentSetupOpen(false)}
        pickedFoldersOnly={isAppStoreEdition}
        status={agent.status}
      />
      <Acknowledgements
        open={isNoticesOpen}
        onClose={() => setIsNoticesOpen(false)}
      />

      {slideUrl && showWelcome ? (
        <SlideStage
          backend={backend}
          url={slideUrl}
          frame={slideFrame}
          onClose={() => setSlideUrl(null)}
          captureRef={slideCaptureRef}
          workRef={slideWorkRef}
        />
      ) : showWelcome ? (
        <WelcomeScreen
          busy={isBusyOpening}
          openingLabel={welcomeOpeningLabel}
          recentDatasets={recentDatasets}
          reopenLast={reopenLast}
          onOpenBundle={() => void handleImportBundle()}
          onOpenFile={() => void openLocalVolumeFile()}
          onOpenFolder={
            canOpenFolder ? () => void openLocalDataset() : undefined
          }
          onOpenMesh={() => void loadMeshes()}
          onOpenRecent={(path) => void openRecentEntry(path)}
          onOpenSample={samplePath ? () => void openSampleDataset() : null}
          onOpenSlide={(url) => {
            setSlideFrame(null)
            setSlideUrl(url)
          }}
          onRemoveRecent={removeRecent}
          onShowFileTypes={() => setIsControlsHelpOpen(true)}
          onShowNotices={() => setIsNoticesOpen(true)}
          onReopenLastChange={setReopenLast}
          onClearStoredData={
            isTauri() ? () => void clearStoredFiles() : undefined
          }
          onReceive={
            canTurnOnReceiving
              ? () => {
                  setCanTurnOnReceiving(false)
                  enableReceiving().then(
                    () =>
                      setStatus(
                        'Macs on this network running NeuroVue can now send here. If a Mac can’t find this device, allow Local Network for NeuroVue in Settings → Privacy & Security.',
                        'success',
                      ),
                    (error) => {
                      setCanTurnOnReceiving(true)
                      setStatus(
                        error instanceof Error ? error.message : String(error),
                        'error',
                      )
                    },
                  )
                }
              : undefined
          }
        />
      ) : (
        <>
          {/* Tap-to-close backdrop for the mobile drawers (CSS hides it on desktop). */}
          {!isFileListCollapsed || !isControlsCollapsed ? (
            <button
              aria-label="Close panel"
              className="nv-mobile-scrim"
              tabIndex={-1}
              type="button"
              onClick={() => {
                setIsFileListCollapsed(true)
                setIsControlsCollapsed(true)
              }}
            />
          ) : null}

          <section
            className={`nv-workbench ${isFileListCollapsed ? 'is-file-list-collapsed' : ''} ${
              isControlsCollapsed ? 'is-controls-collapsed' : ''
            }`}
          >
            <aside
              className={`nv-sidebar ${isFileListCollapsed ? 'is-collapsed' : ''}`}
            >
              <div className="nv-panel-heading">
                <span>
                  <Database size={15} />
                  <span className="nv-sidebar-title">Dataset</span>
                </span>
                <div className="nv-sidebar-heading-tools">
                  <em>
                    {filteredItems.length}/{items.length}
                  </em>
                  <button
                    aria-expanded={!isFileListCollapsed}
                    aria-label={
                      isFileListCollapsed
                        ? 'Expand dataset file list'
                        : 'Collapse dataset file list'
                    }
                    className="nv-sidebar-toggle"
                    onClick={() =>
                      setIsFileListCollapsed((collapsed) => !collapsed)
                    }
                    title={
                      isFileListCollapsed
                        ? 'Expand file list'
                        : 'Collapse file list'
                    }
                    type="button"
                  >
                    {isFileListCollapsed ? (
                      <PanelLeftOpen size={15} />
                    ) : (
                      <PanelLeftClose size={15} />
                    )}
                  </button>
                </div>
              </div>

              {!isFileListCollapsed ? (
                <VolumeFilterPanel
                  filteredItems={filteredItems}
                  items={items}
                  query={query}
                  selected={selected}
                  selectedDtypes={selectedDtypes}
                  selectedFolders={selectedFolders}
                  selectedFormats={selectedFormats}
                  selectedImageTypes={selectedImageTypes}
                  selectedRoles={selectedRoles}
                  onClearFilters={clearFilters}
                  onQueryChange={setQuery}
                  onSelect={(item) => showVolume(item.id)}
                  onToggleDtype={toggleDtype}
                  onToggleFolder={toggleFolder}
                  onToggleFormat={toggleFormat}
                  onToggleImageType={toggleImageType}
                  onToggleRole={toggleRole}
                />
              ) : null}
            </aside>

            <section
              className="nv-split-workspace"
              ref={splitRef}
              style={{ '--split-left': `${splitPercent}%` } as CSSProperties}
            >
              <section
                className={`nv-dataset-pane ${mouseContext === 'desktop' ? 'is-context-active' : ''}`}
                aria-label="Dataset view"
                onPointerEnter={() => setMouseContext('desktop')}
                onPointerLeave={() => setMouseContext(null)}
              >
                {hasPipelines ? (
                  <LeftPaneTabs active={leftPane} onChange={showLeftPane} />
                ) : null}
                <div className="nv-pane-body" hidden={leftPane !== 'dataset'}>
                  {/* biome-ignore lint/a11y/useSemanticElements: a two-button switch, not a form group. */}
                  <div
                    className="nv-dataset-view-toggle"
                    role="group"
                    aria-label="Dataset layout"
                  >
                    <button
                      aria-label="Grid"
                      aria-pressed={datasetView === 'grid'}
                      className="nv-pane-icon-button"
                      onClick={() => showDatasetView('grid')}
                      title="Thumbnails"
                      type="button"
                    >
                      <LayoutGrid size={16} />
                    </button>
                    <button
                      aria-label="Table"
                      aria-pressed={datasetView === 'table'}
                      className="nv-pane-icon-button"
                      onClick={() => showDatasetView('table')}
                      title="Table"
                      type="button"
                    >
                      <Table2 size={16} />
                    </button>
                  </div>
                  {datasetView === 'table' ? (
                    <VolumeTable
                      datasetName={datasetName}
                      allItems={items}
                      items={filteredItems}
                      selectedId={selected?.id ?? null}
                      onSelect={(item) => showVolume(item.id)}
                      onClearFilters={clearFilters}
                    />
                  ) : (
                    <DatasetDesktop
                      datasetName={datasetName}
                      items={filteredItems}
                      manifest={manifest}
                      selected={selected}
                      zoom={desktopZoom}
                      onZoom={setDesktopZoom}
                      onSelect={(item) => showVolume(item.id)}
                      onClearFilters={clearFilters}
                    />
                  )}
                </div>
                {pipelinesMounted ? (
                  <Suspense fallback={null}>
                    <PipelineViewHost
                      agentRef={pipelineAgentRef}
                      hidden={leftPane !== 'pipelines'}
                      ctx={{
                        datasetRoot,
                        bidsName,
                        filtered: filteredItems,
                        selected,
                      }}
                      preferSelected={preferSelected}
                      onRunOutputs={handleRunOutputs}
                      onShowTarget={async ({ itemId }) => {
                        // Drop earlier rows' outputs so only the shown row's are overlaid.
                        setOverlayIds((current) => {
                          const next = new Set(current)
                          for (const id of Object.keys(neuroflowRuns))
                            next.delete(id)
                          return next.size === current.size ? current : next
                        })
                        // An already-shown volume never reloads, so don't wait for one.
                        if (!itemId || itemId === shownBase?.id) return
                        await untilNextViewer(async () => showVolume(itemId))
                      }}
                      onReveal={revealPath}
                    />
                  </Suspense>
                ) : null}
              </section>

              {/* biome-ignore lint/a11y/useSemanticElements: a focusable, draggable splitter is a separator widget; <hr> cannot take focus or aria-valuenow. */}
              <button
                aria-label="Resize dataset and NiiVue panes"
                aria-valuemax={MAX_SPLIT}
                aria-valuemin={MIN_SPLIT}
                aria-valuenow={splitPercent}
                className="nv-splitter"
                onPointerDown={(event) =>
                  beginSplitDrag(event, splitRef, setSplitPercent)
                }
                onKeyDown={(event) => {
                  const step =
                    event.key === 'ArrowLeft'
                      ? -2
                      : event.key === 'ArrowRight'
                        ? 2
                        : 0
                  if (!step) return
                  event.preventDefault()
                  setSplitPercent((value) =>
                    clamp(value + step, MIN_SPLIT, MAX_SPLIT),
                  )
                }}
                role="separator"
                title="Resize panes"
                type="button"
              >
                <GripVertical size={16} />
              </button>

              <section
                className={`nv-niivue-pane ${mouseContext === 'niivue' ? 'is-context-active' : ''} ${isRenderMaximized || isPresenting ? 'is-maximized' : ''}`}
                aria-label="NiiVue render window"
                onPointerEnter={() => setMouseContext('niivue')}
                onPointerLeave={() => setMouseContext(null)}
              >
                <div
                  className="nv-stage-title nv-niivue-title"
                  aria-hidden="true"
                >
                  <span>Viewer</span>
                  <MiddleEllipsis
                    text={selected?.label ?? 'No selection'}
                    title={[
                      selected?.label,
                      `${backendLabel(backend)} renderer`,
                      renderStatus,
                    ]
                      .filter(Boolean)
                      .join('\n')}
                  />
                  <em>
                    {viewMode !== 'render'
                      ? `${viewModeLabel(viewMode)}${slicePosition ? ` · ${slicePosition}` : ''}`
                      : renderWheelMode === 'clip-plane'
                        ? `wheel ${activeClipPlane?.label ?? 'clip'}`
                        : '3D'}
                  </em>
                </div>
                <div className="nv-stage-actions">
                  {selected && (paneLayout?.order.length ?? 1) < MAX_PANES ? (
                    <button
                      aria-label="Add a viewer beside this one"
                      className="nv-pane-icon-button"
                      onClick={() => void splitPane()}
                      title="Split viewer"
                      type="button"
                    >
                      <Columns2 size={16} />
                    </button>
                  ) : null}
                  {paneLayout && layoutTier === 'compact'
                    ? (() => {
                        const { order, focus } = paneLayout
                        const index = order.indexOf(focus)
                        const next = order[(index + 1) % order.length]
                        return (
                          <button
                            aria-label={`Viewer ${index + 1} of ${order.length}; show the next`}
                            className="nv-pane-icon-button nv-pane-cycle"
                            onClick={() => void focusPane(next)}
                            title="Next viewer"
                            type="button"
                          >
                            {index + 1}/{order.length}
                          </button>
                        )
                      })()
                    : null}
                  {paneLayout ? (
                    <button
                      aria-label="Close this viewer"
                      className="nv-pane-icon-button"
                      onClick={() => void closePane()}
                      title="Close viewer"
                      type="button"
                    >
                      <X size={16} />
                    </button>
                  ) : null}
                  <button
                    aria-label={
                      isRenderMaximized
                        ? 'Exit full screen'
                        : 'View NiiVue full screen'
                    }
                    aria-pressed={isRenderMaximized}
                    className="nv-pane-icon-button nv-render-maximize"
                    onClick={() => setIsRenderMaximized((value) => !value)}
                    title={
                      isRenderMaximized
                        ? 'Exit full screen (Esc)'
                        : 'Full screen'
                    }
                    type="button"
                  >
                    {isRenderMaximized ? (
                      <Minimize2 size={16} />
                    ) : (
                      <Maximize2 size={16} />
                    )}
                  </button>
                </div>
                {isPresenting ? (
                  <PresentBar
                    current={deckStep}
                    steps={deckSteps}
                    onExit={() => void leavePresent()}
                    onTogglePanel={() =>
                      setIsControlsCollapsed((collapsed) => !collapsed)
                    }
                    onShow={(index) => void showDeckStep(index)}
                  />
                ) : null}
                <div className="nv-viewers">
                  <div
                    className={`nv-viewer ${paneLayout ? 'is-focused' : ''}`}
                    style={{
                      order: paneLayout?.order.indexOf(paneLayout.focus) ?? 0,
                    }}
                  >
                    {viewMode === 'render' &&
                    selected &&
                    shading.renderMode !== 'slices' ? (
                      <WheelBadge
                        planeLabel={
                          renderWheelMode === 'clip-plane'
                            ? activeClipPlane?.label
                            : undefined
                        }
                        onZoom={() => setRenderWheelMode('zoom')}
                      />
                    ) : null}
                    <NiivueStage
                      activeClipPlaneId={activeClipPlaneId}
                      backend={backend}
                      blocks={blocks}
                      clipPlanes={clipPlanes}
                      crosshairTarget={crosshairTarget}
                      viewTarget={viewTarget}
                      snapshotRef={stageSnapshotRef}
                      keptWorkRef={keptWorkRef}
                      isActive={mouseContext === 'niivue'}
                      isPresenting={isPresenting}
                      item={selected}
                      layers={renderLayers}
                      meshes={isSwappingDataset ? NO_MESHES : meshes}
                      onClipPlaneDepthChange={changeClipPlaneDepth}
                      onClipPlaneActivate={bindActiveClipPlane}
                      onClipPlaneCycle={cycleClipPlanes}
                      onLayerExtents={handleLayerExtents}
                      onLocationChange={setLocationReadout}
                      onResolvedWindows={handleResolvedWindows}
                      onSurfaceLayers={handleSurfaceLayers}
                      onMeshesFailed={handleMeshesFailed}
                      hasAgentMeshes={hasAgentMeshes && !isSwappingDataset}
                      onAgentMeshes={setHasAgentMeshes}
                      onViewModeChange={setViewMode}
                      onRenderStatus={setRenderStatus}
                      onViewer={handleViewer}
                      onBlockSelect={setBlockSelection}
                      onBlockView={(selection) =>
                        void viewSelectedBlock(selection)
                      }
                      subvolumeLevels={stackLevelList}
                      onSubvolumeLevel={showStackLevel}
                      onSendDrawing={
                        drawingBase
                          ? (drawing) => void handleSendDrawing(drawing)
                          : undefined
                      }
                      renderWheelMode={renderWheelMode}
                      shading={shading}
                      onShadingChange={setShading}
                      viewMode={viewMode}
                    />
                  </div>
                  {/* A phone shows one viewer at a time; the switcher brings the others. */}
                  {layoutTier === 'compact'
                    ? null
                    : paneViews.map((pane) => (
                        <div
                          className="nv-viewer"
                          key={pane.step.key}
                          style={{ order: pane.order }}
                        >
                          <PaneViewer
                            backend={backend}
                            camera={pane.camera}
                            coarse={isAppleMobile()}
                            crosshairMm={pane.crosshairMm}
                            drawing={pane.step.drawing}
                            shapes={pane.shapes}
                            label={`Viewer ${pane.order + 1}: ${pane.base.label}`}
                            layers={pane.layers}
                            onFocus={() => void focusPane(pane.id)}
                            onViewer={(nv) => setPaneViewer(pane.id, nv)}
                            viewMode={pane.step.view.app.viewMode}
                          />
                        </div>
                      ))}
                </div>
              </section>
            </section>

            <aside
              className={`nv-controls ${isControlsCollapsed ? 'is-collapsed' : ''} ${
                isRenderMaximized || isPresenting ? 'is-floating' : ''
              }`}
            >
              <div className="nv-controls-toolbar">
                <button
                  aria-expanded={!isControlsCollapsed}
                  aria-label={
                    isControlsCollapsed
                      ? 'Expand controls panel'
                      : 'Collapse controls panel'
                  }
                  className="nv-sidebar-toggle"
                  onClick={() =>
                    setIsControlsCollapsed((collapsed) => !collapsed)
                  }
                  title={
                    isControlsCollapsed
                      ? 'Expand controls'
                      : 'Collapse controls'
                  }
                  type="button"
                >
                  {isExpress ? (
                    isControlsCollapsed ? (
                      <PanelLeftOpen size={15} />
                    ) : (
                      <PanelLeftClose size={15} />
                    )
                  ) : isControlsCollapsed ? (
                    <PanelRightOpen size={15} />
                  ) : (
                    <PanelRightClose size={15} />
                  )}
                </button>
              </div>

              {isExpress || datasetView === 'table' ? null : (
                <fieldset
                  className="nv-inspector-tools"
                  aria-label="Dataset grid zoom"
                >
                  <DesktopZoomControls
                    zoom={desktopZoom}
                    onFit={() => setDesktopZoom(1)}
                    onZoomIn={() =>
                      setDesktopZoom((zoom) => zoomBy(zoom, 1.25))
                    }
                    onZoomOut={() =>
                      setDesktopZoom((zoom) => zoomBy(zoom, 0.8))
                    }
                  />
                </fieldset>
              )}

              {isExpress || !isNiimathAvailable ? null : (
                <SidePanelTabs
                  activeTab={sidePanelTab}
                  onChange={setSidePanelTab}
                />
              )}

              <div className="nv-sidepanel-content">
                {isExpress ||
                !isNiimathAvailable ||
                sidePanelTab === 'inspect' ? (
                  <>
                    <LayerPanel
                      atlasId={atlasId}
                      colormaps={colormaps}
                      isOpeningOverlay={isOpeningOverlay}
                      items={items}
                      layerSettings={layerSettings}
                      layerExtents={layerExtents}
                      resolvedWindows={resolvedWindows}
                      overlayIds={overlayIds}
                      selected={shownBase}
                      onAtlasChange={changeAtlasLayer}
                      onLayerColormapChange={changeLayerColormap}
                      onLayerHiddenChange={setLayerHidden}
                      onLayerOpacityChange={changeLayerOpacity}
                      onLayerWindowChange={changeLayerWindow}
                      onLayerWindowReset={resetLayerWindow}
                      onLoadOverlay={loadOverlayVolume}
                      onOverlayToggle={toggleOverlayLayer}
                      runs={neuroflowRuns}
                      onRevealRun={revealPath}
                    />

                    <MeshPanel
                      autos={surfaceAutos}
                      colormapOptions={colormaps}
                      isOpening={isOpeningMesh}
                      meshes={meshes}
                      onLoad={(target) => void loadMeshes(target)}
                      onRemove={removeMesh}
                      onUpdate={updateMesh}
                    />

                    <DeckPanel
                      canAdd={Boolean(selected)}
                      current={deckStep}
                      steps={deckSteps}
                      onAdd={() => void addDeckStep()}
                      onEdit={(key, patch) =>
                        setDeck((current) => ({
                          ...current,
                          steps: current.steps.map((step) =>
                            step.key === key ? { ...step, ...patch } : step,
                          ),
                        }))
                      }
                      onMove={moveDeckStep}
                      onPresent={() => void present()}
                      onRemove={removeDeckStep}
                      onShow={(index) => void showDeckStep(index)}
                    />

                    {viewMode === 'render' ? (
                      <>
                        <WheelModeRow
                          activePlaneLabel={
                            renderWheelMode === 'clip-plane'
                              ? clipPlanes.find(
                                  (plane) => plane.id === activeClipPlaneId,
                                )?.label
                              : undefined
                          }
                          onZoom={() => setRenderWheelMode('zoom')}
                        />

                        <ClipPlanesSection
                          activeClipPlaneId={
                            renderWheelMode === 'clip-plane'
                              ? activeClipPlaneId
                              : null
                          }
                          clipPlanes={clipPlanes}
                          saveDisabledReason={
                            !selected
                              ? 'Select a volume to save a clip-plane correction'
                              : null
                          }
                          onActivate={bindActiveClipPlane}
                          onChange={updateClipPlane}
                          onReset={resetClipPlanes}
                          onSave={async () => {
                            try {
                              await savePatch(
                                serverUrl,
                                selected,
                                clipPlanes,
                                backend,
                                selected ? composeCurrentView(selected) : null,
                              )
                              setStatus(
                                `Clip-plane correction saved for ${selected?.label ?? 'volume'}.`,
                                'success',
                              )
                            } catch (error) {
                              setStatus(
                                error instanceof Error
                                  ? error.message
                                  : String(error),
                                'error',
                              )
                            }
                          }}
                        />

                        <RenderShadingSection
                          shading={shading}
                          onChange={setShading}
                        />

                        <BlockControls
                          blocks={blocks}
                          isCutting={isCuttingBlock}
                          onChange={setBlocks}
                          onShowWhole={
                            stackLevelList &&
                            stackLevelList[0].id !== shownBase?.id
                              ? () => showStackLevel(stackLevelList[0].id)
                              : undefined
                          }
                          onViewBlock={() => void viewSelectedBlock()}
                          selection={blockSelection}
                        />
                      </>
                    ) : (
                      <section className="nv-control-section">
                        <p className="nv-mode-note">
                          {COARSE_POINTER
                            ? 'Tap to move the crosshair, pinch to zoom, and use the slider to change slices.'
                            : 'In 2D modes, scroll to page through slices, click to move the crosshair, and pinch or hold ⌘/Ctrl and scroll to zoom.'}{' '}
                          Clip planes apply to the 3D render: switch to{' '}
                          <strong>3D</strong> for render controls.
                        </p>
                      </section>
                    )}

                    {isExpress ? null : (
                      <SelectionPanel
                        item={selected}
                        metadataStatus={metadataStatus}
                      />
                    )}
                    <CrosshairPanel
                      location={locationReadout}
                      atlasName={atlasName}
                      onGoTo={goToCoordinate}
                    />
                    {isExpress ? null : (
                      <MetadataPanel
                        failed={metadataFailed}
                        item={selected}
                        metadata={metadata}
                        onRetry={retryMetadata}
                        status={metadataStatus}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <NiimathOperationsPanel
                      item={selected}
                      metadata={metadata}
                      onDerivedVolume={refreshDesktopManifest}
                      onStatus={setStatus}
                    />
                    {hasPipelines ? (
                      <button
                        className="nv-layer-load-button"
                        onClick={() => {
                          showDatasetPane()
                          showLeftPane('pipelines')
                          setPreferSelected((n) => n + 1)
                        }}
                        type="button"
                      >
                        Run pipeline on this volume…
                      </button>
                    ) : null}
                  </>
                )}
              </div>
            </aside>
          </section>
        </>
      )}

      {isTerminalDockOpen ? (
        <section className="nv-terminal-dock" aria-label="Python terminal">
          <button
            aria-label="Resize terminal"
            className="nv-hsplitter"
            onPointerDown={(event) =>
              beginVerticalDrag(event, setTerminalHeight)
            }
            title="Drag to resize the terminal"
            type="button"
          >
            <GripHorizontal size={16} />
          </button>
          <TerminalPanel datasetRoot={datasetRoot} onStatus={setStatus} />
        </section>
      ) : null}

      {sendOffer.offer ? (
        <section
          aria-label="Incoming file"
          className="nv-send-offer"
          role="alertdialog"
        >
          <p>
            <strong>{sendOffer.offer.from}</strong> ({sendOffer.offer.address})
            wants to send <strong>{sendOffer.offer.name}</strong> (
            {formatBundleBytes(sendOffer.offer.size)}).
          </p>
          <p>
            Accept only if the sender shows code{' '}
            <strong>{sendOffer.offer.code}</strong>.
          </p>
          <div className="nv-send-offer-actions">
            <button
              className="nv-tool-button"
              onClick={() => sendOffer.answer(false)}
              type="button"
            >
              Decline
            </button>
            <button
              className="nv-tool-button is-primary"
              onClick={() => sendOffer.answer(true)}
              type="button"
            >
              Accept
            </button>
          </div>
        </section>
      ) : null}

      <footer className={`nv-status${statusHoldsBar ? ' is-held' : ''}`}>
        {/* One stable live region: swapping roles on the fly is announced
            unreliably, so errors stay "status" and say "Error:" instead. */}
        <span
          aria-atomic="true"
          aria-live="polite"
          className={`nv-status-message is-${statusTone}`}
          role="status"
          title={status}
        >
          {statusTone === 'error' ? (
            <CircleAlert aria-hidden="true" size={12} />
          ) : statusTone === 'success' ? (
            <CheckCircle2 aria-hidden="true" size={12} />
          ) : (
            <CircleDot aria-hidden="true" size={12} />
          )}
          {statusTone === 'error' ? (
            <span className="nv-visually-hidden">Error: </span>
          ) : null}
          {status}
        </span>
        {warmStatus && !statusHoldsBar ? (
          <span className="nv-warm-status">
            {warmProgress?.active ? (
              <LoaderCircle size={12} />
            ) : (
              <CheckCircle2 size={12} />
            )}
            {warmStatus}
          </span>
        ) : null}
        {locationStatus && !statusHoldsBar ? (
          <span className="nv-location-status" title={locationReadout?.string}>
            <Crosshair size={12} />
            {locationStatus}
          </span>
        ) : null}
        <span
          className="nv-disclaimer"
          role="note"
          title="For research use only. Not a certified diagnostic device. Do not use for clinical diagnosis."
        >
          <AlertTriangle size={12} />
          Research use only. Not for clinical diagnosis.
        </span>
      </footer>
    </main>
  )
}

// Block (volume-chunk explode) controls: pick a grid (Off / 2³…6³) that tiles
// every loaded layer into bricks, then spread them apart in the 3D render with
// the Explode slider. The slider is disabled while untiled (grid = Off).
function BlockControls({
  blocks,
  onChange,
  selection,
  isCutting,
  onViewBlock,
  onShowWhole,
}: {
  blocks: BlockSettings
  onChange: (blocks: BlockSettings) => void
  // The brick tapped in the exploded view, if any.
  selection: BlockSelection | null
  isCutting: boolean
  onViewBlock: () => void
  // Shown while viewing a block: goes back to the volume it was cut from.
  onShowWhole?: () => void
}): JSX.Element {
  const tiled = blocksAreTiled(blocks)
  return (
    <section className="nv-control-section">
      <div className="nv-panel-heading">
        <span>
          <Boxes size={15} />
          Blocks
        </span>
        <em>
          {tiled
            ? `${blockGridLabel(blocks.grid)} · ${blocks.explode.toFixed(2)}×`
            : 'off'}
        </em>
      </div>

      <fieldset className="nv-block-grid" aria-label="Block grid">
        {BLOCK_GRID_OPTIONS.map((grid) => (
          <button
            aria-pressed={blocks.grid === grid}
            className={`nv-block-grid-option ${blocks.grid === grid ? 'is-active' : ''}`}
            key={grid}
            onClick={() => onChange({ ...blocks, grid })}
            title={
              grid <= 1
                ? 'No blocks — render each layer as a single volume'
                : `Tile every layer into ${grid}×${grid}×${grid} bricks`
            }
            type="button"
          >
            {blockGridLabel(grid)}
          </button>
        ))}
      </fieldset>

      <label className="nv-block-explode">
        <span className="nv-block-explode-label">
          Explode
          <em>{tiled ? `${blocks.explode.toFixed(2)}×` : '—'}</em>
        </span>
        <input
          aria-label="Explode spacing"
          disabled={!tiled}
          max={MAX_EXPLODE}
          min={MIN_EXPLODE}
          step={0.05}
          type="range"
          value={blocks.explode}
          onChange={(event) =>
            onChange({ ...blocks, explode: Number(event.target.value) })
          }
        />
      </label>

      {tiled ? (
        <div className="nv-block-pick">
          <button
            disabled={!selection || isCutting}
            onClick={onViewBlock}
            title="Cut the selected block out at full resolution and view it on its own"
            type="button"
          >
            {isCutting ? 'Cutting out…' : 'View block'}
          </button>
          <span>
            {selection
              ? `${blockSizeMM(selection)} mm block selected. Double-tap it or press View block.`
              : 'Tap a block in the 3D view to select it.'}
          </span>
        </div>
      ) : null}

      {onShowWhole ? (
        <div className="nv-block-pick">
          <button onClick={onShowWhole} type="button">
            Back to the whole volume
          </button>
        </div>
      ) : null}

      <p className="nv-block-hint">
        Splits every layer into bricks and spreads them apart in the 3D render.
        Pick a grid, then raise Explode. Tap a block to view it on its own.
      </p>
    </section>
  )
}

function LeftPaneTabs({
  active,
  onChange,
}: {
  active: 'dataset' | 'pipelines'
  onChange: (pane: 'dataset' | 'pipelines') => void
}): JSX.Element {
  return (
    <div
      className="nv-sidepanel-tabs nv-pane-tabs"
      role="tablist"
      aria-label="Left pane"
    >
      <button
        aria-selected={active === 'dataset'}
        className={active === 'dataset' ? 'is-active' : ''}
        onClick={() => onChange('dataset')}
        role="tab"
        type="button"
      >
        <Database size={14} />
        Dataset
      </button>
      <button
        aria-selected={active === 'pipelines'}
        className={active === 'pipelines' ? 'is-active' : ''}
        onClick={() => onChange('pipelines')}
        role="tab"
        type="button"
      >
        <Workflow size={14} />
        Pipelines
      </button>
    </div>
  )
}

function SidePanelTabs({
  activeTab,
  onChange,
}: {
  activeTab: SidePanelTab
  onChange: (tab: SidePanelTab) => void
}): JSX.Element {
  return (
    <div
      className="nv-sidepanel-tabs"
      role="tablist"
      aria-label="Side panel sections"
    >
      <button
        aria-selected={activeTab === 'inspect'}
        className={activeTab === 'inspect' ? 'is-active' : ''}
        onClick={() => onChange('inspect')}
        role="tab"
        type="button"
      >
        <Eye size={14} />
        Inspect
      </button>
      <button
        aria-selected={activeTab === 'operations'}
        className={activeTab === 'operations' ? 'is-active' : ''}
        onClick={() => onChange('operations')}
        role="tab"
        type="button"
      >
        <Calculator size={14} />
        Operations
      </button>
    </div>
  )
}

function DesktopZoomControls({
  zoom,
  onFit,
  onZoomIn,
  onZoomOut,
}: {
  zoom: number
  onFit: () => void
  onZoomIn: () => void
  onZoomOut: () => void
}): JSX.Element {
  return (
    <>
      <button
        className="nv-pane-icon-button"
        disabled={zoom <= MIN_DESKTOP_ZOOM}
        onClick={onZoomOut}
        title="Zoom out"
        aria-label="Zoom out"
        type="button"
      >
        <ZoomOut size={15} />
      </button>
      <button
        className="nv-pane-icon-button"
        disabled={zoom >= MAX_DESKTOP_ZOOM}
        onClick={onZoomIn}
        title="Zoom in"
        aria-label="Zoom in"
        type="button"
      >
        <ZoomIn size={15} />
      </button>
      <button
        className="nv-pane-icon-button"
        disabled={zoom === 1}
        onClick={onFit}
        title="Fit to pane"
        aria-label="Fit to pane"
        type="button"
      >
        <Scan size={15} />
      </button>
    </>
  )
}

function LayerPanel({
  atlasId,
  colormaps,
  isOpeningOverlay,
  items,
  layerSettings,
  layerExtents,
  resolvedWindows,
  overlayIds,
  selected,
  onAtlasChange,
  onLayerColormapChange,
  onLayerHiddenChange,
  onLayerOpacityChange,
  onLayerWindowChange,
  onLayerWindowReset,
  onLoadOverlay,
  onOverlayToggle,
  runs,
  onRevealRun,
}: {
  atlasId: string | null
  colormaps: ColormapOption[]
  isOpeningOverlay: boolean
  items: DesktopItem[]
  layerSettings: Record<string, LayerSettings>
  layerExtents: Record<string, LayerExtent>
  resolvedWindows: Record<string, ResolvedWindow>
  overlayIds: Set<string>
  selected: DesktopItem | null
  onAtlasChange: (itemId: string) => void
  onLayerColormapChange: (itemId: string, colormap: string) => void
  onLayerHiddenChange: (itemId: string, hidden: boolean) => void
  onLayerOpacityChange: (itemId: string, opacity: number) => void
  onLayerWindowChange: (itemId: string, min: number, max: number) => void
  onLayerWindowReset: (itemId: string) => void
  onLoadOverlay: () => void
  onOverlayToggle: (itemId: string) => void
  runs: Record<string, RunTag>
  onRevealRun: (sessionDir: string) => void
}): JSX.Element {
  const [expandedId, setExpandedId] = useState<string | null | undefined>(
    undefined,
  )
  const [collapsedRuns, setCollapsedRuns] = useState<Set<string>>(new Set())
  // The last layer removed, for one-tap undo. Removal keeps its settings, so
  // restoring brings back its colormap, window and opacity as they were.
  const [removed, setRemoved] = useState<{
    id: string
    role: 'atlas' | 'overlay'
    label: string
  } | null>(null)
  const atlasCandidates = useMemo(
    () => items.slice().sort(compareAtlasCandidates),
    [items],
  )
  // Active overlay items in render order, excluding the base and atlas.
  const overlayItems = useMemo(
    () =>
      items.filter(
        (item) =>
          overlayIds.has(item.id) &&
          item.id !== selected?.id &&
          item.id !== atlasId,
      ),
    [atlasId, items, overlayIds, selected?.id],
  )
  // Volumes not yet used by any layer — the "add overlay" pool.
  const addCandidates = useMemo(
    () =>
      items.filter(
        (item) =>
          item.id !== selected?.id &&
          item.id !== atlasId &&
          !overlayIds.has(item.id),
      ),
    [atlasId, items, overlayIds, selected?.id],
  )
  // The unified layer list, in NiiVue render order: base -> overlays -> atlas.
  const rows = useMemo(() => {
    const out: Array<{
      item: DesktopItem
      role: 'base' | 'overlay' | 'atlas'
    }> = []
    if (selected) out.push({ item: selected, role: 'base' })
    for (const item of overlayItems) out.push({ item, role: 'overlay' })
    const atlasItem =
      atlasId && atlasId !== selected?.id
        ? items.find((item) => item.id === atlasId)
        : null
    if (atlasItem) out.push({ item: atlasItem, role: 'atlas' })
    return out
  }, [atlasId, items, overlayItems, selected])
  // Every row except the base is an "extra" layer; derive it from `rows` so the
  // atlas-membership rule lives in exactly one place (see rows above).
  const extras = rows.length - (selected ? 1 : 0)
  // Exactly one row open at a time. `undefined` means the user hasn't chosen, so
  // default to the base (its controls show on load); `null` means they collapsed
  // the open row and nothing should be expanded.
  const rowIds = rows.map((row) => row.item.id)
  const expanded =
    expandedId === undefined
      ? (selected?.id ?? null)
      : expandedId && rowIds.includes(expandedId)
        ? expandedId
        : null
  const mismatches = rows
    .map((row) => layerWarning(selected, row.item, layerExtents))
    .filter((warning): warning is string => warning !== null)

  function renderLayer(
    item: DesktopItem,
    role: 'base' | 'overlay' | 'atlas',
  ): JSX.Element | null {
    if (!selected) return null
    const settings = layerSettings[item.id]
    const isBaseAtlas = role === 'base' && atlasId === selected.id
    const overlayIndex =
      role === 'overlay' ? overlayItems.findIndex((o) => o.id === item.id) : 0
    const rawColormap = layerColormapForItem(
      item,
      layerSettings,
      role === 'overlay'
        ? overlayColormapForIndex(overlayIndex)
        : isBaseAtlas
          ? DEFAULT_ATLAS_COLORMAP
          : DEFAULT_BASE_COLORMAP,
    )
    return (
      <LayerRow
        key={item.id}
        kind={role}
        label={item.label}
        meta={layerOptionMeta(item)}
        warning={layerWarning(selected, item, layerExtents)}
        hidden={!!settings?.hidden}
        expanded={expanded === item.id}
        removable={role !== 'base'}
        onToggleExpand={() =>
          setExpandedId(expanded === item.id ? null : item.id)
        }
        onHiddenChange={(hidden) => onLayerHiddenChange(item.id, hidden)}
        onRemove={() => {
          if (role === 'base') return
          setRemoved({ id: item.id, role, label: item.label })
          if (role === 'atlas') onAtlasChange('')
          else onOverlayToggle(item.id)
        }}
      >
        {role === 'atlas' ? (
          <Slider
            label="Opacity"
            min={0}
            max={1}
            step={0.05}
            value={opacityForItem(
              item.id,
              layerSettings,
              DEFAULT_ATLAS_OPACITY,
            )}
            onChange={(value) => onLayerOpacityChange(item.id, value)}
          />
        ) : (
          <>
            <LayerColormapSelect
              ariaLabel={`Colormap for ${item.label}`}
              itemId={item.id}
              value={rawColormap}
              options={
                item.intentName === 'freesurfer'
                  ? [FREESURFER_COLORMAP, ...colormaps]
                  : colormaps
              }
              onChange={onLayerColormapChange}
            />
            {role === 'overlay' ? (
              <Slider
                label="Opacity"
                min={0}
                max={1}
                step={0.05}
                value={opacityForItem(
                  item.id,
                  layerSettings,
                  DEFAULT_OVERLAY_OPACITY,
                )}
                onChange={(value) => onLayerOpacityChange(item.id, value)}
              />
            ) : null}
            {!isBaseAtlas && rawColormap !== FREESURFER_COLORMAP.value ? (
              <WindowControl
                itemId={item.id}
                label={item.label}
                window={settings?.window}
                resolved={resolvedWindows[item.id]}
                variant={role === 'overlay' ? 'threshold' : 'window'}
                onChange={onLayerWindowChange}
                onReset={onLayerWindowReset}
              />
            ) : null}
          </>
        )}
      </LayerRow>
    )
  }

  // Only the subject check is available before the volume loads (the
  // world-space check needs post-load extents), so a different-subject
  // candidate is flagged right in the pool. In a large BIDS dataset those are
  // most of the pool, so they sit behind a disclosure under the same-subject ones.
  const sameSubjectCandidates: DesktopItem[] = []
  const otherSubjectCandidates: DesktopItem[] = []
  for (const item of addCandidates) {
    ;(layerSubjectWarning(selected, item)
      ? otherSubjectCandidates
      : sameSubjectCandidates
    ).push(item)
  }
  const renderAddOption = (item: DesktopItem): JSX.Element => {
    const warn = layerSubjectWarning(selected, item)
    return (
      <button
        className={`nv-layer-add-option${warn ? ' is-warning' : ''}`}
        disabled={!selected}
        key={item.id}
        onClick={() => onOverlayToggle(item.id)}
        title={warn ? `${item.label} — ${warn}` : item.label}
        type="button"
      >
        <Plus size={13} />
        <span>
          <strong>{item.label}</strong>
          <small>{layerOptionMeta(item)}</small>
        </span>
        {warn ? (
          <AlertTriangle
            aria-label="Different subject than base"
            className="nv-layer-add-warn"
            size={13}
          />
        ) : null}
      </button>
    )
  }

  return (
    <section className="nv-control-section nv-layer-panel">
      <div className="nv-panel-heading">
        <span>
          <Layers size={15} />
          Layers
        </span>
        <em>{selected ? `${extras} extra` : 'none'}</em>
      </div>

      {mismatches.length > 0 ? (
        <div className="nv-layer-banner" role="alert">
          <AlertTriangle size={14} />
          <span>
            {mismatches.length === 1
              ? mismatches[0]
              : `${mismatches.length} layers may not match the base — verify subject and alignment.`}
          </span>
        </div>
      ) : null}

      {selected ? (
        <div className="nv-layer-rows">
          {rows.map(({ item, role }) => {
            if (role !== 'overlay') return renderLayer(item, role)
            // Overlays render once, as run groups, at the first overlay row.
            if (item.id !== overlayItems[0].id) return null
            return groupOverlaysByRun(overlayItems, runs).map(
              ({ tag, items: group }) => {
                if (!tag) return group.map((o) => renderLayer(o, 'overlay'))
                const collapsed = collapsedRuns.has(tag.runId)
                return (
                  <Fragment key={`run-${tag.runId}-${group[0].id}`}>
                    <div className="nv-layer-run">
                      <button
                        aria-expanded={!collapsed}
                        className="nv-layer-run-toggle"
                        onClick={() =>
                          setCollapsedRuns((current) => {
                            const next = new Set(current)
                            if (!next.delete(tag.runId)) next.add(tag.runId)
                            return next
                          })
                        }
                        type="button"
                      >
                        <ChevronDown size={14} />
                        Run: {tag.title} ·{' '}
                        {new Date(tag.startedAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </button>
                      {tag.sessionDir ? (
                        <button
                          onClick={() => onRevealRun(tag.sessionDir)}
                          type="button"
                        >
                          {isTauri() ? 'Reveal run' : 'Copy run path'}
                        </button>
                      ) : null}
                    </div>
                    {collapsed
                      ? null
                      : group.map((o) => renderLayer(o, 'overlay'))}
                  </Fragment>
                )
              },
            )
          })}
        </div>
      ) : null}

      {removed && !rows.some(({ item }) => item.id === removed.id) ? (
        <p className="nv-layer-removed" role="status">
          <span>{removed.label} removed.</span>
          <button
            className="nv-filter-clear"
            onClick={() => {
              if (removed.role === 'atlas') onAtlasChange(removed.id)
              else onOverlayToggle(removed.id)
              setRemoved(null)
            }}
            type="button"
          >
            Undo
          </button>
        </p>
      ) : null}

      <label className="nv-select nv-layer-select">
        <span>Atlas</span>
        <select
          aria-label="Atlas layer"
          disabled={!selected || atlasCandidates.length === 0}
          value={atlasId ?? ''}
          onChange={(event) => onAtlasChange(event.target.value)}
        >
          <option value="">None</option>
          {atlasCandidates.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
        <ChevronDown size={14} />
      </label>

      <button
        className="nv-layer-load-button"
        disabled={isOpeningOverlay}
        onClick={onLoadOverlay}
        type="button"
      >
        <FolderOpen size={14} />
        <span>{isOpeningOverlay ? 'Loading overlay' : 'Load overlay'}</span>
      </button>

      <div className="nv-layer-list-header">
        <span>Add overlay</span>
        <em>{addCandidates.length}</em>
      </div>
      <div className="nv-layer-list">
        {sameSubjectCandidates.map(renderAddOption)}
        {otherSubjectCandidates.length > 0 ? (
          <details className="nv-layer-add-other">
            <summary>
              Other subjects <em>{otherSubjectCandidates.length}</em>
            </summary>
            {otherSubjectCandidates.map(renderAddOption)}
          </details>
        ) : null}
        {addCandidates.length === 0 ? (
          <div className="nv-filter-empty">No overlay candidates.</div>
        ) : null}
      </div>
    </section>
  )
}

// Surface meshes (.gii, .mz3, .obj, FreeSurfer, …): the Surfice side of the
// viewer. Each row toggles, recolors, fades or removes one mesh.
function MeshPanel({
  autos,
  colormapOptions,
  isOpening,
  meshes,
  onLoad,
  onRemove,
  onUpdate,
}: {
  autos: Record<string, SurfaceLayerAuto>
  colormapOptions: ColormapOption[]
  isOpening: boolean
  meshes: MeshLayer[]
  /** With a mesh, picks layers for it. */
  onLoad: (target?: MeshLayer) => void
  onRemove: (id: string) => void
  onUpdate: (id: string, patch: Partial<MeshLayer>) => void
}): JSX.Element {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const toggle = (id: string) => setExpandedId(expandedId === id ? null : id)
  const updateLayer = (
    { id, layers }: MeshLayer,
    layerId: string,
    patch: Partial<SurfaceLayer>,
  ) =>
    onUpdate(id, {
      layers: layers?.map((layer) =>
        layer.id === layerId ? { ...layer, ...patch } : layer,
      ),
    })
  return (
    <section className="nv-control-section nv-layer-panel">
      <div className="nv-panel-heading">
        <span>
          <Shapes size={15} />
          Meshes
        </span>
        <em>{meshes.length > 0 ? meshes.length : 'none'}</em>
      </div>

      {meshes.length > 0 ? (
        <div className="nv-layer-rows">
          {meshes.map((mesh) => {
            const hex = meshColorHex(mesh.color)
            return (
              <Fragment key={mesh.id}>
                <LayerRow
                  accent={hex}
                  expanded={expandedId === mesh.id}
                  hidden={!mesh.visible}
                  label={mesh.name}
                  meta=""
                  removable
                  kind="mesh"
                  onHiddenChange={(hidden) =>
                    onUpdate(mesh.id, { visible: !hidden })
                  }
                  onRemove={() => onRemove(mesh.id)}
                  onToggleExpand={() => toggle(mesh.id)}
                >
                  <label className="nv-slider nv-mesh-color">
                    <span>Color</span>
                    <input
                      aria-label={`Color for ${mesh.name}`}
                      type="color"
                      value={hex}
                      onChange={(event) =>
                        onUpdate(mesh.id, {
                          color: meshColorFromHex(event.target.value),
                        })
                      }
                    />
                    <code>{hex}</code>
                  </label>
                  <Slider
                    label="Opacity"
                    min={0}
                    max={1}
                    step={0.05}
                    value={mesh.opacity}
                    onChange={(opacity) => onUpdate(mesh.id, { opacity })}
                  />
                  {isTract(mesh) ? null : (
                    <button
                      className="nv-layer-load-button"
                      disabled={isOpening}
                      onClick={() => onLoad(mesh)}
                      title="Curvature, thickness, annotation, label or statistics for this surface"
                      type="button"
                    >
                      <Layers size={14} />
                      <span>Add layer</span>
                    </button>
                  )}
                </LayerRow>
                {mesh.layers?.map((layer) => (
                  <SurfaceLayerRow
                    auto={autos[layer.id]}
                    colormapOptions={colormapOptions}
                    expanded={expandedId === layer.id}
                    key={layer.id}
                    layer={layer}
                    onRemove={() =>
                      onUpdate(mesh.id, {
                        layers: mesh.layers?.filter(
                          ({ id }) => id !== layer.id,
                        ),
                      })
                    }
                    onToggleExpand={() => toggle(layer.id)}
                    onUpdate={(patch) => updateLayer(mesh, layer.id, patch)}
                  />
                ))}
              </Fragment>
            )
          })}
        </div>
      ) : null}

      <button
        className="nv-layer-load-button"
        disabled={isOpening}
        onClick={() => onLoad()}
        type="button"
      >
        <FolderOpen size={14} />
        <span>{isOpening ? 'Loading mesh' : 'Load mesh'}</span>
      </button>
    </section>
  )
}

function SurfaceLayerRow({
  auto,
  colormapOptions,
  expanded,
  layer,
  onRemove,
  onToggleExpand,
  onUpdate,
}: {
  /** Unset until the viewer has loaded the layer. */
  auto: SurfaceLayerAuto | undefined
  colormapOptions: ColormapOption[]
  expanded: boolean
  layer: SurfaceLayer
  onRemove: () => void
  onToggleExpand: () => void
  onUpdate: (patch: Partial<SurfaceLayer>) => void
}): JSX.Element {
  return (
    <LayerRow
      expanded={expanded}
      hidden={!layer.visible}
      kind="surface-layer"
      label={layer.name}
      meta=""
      removable
      onHiddenChange={(hidden) => onUpdate({ visible: !hidden })}
      onRemove={onRemove}
      onToggleExpand={onToggleExpand}
    >
      {auto && auto.style !== 'label' ? (
        <>
          <LayerColormapSelect
            ariaLabel={`Colormap for ${layer.name}`}
            itemId={layer.id}
            options={colormapOptions}
            value={layer.colormap ?? auto.colormap}
            onChange={(_, colormap) => onUpdate({ colormap })}
          />
          <WindowControl
            itemId={layer.id}
            label={layer.name}
            resolved={auto}
            variant={auto.style === 'threshold' ? 'threshold' : 'window'}
            window={layer.window}
            onChange={(_, min, max) => onUpdate({ window: { min, max } })}
            onReset={() => onUpdate({ window: undefined })}
          />
        </>
      ) : null}
      <Slider
        label="Opacity"
        min={0}
        max={1}
        step={0.05}
        value={layer.opacity}
        onChange={(opacity) => onUpdate({ opacity })}
      />
    </LayerRow>
  )
}

// One expandable row in the unified Layers list. The header carries the
// visibility toggle, label/role, expand caret, and (for non-base layers) a
// remove button; the role-specific controls live in the expanded body.
function LayerRow({
  kind,
  label,
  meta,
  warning,
  hidden,
  expanded,
  removable,
  onToggleExpand,
  onHiddenChange,
  onRemove,
  accent,
  children,
}: {
  kind: 'base' | 'overlay' | 'atlas' | 'mesh' | 'surface-layer'
  label: string
  meta: string
  warning?: string | null
  hidden: boolean
  expanded: boolean
  removable: boolean
  onToggleExpand: () => void
  onHiddenChange: (hidden: boolean) => void
  onRemove: () => void
  /** Left-edge color, for rows (meshes) that carry their own. */
  accent?: string
  children: ReactNode
}): JSX.Element {
  const roleLabel = {
    base: 'Base',
    overlay: 'Overlay',
    atlas: 'Atlas',
    mesh: 'Mesh',
    'surface-layer': 'Layer',
  }[kind]
  return (
    <div
      className={`nv-layer-row is-${kind}${expanded ? ' is-expanded' : ''}${hidden ? ' is-hidden' : ''}${warning ? ' is-warning' : ''}`}
      style={accent ? { borderLeftColor: accent } : undefined}
    >
      <div className="nv-layer-row-head">
        <button
          aria-label={hidden ? `Show ${label}` : `Hide ${label}`}
          aria-pressed={!hidden}
          className="nv-layer-row-vis"
          onClick={() => onHiddenChange(!hidden)}
          type="button"
        >
          {hidden ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
        <button
          aria-expanded={expanded}
          className="nv-layer-row-main"
          onClick={onToggleExpand}
          type="button"
        >
          <span className="nv-layer-row-title">
            <strong>{label}</strong>
            <small>
              <span className="nv-layer-role">{roleLabel}</span>
              {meta ? ` · ${meta}` : ''}
            </small>
          </span>
          {warning ? (
            <span
              aria-label={warning}
              className="nv-layer-row-warn"
              role="img"
              title={warning}
            >
              <AlertTriangle size={15} />
            </span>
          ) : null}
          <ChevronDown className="nv-layer-row-caret" size={15} />
        </button>
        {removable ? (
          <button
            aria-label={`Remove ${label}`}
            className="nv-layer-row-remove"
            onClick={onRemove}
            type="button"
          >
            <X size={14} />
          </button>
        ) : null}
      </div>
      {expanded ? <div className="nv-layer-row-body">{children}</div> : null}
    </div>
  )
}

function LayerColormapSelect({
  ariaLabel,
  disabled = false,
  itemId,
  value,
  options,
  onChange,
}: {
  ariaLabel: string
  disabled?: boolean
  itemId: string
  value: string
  options: ColormapOption[]
  onChange: (itemId: string, colormap: string) => void
}): JSX.Element {
  return (
    <label
      className={`nv-select nv-layer-colormap-select ${disabled ? 'is-disabled' : ''}`}
    >
      <span>Map</span>
      <select
        aria-label={ariaLabel}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(itemId, event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDown size={14} />
    </label>
  )
}

// Per-layer intensity mapping (NIfTI cal_min/cal_max). Empty inputs mean
// NiiVue's robust auto range. Two variants:
//   - 'window' (base): Min/Max contrast range.
//   - 'threshold' (stat overlay): Threshold/Max, where values below the
//     threshold render transparent (NiiVue's transparent-below-calMin), so the
//     min field is the statistical threshold, not a contrast floor.
function WindowControl({
  itemId,
  label,
  window,
  resolved,
  variant = 'window',
  onChange,
  onReset,
}: {
  itemId: string
  label: string
  window: { min: number; max: number } | undefined
  // The effective window NiiVue applied when none is set explicitly (its robust
  // auto range, or an overlay's auto-threshold). Shown so "auto" isn't a black
  // box — e.g. a stat overlay reveals the threshold it's hiding signal below.
  resolved?: ResolvedWindow
  variant?: 'window' | 'threshold'
  onChange: (itemId: string, min: number, max: number) => void
  onReset: (itemId: string) => void
}): JSX.Element {
  const isThreshold = variant === 'threshold'
  const showAll = resolved?.showAll
  const heading = isThreshold ? 'Threshold' : 'Intensity window'
  const minLabel = isThreshold ? 'Threshold' : 'Min'
  const fmt = (value: number): string =>
    Number.isFinite(value) ? String(Number(value.toFixed(2))) : '–'
  const readout = window
    ? `${fmt(window.min)} – ${fmt(window.max)}`
    : resolved
      ? `auto · ${fmt(resolved.min)} – ${fmt(resolved.max)}`
      : 'auto'
  const minPlaceholder = resolved ? fmt(resolved.min) : 'auto'
  const maxPlaceholder = resolved ? fmt(resolved.max) : 'auto'
  const [minText, setMinText] = useState(window ? String(window.min) : '')
  const [maxText, setMaxText] = useState(window ? String(window.max) : '')

  // Sync on the values, not the window object, so an equal window doesn't
  // overwrite text being typed.
  const windowMin = window?.min
  const windowMax = window?.max
  useEffect(() => {
    setMinText(windowMin === undefined ? '' : String(windowMin))
    setMaxText(windowMax === undefined ? '' : String(windowMax))
  }, [windowMin, windowMax])

  // Text inputs, not type="number": WebKit empties a number input on a paste
  // with a non-breaking space (common when copying from a page), while Number()
  // below ignores it like other whitespace. inputMode keeps the keypad.
  // Commit whenever either field changes, reading both current values from
  // state (no stale closure across the two inputs). For the threshold variant a
  // blank Max means "up to the auto top", so fall back to the resolved max
  // rather than discarding the input — setting just a threshold is the common
  // case and must not look like a broken control.
  const min = minText.trim() ? Number(minText) : NaN
  const typedMax = maxText.trim() ? Number(maxText) : NaN
  const max =
    isThreshold && resolved
      ? thresholdMax(min, maxText.trim() ? typedMax : resolved.max, resolved)
      : typedMax
  // biome-ignore lint/correctness/useExhaustiveDependencies: onChange/itemId are stable for a given layer; re-running on a new onChange identity would re-commit the same window every render.
  useEffect(() => {
    if (Number.isFinite(min) && Number.isFinite(max) && min < max)
      onChange(itemId, min, max)
  }, [min, max])
  const inverted = min >= max

  return (
    <div className="nv-window-control">
      <div className="nv-window-heading">
        <span>{heading}</span>
        <em className={window ? '' : 'is-auto'}>{readout}</em>
      </div>
      <div className="nv-window-row">
        <label className="nv-field">
          <span>{minLabel}</span>
          <input
            aria-describedby={inverted ? `${itemId}-window-error` : undefined}
            aria-invalid={inverted}
            aria-label={`${minLabel} for ${label}`}
            className="nv-text-input"
            inputMode="decimal"
            onChange={(event) => setMinText(event.target.value)}
            placeholder={minPlaceholder}
            type="text"
            value={minText}
          />
        </label>
        <label className="nv-field">
          <span>Max</span>
          <input
            aria-invalid={inverted}
            aria-label={`Window maximum for ${label}`}
            className="nv-text-input"
            inputMode="decimal"
            onChange={(event) => setMaxText(event.target.value)}
            placeholder={maxPlaceholder}
            type="text"
            value={maxText}
          />
        </label>
        <button
          className="nv-window-reset"
          disabled={!window}
          onClick={() => onReset(itemId)}
          title="Reset to auto range"
          type="button"
        >
          Auto
        </button>
      </div>
      {inverted ? (
        <p
          className="nv-field-error"
          id={`${itemId}-window-error`}
          role="alert"
        >
          Min must be below Max; the window is unchanged.
        </p>
      ) : null}
      {isThreshold && showAll ? (
        <button
          className="nv-window-showall"
          onClick={() => onChange(itemId, showAll.min, showAll.max)}
          title="Display every value, with no threshold"
          type="button"
        >
          Show all (no threshold)
        </button>
      ) : null}
    </div>
  )
}

function SelectionPanel({
  item,
  metadataStatus,
}: {
  item: DesktopItem | null
  metadataStatus: string
}): JSX.Element {
  return (
    <section className="nv-readout">
      <h2>
        <Eye size={15} />
        Focus
      </h2>
      {item ? (
        <dl>
          <dt>ID</dt>
          <dd>{item.id}</dd>
          <dt>Format</dt>
          <dd>{item.format}</dd>
          <dt>Image</dt>
          <dd>{volumeImageTypeDisplay(item)}</dd>
          <dt>Role</dt>
          <dd>{item.role ?? 'source'}</dd>
          {item.derivedFrom ? (
            <>
              <dt>Source</dt>
              <dd>{item.derivedFrom}</dd>
            </>
          ) : null}
          <dt>Shape</dt>
          <dd>{item.shape.join(' x ')}</dd>
          <dt>Spacing</dt>
          <dd>{formatVoxelSpacing(item.spacing)}</dd>
          <dt>Metadata</dt>
          <dd>{metadataStatus}</dd>
        </dl>
      ) : (
        <p>No volume selected.</p>
      )}
    </section>
  )
}

// Persistent, copyable crosshair coordinate (RAS+ world mm) with go-to. The
// status-bar readout is transient; this keeps the last crosshair position
// visible, lets it be copied for notes/scripts, and lets a typed coordinate
// drive the crosshair (NiiVue reports/consumes mm in RAS+: +X=Right, +Y=Anterior,
// +Z=Superior).
function CrosshairPanel({
  location,
  atlasName,
  onGoTo,
}: {
  location: NiiVueLocation | null
  atlasName: string | null
  onGoTo: (x: number, y: number, z: number) => void
}): JSX.Element {
  const mm = location?.mm
  const validMm = mm?.slice(0, 3).every((value) => Number.isFinite(value))
    ? mm
    : null
  const hasLocation = validMm !== null
  // A phone cuts the status line off before the region's name.
  const region = location ? locationRegion(location, atlasName) : null
  const anatomical = validMm ? formatAnatomicalCoordinates(validMm) : null
  const rasTriplet = validMm
    ? validMm
        .slice(0, 3)
        .map((value) => Number(value.toFixed(2)))
        .join(', ')
    : null

  // Go-to fields track the current crosshair (tweak-and-go); they follow the
  // crosshair when it moves via click/paging.
  const [x, setX] = useState('')
  const [y, setY] = useState('')
  const [z, setZ] = useState('')
  // Keyed on the coordinates, not the array, which is new on every readout.
  const mmX = validMm?.[0]
  const mmY = validMm?.[1]
  const mmZ = validMm?.[2]
  useEffect(() => {
    if (mmX === undefined || mmY === undefined || mmZ === undefined) return
    setX(String(Number(mmX.toFixed(2))))
    setY(String(Number(mmY.toFixed(2))))
    setZ(String(Number(mmZ.toFixed(2))))
  }, [mmX, mmY, mmZ])

  const [copied, setCopied] = useState(false)
  function handleCopy(): void {
    if (!rasTriplet || !navigator.clipboard) return
    navigator.clipboard
      .writeText(rasTriplet)
      .then(() => {
        setCopied(true)
        window.setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => undefined)
  }

  const parsed: [number, number, number] | null = (() => {
    if (![x, y, z].every((value) => value.trim().length > 0)) return null
    const values = [x, y, z].map((value) => Number(value))
    return values.every(Number.isFinite)
      ? [values[0], values[1], values[2]]
      : null
  })()

  // NiiVue clamps an out-of-volume go-to onto the volume's edge (frac 0 or 1)
  // without saying so; flag it while the crosshair still sits where it landed.
  const [requested, setRequested] = useState<number[] | null>(null)
  const frac = location?.frac
  const snappedToEdge =
    requested !== null &&
    validMm !== null &&
    frac !== undefined &&
    [0, 1, 2].some(
      (axis) =>
        (frac[axis] === 0 || frac[axis] === 1) &&
        Math.abs(validMm[axis] - requested[axis]) > 1e-3,
    )

  function handleGo(): void {
    if (!parsed) return
    setRequested(parsed)
    onGoTo(parsed[0], parsed[1], parsed[2])
  }

  return (
    <section className="nv-readout nv-crosshair-panel">
      <h2>
        <Crosshair size={15} />
        Crosshair
      </h2>
      <div className="nv-crosshair-readout">
        <span className={hasLocation ? '' : 'is-empty'}>
          {anatomical ?? 'Click or page to place the crosshair'}
          {region ? (
            <>
              <br />
              {region.region}
            </>
          ) : null}
        </span>
        <button
          type="button"
          className="nv-crosshair-copy"
          disabled={!rasTriplet}
          onClick={handleCopy}
          title="Copy as RAS+ mm (x, y, z)"
          aria-label="Copy coordinate as RAS millimetres"
        >
          {copied ? <CheckCircle2 size={13} /> : <Copy size={13} />}
        </button>
      </div>
      <div className="nv-crosshair-goto">
        {(['R+', 'A+', 'S+'] as const).map((axisLabel, index) => (
          <label className="nv-field" key={axisLabel}>
            <span>{axisLabel}</span>
            <input
              aria-label={`${axisLabel} millimetres`}
              className="nv-text-input"
              inputMode="decimal"
              onChange={(event) => {
                setRequested(null)
                ;[setX, setY, setZ][index](event.target.value)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') handleGo()
              }}
              // Text, like the window fields: a pasted non-breaking space
              // empties a number input; `parsed` ignores it.
              type="text"
              value={[x, y, z][index]}
            />
          </label>
        ))}
        <button
          type="button"
          className="nv-crosshair-go"
          disabled={!parsed}
          onClick={handleGo}
          title="Move the crosshair to this RAS+ coordinate"
        >
          Go
        </button>
      </div>
      {snappedToEdge ? (
        <p className="nv-field-error" role="status">
          That point is outside the volume; the crosshair stopped at its edge.
        </p>
      ) : null}
    </section>
  )
}

function MetadataPanel({
  failed,
  item,
  metadata,
  onRetry,
  status,
}: {
  failed: boolean
  item: DesktopItem | null
  onRetry: () => void
  metadata: VolumeMetadata | null
  status: string
}): JSX.Element {
  const sidecars = metadata?.sidecars ?? []
  const embeddedMetadata = metadata ? volumeMetadataJson(metadata) : null

  return (
    <section className="nv-readout nv-metadata-panel">
      <h2>
        <FileJson size={15} />
        JSON Sidecars
      </h2>
      {item ? (
        <>
          <p className={failed ? 'nv-field-error' : undefined}>
            {status}{' '}
            {failed ? (
              <button
                className="nv-filter-clear"
                onClick={onRetry}
                type="button"
              >
                Retry
              </button>
            ) : null}
          </p>
          {metadata?.sourcePath ? (
            <dl>
              <dt>Source</dt>
              <dd className="nv-path-value" title={metadata.sourcePath}>
                {metadata.sourcePath}
              </dd>
            </dl>
          ) : null}
          {sidecars.length > 0 ? (
            <div className="nv-sidecar-list">
              {sidecars.map((sidecar) => (
                <details
                  className="nv-sidecar"
                  key={sidecar.path ?? sidecar.name}
                >
                  <summary>
                    <span>{sidecar.name}</span>
                    <em>{sidecar.kind}</em>
                  </summary>
                  <pre>{formatJsonForDisplay(sidecar.metadata)}</pre>
                </details>
              ))}
            </div>
          ) : null}
          {embeddedMetadata ? (
            <div className="nv-sidecar-list">
              <details className="nv-sidecar">
                <summary>
                  <span>metadata response</span>
                  <em>json</em>
                </summary>
                <pre>{formatJsonForDisplay(embeddedMetadata)}</pre>
              </details>
            </div>
          ) : null}
          {sidecars.length === 0 && !embeddedMetadata ? (
            <div className="nv-empty-meta">
              No JSON sidecar attached to this volume.
            </div>
          ) : null}
        </>
      ) : (
        <p>Select a volume to inspect sidecar metadata.</p>
      )}
    </section>
  )
}

function WheelModeRow({
  activePlaneLabel,
  onZoom,
}: {
  /** Label of the plane the scroll wheel moves, or undefined when it zooms. */
  activePlaneLabel: string | undefined
  onZoom: () => void
}): JSX.Element {
  return (
    <div className="nv-wheel-row">
      <Mouse size={14} aria-hidden="true" />
      {activePlaneLabel ? (
        <>
          <span
            title={`Scroll the render to move the ${activePlaneLabel} clip plane`}
          >
            Wheel: {activePlaneLabel} plane
          </span>
          <button
            className="nv-wheel-zoom-button"
            onClick={onZoom}
            title="Scroll the render to zoom in and out instead"
            type="button"
          >
            Use for zoom
          </button>
        </>
      ) : (
        <span title="Scroll the render to zoom in and out. Click a clip plane to move it with the wheel instead.">
          Wheel: zoom
        </span>
      )}
    </div>
  )
}

function ClipPlanesSection({
  activeClipPlaneId,
  clipPlanes,
  saveDisabledReason,
  onActivate,
  onChange,
  onReset,
  onSave,
}: {
  /** The plane bound to the scroll wheel, or null when the wheel zooms. */
  activeClipPlaneId: string | null
  clipPlanes: ClipPlane[]
  /** Why saving is unavailable beyond "no plane enabled", or null. */
  saveDisabledReason: string | null
  onActivate: (planeId: string) => void
  onChange: (plane: ClipPlane) => void
  onReset: () => void
  onSave: () => void
}): JSX.Element {
  const enabledCount = clipPlanes.filter((plane) => plane.enabled).length
  const anyEnabled = enabledCount > 0
  // Start open only when a plane is cutting the render, and open again if one
  // gets enabled elsewhere (the stage chips, an opened bundle). Never close on
  // its own, so unchecking the last plane doesn't collapse it under the cursor.
  const [isOpen, setIsOpen] = useState(anyEnabled)
  const wasEnabledRef = useRef(anyEnabled)
  useEffect(() => {
    if (anyEnabled && !wasEnabledRef.current) setIsOpen(true)
    wasEnabledRef.current = anyEnabled
  }, [anyEnabled])

  const saveReason = !anyEnabled
    ? 'Enable a clip plane to save a correction'
    : saveDisabledReason

  return (
    <section className="nv-control-section nv-clip-section">
      <div className="nv-panel-heading">
        <button
          aria-expanded={isOpen}
          className="nv-disclosure"
          onClick={() => setIsOpen((open) => !open)}
          type="button"
        >
          <ChevronRight className="nv-disclosure-chevron" size={14} />
          <SlidersHorizontal size={15} />
          Clip planes
        </button>
        <span className="nv-sidebar-heading-tools">
          <em>{anyEnabled ? `${enabledCount} on` : 'off'}</em>
          <button
            aria-label="Save clip-plane correction"
            className="nv-pane-icon-button"
            disabled={saveReason !== null}
            onClick={onSave}
            title={
              saveReason ??
              'Save clip-plane correction: records the enabled planes for this volume'
            }
            type="button"
          >
            <Save size={14} />
          </button>
          <button
            aria-label="Reset clip planes"
            className="nv-pane-icon-button"
            onClick={onReset}
            title="Reset clip planes"
            type="button"
          >
            <RotateCcw size={14} />
          </button>
        </span>
      </div>

      {isOpen ? (
        <div className="nv-clip-list">
          {clipPlanes.map((plane) => (
            <ClipPlaneEditor
              active={plane.id === activeClipPlaneId}
              key={plane.id}
              plane={plane}
              onActivate={() => onActivate(plane.id)}
              onChange={onChange}
            />
          ))}
        </div>
      ) : null}
    </section>
  )
}

function ClipPlaneEditor({
  active,
  onActivate,
  plane,
  onChange,
}: {
  active: boolean
  onActivate: () => void
  plane: ClipPlane
  onChange: (plane: ClipPlane) => void
}): JSX.Element {
  const defaultPlane = defaultClipPlaneFor(plane)
  const isFlipped = isClipPlaneFlipped(plane)

  return (
    <section
      className={`nv-clip-card ${active ? 'is-active' : ''}`}
      onFocusCapture={onActivate}
      onPointerDownCapture={onActivate}
    >
      <div className="nv-clip-card-header">
        <label className="nv-toggle">
          <input
            checked={plane.enabled}
            onChange={(event) =>
              onChange({ ...plane, enabled: event.target.checked })
            }
            type="checkbox"
          />
          <span>{plane.label}</span>
        </label>
        {active ? <span className="nv-clip-active-badge">wheel</span> : null}

        <button
          aria-label={`Reset ${plane.label} clip plane`}
          className="nv-pane-icon-button"
          onClick={() => onChange({ ...defaultPlane, enabled: plane.enabled })}
          title="Reset clip plane"
          type="button"
        >
          <RotateCcw size={14} />
        </button>
      </div>

      <label className="nv-toggle nv-clip-flip">
        <input
          checked={isFlipped}
          onChange={(event) =>
            onChange(setClipPlaneFlipped(plane, event.target.checked))
          }
          type="checkbox"
        />
        <span>Flip</span>
      </label>

      <Slider
        label="Depth"
        max={1}
        min={-1}
        step={0.01}
        value={plane.depth}
        onChange={(depth) => onChange({ ...plane, depth })}
      />
      <Slider
        label="Azimuth"
        max={360}
        min={-360}
        step={1}
        value={plane.azimuth}
        onChange={(azimuth) => onChange({ ...plane, azimuth })}
      />
      <Slider
        label="Elevation"
        max={180}
        min={-180}
        step={1}
        value={plane.elevation}
        onChange={(elevation) => onChange({ ...plane, elevation })}
      />
    </section>
  )
}

function defaultClipPlaneFor(plane: ClipPlane): ClipPlane {
  return (
    defaultClipPlanes().find((candidate) => candidate.id === plane.id) ?? plane
  )
}

function setClipPlaneFlipped(plane: ClipPlane, flipped: boolean): ClipPlane {
  const defaultPlane = defaultClipPlaneFor(plane)
  const orientation = flipped
    ? flippedClipOrientation(defaultPlane)
    : defaultPlane
  return {
    ...plane,
    azimuth: orientation.azimuth,
    elevation: orientation.elevation,
  }
}

function isClipPlaneFlipped(plane: ClipPlane): boolean {
  const flipped = flippedClipOrientation(defaultClipPlaneFor(plane))
  return (
    degreesEqual(plane.azimuth, flipped.azimuth) &&
    degreesEqual(plane.elevation, flipped.elevation)
  )
}

function flippedClipOrientation(
  plane: ClipPlane,
): Pick<ClipPlane, 'azimuth' | 'elevation'> {
  return (
    FLIPPED_CLIP_ORIENTATIONS[plane.id] ?? {
      azimuth: plane.azimuth + 180,
      elevation: -plane.elevation,
    }
  )
}

function degreesEqual(a: number, b: number): boolean {
  return Math.abs(normalizeDegrees(a) - normalizeDegrees(b)) < 0.0001
}

function normalizeDegrees(value: number): number {
  return ((value % 360) + 360) % 360
}

function Slider({
  label,
  min,
  max,
  step,
  value,
  onChange,
}: {
  label: string
  min: number
  max: number
  step: number
  value: number
  onChange: (value: number) => void
}): JSX.Element {
  return (
    <label className="nv-slider">
      <span>{label}</span>
      <input
        max={max}
        min={min}
        onChange={(event) => onChange(Number(event.target.value))}
        step={step}
        type="range"
        value={value}
      />
      <code>
        {Number.isFinite(value) ? value.toFixed(step < 1 ? 2 : 0) : '–'}
      </code>
    </label>
  )
}

function beginSplitDrag(
  event: ReactPointerEvent<HTMLButtonElement>,
  workspaceRef: RefObject<HTMLElement | null>,
  onChange: (value: number) => void,
): void {
  const workspace = workspaceRef.current
  if (!workspace) return
  const workspaceElement = workspace

  event.preventDefault()
  const handle = event.currentTarget
  const pointerId = event.pointerId

  function update(clientX: number): void {
    const rect = workspaceElement.getBoundingClientRect()
    const next = ((clientX - rect.left) / rect.width) * 100
    onChange(clamp(next, MIN_SPLIT, MAX_SPLIT))
  }

  function onMove(moveEvent: PointerEvent): void {
    update(moveEvent.clientX)
  }

  function onUp(): void {
    handle.removeEventListener('pointermove', onMove)
    handle.removeEventListener('pointerup', onUp)
    handle.removeEventListener('pointercancel', onUp)
    if (handle.hasPointerCapture(pointerId)) {
      handle.releasePointerCapture(pointerId)
    }
  }

  update(event.clientX)
  handle.setPointerCapture(pointerId)
  handle.addEventListener('pointermove', onMove)
  handle.addEventListener('pointerup', onUp)
  handle.addEventListener('pointercancel', onUp)
}

function beginVerticalDrag(
  event: ReactPointerEvent<HTMLButtonElement>,
  onChange: (value: number) => void,
): void {
  event.preventDefault()
  const handle = event.currentTarget
  const pointerId = event.pointerId
  // Track the drag relative to where it started so the dock doesn't jump to the
  // pointer on grab. Dragging up (smaller clientY) grows the dock.
  const startY = event.clientY
  const startHeight = handle.parentElement?.getBoundingClientRect().height ?? 0

  function onMove(moveEvent: PointerEvent): void {
    onChange(startHeight + (startY - moveEvent.clientY))
  }

  function onUp(): void {
    handle.removeEventListener('pointermove', onMove)
    handle.removeEventListener('pointerup', onUp)
    handle.removeEventListener('pointercancel', onUp)
    if (handle.hasPointerCapture(pointerId)) {
      handle.releasePointerCapture(pointerId)
    }
  }

  handle.setPointerCapture(pointerId)
  handle.addEventListener('pointermove', onMove)
  handle.addEventListener('pointerup', onUp)
  handle.addEventListener('pointercancel', onUp)
}

async function volumeHasAtlasLabelSidecar(item: DesktopItem): Promise<boolean> {
  try {
    const metadata = await fetchVolumeMetadata(item)
    return metadataHasAtlasLabelMap(metadata)
  } catch {
    return false
  }
}

function metadataHasAtlasLabelMap(metadata: VolumeMetadata): boolean {
  if (isAtlasLabelMap(metadata as unknown as JsonValue)) return true
  return (metadata.sidecars ?? []).some((sidecar) =>
    isAtlasLabelMap(sidecar.metadata),
  )
}

function isAtlasLabelMap(value: JsonValue): boolean {
  if (!isJsonObject(value)) return false
  return (
    numericList(value.R) !== null &&
    numericList(value.G) !== null &&
    numericList(value.B) !== null &&
    stringList(value.labels)?.some((label) => label.trim().length > 0) === true
  )
}

function numericList(value: JsonValue | undefined): number[] | null {
  if (!Array.isArray(value)) return null
  const numbers = value.map((entry) =>
    typeof entry === 'number' ? entry : Number(entry),
  )
  return numbers.length > 0 && numbers.every(Number.isFinite) ? numbers : null
}

function stringList(value: JsonValue | undefined): string[] | null {
  if (!Array.isArray(value)) return null
  return value.map((entry) =>
    typeof entry === 'string' ? entry : String(entry),
  )
}

function isJsonObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function volumeMetadataJson(metadata: VolumeMetadata): unknown | null {
  const {
    id: _id,
    label: _label,
    format: _format,
    shape: _shape,
    spacing: _spacing,
    dtype: _dtype,
    sourcePath: _sourcePath,
    sidecars: _sidecars,
    ...extra
  } = metadata

  if (extra.metadata !== undefined) return extra.metadata
  return Object.keys(extra).length > 0 ? extra : null
}

function formatJsonForDisplay(value: unknown): string {
  const text = JSON.stringify(value, null, 2) ?? String(value)
  if (text.length <= 7000) return text
  return `${text.slice(0, 7000)}\n... truncated`
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function backendLabel(backend: Backend): string {
  return backend === 'webgpu' ? 'WebGPU' : 'WebGL 2'
}

// A file name that ellipsizes in the middle, so "sub-10159_ses-01_…_T1w.nii.gz"
// keeps both the subject and the suffix. The head shrinks with an end
// ellipsis; the tail (last ~12 characters) never shrinks.
function MiddleEllipsis({
  text,
  title,
}: {
  text: string
  title?: string
}): JSX.Element {
  const tailLength = text.length > 20 ? 12 : 0
  const head = tailLength ? text.slice(0, -tailLength) : text
  const tail = tailLength ? text.slice(-tailLength) : ''
  return (
    <strong className="nv-middle-ellipsis" title={title}>
      <span>{head}</span>
      {tail ? <span>{tail}</span> : null}
    </strong>
  )
}

function viewModeLabel(mode: ViewModeId): string {
  switch (mode) {
    case 'axial':
      return 'Axial'
    case 'coronal':
      return 'Coronal'
    case 'sagittal':
      return 'Sagittal'
    case 'multiplanar':
      return 'Multiplanar'
    default:
      return '3D render'
  }
}

// Through-plane position of the current slice, as an anatomical mm coordinate
// (RAS+, so it's correct regardless of the volume's raw voxel orientation).
// Only meaningful for the single-plane 2D modes; multiplanar/render return null.
const SLICE_THROUGH_PLANE: Record<
  string,
  { index: number; positive: string; negative: string }
> = {
  axial: { index: 2, positive: 'S', negative: 'I' },
  coronal: { index: 1, positive: 'A', negative: 'P' },
  sagittal: { index: 0, positive: 'R', negative: 'L' },
}

function slicePositionLabel(
  location: NiiVueLocation | null,
  viewMode: ViewModeId,
): string | null {
  if (!location) return null
  const axis = SLICE_THROUGH_PLANE[viewMode]
  if (!axis) return null
  const value = location.mm[axis.index]
  if (!Number.isFinite(value)) return null
  const letter = value >= 0 ? axis.positive : axis.negative
  return `${letter} ${formatCoordinate(Math.abs(value))} ${location.unit}`
}

function locationStatusLabel(
  location: NiiVueLocation | null,
  atlasName: string | null,
): string | null {
  if (!location) return null
  const mm = formatAnatomicalCoordinates(location.mm)
  const vox = location.vox.map(formatVoxelIndex).join(', ')
  const region = locationRegion(location, atlasName)
  const intensity = locationIntensity(location)
  const parts = [`${mm} ${location.unit}`, `IJK ${vox}`]
  if (intensity) parts.push(`Val ${intensity}`)
  if (region) parts.push(`${region.atlas}: ${region.region}`)
  return parts.join(' / ')
}

// NiiVue reports crosshair mm in RAS+ world space: +X=Right, +Y=Anterior,
// +Z=Superior. Render the sign as anatomical letters so laterality is never
// ambiguous (the unsigned XYZ readout could not distinguish left from right).
function formatAnatomicalCoordinates(mm: number[]): string {
  const axes: Array<[string, string]> = [
    ['R', 'L'],
    ['A', 'P'],
    ['S', 'I'],
  ]
  return mm
    .slice(0, 3)
    .map((value, index) => {
      const [positive, negative] = axes[index]
      const letter =
        (Number.isFinite(value) ? value : 0) >= 0 ? positive : negative
      return `${letter} ${formatCoordinate(Math.abs(value))}`
    })
    .join(' / ')
}

function locationIntensity(location: NiiVueLocation): string | null {
  if (location.values.length === 0) return null
  const single = location.values.length === 1
  const parts = location.values.map((value) => {
    const intensity = formatIntensity(value.value)
    return single ? intensity : `${value.name || value.id} ${intensity}`
  })
  return parts.join(', ')
}

function formatIntensity(value: number): string {
  if (!Number.isFinite(value)) return 'n/a'
  if (value === 0) return '0'
  const magnitude = Math.abs(value)
  if (magnitude >= 1000 || magnitude < 0.001) return value.toExponential(2)
  return value.toFixed(magnitude >= 100 ? 1 : 3)
}

// Region readout bound to the *named* atlas layer. NiiVue sets `label` only on
// volumes with a colormapLabel (i.e. atlases), and each value's `name` is the
// layer's "<item.label> L<level>", so match the atlas by its display name rather
// than grabbing the first labelled value across all layers (which couldn't say
// which atlas a region came from, and could report the wrong volume).
function locationRegion(
  location: NiiVueLocation,
  atlasName: string | null,
): { region: string; atlas: string } | null {
  if (!atlasName) return null
  const value = location.values.find(
    (candidate) =>
      volumeBaseName(candidate.name) === atlasName &&
      isRegionLabel(candidate.label),
  )
  const region = value?.label?.trim()
  return region ? { region, atlas: atlasName } : null
}

// Strip the " L<level>" LOD suffix the stage appends to each NiiVue volume name
// (`${item.label} L${level}`) to recover the layer's display label.
function volumeBaseName(name: string): string {
  return name.replace(/ L\d+$/, '')
}

function isRegionLabel(label: string | undefined): boolean {
  if (!label) return false
  const normalized = label.trim().toLowerCase()
  return !['', 'air', 'background', 'unknown'].includes(normalized)
}

function formatCoordinate(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return Math.abs(value) >= 100 ? value.toFixed(0) : value.toFixed(1)
}

function formatVoxelIndex(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return String(Math.round(value))
}

// Background preview generation, in the user's terms ("previews", not the
// pyramid cache that backs them).
function warmProgressLabel(progress: WarmProgress | null): string | null {
  if (!progress || progress.total <= 0) return null
  if (!progress.active) return 'Previews ready'
  return `Preparing previews ${progress.completed.toLocaleString()}/${progress.total.toLocaleString()}`
}

function compareAtlasCandidates(left: DesktopItem, right: DesktopItem): number {
  return (
    atlasCandidateScore(right) - atlasCandidateScore(left) ||
    left.label.localeCompare(right.label)
  )
}

// Which volumes a viewer loads, in order; a change makes the stage a new viewer.
function layersKey(layers: NiivueRenderLayer[]): string {
  return layers
    .map((layer) => `${layer.kind}:${layer.isAtlas ? 1 : 0}:${layer.item.id}`)
    .join('|')
}

// What the stage draws: base, then overlays, then the atlas.
function buildRenderLayers(
  selected: DesktopItem,
  items: DesktopItem[],
  overlayIds: ReadonlySet<string>,
  atlasId: string | null,
  layerSettings: Record<string, LayerSettings>,
): NiivueRenderLayer[] {
  const layers: NiivueRenderLayer[] = [
    {
      item: selected,
      kind: 'base',
      isAtlas: atlasId === selected.id,
      ...resolveColormap(
        atlasId === selected.id
          ? layerColormapForItem(
              selected,
              layerSettings,
              DEFAULT_ATLAS_COLORMAP,
            )
          : layerColormapForItem(
              selected,
              layerSettings,
              DEFAULT_BASE_COLORMAP,
            ),
      ),
      ...windowForItem(selected.id, layerSettings),
      // The base is always fully opaque (its row has no opacity slider); only
      // its `hidden` flag applies. Reading a stored opacity here would leak a
      // value left over from when this volume was an overlay/atlas.
      opacity: layerSettings[selected.id]?.hidden ? 0 : 1,
    },
  ]

  let overlayIndex = 0
  for (const item of items) {
    if (
      !overlayIds.has(item.id) ||
      item.id === selected.id ||
      item.id === atlasId
    )
      continue
    layers.push({
      item,
      kind: 'overlay',
      ...resolveColormap(
        layerColormapForItem(
          item,
          layerSettings,
          overlayColormapForIndex(overlayIndex),
        ),
      ),
      ...windowForItem(item.id, layerSettings),
      opacity: renderOpacityForItem(
        item.id,
        layerSettings,
        DEFAULT_OVERLAY_OPACITY,
      ),
    })
    overlayIndex += 1
  }

  const atlasItem = atlasId
    ? (items.find((item) => item.id === atlasId) ?? null)
    : null
  if (atlasItem && atlasItem.id !== selected.id) {
    layers.push({
      item: atlasItem,
      kind: 'overlay',
      isAtlas: true,
      colormap: layerColormapForItem(
        atlasItem,
        layerSettings,
        DEFAULT_ATLAS_COLORMAP,
      ),
      opacity: renderOpacityForItem(
        atlasItem.id,
        layerSettings,
        DEFAULT_ATLAS_OPACITY,
      ),
    })
  }

  return layers
}

function layerColormapForItem(
  item: DesktopItem,
  layerSettings: Record<string, LayerSettings>,
  fallback: string,
): string {
  return (
    layerSettings[item.id]?.colormap ??
    (item.intentName === 'freesurfer' ? FREESURFER_COLORMAP.value : fallback)
  )
}

function overlayColormapForIndex(index: number): string {
  return DEFAULT_OVERLAY_COLORMAPS[index % DEFAULT_OVERLAY_COLORMAPS.length]
}

// The layer's stored opacity (or role default) — what the slider edits, and
// what a hidden layer reverts to when shown again.
function opacityForItem(
  itemId: string,
  layerSettings: Record<string, LayerSettings>,
  fallback: number,
): number {
  const opacity = layerSettings[itemId]?.opacity
  return typeof opacity === 'number' && Number.isFinite(opacity)
    ? opacity
    : fallback
}

// The opacity actually sent to NiiVue: 0 when hidden, otherwise the stored value.
function renderOpacityForItem(
  itemId: string,
  layerSettings: Record<string, LayerSettings>,
  fallback: number,
): number {
  if (layerSettings[itemId]?.hidden) return 0
  return opacityForItem(itemId, layerSettings, fallback)
}

function windowForItem(
  itemId: string,
  layerSettings: Record<string, LayerSettings>,
): { calMin: number; calMax: number } | Record<string, never> {
  const window = layerSettings[itemId]?.window
  if (
    !window ||
    !Number.isFinite(window.min) ||
    !Number.isFinite(window.max) ||
    window.min >= window.max
  ) {
    return {}
  }
  return { calMin: window.min, calMax: window.max }
}

function atlasCandidateScore(item: DesktopItem): number {
  const text = `${item.id} ${item.label}`
  if (
    /(^|[_\-\s.])(atlas|aal|bigbrain|parc|parcel|parcellation|labels?|dseg|aseg|seg|annotation)([_\-\s.]|$)/i.test(
      text,
    )
  ) {
    return 2
  }
  return 0
}

function layerOptionMeta(item: DesktopItem): string {
  const base = volumeSummary(item)
  const subject = volumeSubject(item)
  return subject ? `${subject} · ${base}` : base
}

// A layer is "suspect" against the base when both carry a BIDS subject and the
// subjects differ — the silent study-mix-up case. Returns a reason for the
// warning, or null. Geometry (shape/spacing) is shown but not warned on: legit
// co-registered overlays routinely have a different grid than the base.
function layerSubjectWarning(
  base: DesktopItem | null,
  item: DesktopItem,
): string | null {
  if (!base || item.id === base.id) return null
  const baseSubject = volumeSubject(base)
  const itemSubject = volumeSubject(item)
  if (baseSubject && itemSubject && baseSubject !== itemSubject) {
    const baseSession = volumeSession(base)
    const itemSession = volumeSession(item)
    const here = [itemSubject, itemSession].filter(Boolean).join(' ')
    const there = [baseSubject, baseSession].filter(Boolean).join(' ')
    return `Different subject (${here}) than the base (${there}) — verify this is the same study.`
  }
  return null
}

function extentsEqual(
  a: Record<string, LayerExtent>,
  b: Record<string, LayerExtent>,
): boolean {
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) return false
  return aKeys.every((id) => {
    const ea = a[id]
    const eb = b[id]
    return (
      !!eb &&
      ea.min.length === eb.min.length &&
      ea.min.every((value, i) => value === eb.min[i]) &&
      ea.max.length === eb.max.length &&
      ea.max.every((value, i) => value === eb.max[i])
    )
  })
}

function boxVolume(box: LayerExtent): number {
  let volume = 1
  for (let i = 0; i < 3; i += 1) volume *= Math.max(0, box.max[i] - box.min[i])
  return volume
}

// Fraction of the smaller box that lies inside the larger one. ~1 for
// co-registered volumes even at different resolution/FOV; → 0 for volumes in a
// different space (e.g. subject-native overlay on an MNI base). Below this we
// flag a possible space mismatch — caught even when subjects aren't BIDS-known.
const SPACE_OVERLAP_MIN = 0.5

function layerSpaceWarning(
  base: LayerExtent | undefined,
  item: LayerExtent | undefined,
): string | null {
  if (!base || !item || base.min.length < 3 || item.min.length < 3) return null
  let intersection = 1
  for (let i = 0; i < 3; i += 1) {
    const low = Math.max(base.min[i], item.min[i])
    const high = Math.min(base.max[i], item.max[i])
    intersection *= Math.max(0, high - low)
  }
  const smaller = Math.min(boxVolume(base), boxVolume(item))
  if (smaller <= 0) return null
  const overlap = intersection / smaller
  if (overlap < SPACE_OVERLAP_MIN) {
    return `Different space than the base (${Math.round(overlap * 100)}% world overlap) — the overlay may be mislocated.`
  }
  return null
}

// The mismatch warning for a non-base layer vs the base, if any: a known
// different BIDS subject, else a different world space. Subject takes
// precedence (more specific); space catches the non-BIDS / same-subject cases.
function layerWarning(
  base: DesktopItem | null,
  item: DesktopItem,
  layerExtents: Record<string, LayerExtent>,
): string | null {
  if (!base || item.id === base.id) return null
  return (
    layerSubjectWarning(base, item) ??
    layerSpaceWarning(layerExtents[base.id], layerExtents[item.id])
  )
}

async function savePatch(
  serverUrl: string,
  item: DesktopItem | null,
  clipPlanes: ClipPlane[],
  backend: Backend,
  view: BundlePane | null,
): Promise<void> {
  if (!serverUrl || !item) {
    throw new Error('Select a volume before saving a clip-plane correction.')
  }

  const response = await fetch(`${serverUrl}/session/correction.patch.json`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      neurovue: '0.1.0',
      asset: {
        id: item.id,
        type: item.type,
        manifest: item.manifest,
      },
      backend,
      clipPlanes: clipPlanes.filter((plane) => plane.enabled),
      savedAt: new Date().toISOString(),
      // Under NeuroFlow the server writes review.state.json from it.
      view,
    }),
    signal: timeoutSignal(SERVER_REQUEST_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(
      `Clip-plane correction was not saved (HTTP ${response.status}).`,
    )
  }
}

/** Close a dropdown menu on an outside mouse-down or Escape. */
function useDismissableMenu(
  isOpen: boolean,
  ref: RefObject<HTMLElement | null>,
  close: () => void,
): void {
  const closeRef = useRef(close)
  closeRef.current = close
  useEffect(() => {
    if (!isOpen) return

    function handleMouseDown(event: MouseEvent): void {
      if (!ref.current) return
      if (ref.current.contains(event.target as Node)) return
      closeRef.current()
    }
    function handleKey(event: KeyboardEvent): void {
      if (event.key !== 'Escape') return
      // The menu closes before a tool is put away.
      event.preventDefault()
      closeRef.current()
    }

    window.addEventListener('mousedown', handleMouseDown)
    window.addEventListener('keydown', handleKey, true)
    return () => {
      window.removeEventListener('mousedown', handleMouseDown)
      window.removeEventListener('keydown', handleKey, true)
    }
  }, [isOpen, ref])
}
