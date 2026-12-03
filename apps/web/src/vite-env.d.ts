/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_PUBLISHABLE_KEY: string
  /** "off" while Supabase "Confirm email" is disabled: hides flows that need email. */
  readonly VITE_EMAIL_CONFIRMATION?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
