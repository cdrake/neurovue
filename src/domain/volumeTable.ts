import type { DesktopItem } from './desktop'
import {
  bidsEntity,
  formatVoxelSpacing,
  volumeDisplayLabel,
  volumeFacetValue,
  volumeFolderLabel,
  volumeImageTypeDisplay,
  volumeRoleLabel,
} from './volumeFacets'

export interface VolumeColumn {
  id: string
  title: string
  /** The cell text; empty when the volume has no such value. */
  text: (item: DesktopItem) => string
  /** Orders by size rather than by text. */
  size?: (item: DesktopItem) => number
}

export interface VolumeSort {
  columnId: string
  descending: boolean
}

const product = (values: readonly number[]) =>
  values.reduce((total, value) => total * value, 1)

const entityColumn = (
  entity: Parameters<typeof bidsEntity>[1],
  title: string,
): VolumeColumn => ({
  id: entity,
  title,
  text: (item) => bidsEntity(item, entity)?.slice(entity.length + 1) ?? '',
})

const COLUMNS: VolumeColumn[] = [
  { id: 'name', title: 'Name', text: volumeDisplayLabel },
  entityColumn('sub', 'Subject'),
  entityColumn('ses', 'Session'),
  entityColumn('task', 'Task'),
  entityColumn('run', 'Run'),
  {
    id: 'folder',
    title: 'Folder',
    // A BIDS subject folder would repeat the Subject column.
    text: (item) => {
      const folder = volumeFolderLabel(item)
      return folder === 'Top level' || /^sub-/i.test(folder) ? '' : folder
    },
  },
  {
    id: 'image',
    title: 'Image',
    text: (item) => volumeImageTypeDisplay(item).replace('—', ''),
  },
  { id: 'role', title: 'Role', text: volumeRoleLabel },
  {
    id: 'shape',
    title: 'Shape',
    text: (item) => item.shape.join(' × '),
    size: (item) => product(item.shape),
  },
  {
    id: 'spacing',
    title: 'Voxel size',
    text: (item) => formatVoxelSpacing(item.spacing),
    size: (item) => product(item.spacing),
  },
  {
    id: 'dtype',
    title: 'Data type',
    text: (item) => volumeFacetValue(item.dtype),
  },
  {
    id: 'format',
    title: 'Format',
    text: (item) => volumeFacetValue(item.format),
  },
]

/** The columns at least one volume has a value for. */
export function volumeColumns(items: DesktopItem[]): VolumeColumn[] {
  return COLUMNS.filter((column) => items.some((item) => column.text(item)))
}

const collator = new Intl.Collator(undefined, { numeric: true })

/** Sorted copy; volumes without a value stay last in both directions. */
export function sortVolumes(
  items: DesktopItem[],
  sort: VolumeSort | null,
): DesktopItem[] {
  const column = COLUMNS.find(({ id }) => id === sort?.columnId)
  if (!sort || !column) return items
  const direction = sort.descending ? -1 : 1
  return items
    .map((item) => ({
      item,
      text: column.text(item),
      size: column.size?.(item) ?? 0,
    }))
    .sort((left, right) => {
      if (!left.text || !right.text)
        return Number(!left.text) - Number(!right.text)
      return (
        direction *
        (left.size - right.size || collator.compare(left.text, right.text))
      )
    })
    .map(({ item }) => item)
}
