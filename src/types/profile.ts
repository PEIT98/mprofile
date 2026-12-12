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

export type RunningStatus = 'running' | 'likely_running' | 'no_window' | 'unknown'

export interface ProfileWithStatus extends BrowserProfile {
  running_status: RunningStatus
}
