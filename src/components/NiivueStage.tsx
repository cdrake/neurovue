import {
  type AnnotationChangedDetail,
  type ColorMap,
  type NiiVueLocation,
  type NVImage,
  type OverlayRenderer,
  type SerializeOptions,
  subVolumeBox,
  type VectorAnnotation,
} from '@niivue/niivue'
import {
  UIKitDrawingSlices,
  type UIKitDrawingSource,
} from '@niivue/niivue/uikit'
import type { ControlValue } from '@niivue/nv-mcp/browser'
import { UIKitMagnifierOverlay } from '@niivue/uikit'
import {
  type JSX,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import {
  type BlockSelection,
  blockSelectionFromBox,
  blockSelectionFromPick,
  boundingBox,
  type ExplodedBlockPick,
  focusBrickOpacity,
  isTap,
} from '../domain/blockPick'
import type { BlockSettings } from '../domain/blocks'
import { blocksAreTiled } from '../domain/blocks'
import { BoxEditor, type BoxEditorHost } from '../domain/boxEditor'
import {
  BUNDLE_CAMERA_KEYS,
  type BundleCamera,
  type BundleDocument,
  thumbnailPng,
} from '../domain/bundle'
import type {
  Backend,
  ClipPlane,
  DesktopItem,
  JsonValue,
  VolumeMetadata,
} from '../domain/desktop'
import { fetchVolumeMetadata, rawVolumeUrl } from '../domain/desktop'
import {
  DRAW_SIZES,
  DRAW_TOOLS,
  type DrawToolId,
  LONG_PRESS_MS,
  PEN_SHAPE_CIRCLE,
  pencilBrushSize,
} from '../domain/drawTools'
import { fileKey, type KeptWork, mergeKept } from '../domain/keptWork'
import { type ResolvedWindow, showAllWindow } from '../domain/layerWindow'
import { interpolateMaskSlices } from '../domain/maskInterpolation'
import { traceMaskSlice } from '../domain/maskTrace'
import {
  autoLayer,
  drawnIndex,
  layerAsDrawn,
  layerDisplay,
  layerSource,
  type MeshLayer,
  meshSource,
  type SurfaceLayer,
  type SurfaceLayerAuto,
} from '../domain/meshes'
import {
  countPaintedSlices,
  markPaintedSlices,
  sliceRuns,
} from '../domain/paintedSlices'
import { FIT_2D, primaryDragMode2D, tipShowsAfter } from '../domain/panZoom2D'
import { listenToPencil, pencilFeedback } from '../domain/pencil'
import { attachPointLabels } from '../domain/pointLabels'
import { gzip, pickNifti, pickSVG, saveFile } from '../domain/saveFile'
import {
  matchingShadingPreset,
  type RenderShading,
  SHADING_PRESETS,
} from '../domain/shading'
import {
  areaLabel,
  importedShapeId,
  isAutoLabel,
  RELABEL_ACTIONS,
} from '../domain/shapeLabels'
import {
  replayStageControls,
  stageControlHint,
} from '../domain/stageControlSurface'
import {
  COARSE_POINTER,
  DRAW_COLORS,
  LABEL_SIZE,
  type RegionList,
  StageControls,
  type StageControlsActions,
  type StageControlsState,
  topClearance,
} from '../domain/stageControls'
import {
  composeStackSVG,
  isPlaneSliceType,
  type PlaneSliceType,
  PLANES as SLICE_PLANES,
  sliceDepthMm,
  sliceIndexAt,
} from '../domain/svgExport'
import { pastedSVG, svgPolygons } from '../domain/svgImport'
import { loadUIKitFont } from '../domain/uikitLayer'
import { useToolKeys } from '../hooks/useToolKeys'
import { isEditableTarget } from './ControlsHelp'
import { ShapeLabelMenu } from './ShapeLabelMenu'
import { StageControlsMirror } from './StageControlsMirror'

/** A saved view's scene state, restored once its volumes have loaded. */
export interface StageViewTarget {
  /** getAnnotationsJSON per base volume's fileKey. */
  annotations: Record<string, string>
  /** The drawing on the view's base, by its fileKey; null for none. */
  drawings: Record<string, File | null>
  /** The fileKey whose kept work this view replaces; see mergeKept. */
  own: string | null
  /** Everything kept, put back as it was before the view joins it. */
  work?: Pick<KeptWork, 'annotations' | 'drawings'>
  camera: BundleCamera | null
  hiddenLabels: Record<string, number[]>
  controls: Record<string, ControlValue> | null
}

/** The scene state a saved view keeps that React doesn't hold. */
export interface StageSnapshot {
  /** By base volume's fileKey, for every dataset opened this session. */
  annotations: Record<string, unknown[]>
  /** The viewer as a NiiVue document, linked by layer and mesh id. */
  document: BundleDocument | null
  /** A surface layer with any look an agent gave it in the viewer. */
  liveLayer: (layer: SurfaceLayer) => SurfaceLayer
  /** The id of the mesh NiiVue has at `index`, if NeuroVue loaded it. */
  meshId: (index: number) => string | undefined
  /** Where NiiVue has a mesh once mesh changes are applied, or -1. */
  meshIndex: (id: string) => Promise<number>
  /** Whether a viewer with no volume has a mesh NeuroVue didn't load. */
  hasAgentMeshes: () => boolean
  controls: Record<string, ControlValue>
  /** The live drawing's NIfTI bytes, when there is one. */
  drawing: (() => Promise<Uint8Array | null>) | null
  /** The canvas as a PNG about 512 px wide, tool palette included. */
  thumbnail: () => Promise<Blob | null>
}

async function canvasThumbnail(nv: NiiVueLike | null): Promise<Blob | null> {
  // Mid-update NiiVue can't draw, and the bundle would have no picture.
  await nv?.whenUpdatesSettle?.()
  const image = nv?.getCanvasImage?.()
  // Without a redraw, WebKit can leave an older frame on screen after this read.
  nv?.drawScene()
  if (!image) return null
  const full = new OffscreenCanvas(image.width, image.height)
  full.getContext('2d')?.putImageData(image, 0, 0)
  return thumbnailPng(full)
}

// The viewer as a linked NiiVue document: each volume's and mesh's url maps to
// its NeuroVue id. A url can recur (every prefetched base level is named
// after its file), so ids queue in load order, which is serialize's order.
export function documentOf(
  nv: NiiVueLike,
  layerIds: readonly string[],
): BundleDocument | null {
  if (!nv.serializeDocument) return null
  const queues = new Map<string, (string | null)[]>()
  // One NeuroVue didn't load holds its place, or it would take the next's id.
  const enqueue = (key: string, id: string | undefined) => {
    queues.set(key, [...(queues.get(key) ?? []), id ?? null])
  }
  nv.volumes?.forEach((volume, index) => {
    enqueue(`volume:${volume.url}`, layerIds[index])
  })
  nv.meshes?.forEach((mesh) => {
    enqueue(`mesh:${mesh.url}`, ownMeshIds.get(mesh))
  })
  const bytes = nv.serializeDocument({
    format: 'json',
    linkData: true,
    // null embeds: what NeuroVue didn't load keeps its data.
    linkUrl: (url, kind) => queues.get(`${kind}:${url}`)?.shift() ?? null,
    settings: { alwaysSave: BUNDLE_CAMERA_KEYS },
  })
  const document: BundleDocument = JSON.parse(new TextDecoder().decode(bytes))
  // The drawing travels as its own part.
  delete document.drawingBitmapRLE
  delete document.drawingBitmapLength
  return document
}

function applyViewTarget(
  nv: NiiVueLike,
  target: StageViewTarget,
  layerIds: readonly string[],
  controls: () => {
    state: StageControlsState
    actions: StageControlsActions
  } | null,
): void {
  const { camera } = target
  if (camera) {
    nv.azimuth = camera.azimuth
    nv.elevation = camera.elevation
    nv.scaleMultiplier = camera.scaleMultiplier
    nv.pan2Dxyzmm = Float32Array.from(camera.pan2Dxyzmm)
  }
  for (const [id, hiddenLabels] of Object.entries(target.hiddenLabels)) {
    const index = layerIds.indexOf(id)
    if (index >= 0) {
      void nv.setVolume?.(index, { hiddenLabels }).then(() => nv.drawScene())
    }
  }
  if (target.controls) replayStageControls(controls, target.controls)
  nv.drawScene()
}

interface NiivueStageProps {
  item: DesktopItem | null
  layers: NiivueRenderLayer[]
  activeClipPlaneId: string
  backend: Backend
  clipPlanes: ClipPlane[]
  isActive: boolean
  /** Presenting a deck: the stage's tools start folded away. */
  isPresenting: boolean
  renderWheelMode: 'zoom' | 'clip-plane'
  viewMode: ViewModeId
  // Block (volume-chunk explode) settings, applied to every loaded layer: tile
  // each volume into a grid of bricks and separate them in the 3D render.
  blocks: BlockSettings
  // 3D render look (lighting, gradient opacity, silhouette, MIP, cinematic).
  shading: RenderShading
  // Picks a shading preset from the on-canvas Look control.
  onShadingChange: (shading: RenderShading) => void
  // Surface meshes shown with the volumes, or on their own when no volume is
  // open (the Surfice case).
  meshes: MeshLayer[]
  // A one-shot request to move the crosshair to an absolute RAS+ mm position.
  // A fresh object identity re-triggers the move (so going to the same
  // coordinate twice still fires).
  crosshairTarget?: { mm: [number, number, number] } | null
  // A saved view to restore once its volumes load; a fresh object re-applies.
  viewTarget?: StageViewTarget | null
  // Filled with a reader of the scene state a saved view keeps.
  snapshotRef?: { current: (() => StageSnapshot) | null }
  keptWorkRef: { current: KeptWork }
  onClipPlaneDepthChange: (planeId: string, depth: number) => void
  // Make a clip plane the active (on-screen depth-slider / wheel) target.
  onClipPlaneActivate?: (planeId: string) => void
  // The `c` hotkey. Handled here instead of by NiiVue's own `c`, which moves
  // its clip plane without the app's clip-plane state (and controls) knowing.
  onClipPlaneCycle?: () => void
  onLocationChange?: (location: NiiVueLocation | null) => void
  // Reports the intensity window NiiVue actually applied per layer (keyed by
  // item id), including auto-seeded defaults — so the UI can show the effective
  // threshold/range instead of a bare "auto".
  onResolvedWindows?: (windows: Record<string, ResolvedWindow>) => void
  /** Each surface layer's automatic look by id, or why it, or a surface,
   *  couldn't load. */
  onSurfaceLayers?: (loaded: Record<string, SurfaceLayerAuto | Error>) => void
  /** These meshes, and so their layers, couldn't all be shown. */
  onMeshesFailed?: (meshes: readonly MeshLayer[], error: Error) => void
  /** With no volume open, an agent's own meshes keep the viewer too. */
  hasAgentMeshes?: boolean
  onAgentMeshes?: (hasAgentMeshes: boolean) => void
  // Reports each loaded layer's world-space (mm) bounding box, keyed by item id,
  // so the UI can warn when an overlay doesn't share the base's space.
  onLayerExtents?: (
    extents: Record<string, { min: number[]; max: number[] }>,
  ) => void
  onViewModeChange: (mode: ViewModeId) => void
  // Reports the loader's progress text ("… ready at L2 (207 x 256 x 215)") so
  // the host can keep it as a diagnostic tooltip. Only a load failure is shown
  // on the stage itself.
  onRenderStatus?: (status: string) => void
  /** The NiiVue instance once its volumes have loaded, and null when it goes. */
  onViewer?: (nv: unknown) => void
  /** Offers to send the drawing (a NIfTI label map over the base volume) on;
   *  without it, the draw tools have no Send button. */
  onSendDrawing?: (drawing: Uint8Array) => void
  /** The brick of the base volume tapped in the exploded view, or null. */
  onBlockSelect?: (selection: BlockSelection | null) => void
  /** Double-tapping a brick: view it on its own. */
  onBlockView?: (selection: BlockSelection) => void
  /** The sub-volume stack's levels while one of them is shown, whole first. */
  subvolumeLevels?: readonly { id: string; label: string }[] | null
  onSubvolumeLevel?: (itemId: string) => void
}

export interface NiivueRenderLayer {
  item: DesktopItem
  kind: 'base' | 'overlay'
  isAtlas?: boolean
  colormap: string
  colormapNegative?: string
  opacity: number
  // Intensity window (NIfTI cal_min/cal_max). Undefined leaves NiiVue's robust
  // auto range. Most visible in 2D slice modes.
  calMin?: number
  calMax?: number
}

// Opaque handle returned by NiiVue's `chunkVolumeGrid` and assigned back to a
// volume's `chunkPlan`. NeuroVue never inspects it, so an opaque alias keeps the
// structural `NiiVueLike` free of niivue's full chunking type surface.
type ChunkPlan = unknown

// Draw-time spacing for a tiled volume. Mirrors niivue's `VolumeChunkExplode`.
interface NiiVueChunkExplode {
  enabled: boolean
  scale?: [number, number, number]
}

// `chunkVolumeGrid(volumeDims, gridDims, deviceLimit, haloSize?)` — pure util,
// re-exported from every backend entrypoint, that builds a fixed grid tiling.
type ChunkVolumeGridFn = (
  volumeDims: [number, number, number],
  gridDims: [number, number, number],
  deviceLimit: number,
  haloSize?: [number, number, number],
) => ChunkPlan

export interface NiiVueLike {
  isLegendVisible?: boolean
  canvas?: HTMLCanvasElement
  // Client (CSS) coordinates to canvas pixels, or null outside the canvas.
  clientToCanvas?(clientX: number, clientY: number): [number, number] | null
  // Loaded volumes, in the same order as the render layers. robustMin/robustMax
  // are NiiVue's auto window (2nd/98th percentile); globalMin/Max are the true extremes;
  // extentsMin/Max are the volume's world-space (mm) bounding box, used to flag
  // overlays that land in a different space than the base.
  volumes?: Array<{
    url?: string
    robustMin?: number
    robustMax?: number
    globalMin?: number
    globalMax?: number
    extentsMin?: ArrayLike<number>
    extentsMax?: ArrayLike<number>
    // Voxel dims in RAS order as [n, x, y, z] (index 0 is the component count).
    // Used to build a chunk plan sized to this volume.
    dimsRAS?: number[]
    // NiiVue's tiling plan (from chunkVolumeGrid). Absent ⇒ single-texture path.
    // Opaque here — NeuroVue only sets/clears it, never inspects it.
    chunkPlan?: ChunkPlan | undefined
    // Label values the legend toggled off.
    hiddenLabels?: number[]
    // Draw-time per-brick spacing for the tiled 3D render.
    chunkExplode?: NiiVueChunkExplode
    // Row-major voxel (RAS grid) to world-mm matrix.
    matRAS?: ArrayLike<number>
    // Native voxels and the map from a RAS voxel to their index.
    img?: ArrayLike<number> | null
    permRAS?: number[]
    img2RASstart?: number[]
    img2RASstep?: number[]
  }>
  // Exploded-brick picking and focus (see domain/blockPick).
  pickExplodedBlock?(clientX: number, clientY: number): ExplodedBlockPick | null
  chunkBrickIndexAt?(mm: ArrayLike<number>): number
  chunkBrickCornersAt?(
    mm: ArrayLike<number>,
  ): Array<[number, number, number]> | null
  setVolumeBrickOpacity?(
    volumeIndex: number,
    opacity: ArrayLike<number> | null,
  ): void
  // An outlined world-mm box on the 3D render; null clears it.
  focusBox?: {
    min: [number, number, number]
    max: [number, number, number]
    color: number[]
    thickness: number
  } | null
  // Rebuild the GPU volume texture(s) from current volume state (e.g. after a
  // chunkPlan change). Chunked/exploded rendering needs this to take effect.
  updateGLVolume?(): Promise<void>
  activeClipPlaneIndex?: number
  // Canvas kept clear of tiles and legend, [left, top, right, bottom] CSS px.
  layoutInset?: [number, number, number, number]
  attachToCanvas(canvas: HTMLCanvasElement): Promise<unknown>
  loadVolumes(volumes: NiiVueVolumeOptions[]): Promise<unknown>
  // Registers a colormap; one with a `labels` array is a label table. Returns
  // the canonical name to pass as a volume's colormap.
  addColormap?(name: string, cmap: ColorMap): string
  setVolume?(
    volumeIndex: number,
    options: {
      colormap?: string
      colormapNegative?: string
      opacity?: number
      // NiiVue's display window is calMin/calMax (camelCase). The snake_case
      // cal_min/cal_max are the NIfTI header fields and are ignored here.
      calMin?: number
      calMax?: number
      hiddenLabels?: number[]
    },
  ): Promise<unknown>
  moveCrosshairInVox?(di: number, dj: number, dk: number): void
  // Move the crosshair to an absolute RAS+ world position (mm). Fires
  // locationChange, so the readout updates like a click.
  setCrosshairPos?(pos: [number, number, number]): void
  getCrosshairPos?(): [number, number, number]
  // Re-emits locationChange for the current crosshair.
  createOnLocationChange?(): void
  // Slice layout: SLICE_TYPE.{AXIAL:0, CORONAL:1, SAGITTAL:2, MULTIPLANAR:3, RENDER:4}.
  sliceType?: number
  isOrientationTextVisible?: boolean
  addEventListener?(
    type: 'locationChange',
    listener: (event: CustomEvent<NiiVueLocation>) => void,
    options?: boolean | AddEventListenerOptions,
  ): void
  addEventListener?(
    type: 'sliceTypeChange',
    listener: (event: CustomEvent<{ sliceType: number }>) => void,
  ): void
  addEventListener?(
    type: 'meshLoaded' | 'meshRemoved',
    listener: () => void,
  ): void
  addEventListener?(
    type: 'annotationChanged',
    listener: (event: CustomEvent<AnnotationChangedDetail>) => void,
  ): void
  addEventListener?(
    type: 'drawingChanged',
    listener: (event: CustomEvent<{ action: string }>) => void,
  ): void
  addEventListener?(
    type: 'change',
    listener: (
      event: CustomEvent<{ property: string; value: unknown }>,
    ) => void,
  ): void
  removeEventListener?(
    type: 'locationChange',
    listener: (event: CustomEvent<NiiVueLocation>) => void,
    options?: boolean | EventListenerOptions,
  ): void
  removeEventListener?(
    type: 'annotationChanged',
    listener: (event: CustomEvent<AnnotationChangedDetail>) => void,
  ): void
  removeEventListener?(
    type: 'drawingChanged',
    listener: (event: CustomEvent<{ action: string }>) => void,
  ): void
  removeEventListener?(
    type: 'sliceTypeChange',
    listener: (event: CustomEvent<{ sliceType: number }>) => void,
  ): void
  removeEventListener?(
    type: 'meshLoaded' | 'meshRemoved',
    listener: () => void,
  ): void
  removeEventListener?(
    type: 'change',
    listener: (
      event: CustomEvent<{ property: string; value: unknown }>,
    ) => void,
  ): void
  // Vector annotations (the measure tool), drawn by core.
  annotationIsEnabled?: boolean
  annotationTool?: string
  clearAnnotations?(): void
  cancelAnnotationInProgress?(): boolean
  // Measurements and shapes are kept apart by group, so each clears alone.
  annotationActiveGroup?: string
  annotationActiveLabel?: number
  annotationMergedGroups?: string[] | null
  rulerTickWidth?: number
  rulerTickLength?: number
  rulerTickGap?: number
  rulerLabelStyle?: 'boxed' | 'along'
  rulerFontSize?: number
  annotationStyle?: AnnotationStyle
  readonly annotations?: readonly VectorAnnotation[]
  annotationAreaIsGeometric?: boolean
  // Canvas px, as clientToCanvas gives them.
  pickAnnotation?(
    x: number,
    y: number,
    opts?: { accept?: (annotation: VectorAnnotation) => boolean },
  ): { annotation: VectorAnnotation } | null
  setAnnotationText?(id: string, text: string): void
  replaceAnnotations?(
    ids: readonly string[],
    added: readonly VectorAnnotation[],
    isUndoable?: boolean,
  ): void
  placeAnnotation?(annotation: VectorAnnotation): VectorAnnotation
  removeAnnotation?(id: string): void
  annotationUndo?(): void
  annotationRedo?(): void
  getAnnotationsJSON?(): string
  serializeDocument?(options: SerializeOptions): Uint8Array
  loadAnnotationsJSON?(json: string): void
  annotationsToSVG?(sliceType: number, slicePositionMm: number): string | null
  // Returns the unregister function.
  registerOverlayRenderer?(renderer: OverlayRenderer): () => void
  // Raster drawing (the draw tool). Pen value 0 erases.
  drawIsEnabled?: boolean
  drawPenValue?: number
  drawPenSize?: number
  drawPenShape?: number
  drawPenFilled?: boolean
  // What a draw click does. The magic wand grows a region within tolerance (a
  // fraction of the display window), on the clicked slice or through the
  // volume; the bucket floods the clicked label's connected region.
  drawTool?: 'pen' | 'wand' | 'bucket'
  drawClickToSegmentTolerance?: number
  drawClickToSegmentIs2D?: boolean
  drawingToSVG?(sliceType: number, sliceIndex: number): string | null
  readonly drawingVolume?: { readonly img: Uint8Array } | null
  createEmptyDrawing?(): void
  drawUndo?(): void
  drawAddUndoBitmap?(): void
  refreshDrawing?(): void
  // An empty filename returns the NIfTI bytes instead of downloading them.
  saveDrawing?(filename: string): Promise<boolean | Uint8Array<ArrayBuffer>>
  loadDrawing?(source: File): Promise<boolean>
  closeDrawing?(): void
  getCanvasImage?(): ImageData | null
  whenUpdatesSettle?(): Promise<void>
  azimuth?: number
  elevation?: number
  scaleMultiplier?: number
  // 2D pan (x, y, z mm) and zoom (w).
  pan2Dxyzmm?: ArrayLike<number>
  primaryDragMode?: number
  volumeIllumination?: number
  volumeGradientOpacity?: number
  volumeSilhouette?: number
  // VOLUME_RENDER_MODE: 0 composite, 1 maximum-intensity projection, 2 slices, 3 cinematic.
  volumeRenderMode?: number
  view?: { legendLayout?: RegionList | null } | null
  model?: {
    collectColorbars?(): unknown[]
    scene?: {
      scaleMultiplier?: number
    }
  }
  setClipPlanes?(planes: number[][]): void
  setClipPlane?(plane: number[]): void
  meshes?: Array<{
    name?: string
    url?: string
    positions?: Float32Array
    layers?: Array<{
      name?: string
      values: Float32Array
      colormapLabel: SurfaceLayerAuto['table'] | null
      opacity: number
      colormap: string
      calMin: number
      calMax: number
    }>
  }>
  addMesh?(mesh: NiiVueMeshOptions): Promise<unknown>
  removeMesh?(meshIndex: number): Promise<void>
  setMesh?(meshIndex: number, options: NiiVueMeshDisplay): Promise<void>
  addMeshLayer?(
    meshIndex: number,
    options: { url: File | File[]; name: string; opacity: number },
  ): Promise<unknown>
  removeMeshLayer?(meshIndex: number, layerIndex: number): Promise<unknown>
  setMeshLayerProperty?(
    meshIndex: number,
    layerIndex: number,
    options: ReturnType<typeof layerDisplay>,
  ): Promise<void>
  drawScene(): void
  resize?: () => void
  destroy?: () => void
  // Shares crosshair and camera with other viewers; no targets stops it.
  broadcastTo?(targets?: NiiVueLike[], options?: Record<string, boolean>): void
}

interface RenderVolumeLevel {
  level: number
  url: string
  shape?: [number, number, number]
}

interface NiiVueVolumeOptions {
  url: string | File
  name: string
  colormap?: string
  colormapNegative?: string
  opacity?: number
  isColorbarVisible?: boolean
  // Whether a label colormap's names join NiiVue's legend.
  isLegendVisible?: boolean
  calMin?: number
  calMax?: number
}

interface NiiVueMeshDisplay {
  color: [number, number, number, number]
  opacity: number
  visible: boolean
}

interface NiiVueMeshOptions extends NiiVueMeshDisplay {
  url: File
  name: string
}

interface VolumePrefetch {
  url: string
  file: Promise<File>
}

interface RenderViewSnap {
  id: RenderSnapId
  label: string
  shortLabel: string
  azimuth: number
  elevation: number
  shortcut?: string
}

type RenderSnapId = 'coronal' | 'sagittal' | 'axial'
type NiiVueConstructor = new (options?: Record<string, unknown>) => NiiVueLike
// The backend module's constructor plus the pure `chunkVolumeGrid` util, both
// pulled from the same dynamically-imported entrypoint so the block feature adds
// nothing to the main bundle (it rides along with the already-lazy backend).
interface LoadedNiiVue {
  NiiVue: NiiVueConstructor
  chunkVolumeGrid: ChunkVolumeGridFn
}
type VoxelStep = readonly [di: number, dj: number, dk: number]

const CLIP_DEPTH_WHEEL_STEP = 0.0015
const NIVUE_SLICE_TYPE_RENDER = 4
const NIVUE_SHOW_RENDER_ALWAYS = 1
// NiiVue VOLUME_RENDER_MODE for each shading render mode.
const NIVUE_RENDER_MODES: Record<RenderShading['renderMode'], number> = {
  composite: 0,
  mip: 1,
  slices: 2,
  cinematic: 3,
}
// NiiVue `change` properties that make up a RenderShading.
const SHADING_PROPERTIES = new Set([
  'volumeIllumination',
  'volumeGradientOpacity',
  'volumeSilhouette',
  'volumeRenderMode',
])

// NiiVue SLICE_TYPE values for each selectable view mode.
export type ViewModeId =
  | 'axial'
  | 'coronal'
  | 'sagittal'
  | 'multiplanar'
  | 'render'
export const VIEW_MODES: Array<{
  id: ViewModeId
  label: string
  shortLabel: string
  sliceType: number
}> = [
  { id: 'axial', label: 'Axial slice', shortLabel: 'Ax', sliceType: 0 },
  { id: 'coronal', label: 'Coronal slice', shortLabel: 'Cor', sliceType: 1 },
  { id: 'sagittal', label: 'Sagittal slice', shortLabel: 'Sag', sliceType: 2 },
  { id: 'multiplanar', label: 'Multiplanar', shortLabel: 'MPR', sliceType: 3 },
  {
    id: 'render',
    label: '3D render',
    shortLabel: '3D',
    sliceType: NIVUE_SLICE_TYPE_RENDER,
  },
]
// The same palette as a label map, for a drawing sent back to this Mac.
export const DRAW_LABEL_COLORMAP: ColorMap = {
  R: [0, 255, 0, 0, 255, 0, 255, 255],
  G: [0, 0, 255, 0, 255, 255, 0, 255],
  B: [0, 0, 0, 255, 0, 255, 255, 255],
  A: [0, 255, 255, 255, 255, 255, 255, 255],
  I: [0, 1, 2, 3, 4, 5, 6, 7],
  labels: ['', ...DRAW_COLORS.map((color) => color.name)],
}

/** A pen colour as a shape's style. */
function penStyle(
  label: number,
): Pick<VectorAnnotation['style'], 'fillColor' | 'strokeColor'> {
  const r = DRAW_LABEL_COLORMAP.R[label] / 255
  const g = DRAW_LABEL_COLORMAP.G[label] / 255
  const b = DRAW_LABEL_COLORMAP.B[label] / 255
  return { fillColor: [r, g, b, 0], strokeColor: [r, g, b, 1] }
}

// NiiVue annotation tools; shapes take the pen's colour.
const SHAPE_TOOLS = [
  { id: 'freehand', label: 'Free' },
  { id: 'rectangle', label: 'Rect' },
  { id: 'ellipse', label: 'Ellipse' },
  { id: 'arrow', label: 'Arrow' },
  { id: 'spline', label: 'Spline' },
  { id: 'bezier', label: 'Pen' },
  { id: 'livewire', label: 'Livewire' },
  { id: 'text', label: 'Text' },
] as const
const MEASURE_TOOLS = [
  { id: 'measureLine', label: 'Line' },
  { id: 'measureRect', label: 'Rect' },
  { id: 'measureEllipse', label: 'Ellipse' },
  { id: 'measureCircle', label: 'Circle' },
  { id: 'measureBidirectional', label: 'Bidir' },
] as const
// NiiVue's default annotation look, kept for measurements.
const MEASURE_STYLE: AnnotationStyle = {
  // Outline only, as uikit drew annotations before core took over.
  fillColor: [1, 0, 0, 0],
  strokeColor: [1, 0, 0, 1],
  strokeWidth: 2,
}

interface AnnotationStyle {
  fillColor: number[]
  strokeColor: number[]
  strokeWidth: number
}

// Researchers expect orthogonal slices first; the 3D render is one click away.
export const DEFAULT_VIEW_MODE: ViewModeId = 'multiplanar'
const VIEW_MODE_KEY = 'neurovue.viewMode.v1'

function isViewModeId(value: unknown): value is ViewModeId {
  return VIEW_MODES.some((mode) => mode.id === value)
}

/** The view mode the user last picked, or null when none is remembered. */
export function loadRememberedViewMode(): ViewModeId | null {
  try {
    const stored = window.localStorage.getItem(VIEW_MODE_KEY)
    return isViewModeId(stored) ? stored : null
  } catch {
    return null
  }
}

function rememberViewMode(mode: ViewModeId): void {
  try {
    window.localStorage.setItem(VIEW_MODE_KEY, mode)
  } catch {
    // localStorage may be disabled — the choice just won't survive a relaunch.
  }
}
const CORONAL_SNAP: RenderViewSnap = {
  id: 'coronal',
  label: 'Coronal',
  shortLabel: 'Cor',
  azimuth: 180,
  elevation: 0,
  shortcut: '1 / Numpad 1',
}
const SAGITTAL_SNAP: RenderViewSnap = {
  id: 'sagittal',
  label: 'Sagittal',
  shortLabel: 'Sag',
  azimuth: -90,
  elevation: 0,
  shortcut: '3 / Numpad 3',
}
const AXIAL_SNAP: RenderViewSnap = {
  id: 'axial',
  label: 'Axial',
  shortLabel: 'Ax',
  azimuth: 0,
  elevation: 90,
  shortcut: '7 / Numpad 7',
}
const atlasColorMapCache = new Map<string, Promise<ColorMap | null>>()
const BLENDER_RENDER_VIEW_SNAPS: Record<
  string,
  { normal: RenderViewSnap; reverse: RenderViewSnap }
> = {
  Digit1: {
    normal: CORONAL_SNAP,
    reverse: {
      ...CORONAL_SNAP,
      label: 'Posterior coronal',
      azimuth: 0,
      shortcut: 'Ctrl+1',
    },
  },
  Numpad1: {
    normal: CORONAL_SNAP,
    reverse: {
      ...CORONAL_SNAP,
      label: 'Posterior coronal',
      azimuth: 0,
      shortcut: 'Ctrl+Numpad 1',
    },
  },
  Digit3: {
    normal: SAGITTAL_SNAP,
    reverse: {
      ...SAGITTAL_SNAP,
      label: 'Left sagittal',
      azimuth: 90,
      shortcut: 'Ctrl+3',
    },
  },
  Numpad3: {
    normal: SAGITTAL_SNAP,
    reverse: {
      ...SAGITTAL_SNAP,
      label: 'Left sagittal',
      azimuth: 90,
      shortcut: 'Ctrl+Numpad 3',
    },
  },
  Digit7: {
    normal: AXIAL_SNAP,
    reverse: {
      ...AXIAL_SNAP,
      label: 'Inferior axial',
      elevation: -90,
      shortcut: 'Ctrl+7',
    },
  },
  Numpad7: {
    normal: AXIAL_SNAP,
    reverse: {
      ...AXIAL_SNAP,
      label: 'Inferior axial',
      elevation: -90,
      shortcut: 'Ctrl+Numpad 7',
    },
  },
}

export function NiivueStage({
  item,
  layers,
  activeClipPlaneId,
  backend,
  clipPlanes,
  isActive,
  isPresenting,
  renderWheelMode,
  viewMode,
  blocks,
  shading,
  onShadingChange,
  meshes,
  crosshairTarget,
  viewTarget,
  snapshotRef,
  keptWorkRef,
  onClipPlaneDepthChange,
  onClipPlaneActivate,
  onClipPlaneCycle,
  onLocationChange,
  onResolvedWindows,
  onSurfaceLayers,
  onMeshesFailed,
  hasAgentMeshes = false,
  onAgentMeshes,
  onLayerExtents,
  onViewModeChange,
  onRenderStatus,
  onViewer,
  onSendDrawing,
  onBlockSelect,
  onBlockView,
  subvolumeLevels,
  onSubvolumeLevel,
}: NiivueStageProps): JSX.Element {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const nvRef = useRef<NiiVueLike | null>(null)
  // niivue's destroy() during attachToCanvas is a no-op, and the attach then
  // wires its resize observer onto the shared canvas anyway: the dead viewer
  // draws over the live one on the next resize. So each viewer's attach and
  // destroy settle before the next viewer starts.
  const viewerSettledRef = useRef<Promise<void>>(Promise.resolve())
  const isApplyingShadingRef = useRef(false)
  // `chunkVolumeGrid` from the active backend module, captured at attach so the
  // block effect can (re)tile volumes without a second dynamic import.
  const chunkVolumeGridRef = useRef<ChunkVolumeGridFn | null>(null)
  const prefetchRef = useRef<VolumePrefetch | null>(null)
  // The layer item ids in the order NiiVue loaded them, so a layer maps to its
  // volume by identity, not by current array position. `loadRenderVolumeLods`
  // loads the whole stack in `layers` order via one atomic `loadVolumes`, so at
  // load time `nv.volumes[i]` is `layers[i]`; this ref preserves that mapping so
  // display-only re-applies (which run on a possibly-reordered `layers`) still
  // target the correct volume. `volumeIndexOfLayer` is the single lookup.
  const loadedLayerIdsRef = useRef<string[]>([])
  // The registered label colormap of each loaded layer that has one, by item
  // id: it stands in for the layer's own colormap (registerLabelColormaps).
  const loadedLabelColormapsRef = useRef<Record<string, string>>({})
  // A loaded viewer not yet passed to onViewer. The display effect passes it
  // once the layers' windows are applied, so an agent never sees a stat
  // overlay before its threshold.
  const unannouncedViewerRef = useRef<NiiVueLike | null>(null)
  // Mesh ids in NiiVue's mesh order, and the queue mesh updates run through so
  // a quick add-then-recolor can't interleave with the add.
  const loadedMeshesRef = useRef<MeshLayer[]>([])
  const surfaceAutosRef = useRef(new Map<string, SurfaceLayerAuto>())
  const meshSyncRef = useRef<Promise<void>>(Promise.resolve())
  // Whether the error overlay is a mesh's, so a later good sync can clear it
  // without hiding a volume error.
  const hasMeshErrorRef = useRef(false)
  // The last press, for a double-click or double-tap that fits the 2D views.
  const lastPressRef = useRef<{ t: number; x: number; y: number } | null>(null)
  // Two-finger pinch tracking for render-view zoom (see handlePinch*).
  const pinchPointers = useRef<Map<number, { x: number; y: number }>>(new Map())
  const pinchDistance = useRef<number | null>(null)
  // The canvas-drawn controls (view mode, tools, sliders) for the current
  // viewer, and the state they last showed, for one made after it changed.
  const stageControlsRef = useRef<StageControls | null>(null)
  const isPresentingRef = useRef(isPresenting)
  isPresentingRef.current = isPresenting
  useEffect(() => {
    stageControlsRef.current?.setToolsHidden(isPresenting)
  }, [isPresenting])
  const stageControlsInputRef = useRef<{
    state: StageControlsState
    actions: StageControlsActions
  } | null>(null)
  // The magnifying lens follows the pointer only while Magnify is on.
  const [isMagnifying, setIsMagnifying] = useState(false)
  const isMagnifyingRef = useRef(false)
  const tipShowsRef = useRef<Partial<Record<TipId, number>>>({})
  const [visibleTip, setVisibleTip] = useState<TipId | null>(null)
  isMagnifyingRef.current = isMagnifying
  const magnifierRef = useRef<UIKitMagnifierOverlay | null>(null)
  // The lens's enlargement; the slider sets it, a pinch or wheel reports it.
  const [magnifyZoom, setMagnifyZoom] = useState(3)
  const boxEditorRef = useRef<BoxEditor | null>(null)
  const [status, setStatus] = useState('Waiting for a dataset selection.')
  // True only when the volume failed to load; routine progress stays hidden.
  const [isStatusError, setIsStatusError] = useState(false)
  useEffect(() => {
    onRenderStatus?.(status)
  }, [status, onRenderStatus])
  const [snapId, setSnapId] = useState<RenderSnapId | null>(null)
  // Bumped after each volume load completes, so the in-place display effect
  // re-runs once NiiVue has computed per-volume stats (robust range / peak) —
  // needed to seed a stat overlay's default threshold from its data.
  const [loadedVersion, setLoadedVersion] = useState(0)
  // A go-to that arrives while a viewer is loading waits for its volumes:
  // setCrosshairPos before then is lost (a bundle's slice, and so its shapes).
  const pendingCrosshairRef = useRef<{ mm: [number, number, number] } | null>(
    null,
  )
  const isAttachingRef = useRef(false)
  // A saved view that isn't fully on screen yet: its volumes or drawing are loading.
  const pendingViewRef = useRef<StageViewTarget | null>(null)
  const restoringRef = useRef<Promise<void> | null>(null)
  // Current crosshair location (mirrored from NiiVue) — drives the touch slice
  // slider so it stays in sync with clicks/paging from any source.
  const [location, setLocation] = useState<NiiVueLocation | null>(null)
  // A slider drag moves several times per render, so it steps from here.
  const locationRef = useRef<NiiVueLocation | null>(null)
  // Measure tool: press-drag-release on a 2D slice places a ruler. Off by
  // default so a click still moves the crosshair.
  // One of measure, shapes and draw at a time; each keeps its picked tool.
  const [toolMode, setToolMode] = useState<
    'measure' | 'shapes' | 'draw' | 'box' | null
  >(null)
  const isMeasuring = toolMode === 'measure'
  const [measureTool, setMeasureTool] = useState<string>(MEASURE_TOOLS[0].id)
  const [shapeTool, setShapeTool] = useState<string>(SHAPE_TOOLS[0].id)
  // The brick tapped in the exploded view; kept in a ref too so the tiling
  // effect can re-apply its highlight after it rebuilds the bricks.
  const [blockSelection, setBlockSelection] = useState<BlockSelection | null>(
    null,
  )
  const blockSelectionRef = useRef(blockSelection)
  blockSelectionRef.current = blockSelection
  const onBlockViewRef = useRef(onBlockView)
  onBlockViewRef.current = onBlockView
  // Draw tool: a pen (or eraser) on 2D slices, painting a label map over the
  // base volume. Like measuring, off by default so a tap moves the crosshair.
  const [drawTool, setDrawTool] = useState<DrawToolId>('pen')
  const [wandTolerance, setWandTolerance] = useState(0.05)
  const [wandVolume, setWandVolume] = useState(false)
  // The pen's label value (its color in DRAW_COLORS) and brush size.
  const [penValue, setPenValue] = useState(1)
  const [brushSize, setBrushSize] = useState<number>(DRAW_SIZES[1].size)
  // Whether the current viewer holds a drawing, for Undo/Clear/Send.
  const [hasDrawing, setHasDrawing] = useState(false)
  // Bumped when a saved view's drawing is in place, to re-run the Draw effect.
  const [restoredVersion, setRestoredVersion] = useState(0)
  // Which slices hold the live drawing; bumps drawingRevision on each edit.
  const drawingSlicesRef = useRef<UIKitDrawingSlices | null>(null)
  const [drawingRevision, bumpDrawingRevision] = useReducer(
    (revision: number) => revision + 1,
    0,
  )
  const maskErrorTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
  const primaryItem = layers[0]?.item ?? item
  // Meshes with no volume still need a viewer; with volumes, adding a mesh
  // goes through the in-place mesh effect instead of a reload.
  const isMeshOnly =
    layers.length === 0 && (meshes.length > 0 || hasAgentMeshes)
  const isRenderMode = viewMode === 'render'
  const isSlicesRender = isRenderMode && shading.renderMode === 'slices'
  const currentViewLabel = (
    VIEW_MODES.find((mode) => mode.id === viewMode) ??
    VIEW_MODES[VIEW_MODES.length - 1]
  ).label
  const currentSliceType = (
    VIEW_MODES.find((mode) => mode.id === viewMode) ??
    VIEW_MODES[VIEW_MODES.length - 1]
  ).sliceType
  const layerLoadKey = layers.map(layerLoadSignature).join('|')

  // Fetch the coarse volume the instant it is selected — at high priority, in
  // parallel with NiiVue init, and ahead of the low-priority 2D preview tiles.
  // We own the bytes and hand them straight to loadVolumes as a File, so NiiVue
  // never issues a second (default-priority) request that would queue behind the
  // previews; the only network request for this volume is this prioritized one.
  useEffect(() => {
    if (!primaryItem) {
      prefetchRef.current = null
      return
    }
    const coarse = renderVolumeLevels(primaryItem)[0]
    if (!coarse) {
      prefetchRef.current = null
      return
    }

    const controller = new AbortController()
    const file = fetchVolumeFile(coarse.url, controller.signal)
    // Avoid an unhandled rejection; loadRenderVolumeLods awaits and reports it.
    file.catch(() => {})
    const prefetch: VolumePrefetch = { url: coarse.url, file }
    prefetchRef.current = prefetch

    return () => {
      controller.abort()
      if (prefetchRef.current === prefetch) prefetchRef.current = null
    }
  }, [primaryItem])

  // biome-ignore lint/correctness/useExhaustiveDependencies: layerLoadKey is the reload trigger; layer display fields, view mode and clip planes are applied in place by the effects below.
  useEffect(() => {
    let cancelled = false
    let isLoaded = false
    let localNv: NiiVueLike | null = null
    let locationListener:
      | ((event: CustomEvent<NiiVueLocation>) => void)
      | null = null
    let sliceTypeListener:
      | ((event: CustomEvent<{ sliceType: number }>) => void)
      | null = null
    let meshListener: (() => void) | null = null
    let shadingListener:
      | ((event: CustomEvent<{ property: string; value: unknown }>) => void)
      | null = null
    let drawingSlices: UIKitDrawingSlices | null = null
    let detachPointLabels: (() => void) | null = null
    let stageControls: StageControls | null = null
    let detachStageControls: (() => void) | null = null
    let magnifier: UIKitMagnifierOverlay | null = null
    let unregisterMagnifier: (() => void) | null = null
    let detachMagnifier: (() => void) | null = null

    // The lens, point labels and stage controls wait for the uikit font.
    function attachUIKitOverlays(nv: NiiVueLike): void {
      const register = nv.registerOverlayRenderer
      if (!register) return
      loadUIKitFont()
        .then((font) => {
          if (cancelled || nvRef.current !== nv) return
          detachPointLabels = attachPointLabels(nv, font)
          const clientToCanvas = nv.clientToCanvas
          if (clientToCanvas) {
            // Registered before the controls so the lens never covers them;
            // off, the host reports the pointer outside and the lens hides.
            const lens = new UIKitMagnifierOverlay({
              // A press exits the lens and unwires it: untick Magnify and
              // wire it again, idle, for the next time it is turned on.
              onExit: () => {
                isMagnifyingRef.current = false
                setIsMagnifying(false)
                detachMagnifier = wireLens()
              },
            })
            const wireLens = (): (() => void) =>
              lens.attach({
                canvas: nv.canvas ?? null,
                // Over a control (the zoom slider) the pointer counts as off
                // the canvas, so the press reaches the control, not the lens.
                clientToCanvas: (x, y) =>
                  isMagnifyingRef.current && !stageControls?.isOverControl(x, y)
                    ? clientToCanvas.call(nv, x, y)
                    : null,
                drawScene: () => nv.drawScene(),
              })
            magnifier = lens
            // Report a pinch or wheel zoom so the slider follows it.
            unregisterMagnifier = register.call(nv, {
              drawOverlay: (frame) => {
                lens.drawOverlay(frame)
                setMagnifyZoom(lens.zoom)
              },
            })
            detachMagnifier = wireLens()
            magnifierRef.current = lens
            // The stage's controls go last, so they draw over everything.
            stageControls = new StageControls(font)
            let badgeFloor = 0
            let regionListInset = 0
            detachStageControls = stageControls.attach(
              {
                canvas: nv.canvas ?? null,
                clientToCanvas: (x, y) => clientToCanvas.call(nv, x, y),
                drawScene: () => nv.drawScene(),
              },
              (renderer) =>
                register.call(nv, {
                  drawOverlay: (frame) => {
                    renderer.drawOverlay(frame)
                    // The wheel badge beside the stage sits above the bars and
                    // clip row, and left of the region list.
                    const floor = stageControls?.badgeFloor ?? 0
                    const inset = stageControls?.regionListInset ?? 0
                    if (floor === badgeFloor && inset === regionListInset)
                      return
                    badgeFloor = floor
                    regionListInset = inset
                    const style = stageRef.current?.parentElement?.style
                    style?.setProperty('--badge-floor', `${floor}px`)
                    style?.setProperty('--region-list-inset', `${inset}px`)
                  },
                }),
              () => nv.model?.collectColorbars?.().length ?? 1,
              () => nv.view?.legendLayout,
            )
            stageControlsRef.current = stageControls
            if (isPresentingRef.current) stageControls.setToolsHidden(true)
            const input = stageControlsInputRef.current
            if (input) stageControls.update(input.state, input.actions)
          }
          nv.drawScene()
        })
        .catch((error: unknown) => {
          if (cancelled) return
          console.error('[neurovue] uikit font failed to load', error)
        })
    }

    async function attach(): Promise<void> {
      const canvas = canvasRef.current
      const stage = stageRef.current
      if (!canvas || (!isMeshOnly && (layers.length === 0 || !primaryItem))) {
        setSnapId(null)
        setStatus('Waiting for a dataset selection.')
        onLocationChange?.(null)
        return
      }
      isAttachingRef.current = true

      setSnapId(null)
      setIsStatusError(false)
      syncCanvasSize(canvas, stage)
      setStatus(
        isMeshOnly ? 'Loading meshes.' : `Loading ${layerStackLabel(layers)}.`,
      )
      try {
        await viewerSettledRef.current
        if (cancelled) return
        const loaded = await loadNiiVue(backend)
        if (cancelled) return
        chunkVolumeGridRef.current = loaded.chunkVolumeGrid

        const nv = new loaded.NiiVue({
          backend,
          // NeuroVue opens drops and pastes itself; NiiVue's own would load them twice.
          isDragDropEnabled: false,
          // Anti-aliasing is on by default, and about 4x slower on WebKit's
          // WebGPU (niivue #381).
          isAntiAlias: backend !== 'webgpu',
          backgroundColor: [0.02, 0.024, 0.018, 1],
          clipPlaneColor: [0.95, 0.2, 0.12, 0.7],
          isResizeCanvas: true,
          isColorbarVisible: true,
          // An atlas's regions, listed at the right; tapping a swatch hides
          // or shows that region, tapping its name moves the crosshair there.
          isLegendVisible: true,
          isLegendToggleEnabled: true,
          isOrientCubeVisible: true,
          // A 2D wheel or pinch zoom holds the point under the pointer still.
          wheelZoomAnchor: 'pointer',
          isOrientationTextVisible: viewMode !== 'render',
          show3Dcrosshair: false,
          showRender: NIVUE_SHOW_RENDER_ALWAYS,
          sliceType: (
            VIEW_MODES.find((mode) => mode.id === viewMode) ??
            VIEW_MODES[VIEW_MODES.length - 1]
          ).sliceType,
          loadingText: '',
        })
        localNv = nv
        nvRef.current = nv
        const attaching = nv.attachToCanvas(canvas)
        viewerSettledRef.current = attaching.then(
          () => {},
          () => {},
        )
        await attaching
        if (cancelled) return
        if (nv.addEventListener) {
          locationListener = (event) => {
            if (cancelled) return
            locationRef.current = event.detail
            setLocation(event.detail)
            onLocationChange?.(event.detail)
          }
          nv.addEventListener('locationChange', locationListener)
          if (isMeshOnly) {
            // After the sync, which is when one of ours gets its id.
            meshListener = () =>
              void meshSyncRef.current.then(() => {
                if (!cancelled) onAgentMeshes?.(hasUnownedMesh(nv))
              })
            nv.addEventListener('meshLoaded', meshListener)
            nv.addEventListener('meshRemoved', meshListener)
          }
          // An agent's set_view changes NiiVue's layout directly. Follow it,
          // or the next new viewer (any layer change) brings the old one back.
          sliceTypeListener = (event) => {
            const mode = VIEW_MODES.find(
              (candidate) => candidate.sliceType === event.detail.sliceType,
            )
            if (!cancelled && mode) onViewModeChange(mode.id)
          }
          nv.addEventListener('sliceTypeChange', sliceTypeListener)
          // Same for an agent's set_options on the 3D look, so the Look
          // control shows it and the next viewer keeps it.
          shadingListener = (event) => {
            if (cancelled || isApplyingShadingRef.current) return
            if (!SHADING_PROPERTIES.has(event.detail.property)) return
            const renderMode = (
              Object.keys(NIVUE_RENDER_MODES) as RenderShading['renderMode'][]
            ).find((mode) => NIVUE_RENDER_MODES[mode] === nv.volumeRenderMode)
            if (!renderMode) return
            onShadingChange({
              illumination: nv.volumeIllumination ?? 0,
              gradientOpacity: nv.volumeGradientOpacity ?? 0,
              silhouette: nv.volumeSilhouette ?? 0,
              renderMode,
            })
          }
          nv.addEventListener('change', shadingListener)
          drawingSlices = new UIKitDrawingSlices(
            nv as unknown as UIKitDrawingSource,
            bumpDrawingRevision,
          )
          drawingSlicesRef.current = drawingSlices
        }
        attachUIKitOverlays(nv)
        const attachedCanvas = activeCanvasFor(nv, canvas)
        canvasRef.current = attachedCanvas
        resizeNiiVue(nv, attachedCanvas, stage)
        const labelColormaps = await registerLabelColormaps(nv, layers)
        if (cancelled) return
        await loadRenderVolumeLods({
          layers,
          labelColormaps,
          nv,
          clipPlanes,
          canvas: attachedCanvas,
          stage,
          prefetch: prefetchRef.current,
          isCancelled: () => cancelled,
          setStatus,
        })
        // A cancelled load returns normally; don't let it clobber the newer stack's ids.
        if (cancelled) return
        applyActiveClipPlane(nv, clipPlanes, activeClipPlaneId)
        // Record the loaded volume order (== this stack's layer order) so the
        // display re-apply below maps each layer to its volume by identity.
        loadedLayerIdsRef.current = layers.map((layer) => layer.item.id)
        loadedLabelColormapsRef.current = labelColormaps
        // The views start below the first control row, so neither the tools
        // nor the view modes hide the 2D orientation label or an atlas legend.
        nv.layoutInset = [0, topClearance(), 0, 0]
        if (!cancelled) {
          if (nv.setVolume) unannouncedViewerRef.current = nv
          else onViewer?.(nv)
        }
        // Another view may arrive while this one's drawing loads.
        let view: StageViewTarget | null
        do {
          view = pendingViewRef.current
          if (primaryItem) await restoreKept(nv, primaryItem, () => cancelled)
          if (cancelled) return
        } while (pendingViewRef.current !== view)
        pendingViewRef.current = null
        isLoaded = true
        isAttachingRef.current = false
        const crosshair = pendingCrosshairRef.current
        pendingCrosshairRef.current = null
        if (crosshair) nv.setCrosshairPos?.(crosshair.mm)
        if (view) {
          applyViewTarget(
            nv,
            view,
            loadedLayerIdsRef.current,
            () => stageControlsInputRef.current,
          )
        }
        // Volumes (and their robust-range stats) are now loaded; re-run the
        // in-place display effect so threshold/window defaults can read them.
        if (!cancelled) setLoadedVersion((version) => version + 1)
      } catch (error) {
        isAttachingRef.current = false
        if (!cancelled) {
          nvRef.current = null
          setIsStatusError(true)
          setStatus(
            `Couldn't display ${primaryItem?.label ?? 'the meshes'}: ${
              error instanceof Error ? error.message : String(error)
            }`,
          )
        }
      }
    }

    void attach()
    return () => {
      cancelled = true
      // Release the overlay's GPU resources before the instance goes.
      detachPointLabels?.()
      detachStageControls?.()
      stageControls?.destroy()
      detachMagnifier?.()
      unregisterMagnifier?.()
      magnifier?.destroy()
      if (magnifierRef.current === magnifier) magnifierRef.current = null
      if (stageControlsRef.current === stageControls) {
        stageControlsRef.current = null
      }
      // A half-loaded instance or view has none of the base's work yet.
      if (localNv && isLoaded && !pendingViewRef.current && primaryItem) {
        const key = fileKey(primaryItem)
        keptWorkRef.current.annotations.set(
          key,
          localNv.getAnnotationsJSON?.() ?? '[]',
        )
        const img = localNv.drawingVolume?.img
        if (img) {
          keptWorkRef.current.drawings.set(
            key,
            img.some(Boolean) ? keepDrawing(localNv) : null,
          )
        }
      }
      // Always free this instance, even if a failed load already nulled nvRef.
      if (localNv) {
        if (locationListener) {
          localNv.removeEventListener?.('locationChange', locationListener)
        }
        if (sliceTypeListener) {
          localNv.removeEventListener?.('sliceTypeChange', sliceTypeListener)
        }
        if (shadingListener) {
          localNv.removeEventListener?.('change', shadingListener)
        }
        if (meshListener) {
          localNv.removeEventListener?.('meshLoaded', meshListener)
          localNv.removeEventListener?.('meshRemoved', meshListener)
          onAgentMeshes?.(false)
        }
        drawingSlices?.destroy()
        if (drawingSlicesRef.current === drawingSlices) {
          drawingSlicesRef.current = null
        }
        const nv = localNv
        viewerSettledRef.current = viewerSettledRef.current.then(() =>
          nv.destroy?.(),
        )
      }
      if (localNv && nvRef.current === localNv) {
        unannouncedViewerRef.current = null
        onViewer?.(null)
        nvRef.current = null
        loadedLayerIdsRef.current = []
        loadedLabelColormapsRef.current = {}
        loadedMeshesRef.current = []
      }
      onLocationChange?.(null)
    }
  }, [
    backend,
    layerLoadKey,
    primaryItem,
    isMeshOnly,
    onLocationChange,
    onAgentMeshes,
  ])

  // Apply display changes in place. Recreating the NiiVue instance (as the
  // attach effect does) just to recolor or hide an atlas would re-import the
  // module, re-attach the canvas, and refetch every LOD — far too heavy for a
  // dropdown or checkbox change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion re-applies once post-load stats exist (threshold defaults).
  useEffect(() => {
    const nv = nvRef.current
    if (!nv?.setVolume) return
    const resolved: Record<string, ResolvedWindow> = {}
    void Promise.all(
      layers.map((layer) => {
        // Map the layer to its NiiVue volume by identity, not array position.
        const index = loadedLayerIdsRef.current.indexOf(layer.item.id)
        if (index < 0) return Promise.resolve() // not loaded yet (a reload is pending)
        // An explicit window wins; otherwise restore NiiVue's robust auto range
        // so clearing the window (the "Auto" button) actually reverts the
        // render — setVolume merges, so omitting calMin would leave a stale one.
        const volume = nv.volumes?.[index]
        const windowOption = windowOptionForLayer(layer, volume)
        if (
          windowOption.calMin !== undefined &&
          windowOption.calMax !== undefined
        ) {
          resolved[layer.item.id] = {
            min: windowOption.calMin,
            max: windowOption.calMax,
            robustMax: volume?.robustMax,
            dataMax: volume?.globalMax,
            showAll:
              volume && showAllWindow(volume, Boolean(layer.colormapNegative)),
          }
        }
        return (
          nv.setVolume?.(index, {
            colormap:
              loadedLabelColormapsRef.current[layer.item.id] ?? layer.colormap,
            colormapNegative: layer.colormapNegative ?? '',
            opacity: layer.opacity,
            ...windowOption,
          }) ?? Promise.resolve()
        )
      }),
    )
      .then(() => {
        // setVolume updates the GPU volume texture but does not repaint the
        // canvas, so display-only changes (intensity window, colormap) would
        // otherwise not appear until the next pointer event. Force a redraw
        // once all layers have applied.
        nv.drawScene()
      })
      .catch(() => {
        // No volume loaded yet (or backend lacks setVolume); the attach effect
        // already loads with current display options, so this is safe to ignore.
      })
      .finally(() => {
        if (unannouncedViewerRef.current !== nv) return
        unannouncedViewerRef.current = null
        onViewer?.(nv)
      })
    onResolvedWindows?.(resolved)
  }, [layers, loadedVersion, onResolvedWindows, onViewer])

  // Report each layer's world-space bounding box once loaded, so the panel can
  // flag overlays that don't share the base's space.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion reports extents once the volumes have loaded.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv || !onLayerExtents) return
    const extents: Record<string, { min: number[]; max: number[] }> = {}
    layers.forEach((layer) => {
      const index = loadedLayerIdsRef.current.indexOf(layer.item.id)
      if (index < 0) return
      const volume = nv.volumes?.[index]
      if (volume?.extentsMin && volume?.extentsMax) {
        extents[layer.item.id] = {
          min: Array.from(volume.extentsMin),
          max: Array.from(volume.extentsMax),
        }
      }
    })
    onLayerExtents(extents)
  }, [layers, loadedVersion, onLayerExtents])

  // Apply the selected view mode (2D slice plane, multiplanar, or 3D render) to
  // the live instance. NiiVue exposes sliceType as a setter, so this never
  // recreates the instance. Orientation letters are only meaningful on 2D panes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: primaryItem and loadedVersion re-apply on a fresh instance.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    const mode =
      VIEW_MODES.find((candidate) => candidate.id === viewMode) ??
      VIEW_MODES[VIEW_MODES.length - 1]
    nv.sliceType = mode.sliceType
    nv.isOrientationTextVisible = viewMode !== 'render'
    nv.drawScene()
    // loadedVersion: the attach effect builds the instance with a stale
    // sliceType if the view mode was changed mid-load (nvRef was still null when
    // this effect first ran), so re-apply once the instance/volumes exist.
  }, [viewMode, primaryItem, loadedVersion])

  // Measure and shapes: hand left-drag to a NiiVue annotation tool. 2D only,
  // since there is no slice plane to annotate in the 3D render.
  const isMeasureActive = isMeasuring && !isRenderMode
  // Tracked so the ruler's tick length follows a window moved between displays.
  const [dpr, setDpr] = useState(() => window.devicePixelRatio || 1)
  useEffect(() => {
    const query = window.matchMedia(`(resolution: ${dpr}dppx)`)
    const onChange = (): void => setDpr(window.devicePixelRatio || 1)
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [dpr])
  const isShapesActive = toolMode === 'shapes' && !isRenderMode
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion re-applies on a fresh instance.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    if (isShapesActive) {
      nv.annotationTool = shapeTool
      nv.annotationActiveGroup = 'shape'
      nv.annotationActiveLabel = penValue
      nv.annotationStyle = { ...penStyle(penValue), strokeWidth: 2 }
    } else if (isMeasureActive) {
      nv.annotationTool = measureTool
      nv.annotationActiveGroup = 'measure'
      nv.annotationStyle = MEASURE_STYLE
    }
    nv.annotationIsEnabled = isMeasureActive || isShapesActive
  }, [
    isMeasureActive,
    isShapesActive,
    measureTool,
    shapeTool,
    penValue,
    loadedVersion,
  ])

  // A closed shape is labelled with its area, kept current as it is reshaped,
  // until someone types a label of their own.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion attaches to a fresh instance.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv?.addEventListener) return
    function onAnnotationChanged(
      event: CustomEvent<AnnotationChangedDetail>,
    ): void {
      const volume = nv?.volumes?.[0] as NVImage | undefined
      if (!nv || !volume || !RELABEL_ACTIONS.has(event.detail.action)) return
      const ids = new Set([...event.detail.added, ...event.detail.updated])
      for (const annotation of nv.annotations ?? []) {
        if (!ids.has(annotation.id) || annotation.group !== 'shape') continue
        if (!isAutoLabel(annotation.text)) continue
        // Null (a loop erased open) clears a stale area.
        const label =
          areaLabel(annotation, volume, nv.annotationAreaIsGeometric) ?? ''
        if (label !== (annotation.text ?? ''))
          nv.setAnnotationText?.(annotation.id, label)
      }
    }
    nv.addEventListener('annotationChanged', onAnnotationChanged)
    return () =>
      nv.removeEventListener?.('annotationChanged', onAnnotationChanged)
  }, [loadedVersion])

  // A shape's menu: right-click with a mouse, long-press with a finger or pen.
  const [shapeMenu, setShapeMenu] = useState<{
    id: string
    x: number
    y: number
    text: string
    area: string | null
    isText: boolean
    label: number
    textScale: number
  } | null>(null)
  const closeShapeMenu = useCallback(() => setShapeMenu(null), [])
  // An emptied label goes back to the area.
  const saveShapeLabel = useCallback(
    (text: string) => {
      if (shapeMenu)
        nvRef.current?.setAnnotationText?.(
          shapeMenu.id,
          text.trim() || shapeMenu.area || '',
        )
      setShapeMenu(null)
    },
    [shapeMenu],
  )
  // A text box's colour and size apply at once, as one undo step.
  const restyleText = useCallback(
    (patch: { label?: number; textScale?: number }) => {
      const nv = nvRef.current
      const annotation = nv?.annotations?.find((a) => a.id === shapeMenu?.id)
      if (!nv || !annotation) return
      const label = patch.label ?? annotation.label
      const textScale = patch.textScale ?? annotation.textScale ?? 1
      nv.replaceAnnotations?.(
        [annotation.id],
        [
          {
            ...annotation,
            label,
            textScale,
            style: { ...annotation.style, ...penStyle(label) },
          },
        ],
        true,
      )
      setShapeMenu((menu) => menu && { ...menu, label, textScale })
    },
    [shapeMenu?.id],
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion attaches to a fresh instance.
  useEffect(() => {
    const stage = stageRef.current
    setShapeMenu(null)
    if (!isShapesActive || !stage) return
    let press: { x: number; y: number; id: number } | null = null
    let timer = 0
    function open(x: number, y: number): void {
      const nv = nvRef.current
      const at = nv?.clientToCanvas?.(x, y)
      const annotation = at
        ? nv?.pickAnnotation?.(at[0], at[1], {
            accept: (a) => a.group === 'shape',
          })?.annotation
        : null
      const volume = nv?.volumes?.[0] as NVImage | undefined
      if (!nv || !annotation || !stage) return
      const box = stage.getBoundingClientRect()
      setShapeMenu({
        id: annotation.id,
        x: x - box.left,
        y: y - box.top,
        text: annotation.text ?? '',
        area: volume
          ? areaLabel(annotation, volume, nv.annotationAreaIsGeometric)
          : null,
        isText: annotation.shape?.type === 'text',
        label: annotation.label,
        textScale: annotation.textScale ?? 1,
      })
    }
    // A placed text box opens its editor where it was released.
    let lastUp = { x: 0, y: 0 }
    function onAnnotationChanged(
      event: CustomEvent<AnnotationChangedDetail>,
    ): void {
      if (event.detail.action !== 'draw' || !stage) return
      const annotation = nvRef.current?.annotations?.find(
        (a) => event.detail.added.includes(a.id) && a.shape?.type === 'text',
      )
      if (!annotation) return
      const box = stage.getBoundingClientRect()
      setShapeMenu({
        id: annotation.id,
        x: lastUp.x - box.left,
        y: lastUp.y - box.top,
        text: annotation.text ?? '',
        area: null,
        isText: true,
        label: annotation.label,
        textScale: annotation.textScale ?? 1,
      })
    }
    function onDown(event: PointerEvent): void {
      window.clearTimeout(timer)
      press = null
      if (event.target !== canvasRef.current) return
      const isMouse = event.pointerType === 'mouse'
      if (isMouse ? event.button !== 2 : !event.isPrimary) return
      press = { x: event.clientX, y: event.clientY, id: event.pointerId }
      if (isMouse) return
      timer = window.setTimeout(() => {
        if (press) open(press.x, press.y)
        press = null
      }, LONG_PRESS_MS)
    }
    function onMove(event: PointerEvent): void {
      if (!press || event.pointerId !== press.id) return
      if (isTap(press, { x: event.clientX, y: event.clientY })) return
      window.clearTimeout(timer)
      press = null
    }
    function onUp(event: PointerEvent): void {
      lastUp = { x: event.clientX, y: event.clientY }
      const start = press
      press = null
      window.clearTimeout(timer)
      if (start && event.pointerType === 'mouse' && event.button === 2)
        if (isTap(start, { x: event.clientX, y: event.clientY }))
          open(event.clientX, event.clientY)
    }
    const options = { capture: true }
    const nv = nvRef.current
    nv?.addEventListener?.('annotationChanged', onAnnotationChanged)
    stage.addEventListener('pointerdown', onDown, options)
    window.addEventListener('pointermove', onMove, options)
    window.addEventListener('pointerup', onUp, options)
    window.addEventListener('pointercancel', onUp, options)
    return () => {
      window.clearTimeout(timer)
      stage.removeEventListener('pointerdown', onDown, options)
      window.removeEventListener('pointermove', onMove, options)
      window.removeEventListener('pointerup', onUp, options)
      window.removeEventListener('pointercancel', onUp, options)
      nv?.removeEventListener?.('annotationChanged', onAnnotationChanged)
    }
  }, [isShapesActive, loadedVersion])

  // Once per instance and display, so an agent's later ruler settings stick.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion re-applies on a fresh instance.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    styleAnnotations(nv, dpr)
    nv.drawScene()
  }, [loadedVersion, dpr])

  // Draw mode, once the volumes have loaded: refinement swaps in a finer
  // volume, and a drawing must match the volume it was started on.
  const isDrawActive = toolMode === 'draw' && !isRenderMode && loadedVersion > 0
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion and restoredVersion re-apply on a fresh instance or view.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv || nv.drawIsEnabled === undefined) return
    // While attaching, an empty drawing would cancel the kept one's load.
    if (
      isDrawActive &&
      !nv.drawingVolume &&
      !isAttachingRef.current &&
      !pendingViewRef.current
    )
      nv.createEmptyDrawing?.()
    nv.drawIsEnabled = isDrawActive
    nv.drawTool =
      isDrawActive && (drawTool === 'wand' || drawTool === 'bucket')
        ? drawTool
        : 'pen'
    if (isDrawActive) {
      nv.drawPenValue = drawTool === 'eraser' ? 0 : penValue
      nv.drawPenSize = brushSize
      nv.drawPenShape = PEN_SHAPE_CIRCLE
      nv.drawPenFilled = drawTool === 'fill'
      nv.drawClickToSegmentTolerance = wandTolerance
      // The bucket stays on the slice: an outline drawn on one slice can't hold a 3D flood.
      nv.drawClickToSegmentIs2D = drawTool === 'bucket' || !wandVolume
    }
    setHasDrawing(Boolean(nv.drawingVolume))
  }, [
    isDrawActive,
    drawTool,
    penValue,
    brushSize,
    wandTolerance,
    wandVolume,
    loadedVersion,
    restoredVersion,
  ])

  // Apple Pencil: pressure and tilt set the brush for each point of a stroke
  // (NiiVue reads the size per move), like pressing harder or shading with
  // the side of a pencil. Once a pencil is used, a finger moves around the
  // image instead of drawing, so a resting palm leaves no marks.
  useEffect(() => {
    const nv = nvRef.current
    const stage = stageRef.current
    if (!isDrawActive || !nv || !stage) return
    let isPencil = false
    let isFingerDown = false
    // Capture on the stage runs before NiiVue's own canvas listeners.
    function onPointer(event: PointerEvent): void {
      if (!nv) return
      if (event.pointerType === 'pen') {
        isPencil = true
        nv.drawPenSize = pencilBrushSize(brushSize, event)
      } else if (event.pointerType === 'touch' && isPencil) {
        if (event.type === 'pointerdown') isFingerDown = true
        if (isFingerDown) nv.drawIsEnabled = event.type !== 'pointerdown'
      }
    }
    function onPointerEnd(event: PointerEvent): void {
      if (!nv) return
      // A stroke done: a Pencil Pro taps once in the hand.
      if (
        event.pointerType === 'pen' &&
        event.type === 'pointerup' &&
        stage?.contains(event.target as Node) &&
        !stageControlsRef.current?.isOverControl(event.clientX, event.clientY)
      ) {
        pencilFeedback('path', { x: event.clientX, y: event.clientY })
      }
      if (event.pointerType !== 'touch' || !isFingerDown) return
      isFingerDown = false
      nv.drawIsEnabled = true
    }
    const options = { capture: true }
    stage.addEventListener('pointerdown', onPointer, options)
    stage.addEventListener('pointermove', onPointer, options)
    window.addEventListener('pointerup', onPointerEnd, options)
    window.addEventListener('pointercancel', onPointerEnd, options)
    return () => {
      stage.removeEventListener('pointerdown', onPointer, options)
      stage.removeEventListener('pointermove', onPointer, options)
      window.removeEventListener('pointerup', onPointerEnd, options)
      window.removeEventListener('pointercancel', onPointerEnd, options)
    }
  }, [isDrawActive, brushSize])

  // A double-tap or squeeze of the pencil does what the person chose for it
  // in Settings: the eraser switch toggles pen and eraser, and a palette
  // shows or hides the tools.
  useEffect(() => {
    if (!isDrawActive && !isShapesActive) return
    return listenToPencil((action, at) => {
      if (
        isDrawActive &&
        (action === 'switchEraser' || action === 'switchPrevious')
      ) {
        setDrawTool((current) => (current === 'eraser' ? 'pen' : 'eraser'))
      } else if (
        action === 'showColorPalette' ||
        action === 'showInkAttributes' ||
        action === 'showContextualPalette'
      ) {
        stageControlsRef.current?.toggleTools()
      } else {
        return
      }
      pencilFeedback('alignment', at)
    })
  }, [isDrawActive, isShapesActive])

  // From the 3D render, drawing or shaping starts on one big axial slice; a
  // box can be picked in either.
  function toggleMode(next: 'measure' | 'shapes' | 'draw' | 'box'): void {
    if (isRenderMode && next !== 'box') {
      onViewModeChange('axial')
      setToolMode(next)
      return
    }
    setToolMode((current) => (current === next ? null : next))
  }

  function markChanged(): void {
    if (primaryItem && !isAttachingRef.current && !pendingViewRef.current)
      keptWorkRef.current.changed.add(fileKey(primaryItem))
  }
  const markChangedRef = useRef(markChanged)
  markChangedRef.current = markChanged
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion re-attaches to a fresh instance.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv?.addEventListener) return
    const onEdit = (event: CustomEvent<{ action: string }>): void => {
      if (!['create', 'close', 'load'].includes(event.detail.action))
        markChangedRef.current()
    }
    nv.addEventListener('drawingChanged', onEdit)
    nv.addEventListener('annotationChanged', onEdit)
    return () => {
      nv.removeEventListener?.('drawingChanged', onEdit)
      nv.removeEventListener?.('annotationChanged', onEdit)
    }
  }, [loadedVersion])

  function undoDrawing(): void {
    nvRef.current?.drawUndo?.()
  }

  // Erases in place rather than closing the drawing, so Undo brings it back.
  function clearDrawing(): void {
    const nv = nvRef.current
    const img = nv?.drawingVolume?.img
    if (!nv || !img) return
    nv.drawAddUndoBitmap?.()
    img.fill(0)
    markChanged()
    nv.refreshDrawing?.()
    drawingSlicesRef.current?.update()
    bumpDrawingRevision()
  }

  async function sendDrawing(): Promise<void> {
    const drawing = await nvRef.current?.saveDrawing?.('')
    if (drawing instanceof Uint8Array) onSendDrawing?.(drawing)
  }

  const isBoxActive = toolMode === 'box' && loadedVersion > 0
  useToolKeys(
    isMeasureActive || isShapesActive || isBoxActive || isDrawActive,
    {
      leave: () => setToolMode(null),
      undo: () => {
        if (isDrawActive) undoDrawing()
        else if (!isBoxActive) nvRef.current?.annotationUndo?.()
      },
      redo: () => {
        if (isMeasureActive || isShapesActive) nvRef.current?.annotationRedo?.()
      },
    },
  )

  // Pasting SVG markup or path data places it like Import SVG; text fields keep their paste.
  const placeSVGRef = useRef(placeSVG)
  placeSVGRef.current = placeSVG
  useEffect(() => {
    function onPaste(event: ClipboardEvent): void {
      if (isEditableTarget(event.target)) return
      const data = event.clipboardData
      if (data?.files.length) return // App opens pasted files
      const svg = pastedSVG(
        data?.getData('image/svg+xml') || data?.getData('text/plain') || '',
      )
      if (svg === null) return
      event.preventDefault()
      placeSVGRef.current(svg)
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [])

  function clearAnnotationGroup(group: 'measure' | 'shape'): void {
    const nv = nvRef.current
    if (!nv) return
    // A half-placed contour would otherwise carry its points into the next one.
    nv.cancelAnnotationInProgress?.()
    for (const annotation of [...(nv.annotations ?? [])]) {
      if (annotation.group === group) nv.removeAnnotation?.(annotation.id)
    }
    nv.drawScene()
  }

  function exportStem(): string {
    return (primaryItem?.label ?? 'volume').replace(
      /\.(nii(\.gz)?|mgz|mgh|nrrd)$/i,
      '',
    )
  }

  // Every slice holding mask or shapes, as one SVG in world mm: the view's
  // plane, or all three in MPR and 3D, where the 3D mask goes on axial.
  async function exportSVG(): Promise<void> {
    const nv = nvRef.current
    const volume = nv?.volumes?.[0]
    if (!nv || !volume?.matRAS || !volume.dimsRAS || !location) return
    const { matRAS, dimsRAS } = volume
    const view = isPlaneSliceType(currentSliceType) ? currentSliceType : null
    const maskPlane = view ?? 0
    const img = nv.drawingVolume?.img
    const planes: PlaneSliceType[] = view === null ? [0, 1, 2] : [view]
    const stacks = planes.map((sliceType) => {
      const { depth } = SLICE_PLANES[sliceType]
      const painted = new Uint8Array(dimsRAS[depth + 1])
      if (sliceType === maskPlane && img)
        markPaintedSlices(
          painted,
          img,
          [dimsRAS[1], dimsRAS[2], dimsRAS[3]],
          depth,
        )
      const indices = new Set<number>()
      painted.forEach((flag, index) => {
        if (flag) indices.add(index)
      })
      for (const annotation of nv.annotations ?? []) {
        if (annotation.sliceType !== sliceType) continue
        const mm = annotation.anchorMM?.[depth] ?? annotation.slicePosition
        indices.add(sliceIndexAt(sliceType, matRAS, mm))
      }
      return {
        sliceType,
        shownIndex: sliceIndexAt(sliceType, matRAS, location.mm[depth]),
        slices: [...indices]
          .sort((a, b) => a - b)
          .map((sliceIndex) => ({
            sliceIndex,
            drawing: painted[sliceIndex]
              ? (nv.drawingToSVG?.(sliceType, sliceIndex) ?? null)
              : null,
            shapes:
              nv.annotationsToSVG?.(
                sliceType,
                sliceDepthMm(sliceType, matRAS, sliceIndex),
              ) ?? null,
          })),
      }
    })
    const svg = composeStackSVG({ matRAS, dimsRAS, stacks })
    if (!svg) return
    await saveFile({
      title: 'Export SVG',
      fileName: `${exportStem()}-${viewMode}.svg`,
      data: svg,
    })
  }

  // Fills the slices between painted ones, across the view's depth (axial
  // depth in MPR and 3D), as one undoable edit.
  function interpolateDrawing(): void {
    const nv = nvRef.current
    const dimsRAS = nv?.volumes?.[0]?.dimsRAS
    const img = nv?.drawingVolume?.img
    if (!nv || !dimsRAS || !img) return
    const axis = isPlaneSliceType(currentSliceType)
      ? SLICE_PLANES[currentSliceType].depth
      : 2
    const bitmap = img.slice()
    const dims = [dimsRAS[1], dimsRAS[2], dimsRAS[3]] as const
    if (interpolateMaskSlices(bitmap, dims, axis) === 0) return
    nv.drawAddUndoBitmap?.()
    img.set(bitmap)
    markChanged()
    nv.refreshDrawing?.()
    drawingSlicesRef.current?.update()
    bumpDrawingRevision()
  }

  // Each painted slice's labels as outline shapes, as one undo step: the
  // view's plane, axial in MPR and 3D. The ink stays for Clear ink to take.
  function traceDrawing(): void {
    const nv = nvRef.current
    const volume = nv?.volumes?.[0]
    const img = nv?.drawingVolume?.img
    if (!nv?.replaceAnnotations || !volume?.matRAS || !volume.dimsRAS || !img)
      return
    const { matRAS, dimsRAS } = volume
    const sliceType = isPlaneSliceType(currentSliceType) ? currentSliceType : 0
    const { depth } = SLICE_PLANES[sliceType]
    const painted = new Uint8Array(dimsRAS[depth + 1])
    markPaintedSlices(painted, img, [dimsRAS[1], dimsRAS[2], dimsRAS[3]], depth)
    const added: VectorAnnotation[] = []
    painted.forEach((flag, sliceIndex) => {
      if (!flag) return
      const outlines = traceMaskSlice({
        img,
        dimsRAS,
        matRAS,
        sliceType,
        sliceIndex,
      })
      for (const [label, polygons] of outlines) {
        const annotation: VectorAnnotation = {
          id: importedShapeId(),
          label,
          group: 'shape',
          sliceType,
          slicePosition: sliceDepthMm(sliceType, matRAS, sliceIndex),
          polygons,
          style: { ...penStyle(label), strokeWidth: 2 },
        }
        added.push(nv.placeAnnotation?.(annotation) ?? annotation)
      }
    })
    if (added.length) nv.replaceAnnotations([], added, true)
  }

  // The painted mask, as a uint8 NIfTI on the base volume's grid.
  async function saveMask(): Promise<void> {
    const drawing = await nvRef.current?.saveDrawing?.('')
    if (!(drawing instanceof Uint8Array)) return
    await saveFile({
      title: 'Save mask',
      fileName: `${exportStem()}-mask.nii.gz`,
      data: await gzip(drawing),
    })
  }

  // An SVG's closed shapes onto this slice in the pen's colour, as one undo
  // step. Export SVG's own files land where they were drawn.
  async function importSVG(): Promise<void> {
    if (!location) return
    const svg = await pickSVG('Import SVG')
    if (svg !== null) placeSVG(svg)
  }

  function placeSVG(svg: string): void {
    clearMaskError()
    try {
      // MPR and 3D place onto axial, where Export SVG puts their mask.
      const sliceType = isPlaneSliceType(currentSliceType)
        ? currentSliceType
        : 0
      const nv = nvRef.current
      if (!location || !nv?.replaceAnnotations) return
      const { u, h, depth } = SLICE_PLANES[sliceType]
      const shapes = svgPolygons(svg, { x: location.mm[u], y: location.mm[h] })
      if (shapes.length === 0)
        throw new Error('That SVG has no closed shapes to import.')
      const added = shapes.map(({ polygons, slice }) => {
        const annotation: VectorAnnotation = {
          id: importedShapeId(),
          label: penValue,
          group: 'shape',
          sliceType: slice?.sliceType ?? sliceType,
          slicePosition: slice?.mm ?? location.mm[depth],
          polygons,
          style: { ...penStyle(penValue), strokeWidth: 2 },
        }
        return nv.placeAnnotation?.(annotation) ?? annotation
      })
      nv.replaceAnnotations([], added, true)
    } catch (error) {
      showMaskError(error)
    }
  }

  // A saved mask back into the draw layer, to keep painting it.
  // The mask error clears itself: it sits over the draw tools.
  function clearMaskError(): void {
    if (maskErrorTimerRef.current === undefined) return
    clearTimeout(maskErrorTimerRef.current)
    maskErrorTimerRef.current = undefined
    setIsStatusError(false)
    setStatus('')
  }

  async function loadMask(): Promise<void> {
    clearMaskError()
    try {
      const file = await pickNifti('Load mask')
      const nv = nvRef.current
      if (!file || !nv) return
      if (!(await nv.loadDrawing?.(file))) {
        throw new Error(
          `${file.name} isn't a mask for this volume: it needs to be a uint8 NIfTI on the same grid.`,
        )
      }
      markChanged()
      setHasDrawing(true)
    } catch (error) {
      showMaskError(error)
    }
  }

  function showMaskError(error: unknown): void {
    setIsStatusError(true)
    setStatus(error instanceof Error ? error.message : String(error))
    maskErrorTimerRef.current = setTimeout(clearMaskError, 6000)
  }

  // Go-to: move the crosshair to a requested RAS+ mm position. A fresh
  // crosshairTarget object identity (one per request) re-fires this.
  useEffect(() => {
    const nv = nvRef.current
    if (!crosshairTarget) return
    if (!nv?.setCrosshairPos || isAttachingRef.current) {
      pendingCrosshairRef.current = crosshairTarget
      return
    }
    nv.setCrosshairPos(crosshairTarget.mm)
    nv.drawScene()
  }, [crosshairTarget])

  /** Puts the shapes and drawing kept for `item` on the viewer. */
  async function restoreKept(
    nv: NiiVueLike,
    item: DesktopItem,
    isStale: () => boolean,
  ): Promise<void> {
    const key = fileKey(item)
    nv.loadAnnotationsJSON?.(keptWorkRef.current.annotations.get(key) ?? '[]')
    const kept = keptWorkRef.current.drawings.get(key)
    const drawing = await kept
    if (isStale()) return
    const isRestored = drawing ? await nv.loadDrawing?.(drawing) : !kept
    if (isStale()) return
    // Whatever is showing belongs to the view before.
    if ((!drawing || !isRestored) && nv.drawingVolume) nv.closeDrawing?.()
    if (!isRestored)
      showMaskError(new Error(`Couldn't restore the drawing on ${item.label}.`))
  }

  // A saved view's drawing and shapes join what this session keeps. Runs after
  // the attach effect, so a reload it causes loads these and applies the rest
  // of the view once loaded. A bundle opened over volumes already shown
  // reloads nothing, so apply it here.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new target applies; a load applies it in attach.
  useEffect(() => {
    const work = keptWorkRef.current
    if (!viewTarget || work.view === viewTarget) return
    work.view = viewTarget
    const { annotations, drawings, own } = viewTarget
    if (viewTarget.work) {
      work.annotations = new Map(viewTarget.work.annotations)
      work.drawings = new Map(viewTarget.work.drawings)
    }
    mergeKept(
      keptWorkRef.current.annotations,
      annotations,
      own,
      (shapes) => shapes === '[]',
    )
    mergeKept(
      keptWorkRef.current.drawings,
      Object.fromEntries(
        Object.entries(drawings).map(([key, drawing]) => [
          key,
          drawing && Promise.resolve(drawing),
        ]),
      ),
      own,
      (drawing) => drawing === null,
    )
    pendingViewRef.current = viewTarget
    const nv = nvRef.current
    if (!nv?.volumes?.length || isAttachingRef.current || !primaryItem) return
    const isStale = () =>
      pendingViewRef.current !== viewTarget || nvRef.current !== nv
    restoringRef.current = restoreKept(nv, primaryItem, isStale)
      .catch(showMaskError)
      .then(() => {
        if (isStale()) return
        pendingViewRef.current = null
        setRestoredVersion((version) => version + 1)
        applyViewTarget(
          nv,
          viewTarget,
          loadedLayerIdsRef.current,
          () => stageControlsInputRef.current,
        )
      })
  }, [viewTarget])

  // Block tiling: (re)build or clear each loaded volume's chunk plan. Keyed on
  // the grid and on loadedVersion — the attach effect rebuilds the instance on a
  // backend/layer change, dropping any prior plan, so this reapplies it against
  // the fresh volumes. Rebuilding GPU textures (updateGLVolume) is the expensive
  // step, so it lives here and NOT on the explode slider below.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on blocks.grid only; blocks.explode is handled by the draw-time effect below to avoid a texture rebuild per slider tick. loadedVersion reapplies on a fresh instance.
  useEffect(() => {
    const nv = nvRef.current
    const chunkVolumeGrid = chunkVolumeGridRef.current
    if (!nv || !chunkVolumeGrid) return
    let cancelled = false
    void applyBlockTiling(nv, chunkVolumeGrid, blocks).then(() => {
      if (cancelled) return
      applyBlockHighlight(nv, blockSelectionRef.current)
      nv.drawScene()
    })
    return () => {
      cancelled = true
    }
  }, [blocks.grid, loadedVersion])

  // Explode spacing: a draw-time per-brick offset, so a slider drag only needs
  // to set chunkExplode and repaint — no GPU texture rebuild.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the explode spacing matters here; a grid change goes through the tiling effect above.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    applyBlockExplode(nv, blocks)
    nv.drawScene()
  }, [blocks.explode])

  // A new grid or layer stack makes a picked brick meaningless.
  // biome-ignore lint/correctness/useExhaustiveDependencies: grid and layer stack are the triggers, not values read here.
  useEffect(() => {
    setBlockSelection(null)
  }, [blocks.grid, layerLoadKey])

  useEffect(() => {
    onBlockSelect?.(blockSelection)
  }, [blockSelection, onBlockSelect])

  // Outline the picked brick and dim the rest; follows the explode, which
  // moves the brick. Runs after the explode effect above.
  // biome-ignore lint/correctness/useExhaustiveDependencies: blocks.explode moves the outline, so it re-runs on it.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    applyBlockHighlight(nv, blockSelection)
    nv.drawScene()
  }, [blockSelection, blocks.explode])

  // Tap a brick of the exploded view to pick it (mouse, touch or pencil: a
  // press that barely moves, so dragging still turns the render). A tap that
  // misses every brick clears the pick.
  const isBlockPickable =
    blocksAreTiled(blocks) && !isDrawActive && !isShapesActive && !isMeasuring
  const baseItemId = layers[0]?.item.id ?? null

  // Box: an editable box (drag its edges, corners or inside on any slice),
  // which Cut out crops from the full-resolution source and shows, as a
  // double-tapped brick is.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion re-attaches to a fresh instance.
  useEffect(() => {
    const nv = nvRef.current
    if (!isBoxActive || !nv?.volumes?.[0]) return
    // The live NiiVue instance; NiiVueLike types only what the stage uses.
    const editor = new BoxEditor(nv as unknown as BoxEditorHost)
    const detach = editor.attach()
    const unregister = nv.registerOverlayRenderer?.(editor)
    boxEditorRef.current = editor
    return () => {
      boxEditorRef.current = null
      detach()
      unregister?.()
      nv.drawScene()
    }
  }, [isBoxActive, loadedVersion])

  function cutOutBox(): void {
    const vol = nvRef.current?.volumes?.[0] as NVImage | undefined
    const editor = boxEditorRef.current
    if (!vol?.matRAS || !editor || !baseItemId) return
    const box = subVolumeBox(vol, editor.box.min, editor.box.max)
    if (!box) return
    setToolMode(null)
    onBlockViewRef.current?.(blockSelectionFromBox(baseItemId, box, vol.matRAS))
  }

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !isBlockPickable || !baseItemId) return
    let press: { x: number; y: number; id: number } | null = null
    let lastTap = { chunkIndex: -1, time: 0 }
    function onDown(event: PointerEvent): void {
      press = event.isPrimary
        ? { x: event.clientX, y: event.clientY, id: event.pointerId }
        : null
    }
    function onUp(event: PointerEvent): void {
      const start = press
      press = null
      if (!start || event.pointerId !== start.id || !baseItemId) return
      if (!isTap(start, { x: event.clientX, y: event.clientY })) return
      if (stageControlsRef.current?.isOverControl(event.clientX, event.clientY))
        return
      const nv = nvRef.current
      const pick = nv?.pickExplodedBlock?.(event.clientX, event.clientY)
      const matRAS = pick ? nv?.volumes?.[pick.volumeIndex]?.matRAS : null
      if (!pick || pick.volumeIndex !== 0 || !matRAS) {
        setBlockSelection(null)
        return
      }
      const current = blockSelectionRef.current
      const selection =
        current?.chunkIndex === pick.chunkIndex && current.itemId === baseItemId
          ? current
          : blockSelectionFromPick(baseItemId, pick, matRAS)
      setBlockSelection(selection)
      const isDoubleTap =
        lastTap.chunkIndex === pick.chunkIndex &&
        event.timeStamp - lastTap.time < DOUBLE_TAP_MS
      lastTap = isDoubleTap
        ? { chunkIndex: -1, time: 0 }
        : { chunkIndex: pick.chunkIndex, time: event.timeStamp }
      if (isDoubleTap) onBlockViewRef.current?.(selection)
    }
    function onCancel(): void {
      press = null
    }
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === 'Escape' && blockSelectionRef.current)
        setBlockSelection(null)
    }
    const options = { capture: true }
    stage.addEventListener('pointerdown', onDown, options)
    window.addEventListener('pointerup', onUp, options)
    window.addEventListener('pointercancel', onCancel, options)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      stage.removeEventListener('pointerdown', onDown, options)
      window.removeEventListener('pointerup', onUp, options)
      window.removeEventListener('pointercancel', onCancel, options)
    }
  }, [isBlockPickable, baseItemId])

  // Shading is plain draw-time state: set it and repaint. loadedVersion
  // reapplies it to a fresh instance after a backend/layer change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion is the trigger for a rebuilt instance, not a value read here.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    // Our own sets emit change events too; mid-apply they'd report a half-set look.
    isApplyingShadingRef.current = true
    try {
      nv.volumeIllumination = shading.illumination
      nv.volumeGradientOpacity = shading.gradientOpacity
      nv.volumeSilhouette = shading.silhouette
      nv.volumeRenderMode = NIVUE_RENDER_MODES[shading.renderMode]
    } finally {
      isApplyingShadingRef.current = false
    }
    nv.drawScene()
  }, [shading, loadedVersion])

  // Meshes live beside the volumes: adding, removing or restyling one updates
  // the current instance. loadedVersion re-adds them all to a rebuilt one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadedVersion is the trigger for a rebuilt instance, not a value read here.
  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    meshSyncRef.current = meshSyncRef.current.then(async () => {
      if (nvRef.current !== nv) return
      try {
        const added: Record<string, SurfaceLayerAuto | Error> = {}
        const loaded = await syncMeshes(
          nv,
          meshes,
          loadedMeshesRef.current,
          added,
        )
        const shown = meshes.filter(({ id }) => !(added[id] instanceof Error))
        for (const [index, mesh] of shown.entries()) {
          loaded[index] = await syncLayers(
            nv,
            mesh,
            loaded[index],
            surfaceAutosRef.current,
            added,
          )
        }
        if (nvRef.current !== nv) return
        loadedMeshesRef.current = loaded
        if (Object.keys(added).length > 0) onSurfaceLayers?.(added)
        if (hasMeshErrorRef.current) {
          hasMeshErrorRef.current = false
          setIsStatusError(false)
          setStatus('')
        }
        nv.drawScene()
      } catch (error) {
        if (nvRef.current !== nv) return
        // What NiiVue now shows of ours is unknown; reload it next time.
        loadedMeshesRef.current = []
        hasMeshErrorRef.current = true
        setIsStatusError(true)
        const cause = error instanceof Error ? error : new Error(String(error))
        setStatus(cause.message)
        onMeshesFailed?.(meshes, cause)
      }
    })
  }, [meshes, loadedVersion, onSurfaceLayers, onMeshesFailed])

  useEffect(() => {
    const stage = stageRef.current
    const canvas = canvasRef.current
    if (!stage || !canvas) return
    const stageElement = stage
    const canvasElement = canvas
    let frame = 0

    function resize(): void {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        const nv = nvRef.current
        if (nv) {
          resizeNiiVue(nv, canvasElement, stageElement)
        } else {
          syncCanvasSize(canvasElement, stageElement)
        }
      })
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(stageElement)
    window.addEventListener('resize', resize)

    return () => {
      window.cancelAnimationFrame(frame)
      observer.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [])

  useEffect(() => {
    const nv = nvRef.current
    if (!nv) return
    applyActiveClipPlane(nv, clipPlanes, activeClipPlaneId)
    applyClipPlanes(nv, clipPlanes)
    // Redraw to reflect the change, but don't resize the canvas — clip planes
    // move on every wheel tick, and a full resync per tick is what made wheel
    // clipping janky. The ResizeObserver effect owns actual resizes.
    nv.drawScene()
  }, [activeClipPlaneId, clipPlanes])

  // The key handler below outlives renders; read the latest cycle callback.
  const clipPlaneCycleRef = useRef(onClipPlaneCycle)
  clipPlaneCycleRef.current = onClipPlaneCycle

  // biome-ignore lint/correctness/useExhaustiveDependencies: snapRenderView touches only refs and state setters.
  useEffect(() => {
    if (!isActive || !primaryItem) return

    function onKeyDown(event: KeyboardEvent): void {
      if (isEditableTarget(event.target)) return

      if (isClipPlaneCycleKey(event)) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        clipPlaneCycleRef.current?.()
        return
      }

      const crosshairStep = crosshairStepForEvent(event)
      if (crosshairStep) {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation()
        const nv = nvRef.current
        if (nv?.moveCrosshairInVox) {
          nv.moveCrosshairInVox(...crosshairStep)
          setSnapId(null)
        }
        return
      }

      // Camera-angle snaps only make sense for the 3D render.
      if (!isRenderMode) return
      const snap = blenderSnapForEvent(event)
      if (!snap) return

      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      snapRenderView(snap)
    }

    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () =>
      window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [isActive, primaryItem, isRenderMode])

  function snapRenderView(snap: RenderViewSnap): void {
    const nv = nvRef.current
    if (!nv || !('azimuth' in nv) || !('elevation' in nv)) return

    nv.azimuth = snap.azimuth
    nv.elevation = snap.elevation
    setSnapId(snap.id)
    resizeNiiVue(nv, canvasRef.current, stageRef.current)
  }

  function clearSnapSelection(): void {
    if (snapId) setSnapId(null)
  }

  function changeViewMode(next: ViewModeId): void {
    // Only an explicit pick is remembered — bundle restores and the phone
    // default set the view without going through here.
    rememberViewMode(next)
    onViewModeChange(next)
    clearSnapSelection()
  }

  // A cue shows the tip (at most TIP_SHOWS times); using its control retires it.
  function noteTip(id: TipId, isUsed: boolean): void {
    if (visibleTip === id && !isUsed) return
    const shows = tipShowsRef.current[id] ?? readTipShows(id)
    const next = tipShowsAfter(shows, isUsed)
    tipShowsRef.current[id] = next
    if (next !== shows) writeTipShows(id, next)
    if (!isUsed && next !== shows) setVisibleTip(id)
    else if (isUsed && visibleTip === id) setVisibleTip(null)
  }

  function handleWheelCapture(event: ReactWheelEvent<HTMLDivElement>): void {
    // The lens zooms itself on the wheel (at the canvas, after this capture).
    if (isMagnifyingRef.current) return
    clearSnapSelection()
    const nv = nvRef.current
    if (!nv) return

    // 2D single-plane modes: page through slices on wheel (clinician muscle
    // memory). NiiVue's native wheel doesn't page here, so drive the crosshair's
    // through-plane voxel ourselves. Multiplanar falls through to native.
    if (!isRenderMode) {
      const isZoomWheel = event.ctrlKey || event.metaKey
      setPrimaryDragMode(nv, isZoomWheel)
      // Touch zooms by pinching, so the zoom tip is for the mouse and trackpad.
      if (!COARSE_POINTER) noteTip('zoom', isZoomWheel)
      if (isZoomWheel) noteTip('fit', false)
      // niivue zooms it (see primaryDragMode2D).
      if (isZoomWheel) return
      const step = sliceWheelStep(viewMode, event.deltaY)
      if (step && nv.moveCrosshairInVox) {
        event.preventDefault()
        event.stopPropagation()
        nv.moveCrosshairInVox(...step)
      }
      return
    }

    // NiiVue ignores clip planes in the Slices look.
    if (renderWheelMode === 'clip-plane' && !isSlicesRender) {
      // Always handle the wheel ourselves: drive the active plane's depth
      // through React state (the same value the depth slider owns) rather than
      // letting NiiVue mutate hidden internal state. That keeps React the single
      // source of truth, so re-applying clipPlanes never resets another plane.
      event.preventDefault()
      event.stopPropagation()
      const activeIndex = applyActiveClipPlane(
        nv,
        clipPlanes,
        activeClipPlaneId,
      )
      if (activeIndex < 0) return
      const active = clipPlanes.find((plane) => plane.id === activeClipPlaneId)
      if (!active) return
      const depth = clamp(
        active.depth + event.deltaY * CLIP_DEPTH_WHEEL_STEP,
        -1,
        1,
      )
      if (depth !== active.depth)
        onClipPlaneDepthChange(activeClipPlaneId, depth)
      return
    }

    event.preventDefault()
    event.stopPropagation()
    zoomRenderWithWheel(nv, event.deltaY)
  }

  // Pinch-to-zoom for the 3D render view. NiiVue rotates on single-touch drag
  // but the render *zoom* is app-owned (scaleMultiplier, wheel-only), so drive it
  // from a two-finger pinch. Capture-phase so we intercept before NiiVue's canvas
  // listeners once a pinch is under way. 2D pinch is left to NiiVue's native zoom.
  function pinchSpan(): number | null {
    const points = [...pinchPointers.current.values()]
    if (points.length < 2) return null
    return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y)
  }

  // Before niivue's pointerdown reads the drag mode. A double-click or
  // double-tap fits the 2D views again, unless a tool that takes taps is on
  // (Box only takes drags).
  function handleStagePointerDown(
    event: ReactPointerEvent<HTMLDivElement>,
  ): void {
    const nv = nvRef.current
    if (nv && !isRenderMode) {
      // Ctrl-click is a right-click on a Mac, so ⌘ is the Mac's pan key.
      setPrimaryDragMode(nv, event.metaKey || event.ctrlKey)
      const last = lastPressRef.current
      const now = event.timeStamp
      lastPressRef.current = { t: now, x: event.clientX, y: event.clientY }
      if (
        (!toolMode || toolMode === 'box') &&
        last &&
        now - last.t < DOUBLE_TAP_MS &&
        Math.hypot(event.clientX - last.x, event.clientY - last.y) <
          (event.pointerType === 'touch'
            ? DOUBLE_TAP_TOUCH_PX
            : DOUBLE_PRESS_PX)
      ) {
        lastPressRef.current = null
        nv.pan2Dxyzmm = Float32Array.from(FIT_2D)
        nv.drawScene()
        noteTip('fit', true)
      }
    }
    handlePinchDown(event)
  }

  function handlePinchDown(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.pointerType !== 'touch') return
    pinchPointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    })
    if (pinchPointers.current.size !== 2) return
    pinchDistance.current = pinchSpan()
    // niivue zooms a 2D pinch itself.
    if (!isRenderMode && !isMagnifyingRef.current) noteTip('fit', false)
  }

  function handlePinchMove(event: ReactPointerEvent<HTMLDivElement>): void {
    if (
      event.pointerType !== 'touch' ||
      !pinchPointers.current.has(event.pointerId)
    )
      return
    pinchPointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    })
    // The lens owns the pinch while Magnify is on.
    if (
      pinchPointers.current.size !== 2 ||
      !isRenderMode ||
      isMagnifyingRef.current
    )
      return
    const span = pinchSpan()
    const previous = pinchDistance.current
    if (!span || !previous) return
    event.stopPropagation()
    const nv = nvRef.current
    if (nv) zoomRenderByFactor(nv, span / previous)
    pinchDistance.current = span
  }

  function handlePinchUp(event: ReactPointerEvent<HTMLDivElement>): void {
    if (event.pointerType !== 'touch') return
    pinchPointers.current.delete(event.pointerId)
    if (pinchPointers.current.size < 2) pinchDistance.current = null
  }

  // Touch slice paging: a slider that pages the through-plane voxel in the
  // single-plane 2D modes. NiiVue's native touch moves the crosshair in-plane
  // and pinch-zooms, but has no through-plane paging (that was wheel-only), so
  // on a phone this slider is the only way to change slice.
  const sliceAxis = SLICE_AXIS_INDEX[viewMode]
  // `vox` is in the loaded volume's RAS order, which the file's shape may not be.
  const loadedDims = nvRef.current?.volumes?.[0]?.dimsRAS?.slice(1, 4)
  function slicePosition(axis: number): { value: number; max: number } {
    const dims = loadedDims ?? primaryItem?.shape
    const max = Math.max(0, (dims?.[axis] ?? 0) - 1)
    const vox = location?.vox?.[axis]
    // Number.isFinite (not typeof === 'number', which is true for NaN) — a
    // non-finite vox from a degenerate volume would otherwise become value={NaN}.
    const value = Number.isFinite(vox)
      ? clamp(Math.round(vox as number), 0, max)
      : Math.floor(max / 2)
    return { value, max }
  }
  const { value: sliceValue, max: sliceMax } = slicePosition(sliceAxis ?? 0)
  const showSliceSlider =
    sliceAxis !== undefined && !!primaryItem && sliceMax > 0

  // Which slices hold a loaded drawing layer, rescanned only on a load.
  const [layerSliceFlags, setLayerSliceFlags] = useState<Uint8Array | null>(
    null,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: rescan on a load, not on every display change that rebuilds `layers`.
  useEffect(() => {
    const nv = nvRef.current
    const dimsRAS = nv?.volumes?.[0]?.dimsRAS
    if (!nv || sliceAxis === undefined || !dimsRAS) {
      setLayerSliceFlags(null)
      return
    }
    const dims = [dimsRAS[1], dimsRAS[2], dimsRAS[3]] as const
    const flags = new Uint8Array(dims[sliceAxis])
    for (const { img, start, steps } of drawingLayerImages())
      markPaintedSlices(flags, img, dims, sliceAxis, start, steps)
    setLayerSliceFlags(flags)
  }, [sliceAxis, loadedVersion])

  // The loaded drawing layers' voxels, with each one's RAS mapping (see
  // markPaintedSlices).
  function drawingLayerImages(): {
    img: ArrayLike<number>
    start?: number
    steps?: [number, number, number]
  }[] {
    const nv = nvRef.current
    const dimsRAS = nv?.volumes?.[0]?.dimsRAS
    if (!nv || !dimsRAS) return []
    return loadedLayerIdsRef.current.flatMap((id, index) => {
      const layer = layers.find((candidate) => candidate.item.id === id)
      const volume = nv.volumes?.[index]
      if (layer?.item.derivation?.operation !== 'drawing' || !volume?.img)
        return []
      // shortcut: only drawings on the base's RAS grid (the Mac pads them to it); resample others if needed.
      if (volume.dimsRAS?.join() !== dimsRAS.join()) return []
      const { permRAS, img2RASstart, img2RASstep } = volume
      const isRAS = !permRAS || permRAS.join() === '1,2,3'
      if (isRAS || !img2RASstart || !img2RASstep) return [{ img: volume.img }]
      return [
        {
          img: volume.img,
          start: img2RASstart[0] + img2RASstart[1] + img2RASstart[2],
          steps: [img2RASstep[0], img2RASstep[1], img2RASstep[2]],
        },
      ]
    })
  }

  // A tap on a slider mark goes to the run's slice with the most ink, so a
  // drawing whose strokes cross many slices is found at its outline.
  function goToMarkedInk(slice: number): void {
    const run = sliceMarks.find(
      ([first, last]) => first <= slice && slice <= last,
    )
    const dimsRAS = nvRef.current?.volumes?.[0]?.dimsRAS
    if (!run || sliceAxis === undefined || !dimsRAS) return
    const dims = [dimsRAS[1], dimsRAS[2], dimsRAS[3]] as const
    const counts = new Uint32Array(dims[sliceAxis])
    const live = nvRef.current?.drawingVolume?.img
    const images = live
      ? [...drawingLayerImages(), { img: live }]
      : drawingLayerImages()
    for (const { img, start, steps } of images)
      countPaintedSlices(counts, img, dims, sliceAxis, run, start, steps)
    let busiest = run[0]
    for (let s = run[0]; s <= run[1]; s++)
      if (counts[s] > counts[busiest]) busiest = s
    // The press already moved the crosshair to `slice`, maybe before React's
    // `location` caught up, so step from there rather than via pageToSlice.
    const step: [number, number, number] = [0, 0, 0]
    step[sliceAxis] = busiest - slice
    if (step[sliceAxis]) nvRef.current?.moveCrosshairInVox?.(...step)
  }

  // Loaded drawing layers plus the live drawing, so a drawing made on
  // another slice (or another device) can be found on the slider.
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawingRevision and hasDrawing refresh after an edit.
  const sliceMarks = useMemo(() => {
    if (sliceAxis === undefined || !layerSliceFlags) return []
    const flags = layerSliceFlags.slice()
    for (const [first, last] of drawingSlicesRef.current?.runs(
      sliceAxis as 0 | 1 | 2,
    ) ?? []) {
      flags.fill(1, first, last + 1)
    }
    return sliceRuns(flags)
  }, [sliceAxis, layerSliceFlags, drawingRevision, hasDrawing])

  function pageToSlice(axis: number, target: number): void {
    const nv = nvRef.current
    if (!nv?.moveCrosshairInVox) return
    const { value, max } = slicePosition(axis)
    // Step from the exact (often fractional) crosshair voxel, not the rounded
    // slider value, or the move lands one slice off.
    const vox = locationRef.current?.vox?.[axis]
    const from = Number.isFinite(vox) ? (vox as number) : value
    const delta = clamp(Math.round(target), 0, max) - from
    if (Math.abs(delta) < 1e-6) return
    const step: [number, number, number] = [0, 0, 0]
    step[axis] = delta
    nv.moveCrosshairInVox(...step)
  }

  // On-screen clip-plane control (3D render): chips pick the active plane and a
  // depth slider moves it — the touch path for what was a wheel-only control.
  const enabledClipPlanes = clipPlanes.filter((plane) => plane.enabled)
  const clipIsActive = renderWheelMode === 'clip-plane'
  const activeClip = clipIsActive
    ? (enabledClipPlanes.find((plane) => plane.id === activeClipPlaneId) ??
      null)
    : null
  // The slider drives the active plane, or the first enabled one until a chip
  // is picked; dragging it makes that plane active (as clicking its chip does).
  const sliderClip = activeClip ?? enabledClipPlanes[0] ?? null
  const showClipControl =
    isRenderMode && !isSlicesRender && enabledClipPlanes.length > 0

  const stageControlsState: StageControlsState = {
    magnify: primaryItem ? isMagnifying : null,
    magnifyZoom: primaryItem && isMagnifying ? magnifyZoom : null,
    levels:
      primaryItem && subvolumeLevels
        ? { items: subvolumeLevels, value: primaryItem.id }
        : null,
    box:
      primaryItem && onBlockView
        ? { active: isBoxActive, enabled: loadedVersion > 0 }
        : null,
    viewModes: VIEW_MODES.map((mode) => ({
      id: mode.id,
      label: mode.shortLabel,
    })),
    viewMode,
    hasVolume: Boolean(primaryItem),
    look:
      isRenderMode && primaryItem
        ? {
            presets: SHADING_PRESETS.map(({ id, label }) => ({ id, label })),
            value: matchingShadingPreset(shading),
          }
        : null,
    measure:
      isRenderMode || !primaryItem
        ? null
        : {
            active: isMeasureActive,
            tools: MEASURE_TOOLS,
            tool: measureTool,
          },
    shapes: primaryItem
      ? {
          active: isShapesActive,
          tools: SHAPE_TOOLS,
          tool: shapeTool,
        }
      : null,
    draw: primaryItem
      ? {
          active: isDrawActive,
          enabled: loadedVersion > 0,
          tools: DRAW_TOOLS,
          tool: drawTool,
          hasDrawing,
          canSend: Boolean(onSendDrawing) && hasDrawing,
        }
      : null,
    canExport: isDrawActive || isShapesActive,
    palette:
      isDrawActive || isShapesActive
        ? {
            colors: DRAW_COLORS,
            penValue,
            sizes:
              isDrawActive && drawTool !== 'wand' && drawTool !== 'bucket'
                ? DRAW_SIZES.map((option) => ({
                    size: option.size,
                    name: option.shortName,
                  }))
                : [],
            brushSize,
            eraser: isDrawActive && drawTool === 'eraser',
          }
        : null,
    wand:
      isDrawActive && drawTool === 'wand'
        ? { tolerance: wandTolerance, volume: wandVolume }
        : null,
    slice: showSliceSlider
      ? {
          label: currentViewLabel.replace(/ slice$/, ''),
          value: sliceValue,
          max: sliceMax,
          marks: sliceMarks,
        }
      : null,
    planes:
      isSlicesRender && primaryItem
        ? [
            { axis: 2, label: 'Axial' },
            { axis: 1, label: 'Coronal' },
            { axis: 0, label: 'Sagittal' },
          ].map((plane) => ({ ...plane, ...slicePosition(plane.axis) }))
        : null,
    clip: showClipControl
      ? {
          planes: enabledClipPlanes.map((plane) => ({
            id: plane.id,
            label: plane.label,
          })),
          activeId: activeClip?.id ?? null,
          slider: sliderClip
            ? {
                id: sliderClip.id,
                label: sliderClip.label,
                depth: sliderClip.depth,
              }
            : null,
        }
      : null,
  }
  const stageControlsActions: StageControlsActions = {
    viewMode: (id) => {
      const mode = VIEW_MODES.find((candidate) => candidate.id === id)
      if (mode) changeViewMode(mode.id)
    },
    look: (id) => {
      const preset = SHADING_PRESETS.find((candidate) => candidate.id === id)
      if (preset) onShadingChange(preset.shading)
    },
    magnify: () => setIsMagnifying((on) => !on),
    level: (id) => onSubvolumeLevel?.(id),
    magnifyZoom: (zoom) => {
      const lens = magnifierRef.current
      if (!lens) return
      lens.zoom = zoom
      nvRef.current?.drawScene()
    },
    box: () => toggleMode('box'),
    cutOutBox,
    measure: () => toggleMode('measure'),
    measureTool: setMeasureTool,
    clearMeasurements: () => clearAnnotationGroup('measure'),
    shapes: () => toggleMode('shapes'),
    shapeTool: setShapeTool,
    shapeUndo: () => nvRef.current?.annotationUndo?.(),
    shapeRedo: () => nvRef.current?.annotationRedo?.(),
    clearShapes: () => clearAnnotationGroup('shape'),
    draw: () => toggleMode('draw'),
    drawTool: (id) => {
      const tool = DRAW_TOOLS.find((candidate) => candidate.id === id)
      if (tool) setDrawTool(tool.id)
    },
    undo: undoDrawing,
    clearDrawing,
    send: () => void sendDrawing(),
    exportSVG: () => void exportSVG().catch(console.error),
    importSVG: () => void importSVG(),
    saveMask: () => void saveMask().catch(console.error),
    loadMask: () => void loadMask(),
    interpolate: interpolateDrawing,
    trace: traceDrawing,
    // A colour picks the pen back up from the eraser, keeping fill or wand.
    pen: (value) => {
      setPenValue(value)
      setDrawTool((current) => (current === 'eraser' ? 'pen' : current))
    },
    brush: setBrushSize,
    wandTolerance: setWandTolerance,
    wandVolume: setWandVolume,
    slice: (index) => {
      if (sliceAxis !== undefined) pageToSlice(sliceAxis, index)
    },
    planeSlice: pageToSlice,
    sliceMarkTap: goToMarkedInk,
    clipPlane: (id) => onClipPlaneActivate?.(id),
    clipDepth: (id, depth) => {
      // Dragging the slider makes its plane active, as clicking its chip does.
      if (!activeClip) onClipPlaneActivate?.(id)
      onClipPlaneDepthChange(id, depth)
    },
  }
  stageControlsInputRef.current = {
    state: stageControlsState,
    actions: stageControlsActions,
  }
  if (snapshotRef) {
    snapshotRef.current = () => {
      const nv = nvRef.current
      const annotations = new Map(keptWorkRef.current.annotations)
      if (nv?.volumes?.length && primaryItem && !isAttachingRef.current) {
        annotations.set(fileKey(primaryItem), nv.getAnnotationsJSON?.() ?? '[]')
      }
      return {
        annotations: Object.fromEntries(
          [...annotations].map(([id, json]) => [id, JSON.parse(json)]),
        ),
        document:
          nv && !isAttachingRef.current
            ? documentOf(nv, loadedLayerIdsRef.current)
            : null,
        liveLayer: (layer) => {
          const auto = surfaceAutosRef.current.get(layer.id)
          for (const mesh of loadedMeshesRef.current) {
            const shown = mesh.layers ?? []
            // By identity: a change not drawn yet is newer than the viewer.
            const index = shown.indexOf(layer)
            if (index < 0) continue
            const drawn =
              nv?.meshes?.[drawnMeshIndex(nv, mesh.id)]?.layers ?? []
            const live = drawn[drawnIndex(drawn, shown, index)]
            if (auto && live) return layerAsDrawn(layer, auto, live)
          }
          return layer
        },
        meshId: (index) => {
          const mesh = nvRef.current?.meshes?.[index]
          return mesh && ownMeshIds.get(mesh)
        },
        meshIndex: async (id) => {
          await meshSyncRef.current
          return nvRef.current ? drawnMeshIndex(nvRef.current, id) : -1
        },
        hasAgentMeshes: () =>
          isMeshOnly && nvRef.current !== null && hasUnownedMesh(nvRef.current),
        controls: stageControlHint(stageControlsState),
        // A view still restoring has the last view's drawing on screen.
        drawing:
          nv && (hasDrawing || pendingViewRef.current)
            ? async () => {
                await restoringRef.current
                if (!nv.drawingVolume) return null
                const bytes = await nv.saveDrawing?.('')
                return bytes instanceof Uint8Array ? bytes : null
              }
            : null,
        thumbnail: () => canvasThumbnail(nv),
      }
    }
  }
  // Turning Magnify off hides a lens still showing under the pointer.
  useEffect(() => {
    if (!isMagnifying) magnifierRef.current?.pointerMove(-1, -1)
  }, [isMagnifying])
  // A Mac trackpad pinch reaches WKWebView as Safari gesture events, not as a
  // ctrl+wheel: replay each 10% of it as one zoom-wheel notch. Touch screens
  // pinch through niivue's pointers instead.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || COARSE_POINTER) return
    let notchScale = 1
    const onGesture = (event: Event): void => {
      event.preventDefault()
      const gesture = event as Event & {
        scale: number
        clientX: number
        clientY: number
      }
      if (event.type === 'gesturestart') notchScale = 1
      const ratio = gesture.scale / notchScale
      if (Math.abs(Math.log(ratio)) < Math.log(1.1)) return
      notchScale = gesture.scale
      canvasRef.current?.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          metaKey: true,
          // A 2D zoom reads only the sign; the 3D render zooms 0.1 a notch.
          deltaY: ratio > 1 ? -100 : 100,
          clientX: gesture.clientX,
          clientY: gesture.clientY,
        }),
      )
    }
    for (const type of ['gesturestart', 'gesturechange'])
      stage.addEventListener(type, onGesture)
    return () => {
      for (const type of ['gesturestart', 'gesturechange'])
        stage.removeEventListener(type, onGesture)
    }
  }, [])
  useEffect(() => {
    if (!visibleTip) return
    const timer = window.setTimeout(() => setVisibleTip(null), TIP_MS)
    return () => window.clearTimeout(timer)
  }, [visibleTip])

  // Every render: the controls skip a redraw when nothing they show changed.
  useEffect(() => {
    const input = stageControlsInputRef.current
    if (input) stageControlsRef.current?.update(input.state, input.actions)
  })

  return (
    <div
      className="nv-render-stage"
      onPointerDown={clearSnapSelection}
      onPointerDownCapture={handleStagePointerDown}
      onPointerMoveCapture={handlePinchMove}
      onPointerUpCapture={handlePinchUp}
      onPointerCancelCapture={handlePinchUp}
      onWheelCapture={handleWheelCapture}
      ref={stageRef}
    >
      <canvas
        key={backend}
        ref={canvasRef}
        role="img"
        aria-label={
          primaryItem
            ? `${currentViewLabel} of ${primaryItem.label}`
            : 'NiiVue viewer — no volume selected'
        }
      />
      <StageControlsMirror
        actions={stageControlsActions}
        state={stageControlsState}
      />
      {shapeMenu ? (
        <ShapeLabelMenu
          key={shapeMenu.id}
          x={shapeMenu.x}
          y={shapeMenu.y}
          text={shapeMenu.text}
          area={shapeMenu.area}
          isText={shapeMenu.isText}
          colors={shapeMenu.isText ? DRAW_COLORS : undefined}
          label={shapeMenu.label}
          textScale={shapeMenu.isText ? shapeMenu.textScale : undefined}
          onRestyle={restyleText}
          onSave={saveShapeLabel}
          onClose={closeShapeMenu}
        />
      ) : null}
      {visibleTip && !isStatusError ? (
        <div className="nv-render-status" role="status">
          {TIP_TEXT[visibleTip]}
        </div>
      ) : null}
      {isStatusError ? (
        <div className="nv-render-status is-error" role="alert">
          {status}
        </div>
      ) : null}
    </div>
  )
}

function meshDisplay(mesh: MeshLayer): NiiVueMeshDisplay {
  return {
    color: [...mesh.color, 1],
    opacity: mesh.opacity,
    visible: mesh.visible,
  }
}

// NeuroVue's id for each NiiVue mesh it loaded; an agent can load its own, and
// rename any. NiiVue edits a mesh in place, so the object stays the key.
const ownMeshIds = new WeakMap<object, string>()

function hasUnownedMesh(nv: NiiVueLike): boolean {
  return nv.meshes?.some((mesh) => !ownMeshIds.has(mesh)) ?? false
}

function drawnMeshIndex(nv: NiiVueLike, id: string): number {
  return nv.meshes?.findIndex((mesh) => ownMeshIds.get(mesh) === id) ?? -1
}

// Bring NiiVue's meshes in line with `meshes` and return them as loaded, their
// layers still to sync. Only NeuroVue's own are touched: an agent's stay where
// they are, so ours are found by id, not position. One NiiVue can't display is
// left out and its error put in `failed`.
export async function syncMeshes(
  nv: NiiVueLike,
  meshes: readonly MeshLayer[],
  loaded: readonly MeshLayer[],
  failed: Record<string, unknown>,
): Promise<MeshLayer[]> {
  const isIn = (list: readonly MeshLayer[], id: string) =>
    list.some((mesh) => mesh.id === id)
  for (const drawn of [...(nv.meshes ?? [])]) {
    const id = ownMeshIds.get(drawn)
    // One a failed sync left drawn isn't in `loaded`: its state is unknown.
    if (!id || (isIn(meshes, id) && isIn(loaded, id))) continue
    await nv.removeMesh?.(drawnMeshIndex(nv, id))
  }
  const shown: MeshLayer[] = []
  for (const mesh of meshes) {
    const was = loaded.find(({ id }) => id === mesh.id)
    const index = drawnMeshIndex(nv, mesh.id)
    if (was && index >= 0) {
      // NiiVue uploads a mesh again for each color it is given.
      if (
        mesh.color !== was.color ||
        mesh.opacity !== was.opacity ||
        mesh.visible !== was.visible
      )
        await nv.setMesh?.(index, meshDisplay(mesh))
      shown.push(was)
      continue
    }
    const before = new Set<object>(nv.meshes)
    try {
      const url = await meshSource(mesh)
      await nv.addMesh?.({
        url,
        name: mesh.name,
        ...meshDisplay(mesh),
      })
      // An agent may have loaded one meanwhile, maybe by the same name, but
      // from an address: only ours has a bare file name as its url.
      const added = nv.meshes?.find(
        (drawn) => !before.has(drawn) && drawn.url === url.name,
      )
      if (!added) throw new Error('it was replaced while loading')
      ownMeshIds.set(added, mesh.id)
    } catch (error) {
      failed[mesh.id] = new Error(
        `Couldn't display ${mesh.name}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      )
      continue
    }
    // NiiVue drops `visible` when it loads a mesh, so hide it afterwards.
    if (!mesh.visible)
      await nv.setMesh?.(drawnMeshIndex(nv, mesh.id), meshDisplay(mesh))
    shown.push({ ...mesh, layers: [] })
  }
  return shown
}

// Bring one mesh's layers in line and return the mesh as loaded. New layers go
// in `added` with their automatic look; one that doesn't fit the surface is
// left out and its error reported there.
async function syncLayers(
  nv: NiiVueLike,
  mesh: MeshLayer,
  loaded: MeshLayer,
  autos: Map<string, SurfaceLayerAuto>,
  added: Record<string, SurfaceLayerAuto | Error>,
): Promise<MeshLayer> {
  const wanted = mesh.layers ?? []
  const shown = [...(loaded.layers ?? [])]
  // Looked up each time: an agent's meshes come and go between ours.
  const meshAt = () => drawnMeshIndex(nv, mesh.id)
  const drawn = () => nv.meshes?.[meshAt()]?.layers ?? []
  for (let index = shown.length - 1; index >= 0; index--) {
    if (wanted.some((layer) => layer.id === shown[index].id)) continue
    const at = drawnIndex(drawn(), shown, index)
    if (at >= 0) await nv.removeMeshLayer?.(meshAt(), at)
    autos.delete(shown[index].id)
    shown.splice(index, 1)
  }
  for (const layer of wanted) {
    let index = shown.findIndex((candidate) => candidate.id === layer.id)
    if (shown[index] === layer) continue
    if (index < 0) {
      index = shown.length
      try {
        await nv.addMeshLayer?.(meshAt(), {
          url: await layerSource(layer),
          name: layer.name,
          opacity: 0,
        })
        const target = nv.meshes?.[meshAt()]
        const at = drawnIndex(drawn(), [...shown, layer], index)
        const values = drawn()[at]?.values
        if (!values) throw new Error('it has no values')
        const vertices = (target?.positions?.length ?? 0) / 3
        // NiiVue only warns about a map made for another surface.
        if (values.length < vertices || values.length % vertices !== 0) {
          await nv.removeMeshLayer?.(meshAt(), at)
          throw new Error(
            `it has ${values.length} values and the surface has ${vertices} vertices`,
          )
        }
        const auto = autoLayer(
          layer.name,
          values.subarray(0, vertices),
          drawn()[at].colormapLabel,
        )
        autos.set(layer.id, auto)
        added[layer.id] = auto
      } catch (error) {
        added[layer.id] = new Error(
          `Couldn't put ${layer.name} on ${mesh.name}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        )
        continue
      }
    }
    shown[index] = layer
    const auto = autos.get(layer.id)
    const at = drawnIndex(drawn(), shown, index)
    if (auto && at >= 0)
      await nv.setMeshLayerProperty?.(meshAt(), at, layerDisplay(layer, auto))
  }
  return { ...mesh, layers: shown }
}

export async function loadNiiVue(backend: Backend): Promise<LoadedNiiVue> {
  if (backend === 'webgpu') {
    try {
      return toLoadedNiiVue(await import('@niivue/niivue/webgpu'))
    } catch {
      return toLoadedNiiVue(await import('@niivue/niivue'))
    }
  }

  try {
    return toLoadedNiiVue(await import('@niivue/niivue/webgl2'))
  } catch {
    return toLoadedNiiVue(await import('@niivue/niivue'))
  }
}

// Pull the constructor and the `chunkVolumeGrid` util out of a backend module.
// `chunkVolumeGrid` is re-exported from every entrypoint; casting through
// unknown keeps the structural `NiiVueLike`/opaque-plan types decoupled from
// niivue's concrete signatures.
function toLoadedNiiVue(module: {
  default: unknown
  chunkVolumeGrid?: unknown
}): LoadedNiiVue {
  return {
    NiiVue: module.default as NiiVueConstructor,
    chunkVolumeGrid: module.chunkVolumeGrid as unknown as ChunkVolumeGridFn,
  }
}

// Per-brick gradient halo matching the renderer, so exploded faces stay
// seam-free (see niivue's vox.draw.explode reference).
const BLOCK_HALO: [number, number, number] = [3, 3, 3]
// Per-brick texture-size ceiling. NeuroVue renders coarse volumes (preview LODs /
// downsampled MNI), so a fixed 4096 realizes the requested grid exactly without
// forcing extra subdivision; a volume whose bricks would exceed it stays untiled.
const BLOCK_DEVICE_LIMIT = 4096

// (Re)tile or clear every loaded volume, then rebuild GPU textures once.
// Idempotent: derives each plan from scratch, so a grid of 1 drops the plan and
// reverts the volume to niivue's single-texture path. Also seeds chunkExplode
// from the current settings so a freshly tiled volume shows the right spacing.
async function applyBlockTiling(
  nv: NiiVueLike,
  chunkVolumeGrid: ChunkVolumeGridFn,
  blocks: BlockSettings,
): Promise<void> {
  const volumes = nv.volumes
  if (!volumes || volumes.length === 0) return

  const tiled = blocksAreTiled(blocks)
  let changed = false

  for (const volume of volumes) {
    if (!tiled) {
      if (volume.chunkPlan !== undefined) {
        volume.chunkPlan = undefined
        changed = true
      }
      volume.chunkExplode = { enabled: false }
      continue
    }

    const dims = blockVolumeDims(volume.dimsRAS)
    if (!dims) continue
    // Never request more bricks than the volume has voxels on an axis.
    const grid: [number, number, number] = [
      Math.min(blocks.grid, dims[0]),
      Math.min(blocks.grid, dims[1]),
      Math.min(blocks.grid, dims[2]),
    ]
    try {
      volume.chunkPlan = chunkVolumeGrid(
        dims,
        grid,
        BLOCK_DEVICE_LIMIT,
        BLOCK_HALO,
      )
      changed = true
    } catch {
      // Bricks would exceed the device limit — leave this volume untiled rather
      // than throwing; the rest of the stack still tiles.
      continue
    }
    volume.chunkExplode = explodeFor(blocks)
  }

  if (changed) await nv.updateGLVolume?.()
}

// Apply only the draw-time spacing (no texture rebuild). Untiled volumes get an
// explicit "off" so a stale spacing never lingers.
function applyBlockExplode(nv: NiiVueLike, blocks: BlockSettings): void {
  const volumes = nv.volumes
  if (!volumes) return
  const explode = blocksAreTiled(blocks)
    ? explodeFor(blocks)
    : { enabled: false }
  for (const volume of volumes) {
    if (!blocksAreTiled(blocks) && volume.chunkPlan === undefined) continue
    volume.chunkExplode = explode
  }
}

// Two taps on the same brick this close together view it on its own.
const DOUBLE_TAP_MS = 400

// Outline `selection`'s brick where the render draws it and dim the other
// bricks of the base volume; null (or an untiled volume) clears both.
function applyBlockHighlight(
  nv: NiiVueLike,
  selection: BlockSelection | null,
): void {
  const base = nv.volumes?.[0]
  const brickCount =
    (base?.chunkPlan as { chunks?: unknown[] } | undefined)?.chunks?.length ?? 0
  const corners =
    selection && brickCount > 0 ? nv.chunkBrickCornersAt?.(selection.mm) : null
  const index =
    selection && corners ? (nv.chunkBrickIndexAt?.(selection.mm) ?? -1) : -1
  if ('focusBox' in nv || corners) {
    nv.focusBox = corners
      ? { ...boundingBox(corners), color: [1, 0.75, 0.1, 1], thickness: 2 }
      : null
  }
  if (brickCount === 0) return
  try {
    nv.setVolumeBrickOpacity?.(
      0,
      index >= 0 ? focusBrickOpacity(brickCount, index) : null,
    )
  } catch {
    // An unchunked volume refuses per-brick opacity; nothing to dim.
  }
}

// chunkExplode value for the current settings: on (with uniform scale) only when
// tiled and spread past the compact 1.0; off otherwise.
function explodeFor(blocks: BlockSettings): NiiVueChunkExplode {
  const on = blocksAreTiled(blocks) && blocks.explode > 1.001
  return on
    ? { enabled: true, scale: [blocks.explode, blocks.explode, blocks.explode] }
    : { enabled: false }
}

// [x, y, z] voxel dims from a volume's RAS dims ([n, x, y, z]); null if absent
// or degenerate.
function blockVolumeDims(
  dimsRAS: number[] | undefined,
): [number, number, number] | null {
  if (!dimsRAS || dimsRAS.length < 4) return null
  const x = dimsRAS[1]
  const y = dimsRAS[2]
  const z = dimsRAS[3]
  if (![x, y, z].every((n) => Number.isInteger(n) && n >= 1)) return null
  return [x, y, z]
}

// Intensity-window / threshold options for a setVolume call. An explicit
// per-layer window (Min/Max for a base, Threshold/Max for an overlay) always
// wins. With none set:
//   - statistical overlays default to a threshold at HALF the robust max, with
//     contrast saturating at the robust max. Half the 98th-percentile sits above
//     the near-zero noise (so the background stays transparent — no colour wash)
//     but is gentle enough to show moderate activation, not just the top ~2%.
//   - base layers restore NiiVue's robust auto range, so clearing the window
//     reverts the render.
//   - atlas/label layers get no window at all: they render through a discrete
//     label colormap, and clamping to a robust intensity range would drop the
//     label indices outside 2nd–98th percentile (parcels vanish / miscolor).
// Returns no keys when the volume's stats aren't available yet (still loading).
export function windowOptionForLayer(
  layer: NiivueRenderLayer,
  volume: { robustMin?: number; robustMax?: number } | undefined,
): { calMin?: number; calMax?: number } {
  if (layer.calMin !== undefined && layer.calMax !== undefined) {
    return { calMin: layer.calMin, calMax: layer.calMax }
  }
  if (!volume || layer.isAtlas) return {}
  const { robustMin, robustMax } = volume
  if (
    layer.kind === 'overlay' &&
    !layer.isAtlas &&
    Number.isFinite(robustMax) &&
    (robustMax as number) > 0
  ) {
    const max = robustMax as number
    return { calMin: max * 0.5, calMax: max }
  }
  if (Number.isFinite(robustMin) && Number.isFinite(robustMax)) {
    return { calMin: robustMin, calMax: robustMax }
  }
  return {}
}

function blenderSnapForEvent(event: KeyboardEvent): RenderViewSnap | null {
  if (event.altKey || event.metaKey || event.shiftKey) return null

  const snap = BLENDER_RENDER_VIEW_SNAPS[event.code]
  if (!snap) return null

  return event.ctrlKey ? snap.reverse : snap.normal
}

function isClipPlaneCycleKey(event: KeyboardEvent): boolean {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey)
    return false
  return event.key.toLowerCase() === 'c'
}

function crosshairStepForEvent(event: KeyboardEvent): VoxelStep | null {
  if (event.altKey || event.metaKey || event.shiftKey) return null

  const key = event.key.toLowerCase()
  if (event.ctrlKey) {
    if (key === 'u') return [0, 0, 1]
    if (key === 'd') return [0, 0, -1]
    return null
  }

  if (key === 'h') return [-1, 0, 0]
  if (key === 'l') return [1, 0, 0]
  if (key === 'j') return [0, -1, 0]
  if (key === 'k') return [0, 1, 0]
  return null
}

type TipId = 'zoom' | 'fit'
const TIP_MS = 3000
const ZOOM_MODIFIER = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl'
const TIP_TEXT: Record<TipId, string> = {
  zoom: `Hold ${ZOOM_MODIFIER} and scroll to zoom`,
  fit: `Drag to pan, double-${COARSE_POINTER ? 'tap' : 'click'} to fit`,
}

function readTipShows(id: TipId): number {
  try {
    return (
      Number(window.localStorage.getItem(`neurovue.tipShows.${id}.v1`)) || 0
    )
  } catch {
    return 0
  }
}

function writeTipShows(id: TipId, shows: number): void {
  try {
    window.localStorage.setItem(`neurovue.tipShows.${id}.v1`, String(shows))
  } catch {
    // localStorage may be disabled — the tip just shows again next launch.
  }
}

const DOUBLE_PRESS_PX = 12
// A fingertip lands well off its first spot; about a 44 pt target.
const DOUBLE_TAP_TOUCH_PX = 40

function setPrimaryDragMode(nv: NiiVueLike, isModified: boolean): void {
  const mode = primaryDragMode2D(nv.pan2Dxyzmm?.[3] ?? 1, isModified)
  // The setter emits a change event; skip it when nothing changes.
  if (nv.primaryDragMode !== mode) nv.primaryDragMode = mode
}

// Mouse-wheel slice paging for the single-plane 2D modes. The displayed slice
// follows the crosshair's through-plane voxel, so stepping that axis pages by
// one slice. Scroll down advances the through-plane voxel (wheel-down = next);
// which anatomical direction that is depends on the volume's orientation.
// Multiplanar/render return null (the wheel keeps its zoom / native behaviour).
function sliceWheelStep(
  viewMode: ViewModeId,
  deltaY: number,
): VoxelStep | null {
  if (deltaY === 0) return null
  const direction = deltaY > 0 ? 1 : -1
  switch (viewMode) {
    case 'axial':
      return [0, 0, direction]
    case 'coronal':
      return [0, direction, 0]
    case 'sagittal':
      return [direction, 0, 0]
    default:
      return null
  }
}

// Through-plane voxel axis (index into `vox`/`shape`) for each single-plane 2D
// mode — the axis the slice slider pages along.
const SLICE_AXIS_INDEX: Partial<Record<ViewModeId, number>> = {
  axial: 2,
  coronal: 1,
  sagittal: 0,
}

async function loadRenderVolumeLods({
  layers,
  labelColormaps,
  nv,
  clipPlanes,
  canvas,
  stage,
  prefetch,
  isCancelled,
  setStatus,
}: {
  layers: NiivueRenderLayer[]
  labelColormaps: Record<string, string>
  nv: NiiVueLike
  clipPlanes: ClipPlane[]
  canvas: HTMLCanvasElement
  stage: HTMLDivElement | null
  prefetch: VolumePrefetch | null
  isCancelled: () => boolean
  setStatus: (status: string) => void
}): Promise<void> {
  const primaryLayer = layers[0]
  if (!primaryLayer) return
  const stackLevels = layers.map((layer) => ({
    layer,
    levels: renderVolumeLevels(layer.item),
  }))
  const levels = stackLevels[0].levels
  let loadedLevel: RenderVolumeLevel | null = null
  let lastError: unknown = null

  for (const [index, level] of levels.entries()) {
    if (isCancelled()) return

    if (loadedLevel) {
      setStatus(
        `${layerStackLabel(layers)} refining to L${level.level} (${renderLevelShape(level)}).`,
      )
      await waitForIdle()
      if (isCancelled()) return
    }

    const volumes = await Promise.all(
      stackLevels.map(async ({ layer, levels: layerLevels }, layerIndex) => {
        // Counted from the finest, so every layer ends at full resolution.
        const layerLevel =
          layerLevels[Math.max(0, layerLevels.length - levels.length + index)]
        let source: string | File = layerLevel.url
        if (layerIndex === 0 && prefetch && prefetch.url === layerLevel.url) {
          try {
            source = await prefetch.file
          } catch {
            // Prefetch failed (e.g. aborted or network error); fall back to the URL
            // so NiiVue fetches it itself and surfaces any real error below.
            source = layerLevel.url
          }
        }
        return {
          url: source,
          name: `${layer.item.label} L${layerLevel.level}`,
          colormap: labelColormaps[layer.item.id] ?? layer.colormap,
          colormapNegative: layer.colormapNegative ?? '',
          opacity: layer.opacity,
          isColorbarVisible: layerIndex === 0,
          // The drawing's pens are not regions, and a FreeSurfer segmentation
          // has over 100: the readout names the one at the crosshair.
          isLegendVisible:
            layer.item.derivation?.operation !== 'drawing' &&
            layer.item.intentName !== 'freesurfer',
          ...(layer.calMin !== undefined ? { calMin: layer.calMin } : {}),
          ...(layer.calMax !== undefined ? { calMax: layer.calMax } : {}),
        }
      }),
    )
    if (isCancelled()) return

    try {
      await nv.loadVolumes(volumes)
    } catch (error) {
      lastError = error
      if (!loadedLevel) {
        if (!isCancelled()) {
          setStatus(
            `${primaryLayer.item.label} L${level.level} failed; trying finer volume.`,
          )
        }
        continue
      }

      if (!isCancelled()) {
        setStatus(
          `${primaryLayer.item.label} stayed at L${loadedLevel.level}; L${level.level} refinement failed.`,
        )
      }
      return
    }
    if (isCancelled()) return
    // A new viewer starts at its own crosshair; report it so the slice slider
    // and readout don't keep the previous viewer's location.
    nv.createOnLocationChange?.()

    loadedLevel = level
    applyClipPlanes(nv, clipPlanes)
    resizeNiiVue(nv, canvas, stage)

    if (index === 0 && levels.length > 1) {
      setStatus(
        `${layerStackLabel(layers)} visible at L${level.level} (${renderLevelShape(level)}).`,
      )
    } else if (index === levels.length - 1) {
      setStatus(
        `${layerStackLabel(layers)} ready at L${level.level} (${renderLevelShape(level)}).`,
      )
    }
  }

  if (!loadedLevel && lastError) {
    throw lastError
  }
}

async function fetchVolumeFile(
  url: string,
  signal: AbortSignal,
): Promise<File> {
  // Default HTTP caching: volume URLs carry a per-dataset, per-file-version
  // token, so a cached response can never belong to a different file.
  const init: RequestInit & { priority?: 'high' | 'low' | 'auto' } = {
    signal,
    priority: 'high',
  }
  const response = await fetch(url, init)
  if (!response.ok) {
    throw new Error(`Volume request failed with HTTP ${response.status}.`)
  }
  const buffer = await response.arrayBuffer()
  // Preserve the URL's basename so NiiVue's extension-based format detection
  // (getFileExt reads File.name) behaves exactly as it would for the URL.
  return new File([buffer], volumeFileName(url))
}

function volumeFileName(url: string): string {
  try {
    const path = new URL(url, window.location.href).pathname
    const base = path.slice(path.lastIndexOf('/') + 1)
    return base || 'volume.nii.gz'
  } catch {
    return 'volume.nii.gz'
  }
}

async function resolveAtlasColorMaps(
  layers: NiivueRenderLayer[],
): Promise<Array<ColorMap | null>> {
  return Promise.all(
    layers.map((layer) => {
      if (layer.item.derivation?.operation === 'drawing') {
        return Promise.resolve(DRAW_LABEL_COLORMAP)
      }
      if (!layer.isAtlas) return Promise.resolve(null)
      return atlasColorMapForItem(layer.item).catch(() => null)
    }),
  )
}

function atlasColorMapForItem(item: DesktopItem): Promise<ColorMap | null> {
  const cacheKey = `${item.id}:${item.metadata}`
  const cached = atlasColorMapCache.get(cacheKey)
  if (cached) return cached

  const pending = fetchVolumeMetadata(item).then(extractAtlasColorMap)
  atlasColorMapCache.set(cacheKey, pending)
  // Cache successes only: a transient failure must not disable labels until reload.
  pending.catch(() => atlasColorMapCache.delete(cacheKey))
  return pending
}

function extractAtlasColorMap(metadata: VolumeMetadata): ColorMap | null {
  const direct = normalizeLabelColorMap(metadata as unknown as JsonValue)
  if (direct) return direct

  for (const sidecar of metadata.sidecars ?? []) {
    const colorMap = normalizeLabelColorMap(sidecar.metadata)
    if (colorMap) return colorMap
  }

  return null
}

// A layer's label colormap (a drawing's pens, an atlas's sidecar LUT),
// registered with NiiVue under a name of its own: NiiVue picks a label
// colormap by name, like any other. Keyed by item id; a layer without one keeps
// its own colormap.
async function registerLabelColormaps(
  nv: NiiVueLike,
  layers: NiivueRenderLayer[],
): Promise<Record<string, string>> {
  const colorMaps = await resolveAtlasColorMaps(layers)
  const names: Record<string, string> = {}
  for (const [index, colorMap] of colorMaps.entries()) {
    if (!colorMap || !nv.addColormap) continue
    const { id } = layers[index].item
    try {
      // A `labels` array, even an empty one, makes it a label table.
      names[id] = nv.addColormap(`neurovue-labels-${id}`, {
        ...colorMap,
        labels: colorMap.labels ?? [],
      })
    } catch {
      // A malformed LUT leaves the layer on its own colormap.
    }
  }
  return names
}

function normalizeLabelColorMap(value: JsonValue): ColorMap | null {
  if (!isJsonObject(value)) return null
  const R = numericJsonArray(value.R)
  const G = numericJsonArray(value.G)
  const B = numericJsonArray(value.B)
  if (
    !R ||
    !G ||
    !B ||
    R.length === 0 ||
    G.length !== R.length ||
    B.length !== R.length
  ) {
    return null
  }

  const A = numericJsonArray(value.A)
  if (A && A.length !== R.length) return null
  const I = numericJsonArray(value.I)
  if (I && I.length !== R.length) return null

  const labels = stringJsonArray(value.labels)
  const colorMap: Partial<ColorMap> & Pick<ColorMap, 'R' | 'G' | 'B'> = {
    R,
    G,
    B,
  }
  if (A) colorMap.A = A
  if (I) colorMap.I = I
  if (labels) colorMap.labels = labels
  return colorMap as ColorMap
}

function numericJsonArray(value: JsonValue | undefined): number[] | null {
  if (!Array.isArray(value)) return null
  const numbers = value.map((entry) =>
    typeof entry === 'number' ? entry : Number(entry),
  )
  return numbers.every(Number.isFinite) ? numbers : null
}

function stringJsonArray(value: JsonValue | undefined): string[] | null {
  if (!Array.isArray(value)) return null
  return value.map((entry) =>
    typeof entry === 'string' ? entry : String(entry),
  )
}

function isJsonObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function layerLoadSignature(layer: NiivueRenderLayer): string {
  const levels = layer.item.levels
    .map((level) => `${level.level}:${level.raw ?? ''}`)
    .join(',')
  return `${layer.kind}:${layer.isAtlas ? 'atlas' : 'volume'}:${layer.item.id}:${layer.item.metadata}:${levels}`
}

export function styleAnnotations(nv: NiiVueLike, dpr: number): void {
  // Overlapping shapes stay separate, as drawn.
  nv.annotationMergedGroups = []
  // Areas come from the outline itself, not a count of the voxels inside it.
  nv.annotationAreaIsGeometric = true
  // NeuroVue's ruler look: hairline ticks every mm, text along the line, sized in CSS px.
  nv.rulerTickWidth = 1
  nv.rulerTickLength = 6 * dpr
  nv.rulerTickGap = 0
  nv.rulerLabelStyle = 'along'
  nv.rulerFontSize = LABEL_SIZE
}

/** NiiVue copies the voxels before saveDrawing yields, so the viewer can be
 *  destroyed right after this call. */
async function keepDrawing(nv: NiiVueLike): Promise<File | null> {
  try {
    const bytes = await nv.saveDrawing?.('')
    return bytes instanceof Uint8Array
      ? new File([await gzip(bytes)], 'drawing.nii.gz')
      : null
  } catch {
    return null
  }
}

function layerStackLabel(layers: NiivueRenderLayer[]): string {
  const primary = layers[0]?.item.label ?? 'volume'
  const extras = Math.max(layers.length - 1, 0)
  return extras > 0
    ? `${primary} + ${extras} layer${extras === 1 ? '' : 's'}`
    : primary
}

export function renderVolumeLevels(item: DesktopItem): RenderVolumeLevel[] {
  const levels = item.levels
    .filter((level) => level.raw)
    .map((level) => ({
      level: level.level,
      url: level.raw as string,
      shape: level.shape,
    }))
    .sort((left, right) => right.level - left.level)

  if (levels.length > 0) return levels

  return [
    {
      level: 0,
      url: rawVolumeUrl(item),
      shape: item.shape,
    },
  ]
}

function renderLevelShape(level: RenderVolumeLevel): string {
  return level.shape?.join(' x ') ?? 'volume'
}

function waitForIdle(): Promise<void> {
  return new Promise((resolve) => {
    if ('requestIdleCallback' in window) {
      window.requestIdleCallback(() => resolve(), { timeout: 600 })
      return
    }

    setTimeout(resolve, 80)
  })
}

function applyClipPlanes(nv: NiiVueLike, clipPlanes: ClipPlane[]): void {
  const planes = clipPlanes
    .filter((plane) => plane.enabled)
    .map((plane) => [plane.depth, plane.azimuth, plane.elevation])

  if (nv.setClipPlanes) {
    nv.setClipPlanes(planes)
    return
  }

  if (nv.setClipPlane) {
    nv.setClipPlane(planes[0] ?? [2, 0, 0])
  }
}

function applyActiveClipPlane(
  nv: NiiVueLike,
  clipPlanes: ClipPlane[],
  activeClipPlaneId: string,
): number {
  const activeIndex = clipPlanes
    .filter((plane) => plane.enabled)
    .findIndex((plane) => plane.id === activeClipPlaneId)

  if (activeIndex >= 0) {
    nv.activeClipPlaneIndex = activeIndex
  }

  return activeIndex
}

function zoomRenderWithWheel(nv: NiiVueLike, deltaY: number): void {
  const scene = nv.model?.scene
  if (!scene) return

  const current =
    typeof scene.scaleMultiplier === 'number' ? scene.scaleMultiplier : 1
  scene.scaleMultiplier = clamp(current + deltaY * 0.001, 0.5, 2)
  nv.drawScene()
}

// Multiply the render zoom by `factor` (from a pinch ratio), same clamp/target
// as the wheel path so touch and wheel converge on one zoom control.
function zoomRenderByFactor(nv: NiiVueLike, factor: number): void {
  const scene = nv.model?.scene
  if (!scene || !Number.isFinite(factor) || factor <= 0) return

  const current =
    typeof scene.scaleMultiplier === 'number' ? scene.scaleMultiplier : 1
  scene.scaleMultiplier = clamp(current * factor, 0.5, 2)
  nv.drawScene()
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max)
}

function resizeNiiVue(
  nv: NiiVueLike,
  canvas: HTMLCanvasElement | null,
  stage: HTMLDivElement | null,
): void {
  if (canvas) syncCanvasSize(canvas, stage)
  // Turning a phone moves the first control row.
  nv.layoutInset = [0, topClearance(), 0, 0]
  // Beside open panels on a landscape phone, the legend would leave no room
  // for the brain.
  nv.isLegendVisible = (stage?.clientWidth ?? 0) >= 320
  nv.resize?.()
  nv.drawScene()
}

function activeCanvasFor(
  nv: NiiVueLike,
  fallback: HTMLCanvasElement,
): HTMLCanvasElement {
  return nv.canvas instanceof HTMLCanvasElement ? nv.canvas : fallback
}

function syncCanvasSize(
  canvas: HTMLCanvasElement,
  stage: HTMLDivElement | null,
): void {
  const source = stage ?? canvas
  const density = Math.max(window.devicePixelRatio || 1, 1)
  const width = Math.max(1, Math.round(source.clientWidth * density))
  const height = Math.max(1, Math.round(source.clientHeight * density))

  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
}
