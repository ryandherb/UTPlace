import type { ButtonHTMLAttributes } from 'react'

type HeaderButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Show a small coloured dot before the label (e.g. the green "online" dot). */
  dot?: boolean
}

/**
 * The standard top-bar button: a small outlined pill. Shows as active while
 * `aria-pressed` or `aria-expanded` is true, so toggles need no extra styling.
 */
export function HeaderButton({ className, dot, type = 'button', children, ...rest }: HeaderButtonProps) {
  const classes = ['header-button', dot && 'header-button--dot', className].filter(Boolean).join(' ')
  return (
    <button type={type} className={classes} {...rest}>
      {children}
    </button>
  )
}
