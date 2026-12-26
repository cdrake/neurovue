import { ArrowDown, ArrowUp } from 'lucide-react'
import { type JSX, useEffect, useMemo, useRef, useState } from 'react'
import type { DesktopItem } from '../domain/desktop'
import {
  sortVolumes,
  type VolumeSort,
  volumeColumns,
} from '../domain/volumeTable'

/** The dataset as a sortable table: one row per volume the filter keeps. */
export function VolumeTable({
  datasetName,
  allItems,
  items,
  selectedId,
  onSelect,
  onClearFilters,
}: {
  datasetName?: string
  /** Unfiltered, so filtering doesn't make columns come and go. */
  allItems: DesktopItem[]
  items: DesktopItem[]
  selectedId: string | null
  onSelect: (item: DesktopItem) => void
  onClearFilters: () => void
}): JSX.Element {
  const [sort, setSort] = useState<VolumeSort | null>(null)
  const columns = useMemo(() => volumeColumns(allItems), [allItems])
  const sorted = useMemo(() => sortVolumes(items, sort), [items, sort])
  const onSelectRef = useRef(onSelect)
  useEffect(() => {
    onSelectRef.current = onSelect
  })

  // Memoized: App re-renders on every crosshair move, and there can be hundreds of rows.
  const rows = useMemo(
    () =>
      sorted.map((item) => (
        // The name button has no handler of its own: its click bubbles to the row.
        <tr
          className={item.id === selectedId ? 'is-selected' : undefined}
          data-volume-id={item.id}
          key={item.id}
          onClick={() => onSelectRef.current(item)}
        >
          {columns.map((column, index) =>
            index === 0 ? (
              <th key={column.id} scope="row">
                <button
                  aria-pressed={item.id === selectedId}
                  title={item.label}
                  type="button"
                >
                  {column.text(item)}
                </button>
              </th>
            ) : (
              <td key={column.id}>{column.text(item)}</td>
            ),
          )}
        </tr>
      )),
    [columns, selectedId, sorted],
  )

  function sortBy(columnId: string): void {
    setSort((current) =>
      current?.columnId !== columnId
        ? { columnId, descending: false }
        : current.descending
          ? null
          : { columnId, descending: true },
    )
  }

  return (
    <div className="nv-osd-stage">
      <div className="nv-table-scroll">
        <table className="nv-volume-table" aria-label="Dataset volumes">
          <thead>
            <tr>
              {columns.map((column) => {
                const active = sort?.columnId === column.id
                const Arrow = sort?.descending ? ArrowDown : ArrowUp
                return (
                  <th
                    aria-sort={
                      active
                        ? sort.descending
                          ? 'descending'
                          : 'ascending'
                        : undefined
                    }
                    key={column.id}
                    scope="col"
                  >
                    <button onClick={() => sortBy(column.id)} type="button">
                      {column.title}
                      {active ? <Arrow aria-hidden="true" size={12} /> : null}
                    </button>
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>{rows}</tbody>
        </table>
        {items.length === 0 ? (
          <p className="nv-filter-empty">
            No matching volumes.{' '}
            <button
              className="nv-filter-clear"
              onClick={onClearFilters}
              type="button"
            >
              Clear filters
            </button>
          </p>
        ) : null}
      </div>

      <div className="nv-stage-title nv-osd-title" aria-hidden="true">
        <span>Browse</span>
        <strong>{datasetName || 'Dataset'}</strong>
      </div>

      <footer className="nv-osd-footer" aria-hidden="true">
        <div className="nv-hud">
          <span>{items.length} shown</span>
        </div>
      </footer>
    </div>
  )
}
