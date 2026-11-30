import { PALETTE } from '@utplace/shared'

interface Props {
  selected: number
  onSelect: (color: number) => void
}

/** Color picker. Works as-is. */
export function Palette({ selected, onSelect }: Props) {
  return (
    <div className="palette">
      {PALETTE.map((hex, i) => (
        <button
          key={hex}
          className={`swatch${i === selected ? ' selected' : ''}`}
          style={{ background: hex }}
          onClick={() => onSelect(i)}
          aria-label={`Color ${i}`}
        />
      ))}
    </div>
  )
}
