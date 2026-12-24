import { useEffect, useRef } from 'react'
import { isEditableTarget } from '../components/ControlsHelp'

/** While a stage tool is in hand, Escape puts it away and ⌘Z or Ctrl+Z
 *  (with Shift, redo) steps through its work. */
export function useToolKeys(
  isActive: boolean,
  keys: { leave(): void; undo(): void; redo(): void },
): void {
  const keysRef = useRef(keys)
  keysRef.current = keys
  useEffect(() => {
    if (!isActive) return
    function onKeyDown(event: KeyboardEvent): void {
      if (event.defaultPrevented || isEditableTarget(event.target)) return
      if (document.querySelector('dialog[open]')) return
      const { leave, undo, redo } = keysRef.current
      const isCommand = (event.metaKey || event.ctrlKey) && !event.altKey
      if (event.key === 'Escape') leave()
      else if (isCommand && event.key.toLowerCase() === 'z')
        event.shiftKey ? redo() : undo()
      else return
      event.preventDefault()
    }
    // On the document, so it claims Escape before full screen's on the window.
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [isActive])
}
