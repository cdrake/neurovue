import { expect, test } from 'bun:test'
import { needsConversion, planDrop } from './droppedFiles'

test('a drop is sorted by how each file opens', () => {
  expect(
    planDrop([
      '/d/T1w.nii.gz',
      '/d/bids',
      '/d/scene.nvd',
      '/d/share.NVB',
      '/d/brain.mgz',
      '/d/anat+orig.HEAD',
      '/d/anat+orig.BRIK.gz',
      '/d/lh.pial',
      '/d/tracts.trk',
      '/d/notes.txt',
    ]),
  ).toEqual({
    datasets: [
      '/d/T1w.nii.gz',
      '/d/bids',
      '/d/scene.nvd',
      '/d/share.NVB',
      '/d/brain.mgz',
      '/d/anat+orig.HEAD',
    ],
    meshes: ['/d/lh.pial', '/d/tracts.trk'],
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
