// Files dropped on a window, and volumes in formats the server doesn't read.
// The server reads NIfTI only, so NiiVue (which reads MGZ, NRRD, AFNI and the
// rest) converts the others to NIfTI in the cache first.

import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { ask, open } from '@tauri-apps/plugin-dialog'
import { isBundlePath, isDocumentPath } from './bundle'
import { DICOM_EXTENSIONS } from './dicom'
import { type FileFormat, isSurfaceFileName } from './meshes'
import { writeFileBody } from './saveFile'

/** What a drop asks for: `datasets` replace a window's (folders, NIfTI,
 *  bundles, documents, other volumes); `meshes` add to it. */
export interface DropPlan {
  datasets: string[]
  meshes: string[]
  unknown: string[]
}

/** NiiVue's volume readers (`volume/readers`), by the name people know them by;
 *  lower-case, and `.gz` is stripped before matching. NIfTI is left out: the
 *  server opens it as it is. */
export const CONVERTED_VOLUME_FORMATS: readonly FileFormat[] = [
  ['FreeSurfer', ['mgz', 'mgh']],
  ['NRRD', ['nrrd', 'nhdr']],
  ['AFNI', ['head']],
  ['MetaImage (ITK)', ['mha', 'mhd']],
  ['MRtrix', ['mif', 'mih']],
  ['DSI Studio', ['fib', 'fz', 'gqi', 'qsdr', 'src']],
  ['BrainVoyager', ['vmr', 'v16']],
  ['ECAT7 PET', ['v']],
  ['NumPy', ['npy', 'npz']],
  ['TIFF, Zeiss LSM', ['tif', 'tiff', 'lsm']],
  ['ITK-Wasm', ['iwi.cbor']],
  ['Pictures', ['png', 'jpg', 'jpeg', 'bmp', 'gif']],
]

const CONVERTED_VOLUME_EXTENSIONS = CONVERTED_VOLUME_FORMATS.flatMap(
  ([, extensions]) => extensions,
)

/** For a file dialog, which matches only what follows the last dot. */
export const VOLUME_DIALOG_FILTER = {
  name: 'Volumes',
  extensions: [
    'nii',
    'gz',
    ...CONVERTED_VOLUME_EXTENSIONS.map((extension) =>
      extension.replace(/^.*\./, ''),
    ),
  ],
}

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
      DICOM_EXTENSIONS.includes(extension) ||
      extension === ''
    )
      plan.datasets.push(path)
    else if (isSurfaceFileName(fileName(path))) plan.meshes.push(path)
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

/** The data file a detached NRRD, MetaImage or MRtrix header names, or
 *  undefined when the data is in the header's own file. */
export function detachedDataName(header: string): string | undefined {
  const name = header
    .match(/^(?:data ?file:|ElementDataFile\s*=|file:)\s*(.+?)\s*$/im)?.[1]
    .replace(/^\.\//, '')
  if (!name || name === 'LOCAL' || /^\. \d+$/.test(name)) return undefined
  // Beside the header only: a header must not reach other folders.
  if (/[\\/]/.test(name) || /^LIST\b/.test(name))
    throw new Error(
      `The header's data must be one file beside it, not ${name}.`,
    )
  return name
}

const HEADER_CHARS = 65536

/** The start of a file as text, unzipped if its first bytes say gzip, as
 *  NiiVue does. Stops there: the image behind the header can be large. */
async function headerText(file: File): Promise<string> {
  const [first, second] = new Uint8Array(await file.slice(0, 2).arrayBuffer())
  if (first !== 0x1f || second !== 0x8b)
    return file.slice(0, HEADER_CHARS).text()
  const reader = file
    .stream()
    .pipeThrough(new DecompressionStream('gzip'))
    .getReader()
  const decoder = new TextDecoder()
  let text = ''
  while (text.length < HEADER_CHARS) {
    const { done, value } = await reader.read()
    if (done) return text
    text += decoder.decode(value, { stream: true })
  }
  await reader.cancel()
  return text.slice(0, HEADER_CHARS)
}

/** Asks for the folder of `path` if the Mac App Store sandbox hides it: a picked
 *  or dropped file is granted alone. `hidden` names what can't be read there.
 *  True once a folder is granted. */
export async function offerFolderGrant(
  path: string,
  hidden: string,
): Promise<boolean> {
  if (!isTauri()) return false
  const folder = await invoke<string | null>('folder_to_grant', { path })
  if (!folder) return false
  const allow = await ask(
    `NeuroVue can open ${fileName(path)}, but not ${hidden}. Choose its folder to let NeuroVue read them.`,
    {
      title: 'Allow the folder',
      okLabel: 'Choose Folder',
      cancelLabel: 'Not Now',
    },
  )
  if (!allow) return false
  const picked = await open({
    directory: true,
    multiple: false,
    defaultPath: folder,
    title: 'Allow NeuroVue to read this folder',
  })
  if (typeof picked !== 'string') return false
  await invoke('grant_folder', { path: picked })
  return true
}

/** Resolves a path to read, or throws if its opener (an agent) may not. */
export type PathCheck = (path: string) => Promise<string>

// NiiVue finds detached data only for URLs. AFNI's shares the header's name;
// the other headers name theirs.
export async function readPairedData(
  path: string,
  header: File,
  allowed: PathCheck = async (dataPath) => dataPath,
): Promise<File | undefined> {
  const extension = volumeExtension(path)
  let candidates: string[]
  let offset = 0
  if (extension === 'head') {
    const base = path.replace(/\.head$/i, '')
    candidates = [`${base}.BRIK`, `${base}.BRIK.gz`]
  } else if (['nrrd', 'nhdr', 'mha', 'mhd', 'mif', 'mih'].includes(extension)) {
    let text = await headerText(header)
    // An NRRD header ends at a blank line; its own data may follow.
    if (text.startsWith('NRRD')) text = text.split(/\r?\n\r?\n/, 1)[0]
    // NiiVue ignores HeaderSize and would show the wrong voxels.
    if (
      /^HeaderSize\s*=\s*(?!0\s*$)\S/im.test(
        text.split('ElementDataFile', 1)[0],
      )
    )
      throw new Error(
        `${fileName(path)} sets HeaderSize, which NeuroVue can't read yet.`,
      )
    let name = detachedDataName(text)
    if (!name) {
      // NiiVue reads the zipped bytes as the header and names no cause.
      if (/\.mha\.gz$/i.test(path))
        throw new Error(
          `${fileName(path)} is a gzipped MetaImage, which NeuroVue can't read. Unzip it first.`,
        )
      return undefined
    }
    if (text.startsWith('mrtrix image')) {
      // MRtrix writes the data's byte offset after the name.
      offset = Number(name.match(/ (\d+)$/)?.[1] ?? 0)
      name = name.replace(/ \d+$/, '')
    }
    candidates = [path.slice(0, path.length - fileName(path).length) + name]
  } else return undefined
  let reasons: string[] = []
  const readFirst = async (): Promise<File | undefined> => {
    reasons = []
    for (const candidate of candidates) {
      try {
        const data = await readFile(await allowed(candidate))
        return offset ? new File([data.slice(offset)], data.name) : data
      } catch (error) {
        reasons.push(error instanceof Error ? error.message : String(error))
      }
    }
  }
  let data = await readFirst()
  if (!data && (await offerFolderGrant(path, 'the image files beside it')))
    data = await readFirst()
  if (data) return data
  throw new Error(
    `${fileName(path)} keeps its image in ${fileName(candidates[candidates.length - 1])}, which NeuroVue couldn't read beside it: ${reasons.join(' ')}`,
  )
}

/** `path` itself if the server reads it, or a NIfTI copy in the cache. */
export async function asNifti(
  path: string,
  allowed?: PathCheck,
): Promise<string> {
  return needsConversion(path) ? convertToNifti(path, allowed) : path
}

/** Converts a volume NiiVue reads to NIfTI in the cache; returns its path. */
export async function convertToNifti(
  path: string,
  allowed?: PathCheck,
): Promise<string> {
  const [file, { default: NiiVue }] = await Promise.all([
    readFile(path),
    import('@niivue/niivue/webgl2'),
  ])
  const urlImageData = await readPairedData(path, file, allowed)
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
