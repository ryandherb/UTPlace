interface Props {
  /** Unix ms when the user can place next; 0 = ready. */
  nextPlaceAt: number
}

/**
 * Shows "Ready!" or a countdown.
 *
 * TODO: make it tick. useState(Date.now()) + a setInterval(…, 1000) in useEffect that
 *  updates `now`; remaining = Math.max(0, nextPlaceAt - now); format as m:ss.
 */
export function CooldownTimer({ nextPlaceAt }: Props) {
  const ready = nextPlaceAt === 0
  return <div className="cooldown">{ready ? 'Ready to place!' : 'On cooldown…'}</div>
}
