import { expect, test } from 'bun:test'
import type { NVImage, VectorAnnotation } from '@niivue/niivue'
import { areaLabel, importedShapeId, isAutoLabel } from './shapeLabels'

// 20x20x1 axial grid of 1 mm voxels.
const N = 20
const volume = {
  img: new Float32Array(N * N),
  hdr: { scl_slope: 1, scl_inter: 0 },
  dimsRAS: [3, N, N, 1],
  pixDimsRAS: [1, 1, 1, 1],
  matRAS: Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1),
  img2RASstart: [0, 0, 0],
  img2RASstep: [1, N, N * N],
  nVox3D: N * N,
} as unknown as NVImage

const shape = (type: string): VectorAnnotation =>
  ({
    id: 'a',
    label: 1,
    group: 'shape',
    sliceType: 0,
    slicePosition: 0,
    polygons: [
      {
        outer: [
          { x: 0, y: 0 },
          { x: 4, y: 0 },
          { x: 4, y: 4 },
          { x: 0, y: 4 },
        ],
        holes: [],
      },
    ],
    shape: { type, start: { x: 0, y: 0 }, end: { x: 4, y: 4 } },
    style: {
      fillColor: [1, 0, 0, 0],
      strokeColor: [1, 0, 0, 1],
      strokeWidth: 2,
    },
  }) as VectorAnnotation

test('a closed shape is labelled with its area; an arrow is not', () => {
  expect(areaLabel(shape('rectangle'), volume)).toBe('Area: 16.0 mm²')
  // Free has no shape box: a closed loop is a brush ring, measured on its
  // centreline (enclosed 16 minus half the 12 of ink); an open stroke has no
  // area. An imported SVG shape is an outline: its hole is not area.
  const [square] = shape('freehand').polygons
  const hole = [
    { x: 1, y: 1 },
    { x: 3, y: 1 },
    { x: 3, y: 3 },
    { x: 1, y: 3 },
  ]
  const free = { ...shape('freehand'), shape: undefined }
  const ring = [{ ...square, holes: [hole] }]
  expect(areaLabel({ ...free, polygons: ring }, volume)).toBe('Area: 10.0 mm²')
  expect(areaLabel(free, volume)).toBeNull()
  expect(
    areaLabel({ ...free, id: importedShapeId(), polygons: ring }, volume),
  ).toBe('Area: 12.0 mm²')
  expect(areaLabel(shape('arrow'), volume)).toBeNull()
})

test('a geometric area is exact, not a count of voxels', () => {
  const box = {
    ...shape('rectangle'),
    polygons: [
      {
        outer: [
          { x: 1.2, y: 1.2 },
          { x: 5.7, y: 1.2 },
          { x: 5.7, y: 3.7 },
          { x: 1.2, y: 3.7 },
        ],
        holes: [],
      },
    ],
    shape: {
      type: 'rectangle',
      start: { x: 1.2, y: 1.2 },
      end: { x: 5.7, y: 3.7 },
    },
  } as VectorAnnotation
  expect(areaLabel(box, volume, true)).toBe('Area: 11.3 mm²')
  expect(areaLabel(box, volume)).not.toBe('Area: 11.3 mm²')
})

test('only no label or an area label is automatic', () => {
  expect(isAutoLabel(undefined)).toBe(true)
  expect(isAutoLabel('Area: 16.0 mm²')).toBe(true)
  expect(isAutoLabel('lesion')).toBe(false)
})
