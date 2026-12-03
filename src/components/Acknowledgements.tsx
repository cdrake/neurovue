import { Scale, X } from 'lucide-react'
import { type JSX, useEffect, useRef, useState } from 'react'

/** Third-party notices (scripts/notices.cjs writes them at build time). */
export function Acknowledgements({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}): JSX.Element {
  const ref = useRef<HTMLDialogElement>(null)
  const [notices, setNotices] = useState<string | null>(null)
  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
    if (!open || notices !== null) return
    fetch('notices.txt')
      .then((response) => (response.ok ? response.text() : Promise.reject()))
      .then(setNotices, () =>
        setNotices('Notices are not included in this build.'),
      )
  }, [open, notices])
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape already closes it.
    <dialog
      aria-labelledby="nv-notices-title"
      className="nv-controls-help nv-notices"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      onClose={onClose}
      ref={ref}
    >
      <header>
        <h2 id="nv-notices-title">
          <Scale size={16} aria-hidden="true" /> Acknowledgements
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
      <pre>{notices ?? 'Loading…'}</pre>
    </dialog>
  )
}
