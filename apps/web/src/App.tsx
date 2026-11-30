import { useEffect, useState } from 'react'
import { CanvasView } from './components/CanvasView.tsx'
import { Palette } from './components/Palette.tsx'
import { CooldownTimer } from './components/CooldownTimer.tsx'
import { LoginForm } from './components/LoginForm.tsx'
import { connectSocket } from './lib/socket.ts'

function App() {
  const [canvas] = useState<Uint8Array | null>(null)
  const [color, setColor] = useState(3)
  const [nextPlaceAt] = useState(0)

  useEffect(() => {
    // TODO: load initial state
    //  getCanvas().then(setCanvas)    (needs GET /api/canvas implemented)
    //  getMe().then(...)              (needs GET /api/me; decide whether to show LoginForm)
  }, [])

  useEffect(() => {
    return connectSocket((msg) => {
      console.log('ws:', msg)
      // TODO: when msg.type === 'pixel', paint it on the canvas.
    })
  }, [])

  function handlePixelClick(x: number, y: number) {
    console.log('TODO: placePixel', { x, y, color })
    // TODO: await placePixel({ x, y, color }); update nextPlaceAt from the response;
    //  on 401 show the login form, on 429 show the cooldown.
  }

  return (
    <div className="app">
      <header>
        <h1>UTPlace</h1>
        <LoginForm />
      </header>
      <CanvasView data={canvas} onPixelClick={handlePixelClick} />
      <footer>
        <Palette selected={color} onSelect={setColor} />
        <CooldownTimer nextPlaceAt={nextPlaceAt} />
      </footer>
    </div>
  )
}

export default App
