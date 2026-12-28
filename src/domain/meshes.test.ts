import { expect, test } from 'bun:test'
import {
  autoLayer,
  drawnIndex,
  isLayerFile,
  layerAsDrawn,
  layerDisplay,
  layerSource,
  type MeshLayer,
  meshSource,
  placeSurfaceFiles,
  staleMeshes,
} from './meshes'

function curvFile(values: number[], count = values.length): File {
  const view = new DataView(new ArrayBuffer(15 + 4 * values.length))
  view.setUint32(0, 0xffffff00)
  view.setUint32(3, count)
  view.setUint32(11, 1)
  values.forEach((value, i) => {
    view.setFloat32(15 + 4 * i, value)
  })
  return new File([view.buffer], 'lh.thickness')
}

const layer = (file: File) => ({
  id: 'l',
  name: file.name,
  file,
  opacity: 1,
  visible: true,
})

test('a FreeSurfer map reaches NiiVue in its own units', async () => {
  const source = await layerSource(layer(curvFile([2.5, -1, 0])))
  expect(source.name).toBe('lh.thickness.mz3')
  expect([...new Float32Array(await source.arrayBuffer(), 16)]).toEqual([
    2.5, -1, 0,
  ])
  await expect(layerSource(layer(curvFile([1, 2], 9)))).rejects.toThrow()

  const zipped = Bun.gzipSync(await curvFile([2.5, -1, 0]).arrayBuffer())
  const fromZip = await layerSource(
    layer(new File([zipped], 'lh.thickness.gz')),
  )
  expect(await fromZip.arrayBuffer()).toEqual(await source.arrayBuffer())
})

test('a layer draws as its kind of data', () => {
  const styleOf = (
    name: string,
    values: number[],
    table?: { labels: string[] },
  ) => autoLayer(name, new Float32Array(values), table).style
  expect(styleOf('lh.curv', [-0.2, 0.1])).toBe('curvature')
  expect(styleOf('lh.thickness', [0, 2.5])).toBe('window')
  expect(styleOf('lh.sig.mgh', [-3, 0, 4])).toBe('threshold')
  expect(styleOf('lh.aparc.annot', [1, 2], { labels: [] })).toBe('label')
})

test('a compressed GIfTI is a surface when it holds points', async () => {
  const isLayer = (intent: string) =>
    isLayerFile(
      'cortex.gii.gz',
      Bun.gzipSync(`<DataArray Intent="${intent}"/>`).buffer as ArrayBuffer,
    )
  expect(await isLayer('NIFTI_INTENT_POINTSET')).toBe(false)
  expect(await isLayer('NIFTI_INTENT_SHAPE')).toBe(true)
})

test('a compressed FreeSurfer file with its own suffix is told by its contents', async () => {
  const isLayer = (magic: number[]) =>
    isLayerFile(
      'lh.sphere.reg.gz',
      Bun.gzipSync(new Uint8Array([...magic, 0])).buffer as ArrayBuffer,
    )
  expect(await isLayer([0xff, 0xff, 0xfe])).toBe(false)
  expect(await isLayer([0xff, 0xff, 0xff])).toBe(true)
})

test('NiiVue gets compressed surfaces and layers unzipped', async () => {
  const zipped = (name: string) =>
    layer(new File([Bun.gzipSync('contents')], name))
  const sphere = await meshSource({
    ...zipped('lh.sphere.reg.gz'),
    color: [1, 1, 1],
  })
  expect(sphere.name).toBe('lh.sphere.reg.gz.white')
  expect(await sphere.text()).toBe('contents')
  const pial = await meshSource({ ...zipped('lh.pial.gz'), color: [1, 1, 1] })
  expect(await pial.text()).toBe('contents')
  const annot = await layerSource(zipped('lh.aparc.annot.gz'))
  expect(await annot.text()).toBe('contents')
})

test('saving a layer keeps what an agent changed and leaves the rest automatic', () => {
  const thickness = layer(curvFile([1]))
  const auto = autoLayer(thickness.name, new Float32Array([0, 2.5]))
  const drawn = {
    colormap: auto.colormap,
    calMin: auto.min,
    calMax: auto.max,
    ...layerDisplay(thickness, auto),
  }
  expect(layerAsDrawn(thickness, auto, drawn)).toEqual(thickness)
  const look = { opacity: 0.25, colormap: 'hot', calMin: 1, calMax: 2 }
  expect(layerAsDrawn(thickness, auto, { ...drawn, ...look })).toEqual({
    ...thickness,
    opacity: 0.25,
    colormap: 'hot',
    window: { min: 1, max: 2 },
  })
})

test("an agent's layers don't shift which one is ours", () => {
  const ours = [layer(curvFile([1])), layer(curvFile([2]))]
  const [thickness, again] = ours
  const drawn = [{}, thickness, again, { name: 'agent' }]
  expect(drawnIndex(drawn, ours, 0)).toBe(1)
  expect(drawnIndex(drawn, ours, 1)).toBe(2)
  expect(drawnIndex([{}, { name: 'agent' }], ours, 0)).toBe(-1)
})

test('a hidden annotation leaves the legend and gets its names back when shown', () => {
  const table = { labels: ['bankssts', 'insula'], lut: [1, 2] }
  const annot = layer(new File([], 'lh.aparc.annot'))
  const auto = autoLayer(annot.name, new Float32Array([1, 2]), table)
  expect(layerDisplay({ ...annot, visible: false }, auto)).toMatchObject({
    opacity: 0,
    colormapLabel: { labels: [], lut: [1, 2] },
  })
  expect(layerDisplay(annot, auto)).toMatchObject({ colormapLabel: table })
})

test('a layer with no surface to go on does not keep the others out', () => {
  const file = (name: string, isLayer: boolean) => ({
    name,
    bytes: new ArrayBuffer(4),
    isLayer,
  })
  const curv = file('rh.curv', true)
  const placed = placeSurfaceFiles(
    [],
    [file('lh.pial', false), file('lh.sulc', true), curv],
  )
  expect(placed.added).toEqual(['lh.pial', 'lh.sulc'])
  expect(placed.meshes[0].layers).toHaveLength(1)
  expect(placed.left).toEqual([
    'Open the rh surface that rh.curv belongs to first.',
  ])
  expect(() => placeSurfaceFiles([], [curv])).toThrow('belongs to first')
})

test("only the meshes that went are removed, never an agent's", () => {
  const list = (ids: string) => [...ids].map((id) => ({ id }) as MeshLayer)
  // '-' is a mesh an agent loaded.
  const stale = (loaded: string, wanted: string, drawn = loaded) =>
    staleMeshes(
      list(loaded),
      list(wanted),
      [...drawn].map((id) => (id === '-' ? undefined : id)),
    )
  expect(stale('abc', 'bd')).toEqual([2, 0])
  expect(stale('ab', 'abc')).toEqual([])
  expect(stale('ab', 'ba')).toBeNull()
  expect(stale('ab', 'b', 'ab-')).toEqual([0])
  expect(stale('ab', 'abc', 'ab-')).toBeNull()
  // A failed load leaves meshes drawn that nothing lists.
  expect(stale('', '', 'a')).toBeNull()
})
