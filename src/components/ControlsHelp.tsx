import { isTauri } from '@tauri-apps/api/core'
import { Mouse, X } from 'lucide-react'
import { type JSX, useEffect, useRef } from 'react'
import { CONVERTED_VOLUME_FORMATS } from '../domain/droppedFiles'
import {
  type FileFormat,
  LAYER_FORMATS,
  SURFACE_FORMATS,
  TRACT_FORMATS,
} from '../domain/meshes'
import { COARSE_POINTER } from '../domain/stageControls'
import { EXPRESS_VIEW_SHORTCUT } from '../hooks/useNativeMenu'

const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)

/** A menu accelerator as the platform writes it (⇧⌘O or Ctrl+Shift+O). */
export function accel(key: string, shift = false, alt = false): string {
  return IS_MAC
    ? `${alt ? '⌥' : ''}${shift ? '⇧' : ''}⌘${key}`
    : `Ctrl+${shift ? 'Shift+' : ''}${alt ? 'Alt+' : ''}${key}`
}

type Row = readonly [keys: string, action: string]

type Section = { title: string; rows: Row[] }

const TOUCH: Section = {
  title: 'Scan: touch',
  rows: [
    ['Drag (3D)', 'Rotate'],
    ['Pinch', 'Zoom'],
    ['Tap or drag (2D)', 'Move the crosshair'],
    ['Drag (2D, zoomed)', 'Pan; a tap still moves the crosshair'],
    ['Double-tap (2D)', 'Fit the slices again, with no tool on'],
    ['Slice slider', 'Next or previous slice'],
    ['Plane chips + slider', 'Pick and move a clip plane'],
    ['Slices look (3D)', 'Orthogonal slices, with a slider for each'],
    [
      'Apple Pencil',
      'Draws while Draw is on; after that a finger only moves the view',
    ],
  ],
}

const MOUSE_AND_KEYS: readonly Section[] = [
  {
    title: 'Scan: 3D',
    rows: [
      ['Wheel', 'Zoom, or move the active clip plane'],
      ['Drag', 'Rotate'],
      ['C', 'Next clip plane (the wheel moves it)'],
      ['Slices look', 'Orthogonal slices, with a slider for each'],
      ['1  3  7', 'Coronal, sagittal, axial view'],
      ['Ctrl+1  3  7', 'The opposite side'],
    ],
  },
  {
    title: 'Scan: 2D',
    rows: [
      ['Wheel', 'Next or previous slice'],
      ['Click or drag', 'Move the crosshair'],
      ['Ctrl or ⌘ + wheel, pinch', 'Zoom at the pointer'],
      ['Drag when zoomed', 'Pan; a click still moves the crosshair'],
      [`${IS_MAC ? '⌘' : 'Ctrl'} + drag`, 'Pan, zoomed or not'],
      ['Double-click', 'Fit the slices again, with no tool on'],
      ['Right-drag', 'Adjust contrast (window/level)'],
      ['H  L', 'Crosshair left, right'],
      ['J  K', 'Crosshair posterior, anterior'],
      ['Ctrl+U  Ctrl+D', 'Crosshair up, down'],
    ],
  },
  {
    title: 'Everywhere',
    rows: [
      ['Wheel on the dataset desktop', 'Zoom the thumbnails'],
      ['Click a table heading', 'Sort up, down, or not at all'],
      ['Esc', 'Put the tool away, or leave full screen or Present'],
      ['?', 'This sheet'],
    ],
  },
]

const SLIDE: Section = {
  title: 'Microscopy slide',
  rows: [
    ['Drag', 'Pan'],
    ...(COARSE_POINTER
      ? ([
          ['Pinch', 'Zoom'],
          ['Two fingers', 'Pan and zoom with a tool on'],
        ] as const)
      : ([
          ['Wheel or pinch', 'Zoom at the pointer'],
          ['Right-drag', 'Pan with a tool on'],
        ] as const)),
    ['Display', 'Channels, colors and focal plane'],
  ],
}

const TOOLS: Section = {
  title: 'Tools',
  rows: [
    ['Tools', 'Fold or show the tool buttons'],
    ['Measure', 'Drag to measure a length'],
    ['Draw', 'Paint on the image'],
    ['Shapes', 'Drag out a shape, or place text'],
    [
      COARSE_POINTER ? 'Hold a shape' : 'Right-click a shape',
      'Label it, with Shapes or Measure on',
    ],
    [COARSE_POINTER ? 'Pinch' : 'Wheel', 'Lens zoom, with Magnify on'],
    ['Box (scan)', 'Drag its edges, corners or inside, then Cut out'],
    [accel('Z'), 'Undo a stroke or shape'],
    [accel('Z', true), 'Redo a shape'],
  ],
}

const PRESENTING: Section = {
  title: 'Presenting',
  rows: [
    ['→ or Space', 'Next step'],
    ['←', 'Previous step'],
    ['Esc', 'Stop'],
  ],
}

const MENU: Section = {
  title: 'Menu shortcuts',
  rows: [
    [accel('O'), 'Open file'],
    [accel('O', true), 'Open folder'],
    [accel('M', true), 'Open mesh'],
    [accel('O', false, true), 'Open bundle'],
    [accel('E'), 'Export bundle'],
    [EXPRESS_VIEW_SHORTCUT, 'Express or dataset view'],
    [accel('K', true), 'Clear all'],
  ],
}

function formatRows(formats: readonly FileFormat[]): Row[] {
  return formats.map(([name, extensions]) => [
    name,
    extensions.map((extension) => `.${extension}`).join(' '),
  ])
}

const FILES: readonly Section[] = [
  {
    title: 'Files: volumes',
    rows: [
      ['NIfTI', '.nii .nii.gz'],
      [
        'DICOM',
        'Open its folder; each series becomes a volume. .dcm .ima open one file',
      ],
      ...formatRows(CONVERTED_VOLUME_FORMATS),
      [
        'Header with a data file',
        'Keep .BRIK, .raw and other data files beside their header; not on iPhone or iPad',
      ],
    ],
  },
  {
    title: 'Files: surfaces',
    rows: [
      ...formatRows(SURFACE_FORMATS),
      ['Other FreeSurfer surfaces', 'lh.sphere.reg, lh.pial.T1, …'],
    ],
  },
  {
    title: 'Files: layers on a surface',
    rows: [
      ...formatRows(LAYER_FORMATS),
      ['Statistics and other maps', '.mgh .mgz .nii .gii .mz3'],
      [
        'To add one',
        'Meshes: open the surface’s row, then Add layer. A dropped lh. or rh. file goes on that hemisphere',
      ],
    ],
  },
  { title: 'Files: tracts and connectomes', rows: formatRows(TRACT_FORMATS) },
  {
    title: 'Files: other',
    rows: [
      ['NeuroVue bundle', '.nvb'],
      ['NiiVue document', '.nvd'],
      ['Microscopy slide', 'OME-Zarr or .dzi, from a URL'],
    ],
  },
]

// A finger first; a hardware keyboard on an iPad still uses the rest.
const SCAN = COARSE_POINTER ? [TOUCH, ...MOUSE_AND_KEYS] : MOUSE_AND_KEYS
const SHARED = [
  TOOLS,
  PRESENTING,
  ...(isTauri() && !COARSE_POINTER ? [MENU] : []),
]

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  return ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)
}

/** `?` (outside text fields) toggles the controls sheet. */
export function useControlsHelpKey(toggle: () => void): void {
  const toggleRef = useRef(toggle)
  toggleRef.current = toggle
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key !== '?' || isEditableTarget(event.target)) return
      event.preventDefault()
      toggleRef.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])
}

/** Every control, and every file type that opens, in one sheet. */
export function ControlsHelp({
  filesFirst,
  isSlide,
  open,
  onClose,
}: {
  /** With nothing open yet, what can be opened comes before the controls. */
  filesFirst: boolean
  isSlide: boolean
  open: boolean
  onClose: () => void
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null)
  const controls = [
    ...(isSlide ? [SLIDE, ...SCAN] : [...SCAN, SLIDE]),
    ...SHARED,
  ]
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    // Escape closes a modal dialog natively; a click on the backdrop lands on the dialog itself.
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes it.
    <dialog
      aria-labelledby="nv-controls-title"
      className="nv-controls-help"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onClose={onClose}
      ref={ref}
    >
      <header>
        <h2 id="nv-controls-title">
          <Mouse size={16} aria-hidden="true" /> Controls and file types
        </h2>
        <button
          aria-label="Close"
          className="nv-icon-button"
          onClick={onClose}
          type="button"
        >
          <X size={16} />
        </button>
      </header>
      <p className="nv-controls-hint">
        Viewer keys work while the pointer is over the viewer.
      </p>
      {(filesFirst ? [...FILES, ...controls] : [...controls, ...FILES]).map(
        (section) => (
          <section key={section.title}>
            <h3>{section.title}</h3>
            <dl>
              {section.rows.map(([keys, action]) => (
                <div key={keys}>
                  <dt>
                    <kbd>{keys}</kbd>
                  </dt>
                  <dd>{action}</dd>
                </div>
              ))}
            </dl>
          </section>
        ),
      )}
    </dialog>
  )
}

/** On the 3D view: what the wheel does there, and the way back to zoom. */
export function WheelBadge({
  planeLabel,
  onZoom,
}: {
  /** The clip plane the wheel moves, or undefined when it zooms. */
  planeLabel: string | undefined
  onZoom: () => void
}): JSX.Element {
  if (!planeLabel) {
    return (
      <span
        className="nv-wheel-badge"
        title="Scroll to zoom. Click a clip plane (or press C) to move it with the wheel instead."
      >
        <Mouse size={13} aria-hidden="true" /> Zoom
      </span>
    )
  }
  return (
    <button
      className="nv-wheel-badge is-plane"
      onClick={onZoom}
      title={`The wheel moves the ${planeLabel} clip plane. Click to zoom with it again.`}
      type="button"
    >
      <Mouse size={13} aria-hidden="true" /> {planeLabel} plane
      <X size={12} aria-hidden="true" />
    </button>
  )
}
