// DICOM opens as NIfTI: dcm2niix (WebAssembly, in a worker) converts it on this
// device, one volume per series, into the cache.
// Headers identify people, so dcm2niix's log is never shown or kept.

import { invoke } from '@tauri-apps/api/core'
import { writeFileBody } from './saveFile'

export const DICOM_EXTENSIONS: readonly string[] = ['dcm', 'ima']

// dcm2niix's exit code for a series with slices missing.
const INCOMPLETE_VOLUMES = 10

/** Splits `read_dicom_files`' reply: u32 LE name length, the UTF-8 name, u64 LE
 *  size, the bytes, for each file. */
export function splitDicomFiles(reply: ArrayBuffer): File[] {
  const view = new DataView(reply)
  const files: File[] = []
  for (let offset = 0; offset < reply.byteLength; ) {
    const nameLength = view.getUint32(offset, true)
    const name = new TextDecoder().decode(
      new Uint8Array(reply, offset + 4, nameLength),
    )
    offset += 4 + nameLength
    const size = Number(view.getBigUint64(offset, true))
    offset += 8
    const file = new File([new Uint8Array(reply, offset, size)], name)
    // Where dcm2niix looks for a file's folder.
    files.push(Object.assign(file, { _webkitRelativePath: `dicom/${name}` }))
    offset += size
  }
  return files
}

/** Converts the DICOM files at `path` (a folder or one file) to NIfTI in the
 *  cache; null when it holds none. */
export async function convertDicom(
  path: string,
): Promise<{ folder: string; note: string } | null> {
  const files = splitDicomFiles(await invoke('read_dicom_files', { path }))
  if (files.length === 0) return null
  const { convert } = await import('@niivue/dcm2niix')
  const { series, exitCode } = await convert(files, {
    // Series number and protocol: dcm2niix's default name can hold a person's.
    args: ['-f', '%s_%p', '-d', '9', '-b', 'n', '-z', 'n'],
  })
  let saved = ''
  for (const { image } of series) {
    const bytes = new Uint8Array(await image.arrayBuffer())
    saved = await invoke<string>(
      'write_converted_volume',
      writeFileBody(`${path}/${image.name}`, bytes),
    )
  }
  const count = `${files.length} DICOM file${files.length === 1 ? '' : 's'}`
  if (!saved) throw new Error(`dcm2niix found no images in the ${count}.`)
  let note = `Converted from ${count}.`
  if (exitCode === INCOMPLETE_VOLUMES) note += ' A series is missing slices.'
  else if (exitCode !== 0) note += ' Some files could not be converted.'
  return { folder: saved.replace(/[\\/][^\\/]*$/, ''), note }
}
