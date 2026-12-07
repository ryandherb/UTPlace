import { CensorType, Profanity } from '@2toad/profanity'

/**
 * The chat profanity filter, hardened against look-alike letters.
 *
 * The word list is plain ASCII, so "fück", "ƒuck", "fuсk" (Cyrillic с) or "f̶u̶c̶k̶" would slip
 * past it. Before matching, each character is folded to the plain letter it looks like:
 * accents and other combining marks are dropped, and letters from other scripts that are
 * drawn like Latin ones are mapped across. Matches found in the folded text are censored
 * in the original, so the rest of the message keeps its accents ("café" stays "café").
 *
 * Messages arrive already through cleanText (NFKC, invisible characters removed).
 */

/** Stands in for censored text while locating matches; can't be part of a word. */
const SENTINEL = '\u0000'

/** What a profane word is replaced with in the message everyone sees. */
const GRAWLIX = new Profanity().options.grawlix

/**
 * Whole words only: substring matching would mask parts of ordinary words mid-sentence.
 * It censors with the sentinel; censorProfanity puts the grawlix in.
 */
const profanity = new Profanity({ wholeWord: true, grawlix: SENTINEL, grawlixChar: SENTINEL })

/**
 * Letters NFKD doesn't decompose into a Latin letter but that read as one. Keys are
 * lowercase: characters are lowercased before lookup.
 */
const LOOKALIKES: Record<string, string> = {
  // Latin letters with a built-in stroke or that are ligatures
  'ø': 'o', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'ħ': 'h', 'ı': 'i', 'ȷ': 'j', 'ŧ': 't', 'ƒ': 'f',
  'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ɑ': 'a', 'ɡ': 'g', 'ɩ': 'i', 'ʋ': 'v', 'ƙ': 'k', 'ɓ': 'b',
  // Cyrillic
  'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c',
  'т': 't', 'у': 'y', 'х': 'x', 'ѕ': 's', 'і': 'i', 'ј': 'j', 'ԁ': 'd', 'ӏ': 'l', 'ү': 'y',
  'һ': 'h', 'ԛ': 'q', 'ԝ': 'w', 'ь': 'b',
  // Greek
  'α': 'a', 'β': 'b', 'ε': 'e', 'η': 'n', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p',
  'τ': 't', 'υ': 'u', 'χ': 'x', 'ω': 'w', 'ϲ': 'c', 'ς': 's',
}

const MARKS = /\p{M}/gu

type Folded = {
  text: string
  /** For each UTF-16 unit of `text`: where the character it came from starts and ends in the original. */
  from: number[]
  to: number[]
}

function fold(original: string): Folded {
  let text = ''
  const from: number[] = []
  const to: number[] = []
  let i = 0
  for (const ch of original) {
    let out = ''
    for (const c of ch.toLowerCase().normalize('NFKD').replace(MARKS, '')) out += LOOKALIKES[c] ?? c
    out = out.replaceAll(SENTINEL, '')
    for (let k = 0; k < out.length; k++) {
      from.push(i)
      to.push(i + ch.length)
    }
    text += out
    i += ch.length
  }
  return { text, from, to }
}

/**
 * Where the word list matches `text`, as [start, end) ranges, using only the library's
 * public API: censoring the first letter of each match (length-preserving) gives the
 * starts, and the untouched stretches between whole-word censors give the ends.
 */
function matchRanges(text: string): [number, number][] {
  const firsts = profanity.censor(text, CensorType.FirstChar)
  const starts: number[] = []
  for (let i = firsts.indexOf(SENTINEL); i !== -1; i = firsts.indexOf(SENTINEL, i + 1)) starts.push(i)
  if (starts.length === 0) return []

  const between = profanity.censor(text, CensorType.Word).split(SENTINEL)
  return starts.map((start, j) => {
    const nextStart = j + 1 < starts.length ? starts[j + 1] : text.length
    const gap = between[j + 1]
    let end = Math.max(start + 1, nextStart - gap.length)
    // The library appends "_" to the censor of a word that contained one: that "_" stood
    // for the match's last character, not the text after it.
    if (gap.startsWith('_') && text.slice(start, end + 1).includes('_')) end++
    return [start, end]
  })
}

/** Matches in `text`, as ranges of the original, from both the text as typed and its folded form. */
function profaneRanges(text: string): [number, number][] {
  const typed = text.replaceAll(SENTINEL, ' ')
  const ranges = matchRanges(typed)

  const folded = fold(typed)
  if (folded.text !== typed) {
    for (const [s, e] of matchRanges(folded.text)) {
      // Run on to the next kept character, so marks stacked on the last letter go too.
      const end = e < folded.text.length ? Math.max(folded.to[e - 1], folded.from[e]) : typed.length
      ranges.push([folded.from[s], end])
    }
  }

  ranges.sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const r of ranges) {
    const last = merged.at(-1)
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([...r])
  }
  return merged
}

export function containsProfanity(text: string): boolean {
  return profaneRanges(text).length > 0
}

/** `text` with each profane word replaced by a grawlix. */
export function censorProfanity(text: string): string {
  let out = ''
  let last = 0
  for (const [s, e] of profaneRanges(text)) {
    out += text.slice(last, s) + GRAWLIX
    last = e
  }
  return out + text.slice(last)
}
