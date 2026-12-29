// Surface meshes (the Surfice half of NeuroVue). Unlike volumes they skip the
// local server: the host reads the file's bytes and the viewer hands them to
// NiiVue as a File, which picks the parser from the name's extension. A plain
// domain type, like RenderShading, so the panel and the viewer share it.

import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { resolveColormap } from './layerWindow'

export interface MeshLayer {
  id: string
  name: string
  file: File
  /** RGB, 0 to 1. */
  color: [number, number, number]
  /** 0 (invisible) to 1 (opaque). */
  opacity: number
  visible: boolean
  /** Painted on the surface in order, the last on top. */
  layers?: SurfaceLayer[]
}

/** Per-vertex data on a surface: curvature, thickness, a parcellation, a label or statistics. */
export interface SurfaceLayer {
  id: string
  name: string
  /** The file as opened. */
  file: File
  opacity: number
  visible: boolean
  /** Unset means automatic, as for volumes. */
  colormap?: string
  window?: { min: number; max: number }
}

/** How a loaded layer draws until the user changes it. */
export interface SurfaceLayerAuto {
  style: 'curvature' | 'window' | 'threshold' | 'label'
  colormap: string
  min: number
  max: number
  /** An annotation's own color table. */
  table?: { labels?: string[] }
}

/** A name people know a format by, and its extensions. */
export type FileFormat = readonly [name: string, extensions: readonly string[]]

/** NiiVue's mesh readers; FreeSurfer surfaces end in their type. */
export const SURFACE_FORMATS: readonly FileFormat[] = [
  ['GIfTI', ['gii']],
  [
    'FreeSurfer',
    [
      'white',
      'pial',
      'inflated',
      'sphere',
      'orig',
      'smoothwm',
      'qsphere',
      'asc',
      'ico',
    ],
  ],
  ['MZ3', ['mz3']],
  ['OBJ, PLY, STL, OFF', ['obj', 'ply', 'stl', 'off']],
  ['VTK', ['vtk']],
  ['VRML, X3D', ['wrl', 'x3d']],
  ['BYU', ['byu', 'geo']],
  ['BrainSuite', ['dfs']],
  ['BrainNet Viewer', ['nv']],
  ['BrainVoyager', ['srf']],
  ['ITK-Wasm', ['cbor']],
]

/** Streamlines and connectomes, which NiiVue reads as meshes too. */
export const TRACT_FORMATS: readonly FileFormat[] = [
  ['TRX', ['trx']],
  ['TrackVis', ['trk']],
  ['MRtrix', ['tck']],
  ['DSI Studio', ['tt']],
  ['AFNI (niml.tract)', ['tract']],
  ['NiiVue connectome', ['jcon']],
]

/** Per-vertex files that go on a surface. */
export const LAYER_FORMATS: readonly FileFormat[] = [
  ['FreeSurfer maps', ['curv', 'crv', 'sulc', 'thickness', 'area']],
  ['FreeSurfer annotations, labels', ['annot', 'label']],
  ['BrainVoyager maps', ['smp']],
  ['MNE source estimates', ['stc']],
]

const LAYER_EXTENSIONS = LAYER_FORMATS.flatMap(([, extensions]) => extensions)

/** Mirrors `MESH_EXTENSIONS` in dataset.rs. */
export const MESH_EXTENSIONS = [...SURFACE_FORMATS, ...TRACT_FORMATS].flatMap(
  ([, extensions]) => extensions,
)

// Surfice-style defaults: the first mesh is bone white, later ones take
// distinct hues so overlapping surfaces stay tellable apart.
const MESH_COLORS: ReadonlyArray<[number, number, number]> = [
  [0.9, 0.86, 0.8],
  [0.95, 0.55, 0.35],
  [0.4, 0.7, 0.95],
  [0.55, 0.85, 0.5],
  [0.85, 0.55, 0.9],
  [0.95, 0.85, 0.4],
]

let nextMeshId = 0
let nextLayerId = 0

function baseName(path: string): string {
  const decoded = path.startsWith('file://')
    ? decodeURIComponent(path.slice('file://'.length))
    : path
  return decoded.split(/[\\/]/).pop() || decoded
}

/** The extension NiiVue picks a reader by, past a `.gz`. */
function extensionOf(name: string): string {
  return /\.([^.]+)$/.exec(name.toLowerCase().replace(/\.gz$/, ''))?.[1] ?? ''
}

/** FreeSurfer's hemisphere prefix. */
function hemisphereOf(name: string): string | undefined {
  return /^([lr]h)\./i.exec(name)?.[1].toLowerCase()
}

/** Whether a dropped file belongs with the surfaces. `lh.ribbon.mgz` is a
 *  volume, so an .mgz map takes the Add layer button. */
export function isSurfaceFileName(name: string): boolean {
  const extension = extensionOf(name)
  return (
    MESH_EXTENSIONS.includes(extension) ||
    LAYER_EXTENSIONS.includes(extension) ||
    (hemisphereOf(name) !== undefined && extension !== 'mgz')
  )
}

// FreeSurfer names files freely (lh.sphere.reg, lh.white.H), so the first
// bytes tell a surface from a per-vertex map.
const SURFACE_MAGIC = 0xfffffe
const CURV_MAGIC = 0xffffff

function magicOf(bytes: ArrayBuffer): number {
  return bytes.byteLength < 4 ? 0 : new DataView(bytes).getUint32(0) >>> 8
}

function isZipped(name: string): boolean {
  return name.toLowerCase().endsWith('.gz')
}

/** A `.gz` file's contents; any other file's own bytes. */
function unzipped(name: string, file: Blob): Promise<ArrayBuffer> {
  return new Response(
    isZipped(name)
      ? file.stream().pipeThrough(new DecompressionStream('gzip'))
      : file,
  ).arrayBuffer()
}

export async function isLayerFile(
  name: string,
  bytes: ArrayBuffer,
): Promise<boolean> {
  const extension = extensionOf(name)
  if (LAYER_EXTENSIONS.includes(extension)) return true
  if (extension === 'gii') {
    const xml = new TextDecoder().decode(
      await unzipped(name, new Blob([bytes])),
    )
    return !xml.includes('NIFTI_INTENT_POINTSET')
  }
  if (MESH_EXTENSIONS.includes(extension)) return false
  const magic = magicOf(await unzipped(name, new Blob([bytes])))
  if (magic === SURFACE_MAGIC) return false
  if (magic === CURV_MAGIC || extension === 'mgh') return true
  throw new Error(`${name} is not a mesh NeuroVue can open.`)
}

function readSurfaceBytes(path: string): Promise<ArrayBuffer> {
  return invoke<ArrayBuffer>('read_mesh_file', { path })
}

function newMesh(name: string, bytes: ArrayBuffer, index: number): MeshLayer {
  nextMeshId += 1
  return {
    id: `mesh-${nextMeshId}`,
    name,
    file: new File([bytes], name),
    color: MESH_COLORS[index % MESH_COLORS.length],
    opacity: 1,
    visible: true,
  }
}

export function newLayer(name: string, bytes: ArrayBuffer): SurfaceLayer {
  nextLayerId += 1
  return {
    id: `layer-${nextLayerId}`,
    name,
    file: new File([bytes], name),
    opacity: 1,
    visible: true,
  }
}

/** Read one mesh file through the host into a NiiVue-ready layer. */
export async function readMeshLayer(
  path: string,
  index: number,
): Promise<MeshLayer> {
  return newMesh(baseName(path), await readSurfaceBytes(path), index)
}

/**
 * Read surfaces, tracts and surface layers; returns what adds them to a list. A
 * layer goes on the mesh `targetId`, else on the last surface of its hemisphere.
 * One with no surface to go on is left out, and `left` says why.
 */
export async function readSurfaceFiles(
  paths: readonly string[],
  targetId?: string,
): Promise<(meshes: readonly MeshLayer[]) => PlacedSurfaces> {
  const files = await Promise.all(
    paths.map(async (path) => {
      const name = baseName(path)
      const bytes = await readSurfaceBytes(path)
      const isLayer = targetId !== undefined || (await isLayerFile(name, bytes))
      return { name, bytes, isLayer }
    }),
  )
  return (meshes) => placeSurfaceFiles(meshes, files, targetId)
}

export interface PlacedSurfaces {
  meshes: MeshLayer[]
  added: string[]
  left: string[]
}

export function placeSurfaceFiles(
  meshes: readonly MeshLayer[],
  files: readonly { name: string; bytes: ArrayBuffer; isLayer: boolean }[],
  targetId?: string,
): PlacedSurfaces {
  const next = [...meshes]
  const added: string[] = []
  const left: string[] = []
  for (const { name, bytes, isLayer } of files) {
    if (isLayer) continue
    next.push(newMesh(name, bytes, next.length))
    added.push(name)
  }
  for (const { name, bytes, isLayer } of files) {
    if (!isLayer) continue
    const index = targetId
      ? next.findIndex((mesh) => mesh.id === targetId)
      : surfaceFor(name, next)
    if (index < 0) {
      const hemisphere = hemisphereOf(name)
      left.push(
        `Open the ${hemisphere ? `${hemisphere} ` : ''}surface that ${name} belongs to first.`,
      )
      continue
    }
    const mesh = next[index]
    next[index] = {
      ...mesh,
      layers: [...(mesh.layers ?? []), newLayer(name, bytes)],
    }
    added.push(name)
  }
  if (added.length === 0) throw new Error(left.join(' '))
  return { meshes: next, added, left }
}

/** Which of `loaded` to remove, last first, to leave the start of `wanted`;
 *  null when they must all reload: the order differs, or what NiiVue draws
 *  (`drawnIds`, undefined for an agent's own) is not `loaded` any more. */
export function staleMeshes(
  loaded: readonly MeshLayer[],
  wanted: readonly MeshLayer[],
  drawnIds: readonly (string | undefined)[],
): number[] | null {
  const stale: number[] = []
  let kept = 0
  for (const [index, mesh] of loaded.entries()) {
    if (mesh.id === wanted[kept]?.id) kept++
    else if (wanted.some(({ id }) => id === mesh.id)) return null
    else stale.unshift(index)
  }
  const isAdding = wanted.length > kept
  if (kept > 0 && !isAdding && stale.length === 0) return stale
  const isInStep =
    loaded.every(({ id }, index) => drawnIds[index] === id) &&
    // An agent's own meshes come after ours, where a new one of ours would go.
    drawnIds.slice(loaded.length).every((id) => !id && !isAdding)
  return isInStep ? stale : null
}

export function isTract(mesh: MeshLayer): boolean {
  const extension = extensionOf(mesh.name)
  return TRACT_FORMATS.some(([, extensions]) => extensions.includes(extension))
}

/** The last surface a layer can go on. Both fsaverage hemispheres have the same
 *  vertex count, so a layer never falls back to the other one. */
function surfaceFor(layerName: string, meshes: readonly MeshLayer[]): number {
  const hemisphere = hemisphereOf(layerName)
  const last = (matches: (meshHemisphere?: string) => boolean) =>
    meshes
      .map((mesh) => !isTract(mesh) && matches(hemisphereOf(mesh.name)))
      .lastIndexOf(true)
  if (!hemisphere) return last(() => true)
  const same = last((candidate) => candidate === hemisphere)
  return same < 0 ? last((candidate) => candidate === undefined) : same
}

/** Pick files to open as meshes or, on one mesh, as layers. Null when cancelled. */
export async function pickSurfaceFiles(
  title: string,
): Promise<string[] | null> {
  // No filter: FreeSurfer's names have no fixed extensions.
  const selected = await open({ directory: false, multiple: true, title })
  if (!selected) return null
  return Array.isArray(selected) ? selected : [selected]
}

/** The mesh as NiiVue reads it: by extension, which `lh.sphere.reg` lacks, and
 *  unzipped, which its FreeSurfer and GIfTI readers need. */
export async function meshSource(mesh: MeshLayer): Promise<File> {
  const isNamed = MESH_EXTENSIONS.includes(extensionOf(mesh.name))
  if (isNamed && !isZipped(mesh.name)) return mesh.file
  return new File(
    [await unzipped(mesh.name, mesh.file)],
    isNamed ? mesh.name : `${mesh.name}.white`,
  )
}

/** The layer as NiiVue reads it. Its curv reader rescales to 0..1, so those
 *  files go in as MZ3 scalars, which keep their units (mm for thickness). */
export async function layerSource(layer: SurfaceLayer): Promise<File> {
  const bytes = await unzipped(layer.name, layer.file)
  if (magicOf(bytes) !== CURV_MAGIC)
    return isZipped(layer.name) ? new File([bytes], layer.name) : layer.file
  const curv = new DataView(bytes)
  const count = bytes.byteLength < 15 ? 0 : curv.getUint32(3)
  const frames = count && curv.getUint32(11)
  if (!frames || bytes.byteLength !== 15 + 4 * count * frames)
    throw new Error('not a FreeSurfer curvature file')
  const mz3 = new DataView(new ArrayBuffer(16 + 4 * count * frames))
  mz3.setUint16(0, 23117, true)
  mz3.setUint16(2, 8, true) // scalars only
  mz3.setUint32(8, count, true)
  for (let i = 0; i < count * frames; i++)
    mz3.setFloat32(16 + 4 * i, curv.getFloat32(15 + 4 * i), true)
  return new File([mz3.buffer], `${layer.name}.mz3`)
}

/** The automatic look for a layer's values (one per vertex, first frame). */
export function autoLayer(
  name: string,
  values: Float32Array,
  table?: SurfaceLayerAuto['table'] | null,
): SurfaceLayerAuto {
  if (table) return { style: 'label', colormap: '', min: 0, max: 0, table }
  // Zero is the medial wall in FreeSurfer's maps, and no effect in statistics.
  const data = values.filter((value) => value !== 0 && Number.isFinite(value))
  if (data.length === 0)
    return { style: 'threshold', colormap: 'Warm', min: 0, max: 1 }
  const isSigned = data.some((value) => value < 0)
  const isAnatomical =
    /curv|sulc|thickness|area|volume|jacobian|\.[hk](\.|$)/i.test(name)
  if (isAnatomical && isSigned) {
    let sum = 0
    for (const value of data) sum += value * value
    const spread = Math.sqrt(sum / data.length)
    return { style: 'curvature', colormap: 'gray', min: -spread, max: spread }
  }
  const at = (sorted: Float32Array, fraction: number) =>
    sorted[Math.round(fraction * (sorted.length - 1))]
  if (isAnatomical) {
    data.sort()
    return {
      style: 'window',
      colormap: 'viridis',
      // Below the window is clear: leave out only the medial wall's zeros.
      min: data[0],
      max: at(data, 0.98),
    }
  }
  const max = at(data.map(Math.abs).sort(), 0.98)
  return {
    style: 'threshold',
    colormap: isSigned ? 'warm_cool' : 'Warm',
    // A label shows whole; statistics only above half.
    min: /\.label$/i.test(name) ? max / 100 : max / 2,
    max,
  }
}

/** NiiVue's settings for a layer. */
export function layerDisplay(layer: SurfaceLayer, auto: SurfaceLayerAuto) {
  const opacity = layer.visible ? layer.opacity : 0
  // A colormap would replace the file's own label colors.
  if (auto.style === 'label')
    return {
      opacity,
      isColorbarVisible: false,
      // NiiVue's legend lists a clear layer's regions too, unless unnamed.
      colormapLabel: opacity > 0 ? auto.table : { ...auto.table, labels: [] },
    }
  const colormap = layer.colormap ?? auto.colormap
  const { min, max } = layer.window ?? auto
  const isThreshold = auto.style === 'threshold'
  return {
    opacity,
    ...resolveColormap(colormap),
    calMin: min,
    calMax: max,
    // NiiVue's COLORMAP_TYPE: 0 min to max, 1 zero to max, clear below min.
    colormapType: isThreshold ? 1 : 0,
    // Dark sulci on light gyri; other maps run low to high.
    isColormapInverted: auto.style === 'curvature' && colormap === 'gray',
    isTransparentBelowCalMin: auto.style !== 'curvature',
    isColorbarVisible: layer.visible && auto.style !== 'curvature',
  }
}

/** Where NiiVue has `shown[index]`, or -1. By name: a mesh file's own values
 *  and layers an agent adds or removes shift the positions. */
export function drawnIndex(
  drawn: readonly { name?: string }[],
  shown: readonly SurfaceLayer[],
  index: number,
): number {
  const { name } = shown[index]
  let before = shown.slice(0, index).filter((l) => l.name === name).length
  return drawn.findIndex((l) => l.name === name && before-- === 0)
}

/** `layer` with the look an agent gave it straight in NiiVue, if any. */
export function layerAsDrawn(
  layer: SurfaceLayer,
  auto: SurfaceLayerAuto,
  drawn: {
    opacity: number
    colormap: string
    calMin: number
    calMax: number
  },
): SurfaceLayer {
  const ours = layerDisplay(layer, auto)
  const live = { ...layer }
  if (drawn.opacity !== ours.opacity) {
    live.visible = drawn.opacity > 0
    live.opacity = drawn.opacity || layer.opacity
  }
  // Only what changed: a saved colormap or window is no longer automatic.
  if (!('colormap' in ours)) return live
  if (drawn.colormap !== ours.colormap) live.colormap = drawn.colormap
  if (drawn.calMin !== ours.calMin || drawn.calMax !== ours.calMax)
    live.window = { min: drawn.calMin, max: drawn.calMax }
  return live
}

/** `#rrggbb` for an `<input type="color">`. */
export function meshColorHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b]
    .map((channel) =>
      Math.round(Math.min(1, Math.max(0, channel)) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`
}

export function meshColorFromHex(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16)
  return [
    ((value >> 16) & 255) / 255,
    ((value >> 8) & 255) / 255,
    (value & 255) / 255,
  ]
}

/**
 * A bundle's meshes, in its saved draw order and with their saved look. Each
 * keeps its part id as its mesh id, the id the step's document links it by.
 */
export async function readBundleMeshes(
  bundlePath: string,
  resources: ReadonlyArray<{ id: string; data: string; label?: string }>,
  display: ReadonlyArray<
    Pick<MeshLayer, 'id' | 'color' | 'opacity' | 'visible'> & {
      layers?: ReadonlyArray<Omit<SurfaceLayer, 'name' | 'file'>>
    }
  >,
  read: typeof readMeshLayer = readMeshLayer,
): Promise<MeshLayer[]> {
  const readLayer = async (
    part: { data: string; label?: string },
    saved: Omit<SurfaceLayer, 'name' | 'file'>,
  ): Promise<SurfaceLayer> => {
    const { file, name } = await read(`${bundlePath}/${part.data}`, 0)
    const label = part.label ?? name
    return { ...saved, name: label, file: new File([file], label) }
  }
  const ordered = display.flatMap((look) => {
    const resource = resources.find((candidate) => candidate.id === look.id)
    return resource ? [{ resource, look }] : []
  })
  return Promise.all(
    ordered.map(async ({ resource, look }, index) => {
      const mesh = await read(`${bundlePath}/${resource.data}`, index)
      const name = resource.label ?? mesh.name
      const { color, opacity, visible } = look
      return {
        ...mesh,
        id: resource.id,
        name,
        file: new File([mesh.file], name),
        color,
        opacity,
        visible,
        layers: await Promise.all(
          (look.layers ?? []).flatMap((saved) => {
            const part = resources.find(({ id }) => id === saved.id)
            return part ? [readLayer(part, saved)] : []
          }),
        ),
      }
    }),
  )
}
