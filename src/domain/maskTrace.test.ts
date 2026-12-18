import { expect, test } from 'bun:test'
import { traceMaskSlice } from './maskTrace'

// 2 mm voxels, voxel 0 at (-10, -20, -30) mm.
const matRAS = [2, 0, 0, -10, 0, 2, 0, -20, 0, 0, 2, -30, 0, 0, 0, 1]
const area = (ring: { x: number; y: number }[]) =>
  Math.abs(
    ring.reduce((sum, p, i) => {
      const q = ring[(i + 1) % ring.length]
      return sum + p.x * q.y - q.x * p.y
    }, 0) / 2,
  )

test('traces each label of a painted slice as unioned outlines, holes kept', () => {
  // 4 × 4 axial slice (z = 1 of 2): label 1 a 3 × 3 ring, label 2 one voxel.
  const img = new Uint8Array(32)
  const slice = [1, 1, 1, 0, 1, 0, 1, 0, 1, 1, 1, 0, 0, 0, 0, 2]
  img.set(slice, 16)
  const outlines = traceMaskSlice({
    img,
    dimsRAS: [3, 4, 4, 2],
    matRAS,
    sliceType: 0,
    sliceIndex: 1,
  })
  const [ring] = outlines.get(1) ?? []
  expect(outlines.get(1)).toHaveLength(1)
  expect(area(ring.outer)).toBeCloseTo(36)
  // Straight edges keep only their corners.
  expect(ring.outer).toHaveLength(4)
  expect(ring.holes.map(area)).toEqual([4])
  // Voxel (3, 3) spans x -5…-3 mm, y -15…-13 mm.
  const [single] = outlines.get(2) ?? []
  const xs = single.outer.map((p) => p.x)
  const ys = single.outer.map((p) => p.y)
  expect([Math.min(...xs), Math.max(...xs)]).toEqual([-5, -3])
  expect([Math.min(...ys), Math.max(...ys)]).toEqual([-15, -13])
})
