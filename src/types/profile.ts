// Profile types matching Rust backend

export type BrowserType = 'Chrome' | 'Edge'

export interface BrowserProfile {
  id: string
  name: string
  browser: BrowserType
  user_email: string | null
  avatar_icon: string | null
  path: string
}

export interface ProfileWithStatus extends BrowserProfile {
  is_running: boolean
  browser_running: boolean
  background_only: boolean
  probably_running: boolean
}
