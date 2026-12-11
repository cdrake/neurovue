import { expect, test } from 'bun:test'
import type { DesktopItem } from '../domain/desktop'
import { filterVolumes } from './useVolumeFilters'

const volume = (label: string) =>
  ({
    id: label,
    label,
    manifest: '',
    metadata: '',
    preview: { image: '', service: '' },
    shape: [1, 1, 1],
    spacing: [1, 1, 1],
  }) as DesktopItem

// DICOMPress writes <study>/<3T|7T>/<archive>/<series>.nii.gz.
test('the folder facet keeps one scanner, derived volumes included', () => {
  const items = [
    volume('3T/20261201-0900_ab/t1_mprage.nii.gz'),
    volume('7T/20261202-1000_ab/t1_mp2rage.nii.gz'),
    volume('7T\\20261203-1100_ab\\t2_tse.nii.gz'),
    volume('7T/20261202-1000_ab/t1_mp2rage.nii.gz / smooth'),
    volume('notes.nii.gz / smooth'),
  ]
  const kept = (folders: string[]) =>
    filterVolumes(items, { folders }).map((item) => item.label)
  expect(kept(['7T'])).toEqual(
    [items[1], items[2], items[3]].map((i) => i.label),
  )
  expect(kept(['Top level'])).toEqual(['notes.nii.gz / smooth'])
})
