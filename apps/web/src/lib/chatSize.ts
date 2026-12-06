/** The chat panel's size, as the reader last left it. CSS still caps it to the viewport. */
export type ChatSize = { width: number; height: number }

const STORAGE_KEY = 'utplace.chatSize'

/** Matches the stylesheet's default (36rem × 24rem). */
export const DEFAULT_CHAT_SIZE: ChatSize = { width: 576, height: 384 }
export const MIN_CHAT_SIZE: ChatSize = { width: 260, height: 200 }

/** Clamp to the minimum and to what fits on screen beside the header and footer. */
export function clampChatSize({ width, height }: ChatSize): ChatSize {
  return {
    width: Math.round(Math.max(MIN_CHAT_SIZE.width, Math.min(width, window.innerWidth - 32))),
    height: Math.round(Math.max(MIN_CHAT_SIZE.height, Math.min(height, window.innerHeight - 160))),
  }
}

export function loadChatSize(): ChatSize {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null') as Partial<ChatSize> | null
    if (saved && Number.isFinite(saved.width) && Number.isFinite(saved.height)) {
      return { width: saved.width!, height: saved.height! }
    }
  } catch {
    // Storage blocked or garbled: fall back to the default.
  }
  return DEFAULT_CHAT_SIZE
}

export function saveChatSize(size: ChatSize | null): void {
  try {
    if (size) localStorage.setItem(STORAGE_KEY, JSON.stringify(size))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Not remembered; it still applies for this visit.
  }
}
