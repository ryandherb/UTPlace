import { useEffect, useReducer, useRef, useState } from 'react'
import { hasRole, type Role } from '@utplace/shared'
import { type CanvasHandle, CanvasView, type HoverPixel } from './components/CanvasView.tsx'
import { PixelTooltip } from './components/PixelTooltip.tsx'
import { clearPixelInfo, invalidatePixel, invalidateRegion } from './lib/pixelInfo.ts'
import { Palette } from './components/Palette.tsx'
import { CooldownTimer } from './components/CooldownTimer.tsx'
import { LoginForm, NewPasswordForm } from './components/LoginForm.tsx'
import { connectSocket, type SocketHandle } from './lib/socket.ts'
import { type CanvasData, exchange, getCanvas, getMe, logout, placePixel } from './lib/api.ts'
import { clearAuthHash, supabase, urlAuthError, urlAuthType } from './lib/supabase.ts'
import AdminPanel from './components/AdminPanel.tsx'
import { AnnouncementBanner } from './components/AnnouncementBanner.tsx'
import { OnlineButton } from './components/OnlineButton.tsx'
import { LeaderboardButton } from './components/LeaderboardButton.tsx'
import { DisplayNameEditor } from './components/DisplayNameEditor.tsx'
import { type Announcement, isDismissed } from './lib/announcement.ts'
import { ChatPanel } from './components/ChatPanel.tsx'
import { chatReducer, initialChatState, isChatMessage } from './lib/chat.ts'
import { applyBoardUpdates, type BoardUpdate } from './lib/boardUpdates.ts'
import { HistoryExport } from './components/HistoryExport.tsx'
import { HeaderButton } from './components/HeaderButton.tsx'
import { Link } from 'react-router'

type ApiError = Error & { status?: number; body?: { nextPlaceAt?: number } }

function App() {
  const [canvas, setCanvas] = useState<CanvasData | null>(null)
  const [color, setColor] = useState(3)
  const [nextPlaceAt, setNextPlaceAt] = useState(0)
  const [showLoginForm, setShowLoginForm] = useState<boolean>(false)
  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [displayName, setDisplayName] = useState<string | null>(null)
  const [role, setRole] = useState<Role | null>(null)
  const isAdmin = role === 'admin'
  const isMod = role !== null && hasRole(role, 'mod')
  const [settingPassword, setSettingPassword] = useState(false)
  const [authNotice, setAuthNotice] = useState<string | null>(urlAuthError)
  const [announcement, setAnnouncement] = useState<Announcement | null>(null);
  const [hover, setHover] = useState<HoverPixel | null>(null)
  const [online, setOnline] = useState<number | null>(null)
  // The socket waits for the first /api/me so it connects once, as the right user.
  const [authReady, setAuthReady] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [chat, dispatchChat] = useReducer(chatReducer, initialChatState)
  const socketRef = useRef<SocketHandle | null>(null)
  /** Read from socket callbacks, which outlive renders. */
  const chatOpenRef = useRef(false)
  /** A chat-join reached some socket since the panel opened, so a rejoin means we missed things. */
  const chatJoinSent = useRef(false)

  const canvasRef = useRef<CanvasHandle>(null)
  /**
   * Live pixel updates received while GET /api/canvas is in flight, or null when no load is.
   * The download may predate them, so they are applied to it before it is shown.
   */
  const pendingUpdates = useRef<BoardUpdate[] | null>(null)
  /** Bumped by each canvas load, so only the newest one is shown. */
  const canvasLoadId = useRef(0)

  async function refreshMe() {
    try {
      const me = await getMe()
      setUserEmail(me.user?.email ?? null)
      setDisplayName(me.user?.displayName ?? null)
      setRole(me.user?.role ?? null)
      setShowLoginForm(!me.user)
      setNextPlaceAt(me.nextPlaceAt)
    } catch (err) {
      console.error('GET /api/me failed', err)
      setShowLoginForm(true)
    } finally {
      setAuthReady(true)
    }
  }

  function handleLoggedIn() {
    setSettingPassword(false)
    setAuthNotice(null)
    clearAuthHash()
    void refreshMe()
  }

  async function handleLogout() {
    await logout()
    setUserEmail(null)
    setDisplayName(null)
    setRole(null)
    clearPixelInfo()
    setShowLoginForm(true)
    setNextPlaceAt(0)
  }

  useEffect(() => {
    // The Supabase client never persists sessions, so a session here can only come from
    // an email link in the URL: a confirmed sign-up (log straight in) or a password reset.
    supabase.auth
      .getSession()
      .then(async ({ data }) => {
        const session = data.session
        if (!session) {
          clearAuthHash()
          return
        }
        if (urlAuthType === 'recovery') {
          setSettingPassword(true)
          return
        }
        try {
          await exchange(session.access_token)
        } catch (err) {
          setAuthNotice((err as Error).message)
        }
        clearAuthHash()
      })
      .finally(() => refreshMe())
  }, [])

  // The server reads who we are from the session cookie when the socket opens (for the
  // admin "who's online" list), so open a fresh socket whenever we log in or out.
  const socketIdentity = userEmail ?? ''

  useEffect(() => {
    if (!authReady) return

    /**
     * Download the whole canvas. Call it once the socket is open: pixels placed while
     * the download is in flight are held in pendingUpdates and applied on top, so none
     * fall in the gap between the snapshot and the live feed.
     */
    function loadCanvas(reason: string) {
      const id = ++canvasLoadId.current
      pendingUpdates.current = []
      clearPixelInfo()
      getCanvas()
        .then((next) => {
          if (id !== canvasLoadId.current) return
          applyBoardUpdates(next, pendingUpdates.current ?? [])
          pendingUpdates.current = null
          setCanvas(next)
        })
        .catch((err) => {
          if (id === canvasLoadId.current) pendingUpdates.current = null
          console.error(`GET /api/canvas failed (${reason})`, err)
        })
    }

    // If the socket can't connect (e.g. a network that blocks WebSockets), still show the
    // board. When the socket does open, it loads again with the live feed lined up.
    let opened = false
    const fallback = setTimeout(() => {
      if (!opened) loadCanvas('socket not open yet')
    }, 5_000)

    const socket = connectSocket({
      onOpen: () => {
        // Every open: the first load, a reconnect, or a new account. Pixels sent while we
        // had no socket were never delivered, so take a fresh copy of the board.
        opened = true
        loadCanvas('socket opened')

        // The server forgets chat membership with the old socket; join again.
        if (chatOpenRef.current) {
          if (chatJoinSent.current) dispatchChat({ type: 'rejoining' })
          chatJoinSent.current = socket.send({ type: 'chat-join' })
        }
      },
      onMessage: (msg) => {
        if (isChatMessage(msg)) {
          dispatchChat({ type: 'server', msg })
        } else if (msg.type === 'pixel') {
          pendingUpdates.current?.push(msg)
          canvasRef.current?.paintPixel(msg.x, msg.y, msg.color)
          invalidatePixel(msg.x, msg.y)
        } else if (msg.type === 'region') {
          pendingUpdates.current?.push(msg)
          canvasRef.current?.paintRegion(msg.x1, msg.y1, msg.x2, msg.y2, msg.color)
          invalidateRegion(msg.x1, msg.y1, msg.x2, msg.y2)
        } else if (msg.type === 'announcement') {
          const next = { message: msg.message, sentAt: msg.sentAt }
          setAnnouncement(isDismissed(next) ? null : next)
        } else if (msg.type === 'announcement-clear') {
          setAnnouncement(null)
        } else if (msg.type === 'hello' || msg.type === 'online') {
          setOnline(msg.online)
        } else if (msg.type === 'kicked') {
          // Banned: the server already dropped every session. Show the page signed out;
          // the new identity opens a fresh (logged-out) socket.
          setUserEmail(null)
          setDisplayName(null)
          setRole(null)
          clearPixelInfo()
          setNextPlaceAt(0)
          setAuthNotice('You were signed out by a moderator.')
          setShowLoginForm(true)
        } else if (msg.type === 'resize') {
          setHover(null)
          loadCanvas('resize')
        }
      },
    })
    socketRef.current = socket
    return () => {
      clearTimeout(fallback)
      socket.close()
      if (socketRef.current === socket) socketRef.current = null
    }
  }, [authReady, socketIdentity])

  function openChat() {
    chatOpenRef.current = true
    setChatOpen(true)
    dispatchChat({ type: 'reset' })
    // If the socket isn't open yet, onOpen sends the join when it is.
    chatJoinSent.current = socketRef.current?.send({ type: 'chat-join' }) ?? false
  }

  function closeChat() {
    chatOpenRef.current = false
    chatJoinSent.current = false
    setChatOpen(false)
    socketRef.current?.send({ type: 'chat-leave' })
  }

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
        <div className="brand">
          <h1>UTPlace</h1>
          {online !== null && <OnlineButton online={online} />}
          <HeaderButton aria-pressed={chatOpen} onClick={() => (chatOpen ? closeChat() : openChat())}>
            Chat
          </HeaderButton>
          <HeaderButton aria-pressed={historyOpen} onClick={() => setHistoryOpen(true)}>
            History
          </HeaderButton>
          <LeaderboardButton signedIn={userEmail !== null} />
        </div>
        {isAdmin &&
          <AdminPanel size={canvas} />
        }
        {settingPassword ? (
          <NewPasswordForm onLoggedIn={handleLoggedIn} />
        ) : showLoginForm ? (
          <LoginForm key={authNotice ?? ''} onLoggedIn={handleLoggedIn} notice={authNotice} />
        ) : (
          userEmail && (
            <div className="account">
              <DisplayNameEditor email={userEmail} displayName={displayName} onChange={setDisplayName} />
              {isAdmin && <span className="role-badge">Admin</span>}
              <HeaderButton onClick={handleLogout}>Log out</HeaderButton>
            </div>
          )
        )}
      </header>
      {announcement && (
        <AnnouncementBanner announcement={announcement} onDismiss={() => setAnnouncement(null)} />
      )}
      <CanvasView ref={canvasRef} canvas={canvas} onPixelClick={handlePixelClick} onHoverPixel={setHover} syncUrl />
      {historyOpen && <HistoryExport onClose={() => setHistoryOpen(false)} />}
      <PixelTooltip hover={hover} isAdmin={isAdmin} />
      {chatOpen && (
        <ChatPanel
          state={chat}
          canSend={userEmail !== null}
          isMod={isMod}
          onSend={(text) => {
            dispatchChat({ type: 'clear-error' })
            return socketRef.current?.send({ type: 'chat-send', text }) ?? false
          }}
          onClearError={() => dispatchChat({ type: 'clear-error' })}
          onClose={closeChat}
        />
      )}
      <footer>
        <Palette selected={color} onSelect={setColor} />
        <CooldownTimer nextPlaceAt={nextPlaceAt} />
        {/* New tab, so reading them doesn't drop the canvas, socket and chat. */}
        <nav className="footer-legal" aria-label="Legal">
          <Link to="/privacy" target="_blank" rel="noopener">Privacy</Link>
          <Link to="/terms" target="_blank" rel="noopener">Terms</Link>
          <a href='https://ryandherber.dev'>Created by Ryan Herber</a>
        </nav>
      </footer>
    </div>
  )
}

export default App
