import { useEffect, useRef, useState } from 'react'
import { type CanvasHandle, CanvasView } from './components/CanvasView.tsx'
import { Palette } from './components/Palette.tsx'
import { CooldownTimer } from './components/CooldownTimer.tsx'
import { LoginForm } from './components/LoginForm.tsx'
import { connectSocket } from './lib/socket.ts'
import { getCanvas, getMe, placePixel } from './lib/api.ts'

type ApiError = Error & { status?: number; body?: { nextPlaceAt?: number } }

function App() {
  const [canvas, setCanvas] = useState<Uint8Array | null>(null)
  const [color, setColor] = useState(3)
  const [nextPlaceAt, setNextPlaceAt] = useState(0)
  const [showLoginForm, setShowLoginForm] = useState<boolean>(false)

  const canvasRef = useRef<CanvasHandle>(null)

  useEffect(() => {
    getMe()
      .then((me) => {
        setShowLoginForm(!me.user)
        setNextPlaceAt(me.nextPlaceAt)
      })
      .catch((err) => {
        console.error('GET /api/me failed', err)
        setShowLoginForm(true)
      })
    getCanvas().then(setCanvas)
  }, [])

  useEffect(() => {
    return connectSocket({
      onMessage: (msg) => {
        if (msg.type === 'pixel') {
          canvasRef.current?.paintPixel(msg.x, msg.y, msg.color)
        }
      },
      // Pixels placed while we were offline were never delivered; reload the full canvas.
      onReconnect: () => {
        getCanvas()
          .then(setCanvas)
          .catch((err) => console.error('GET /api/canvas failed after reconnect', err))
      },
    })
  }, [])

  async function handlePixelClick(x: number, y: number) {
    try {
      const res = await placePixel({ x, y, color })
      setNextPlaceAt(res.nextPlaceAt)
    } catch (e) {
      const err = e as ApiError
      if (err.status === 401) {
        setShowLoginForm(true)
      } else if (err.status === 429 && err.body?.nextPlaceAt) {
        setNextPlaceAt(err.body.nextPlaceAt)
      } else {
        console.error('placePixel failed', err)
      }
    }
  }

  return (
    <div className="app">
      <header>
        <h1>UTPlace</h1>
        {showLoginForm && <LoginForm />}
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
