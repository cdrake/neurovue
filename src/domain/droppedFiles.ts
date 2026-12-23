// Files dropped on a window, and volumes in formats the server doesn't read.
// The server reads NIfTI only, so NiiVue (which reads MGZ, NRRD, AFNI and the
// rest) converts the others to NIfTI in the cache first.

import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { isBundlePath, isDocumentPath } from './bundle'
import { MESH_EXTENSIONS } from './meshes'
import { writeFileBody } from './saveFile'

/** What a drop asks for: `datasets` replace a window's (folders, NIfTI,
 *  bundles, documents, other volumes); `meshes` add to it. */
export interface DropPlan {
  datasets: string[]
  meshes: string[]
  unknown: string[]
}

/** NiiVue's volume readers (`volume/readers`), lower-case; `.gz` is stripped
 *  before matching. NIfTI is left out: the server opens it as it is. */
export const CONVERTED_VOLUME_EXTENSIONS = [
  'bmp',
  'fib',
  'fz',
  'gif',
  'gqi',
  'head',
  'iwi.cbor',
  'jpeg',
  'jpg',
  'mgh',
  'mgz',
  'mha',
  'mhd',
  'mif',
  'mih',
  'nhdr',
  'npy',
  'npz',
  'nrrd',
  'png',
  'qsdr',
  'src',
  'tif',
  'tiff',
  'v',
  'v16',
  'vmr',
]

// Detached image data, opened through its header (AFNI .BRIK, NRRD/MHA .raw).
const DATA_EXTENSIONS = ['brik', 'raw', 'img']

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/** The extension NiiVue dispatches on: after `.gz`, and two parts for `iwi.cbor`. */
function volumeExtension(path: string): string {
  const name = fileName(path).toLowerCase().replace(/\.gz$/, '')
  if (name.endsWith('.iwi.cbor')) return 'iwi.cbor'
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1)
}

function isNiftiPath(path: string): boolean {
  return /\.nii(\.gz)?$/i.test(path)
}

export function needsConversion(path: string): boolean {
  return CONVERTED_VOLUME_EXTENSIONS.includes(volumeExtension(path))
}

/** Sorts dropped paths by how they open. A path with no extension is taken
 *  for a folder; the server says so if it isn't one. */
export function planDrop(paths: readonly string[]): DropPlan {
  const plan: DropPlan = { datasets: [], meshes: [], unknown: [] }
  for (const path of paths) {
    const extension = volumeExtension(path)
    if (
      isBundlePath(path) ||
      isDocumentPath(path) ||
      isNiftiPath(path) ||
      needsConversion(path) ||
      extension === ''
    )
      plan.datasets.push(path)
    else if (MESH_EXTENSIONS.includes(extension)) plan.meshes.push(path)
    else if (!DATA_EXTENSIONS.includes(extension)) plan.unknown.push(path)
  }
  return plan
}

/** Calls `onDrop` with the paths of files dropped on this window; returns the
 *  function that stops listening. */
export function onFilesDropped(onDrop: (paths: string[]) => void): () => void {
  // getCurrentWebview() throws outside Tauri, before the catch below.
  if (!isTauri()) return () => {}
  let stopped = false
  let unlisten: (() => void) | null = null
  void getCurrentWebview()
    .onDragDropEvent((event) => {
      if (event.payload.type === 'drop' && event.payload.paths.length > 0)
        onDrop(event.payload.paths)
    })
    .then((nextUnlisten) => {
      if (stopped) nextUnlisten()
      else unlisten = nextUnlisten
    })
    // A platform without drag and drop.
    .catch(() => {})
  return () => {
    stopped = true
    unlisten?.()
  }
}

/** Saves a pasted file (a Finder copy or a screenshot) in the cache so it
 *  opens like a drop; returns its path. The prefix keeps repeat pastes of
 *  one name (every screenshot is image.png) from overwriting an open one. */
export async function savePastedFile(file: File): Promise<string> {
  const name = `${crypto.randomUUID().slice(0, 8)}-${file.name}`
  const bytes = new Uint8Array(await file.arrayBuffer())
  return invoke<string>('write_converted_volume', writeFileBody(name, bytes))
}

async function readFile(path: string): Promise<File> {
  const bytes = await invoke<ArrayBuffer>('read_volume_file', { path })
  return new File([bytes], fileName(path))
}

// The detached data an AFNI header names by convention; NRRD and MHA headers
// name theirs inside, which NiiVue resolves only for URLs.
async function readPairedData(path: string): Promise<File | undefined> {
  if (volumeExtension(path) !== 'head') return undefined
  const base = path.replace(/\.head$/i, '')
  for (const candidate of [`${base}.BRIK`, `${base}.BRIK.gz`]) {
    try {
      return await readFile(candidate)
    } catch {}
  }
  return undefined
}

/** Converts a volume NiiVue reads to NIfTI in the cache; returns its path. */
export async function convertToNifti(path: string): Promise<string> {
  const [file, urlImageData, { default: NiiVue }] = await Promise.all([
    readFile(path),
    readPairedData(path),
    import('@niivue/niivue/webgl2'),
  ])
  // Never attached to a canvas: it only parses and writes.
  const nv = new NiiVue({ backend: 'webgl2' })
  await nv.loadVolumes([{ url: file, urlImageData }])
  const nifti = await nv.saveVolume({ filename: '' })
  if (!(nifti instanceof Uint8Array))
    throw new Error(`NiiVue couldn't read ${fileName(path)}.`)
  // Under the source's own path, which gives each source its own folder: a
  // folder is a dataset, and every subject's scan can be called brain.mgz.
  const name = `${path}/${fileName(path).replace(/(\.[^.]+)?(\.gz)?$/i, '')}.nii`
  return invoke<string>('write_converted_volume', writeFileBody(name, nifti))
}
