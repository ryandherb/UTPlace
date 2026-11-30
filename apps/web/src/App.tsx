import { useEffect, useRef, useState } from 'react'
import { type CanvasHandle, CanvasView } from './components/CanvasView.tsx'
import { Palette } from './components/Palette.tsx'
import { CooldownTimer } from './components/CooldownTimer.tsx'
import { LoginForm } from './components/LoginForm.tsx'
import { connectSocket } from './lib/socket.ts'
import { getCanvas, placePixel } from './lib/api.ts'

function App() {
  const [canvas, setCanvas] = useState<Uint8Array | null>(null)
  const [color, setColor] = useState(3)
  const [nextPlaceAt] = useState(0)
  
  const canvasRef = useRef<CanvasHandle>(null); 

  useEffect(() => {
    // TODO: load initial state
    //  getMe().then(...)              (needs GET /api/me; decide whether to show LoginForm)
    getCanvas().then(setCanvas); 
  }, [])

  useEffect(() => {
    return connectSocket((msg) => {
      console.log('ws:', msg)
      // TODO: when msg.type === 'pixel', paint it on the canvas.
      if(msg.type === 'pixel'){
        canvasRef.current?.paintPixel(msg.x, msg.y, msg.color); 
      }
    })
  }, [])

  function handlePixelClick(x: number, y: number) {
    console.log('TODO: placePixel', { x, y, color });
    placePixel({x, y, color});
  }

  return (
    <div className="app">
      <header>
        <h1>UTPlace</h1>
        <LoginForm />
      </header>
      <CanvasView ref={canvasRef} data={canvas} onPixelClick={handlePixelClick} />
      <footer>
        <Palette selected={color} onSelect={setColor} />
        <CooldownTimer nextPlaceAt={nextPlaceAt} />
      </footer>
    </div>
  )
}

export default App
