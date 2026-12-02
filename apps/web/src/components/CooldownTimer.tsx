import { useEffect, useState } from 'react'

interface Props {
  nextPlaceAt: number
}

export function CooldownTimer({ nextPlaceAt }: Props) {
  // Remount on every new deadline so `now` starts fresh from the useState
  // initializer, instead of resetting it with setState inside the effect.
  return <Countdown key={nextPlaceAt} nextPlaceAt={nextPlaceAt} />
}

function Countdown({ nextPlaceAt }: Props) {
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (nextPlaceAt <= Date.now()) return

    const intervalId = setInterval(() => {
      const t = Date.now()
      setNow(t)
      if (t >= nextPlaceAt) clearInterval(intervalId)
    }, 1000)

    return () => clearInterval(intervalId)
  }, [nextPlaceAt])

  const remaining = Math.max(0, nextPlaceAt - now)

  useEffect(() => {
    document.title = remaining > 0 ? `(${formatDuration(remaining)}) UTPlace` : 'Ready to Place · UTPlace'
  }, [remaining])

  // Restore the plain title when the timer goes away (e.g. navigating to a legal page).
  useEffect(() => () => { document.title = 'UTPlace' }, [])

  if (remaining <= 0) {
    return <div className="cooldown">Ready to place!</div>
  }

  return <div className="cooldown">Next pixel in {formatDuration(remaining)}</div>
}

function formatDuration(ms: number) {
  const totalSeconds = Math.ceil(ms / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${seconds.toString().padStart(2, '0')}`
}
