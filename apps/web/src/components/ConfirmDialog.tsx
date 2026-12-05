import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * "Are you sure?" over the console. Spells out what will happen; with `typeToConfirm`,
 * the confirm button stays disabled until that word is typed. Escape cancels just this
 * dialog, not the console behind it.
 */
export function ConfirmDialog({ title, children, confirmLabel, typeToConfirm, onConfirm, onCancel }: {
  title: string
  children: ReactNode
  confirmLabel: string
  typeToConfirm?: string
  onConfirm: () => void
  onCancel: () => void
}) {
  const [typed, setTyped] = useState('')
  const cancelRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const ready = !typeToConfirm || typed.trim().toUpperCase() === typeToConfirm

  const cancel = useRef(onCancel)
  useEffect(() => {
    cancel.current = onCancel
  })

  useEffect(() => {
    // Focus the safe choice (or the box to type in), never the confirm button.
    ;(inputRef.current ?? cancelRef.current)?.focus()
    // Capture on window runs before the console's Escape handler on document.
    function onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      cancel.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  // Portaled to <body>: a <form> can't sit inside the Fill/Resize <form> that opens it.
  return createPortal(
    <div
      className="admin-confirm-backdrop"
      role="presentation"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel() }}
    >
      <form
        className="admin-confirm"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="admin-confirm-title"
        onSubmit={(e) => {
          e.preventDefault()
          // React bubbles through portals; don't let this reach the form that opened us.
          e.stopPropagation()
          if (ready) onConfirm()
        }}
      >
        <h2 id="admin-confirm-title">{title}</h2>
        <div className="admin-confirm-body">{children}</div>
        {typeToConfirm && (
          <label className="admin-confirm-type">
            Type <strong>{typeToConfirm}</strong> to confirm
            <input
              ref={inputRef}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
        )}
        <div className="admin-confirm-actions">
          <button type="button" ref={cancelRef} onClick={onCancel}>Cancel</button>
          <button type="submit" className="admin-confirm-danger" disabled={!ready}>{confirmLabel}</button>
        </div>
      </form>
    </div>,
    document.body,
  )
}
