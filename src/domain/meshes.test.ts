import { expect, test } from 'bun:test'
import { autoLayer, isLayerFile, layerSource } from './meshes'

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
  const styleOf = (name: string, values: number[], isLabel = false) =>
    autoLayer(name, new Float32Array(values), isLabel).style
  expect(styleOf('lh.curv', [-0.2, 0.1])).toBe('curvature')
  expect(styleOf('lh.thickness', [0, 2.5])).toBe('window')
  expect(styleOf('lh.sig.mgh', [-3, 0, 4])).toBe('threshold')
  expect(styleOf('lh.aparc.annot', [1, 2], true)).toBe('label')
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
