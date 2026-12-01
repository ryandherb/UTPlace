import { useEffect, type ReactNode } from 'react'
import { Link } from 'react-router'

interface Props {
  title: string
  /** Shown as "Last updated: …"; change it whenever the text changes. */
  updated: string
  children: ReactNode
}

/** Shared layout for the privacy policy and terms: a plain, readable text page. */
export function LegalPage({ title, updated, children }: Props) {
  useEffect(() => {
    document.title = `${title} · UTPlace`
    return () => { document.title = 'UTPlace' }
  }, [title])

  return (
    <div className="legal">
      <header>
        <h1><Link to="/" className="legal-home">UTPlace</Link></h1>
        <Link to="/">Back to the canvas</Link>
      </header>
      <main className="legal-body">
        <h2>{title}</h2>
        <p className="legal-updated">Last updated: {updated}</p>
        {children}
        <nav className="legal-links" aria-label="Legal">
          <Link to="/privacy">Privacy Policy</Link>
          <Link to="/terms">Terms of Service</Link>
        </nav>
      </main>
    </div>
  )
}
