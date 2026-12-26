import { expect, test } from 'bun:test'
import { detachedDataName, needsConversion, planDrop } from './droppedFiles'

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
