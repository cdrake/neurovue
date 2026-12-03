import { type JSX, useEffect, useLayoutEffect, useRef, useState } from 'react'

interface ShapeLabelMenuProps {
  // Where it was opened, in stage CSS px.
  x: number
  y: number
  text: string
  area: string | null
  // A text box opens straight to its text: it has nothing else to pick.
  isText: boolean
  onSave(text: string): void
  onClose(): void
}

/** A shape's context menu: edit its label, or put its area back. */
export function ShapeLabelMenu({
  x,
  y,
  text,
  area,
  isText,
  onSave,
  onClose,
}: ShapeLabelMenuProps): JSX.Element {
  const [isEditing, setIsEditing] = useState(isText)
  const [at, setAt] = useState({ left: x, top: y })
  const menuRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  // Keep it inside the stage: a landscape phone is short as well as narrow.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure when the editor replaces the menu.
  useLayoutEffect(() => {
    const menu = menuRef.current
    const stage = menu?.offsetParent
    if (!menu || !stage) return
    setAt({
      left: Math.max(0, Math.min(x, stage.clientWidth - menu.offsetWidth)),
      top: Math.max(0, Math.min(y, stage.clientHeight - menu.offsetHeight)),
    })
  }, [x, y, isEditing])

  // A press elsewhere keeps what was typed, as leaving a field does.
  useEffect(() => {
    function onDown(event: PointerEvent): void {
      if (menuRef.current?.contains(event.target as Node)) return
      if (inputRef.current) onSave(inputRef.current.value)
      else onClose()
    }
    window.addEventListener('pointerdown', onDown, { capture: true })
    return () =>
      window.removeEventListener('pointerdown', onDown, { capture: true })
  }, [onSave, onClose])

  return (
    <div
      className="nv-shape-menu"
      ref={menuRef}
      role={isEditing ? 'dialog' : 'menu'}
      style={at}
    >
      {isEditing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            onSave(inputRef.current?.value ?? '')
          }}
        >
          <input
            ref={inputRef}
            aria-label={isText ? 'Text' : 'Label'}
            defaultValue={text}
            placeholder={area ?? (isText ? 'Text' : 'Label')}
            // biome-ignore lint/a11y/noAutofocus: the field is what was asked for.
            autoFocus
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return
              event.stopPropagation()
              onClose()
            }}
          />
        </form>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            // biome-ignore lint/a11y/noAutofocus: a menu takes focus when opened.
            autoFocus
            onClick={() => setIsEditing(true)}
          >
            Edit label…
          </button>
          {area ? (
            <button type="button" role="menuitem" onClick={() => onSave(area)}>
              Show area
            </button>
          ) : null}
        </>
      )}
    </div>
  )
}
