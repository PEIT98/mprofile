// Tauri IPC wrapper with browser fallback
import { invoke } from '@tauri-apps/api/core'
import type { ProfileWithStatus } from '../types/profile'

// Check if running in Tauri context (v2)
function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

// Mock data for browser development
const mockProfiles: ProfileWithStatus[] = [
  {
    id: 'Default',
    name: 'Default Profile',
    browser: 'Chrome',
    user_email: 'user@example.com',
    avatar_icon: null,
    path: 'C:\\Users\\User\\AppData\\Local\\Google\\Chrome\\User Data\\Default',
    running_status: 'no_window',
  },
  {
    id: 'Profile 1',
    name: 'Work',
    browser: 'Edge',
    user_email: 'work@company.com',
    avatar_icon: null,
    path: 'C:\\Users\\User\\AppData\\Local\\Microsoft\\Edge\\User Data\\Profile 1',
    running_status: 'running',
  },
]

export async function getProfilesWithStatus(): Promise<ProfileWithStatus[]> {
  if (!isTauri()) {
    console.warn('[Dev] Running in browser mode - using mock data')
    return mockProfiles
  }
  return invoke<ProfileWithStatus[]>('get_profiles_with_status')
}

export async function launchProfile(
  browser: string,
  profileId: string,
  newWindow = false
): Promise<void> {
  if (!isTauri()) {
    console.warn(`[Dev] Would launch ${browser} profile: ${profileId}`)
    return
  }
  return invoke('launch_profile', { browser, profileId, newWindow })
}

export async function launchProfileIncognito(
  browser: string,
  profileId: string
): Promise<void> {
  if (!isTauri()) {
    console.warn(`[Dev] Would launch ${browser} incognito: ${profileId}`)
    return
  }
  return invoke('launch_profile_incognito', { browser, profileId })
}

export async function createProfileShortcut(
  browser: string,
  profileId: string,
  forTaskbar: boolean
): Promise<void> {
  if (!isTauri()) throw new Error('请在 Windows 桌面版中使用此功能')
  return invoke('create_profile_shortcut', { browser, profileId, forTaskbar })
}

export async function exportProfile(
  browser: string,
  profileId: string,
  destination: string
): Promise<string> {
  if (!isTauri()) {
    console.warn(`[Dev] Would export ${browser}/${profileId} to ${destination}`)
    return `${destination}/${browser}-${profileId}`
  }
  return invoke<string>('export_profile', { browser, profileId, destination })
}

export async function importProfile(
  browser: string,
  source: string,
  newName?: string
): Promise<string> {
  if (!isTauri()) {
    console.warn(`[Dev] Would import from ${source} as ${newName || 'auto'}`)
    return newName || 'Imported_mock'
  }
  return invoke<string>('import_profile', { browser, source, newName })
}

// Bulk operation result types
export interface BulkExportResult {
  success_count: number
  failed_count: number
  exported_path: string
}

export interface BulkImportResult {
  success_count: number
  failed_count: number
  imported_profiles: string[]
}

export interface BulkCreateResult {
  success_count: number
  failed_count: number
  created_profiles: string[]
}

export async function exportAllProfiles(
  browser: string,
  destination: string
): Promise<BulkExportResult> {
  if (!isTauri()) {
    console.warn('[Dev] Would export all profiles to', destination)
    return { success_count: 2, failed_count: 0, exported_path: destination }
  }
  return invoke<BulkExportResult>('export_all_profiles', { browser, destination })
}

export async function createProfile(
  browser: string,
  name: string
): Promise<string> {
  if (!isTauri()) {
    console.warn('[Dev] Would create profile:', browser, name)
    return name
  }
  return invoke<string>('create_profile', { browser, name })
}

export async function createMultipleProfiles(
  browser: string,
  names: string[]
): Promise<BulkCreateResult> {
  if (!isTauri()) {
    console.warn('[Dev] Would create profiles:', browser, names)
    return { success_count: names.length, failed_count: 0, created_profiles: names }
  }
  return invoke<BulkCreateResult>('create_multiple_profiles', { browser, names })
}

export async function importAllProfiles(
  browser: string,
  source: string
): Promise<BulkImportResult> {
  if (!isTauri()) {
    console.warn('[Dev] Would import all from', source)
    return { success_count: 2, failed_count: 0, imported_profiles: ['Profile1', 'Profile2'] }
  }
  return invoke<BulkImportResult>('import_all_profiles', { browser, source })
}

export async function deleteProfile(
  browser: string,
  profileId: string,
  forceClose: boolean = true
): Promise<void> {
  if (!isTauri()) {
    console.warn('[Dev] Would delete profile:', browser, profileId, forceClose)
    return
  }
  return invoke('delete_profile', { browser, profileId, forceClose })
}

export async function renameProfile(
  browser: string,
  profileId: string,
  newName: string
): Promise<string> {
  if (!isTauri()) {
    console.warn('[Dev] Would rename profile:', browser, profileId, 'to', newName)
    return `Profile_${newName.replace(/ /g, '_')}`
  }
  return invoke<string>('rename_profile', { browser, profileId, newName })
}

export async function openDianxiaomi(browser: string, profileId: string, name: string): Promise<void> {
  if (!isTauri()) throw new Error('请在 Windows 桌面版中使用此功能')
  return invoke('open_dianxiaomi', { browser, profileId, name })
}
export async function closeDianxiaomi(browser: string, profileId: string): Promise<boolean> {
  if (!isTauri()) throw new Error('请在 Windows 桌面版中使用此功能')
  return invoke('close_dianxiaomi', { browser, profileId })
}

export type ProfileWindowChoice = {
  action: 'choose'
  confirmed: boolean
  windows: { id: string; title: string; app_id: string | null }[]
}

export async function openOrFocusProfile(browser: string, profileId: string) {
  if (!isTauri()) return { action: 'launch' } as const
  return invoke<ProfileWindowChoice | { action: 'launch' | 'focused' }>('open_or_focus_profile', { browser, profileId })
}

export async function focusProfileWindow(browser: string, profileId: string, windowId: string, allowUnconfirmed: boolean) {
  return invoke<void>('focus_profile_window', { browser, profileId, windowId, allowUnconfirmed })
}


export async function startDianxiaomiAutoCheck(browser: string, profileId: string, name: string, ticket: string, refresh: boolean): Promise<boolean> {
  return invoke('start_dianxiaomi_auto_check', { browser, profileId, name, ticket, refresh })
}
export async function finishDianxiaomiAutoCheck(browser: string, profileId: string): Promise<boolean> {
  return invoke('finish_dianxiaomi_auto_check', { browser, profileId })
}
