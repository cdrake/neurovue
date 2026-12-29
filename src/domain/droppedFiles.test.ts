import { expect, test } from 'bun:test'
import {
  detachedDataName,
  needsConversion,
  planDrop,
  readPairedData,
} from './droppedFiles'

test('a drop is sorted by how each file opens', () => {
  expect(
    planDrop([
      '/d/T1w.nii.gz',
      '/d/bids',
      '/d/MR.dcm',
      '/d/scene.nvd',
      '/d/share.NVB',
      '/d/brain.mgz',
      '/d/anat+orig.HEAD',
      '/d/anat+orig.BRIK.gz',
      '/d/lh.pial',
      '/d/tracts.trk',
      '/d/lh.sphere.reg',
      '/d/lh.aparc.annot',
      '/d/lh.ribbon.mgz',
      '/d/notes.txt',
    ]),
  ).toEqual({
    datasets: [
      '/d/T1w.nii.gz',
      '/d/bids',
      '/d/MR.dcm',
      '/d/scene.nvd',
      '/d/share.NVB',
      '/d/brain.mgz',
      '/d/anat+orig.HEAD',
      '/d/lh.ribbon.mgz',
    ],
    meshes: [
      '/d/lh.pial',
      '/d/tracts.trk',
      '/d/lh.sphere.reg',
      '/d/lh.aparc.annot',
    ],
    unknown: ['/d/notes.txt'],
  })
})

test('only formats the server cannot read are converted', () => {
  expect(needsConversion('/d/T1w.nii.gz')).toBe(false)
  expect(needsConversion('/d/scene.nvd')).toBe(false)
  expect(needsConversion('/d/brain.MGZ')).toBe(true)
  expect(needsConversion('/d/ct.nrrd')).toBe(true)
  expect(needsConversion('/d/scan.iwi.cbor')).toBe(true)
  expect(needsConversion('/d/2d.src.gz')).toBe(true)
})

test('a detached header names a data file beside it', () => {
  expect(detachedDataName('NRRD0004\ndata file: ./ct.raw\n')).toBe('ct.raw')
  expect(detachedDataName('NDims = 3\nElementDataFile = ct.zraw\r\n')).toBe(
    'ct.zraw',
  )
  expect(detachedDataName('mrtrix image\nfile: dwi.dat 0\nEND')).toBe(
    'dwi.dat 0',
  )
  expect(detachedDataName('ElementDataFile = LOCAL')).toBeUndefined()
  expect(detachedDataName('mrtrix image\nfile: . 256\nEND')).toBeUndefined()
  expect(() => detachedDataName('data file: ../other/ct.raw')).toThrow()
})

/** Runs `check` with every file on disk holding `bytes`; lists the reads. */
async function withDisk(
  bytes: number[],
  check: (reads: string[]) => Promise<void>,
): Promise<void> {
  const reads: string[] = []
  const scope = globalThis as { window?: unknown }
  const before = scope.window
  scope.window = {
    __TAURI_INTERNALS__: {
      invoke: async (_command: string, { path }: { path: string }) => {
        reads.push(path)
        return new Uint8Array(bytes).buffer
      },
    },
  }
  try {
    await check(reads)
  } finally {
    scope.window = before
  }
}

test("an agent's header cannot pull in data it may not open", () =>
  withDisk([1, 2], async (reads) => {
    const header = new File(['ElementDataFile = data.raw\n'], 'scan.mhd')
    const refuse = async () => {
      throw new Error('outside the folders agents may open')
    }
    await expect(readPairedData('/d/scan.mhd', header, refuse)).rejects.toThrow(
      'outside the folders agents may open',
    )
    expect(reads).toEqual([])
    // A person's own open reads it.
    expect((await readPairedData('/d/scan.mhd', header))?.size).toBe(2)
  }))

test('detached data is read from where its header says', () =>
  withDisk([0, 0, 7, 8], async (reads) => {
    const paired = async (name: string, header: string) => {
      const data = await readPairedData(`/d/${name}`, new File([header], name))
      return data && [...new Uint8Array(await data.arrayBuffer())]
    }
    expect(await paired('a.mih', 'mrtrix image\nfile: a.dat 2\nEND\n')).toEqual(
      [7, 8],
    )
    expect(await paired('a.nrrd', 'NRRD0004\ndata file: a.raw\n\n')).toEqual([
      0, 0, 7, 8,
    ])
    expect(reads).toEqual(['/d/a.dat', '/d/a.raw'])
    // Attached data can hold anything, even what looks like a header line.
    expect(
      await paired('b.nrrd', 'NRRD0004\ntype: uchar\n\nx\ndata file: b.raw\n'),
    ).toBeUndefined()
    // NiiVue applies an NRRD skip itself, but ignores HeaderSize.
    expect(
      await paired('c.nhdr', 'NRRD0004\nbyte skip: 2\ndata file: c.raw\n\n'),
    ).toEqual([0, 0, 7, 8])
    for (const data of ['c.raw', 'LOCAL'])
      await expect(
        paired('c.mhd', `HeaderSize = 2\nElementDataFile = ${data}\n`),
      ).rejects.toThrow('HeaderSize')
    // A gzipped header names its data too.
    const zip = (header: string) => new File([Bun.gzipSync(header)], 'z.gz')
    const image = await readPairedData(
      '/d/z.mih.gz',
      zip('mrtrix image\nfile: z.dat 2\nEND\n'),
    )
    expect(image && [...new Uint8Array(await image.arrayBuffer())]).toEqual([
      7, 8,
    ])
  }))

test('a header the sandbox grants alone asks for its folder, then reads the data', async () => {
  const scope = globalThis as { window?: unknown; isTauri?: boolean }
  const before = scope.window
  let granted = ''
  let remembered = false
  const replies: Record<string, (args: { path: string }) => unknown> = {
    read_volume_file: () => {
      if (!granted) throw new Error('Operation not permitted')
      return new Uint8Array([1, 2]).buffer
    },
    folder_to_grant: () => {
      if (!remembered) return '/d'
      granted = '/d'
      return null
    },
    'plugin:dialog|message': () => 'Choose Folder',
    'plugin:dialog|open': () => '/d',
    grant_folder: ({ path }) => {
      granted = path
    },
  }
  scope.isTauri = true
  scope.window = {
    __TAURI_INTERNALS__: {
      invoke: async (command: string, args: { path: string }) =>
        replies[command](args),
    },
  }
  try {
    const data = await readPairedData('/d/a+tlrc.HEAD', new File([], 'a'))
    expect(data?.size).toBe(2)
    expect(granted).toBe('/d')

    // After a relaunch the backend restores the grant itself, without a prompt.
    granted = ''
    remembered = true
    const again = await readPairedData('/d/b+tlrc.HEAD', new File([], 'b'))
    expect(again?.size).toBe(2)
  } finally {
    scope.window = before
    scope.isTauri = undefined
  }
})
