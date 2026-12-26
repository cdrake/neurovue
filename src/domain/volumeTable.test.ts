import { expect, test } from 'bun:test'
import type { DesktopItem } from './desktop'
import { sortVolumes, volumeColumns } from './volumeTable'

const volume = (label: string, shape = [4, 4, 4]) =>
  ({
    id: label,
    label,
    role: 'source',
    format: 'nifti',
    dtype: 'uint8',
    shape,
    spacing: [1, 1, 1],
    manifest: '',
    metadata: '',
    preview: { image: '', service: '' },
  }) as unknown as DesktopItem

const items = [
  volume('sub-10/anat/sub-10_T1w.nii.gz', [64, 64, 30]),
  volume('mask.nii.gz', [256, 256, 256]),
  volume('sub-2/func/sub-2_task-rest_bold.nii.gz', [100, 100, 100]),
]
const sorted = (columnId: string, descending = false) =>
  sortVolumes(items, { columnId, descending }).map((item) =>
    items.indexOf(item),
  )

test('columns nothing fills are left out', () => {
  const titles = volumeColumns(items).map((column) => column.title)
  expect(titles).toContain('Subject')
  expect(titles).toContain('Task')
  expect(titles).not.toContain('Session')
  expect(titles).not.toContain('Folder')
})

test('subjects sort numerically, with blanks last both ways', () => {
  expect(sorted('sub')).toEqual([2, 0, 1])
  expect(sorted('sub', true)).toEqual([0, 2, 1])
})

test('shapes sort by voxel count, not text', () => {
  expect(sorted('shape')).toEqual([0, 2, 1])
})
