import { expect, test } from 'bun:test'
import { gzip } from './deck'
import { fillMaskBlocks } from './maskBlocks'

test('a one-slice stroke fills the coarse voxels it touches', async () => {
  const [nx, ny, nz] = [5, 4, 4]
  const nifti = new Uint8Array(352 + nx * ny * nz)
  const header = new DataView(nifti.buffer)
  for (const [at, n] of [
    [42, nx],
    [44, ny],
    [46, nz],
  ])
    header.setInt16(at, n, true)
  header.setFloat32(108, 352, true)
  const at = (x: number, y: number, z: number) => 352 + x + nx * (y + ny * z)
  nifti[at(1, 1, 1)] = 3
  nifti[at(4, 2, 3)] = 5 // the odd last column: a clipped block
  const filled = new Uint8Array(
    await (await fillMaskBlocks(await gzip(nifti), 3)).arrayBuffer(),
  )
  expect(filled.slice(0, 352)).toEqual(nifti.slice(0, 352))
  expect(filled[at(0, 0, 0)]).toBe(3)
  expect(filled[at(4, 3, 2)]).toBe(5)
  expect(filled.subarray(352).filter((v) => v === 3).length).toBe(8)
  expect(filled.subarray(352).filter((v) => v === 5).length).toBe(4)
})
