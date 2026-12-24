import { isTauri } from '@tauri-apps/api/core'
import { Lightbulb } from 'lucide-react'
import { type JSX, useState } from 'react'
import { COARSE_POINTER } from '../domain/stageControls'
import { tipOfTheDayIndex } from '../domain/tipOfTheDay'
import { EXPRESS_VIEW_SHORTCUT } from '../hooks/useNativeMenu'
import { accel } from './ControlsHelp'

const ZOOM_KEY = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl'

// Keep these true to the controls sheet (ControlsHelp.tsx).
const SLIDE_TIP =
  'Open a microscopy slide from a sample or a URL, under Microscopy below.'

const TOUCH_TIPS = [
  'Pinch a 2D view to zoom. Zoomed in, a drag pans and a tap still moves the crosshair.',
  'Double-tap a 2D view to fit the slices again.',
  'With Draw on, draw with Apple Pencil; after that a finger only moves the view.',
  'With Shapes on, hold a shape to label it.',
  SLIDE_TIP,
  'In the 3D view, a plane chip picks a clip plane and the slider moves it.',
  'The keyboard button in the header lists every control.',
]

const MOUSE_TIPS = [
  `Hold ${ZOOM_KEY} and scroll a 2D view to zoom at the pointer. Hold ${ZOOM_KEY} and drag to pan, zoomed or not.`,
  'Double-click a 2D view to fit the slices again.',
  'Right-drag a 2D view to adjust contrast (window/level).',
  'In the 3D view, press C to pick a clip plane; the wheel then moves it.',
  'In the 3D view, press 1, 3 or 7 for a coronal, sagittal or axial view. Add Ctrl for the opposite side.',
  'Over a 2D view, H and L move the crosshair left and right; J and K, posterior and anterior.',
  'With Shapes on, right-click a shape to label it.',
  SLIDE_TIP,
  ...(isTauri()
    ? [
        `${accel('E')} exports a bundle: the volumes and the view, ready to send or reopen.`,
      ]
    : []),
  `${EXPRESS_VIEW_SHORTCUT} switches between the express and dataset views.`,
  'Scroll the dataset desktop to zoom its thumbnails.',
  'Press ? for every control.',
]

const TIPS = COARSE_POINTER ? TOUCH_TIPS : MOUSE_TIPS

/** A tip a day on the Welcome screen, as VS Code does; Next shows another. */
export function WelcomeTip(): JSX.Element {
  const [index, setIndex] = useState(() =>
    tipOfTheDayIndex(new Date(), TIPS.length),
  )
  return (
    <p className="nv-welcome-tip">
      <Lightbulb aria-hidden="true" size={15} />
      <span aria-live="polite">
        <strong>Tip:</strong> {TIPS[index]}
      </span>
      <button onClick={() => setIndex((index + 1) % TIPS.length)} type="button">
        Next tip
      </button>
    </p>
  )
}
