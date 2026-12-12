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
    is_running: false,
    browser_running: false,
    background_only: true,
    probably_running: false,
  },
  {
    id: 'Profile 1',
    name: 'Work',
    browser: 'Edge',
    user_email: 'work@company.com',
    avatar_icon: null,
    path: 'C:\\Users\\User\\AppData\\Local\\Microsoft\\Edge\\User Data\\Profile 1',
    is_running: true,
    browser_running: true,
    background_only: false,
    probably_running: false,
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
  profileId: string
): Promise<void> {
  if (!isTauri()) {
    console.warn(`[Dev] Would launch ${browser} profile: ${profileId}`)
    return
  }
  return invoke('launch_profile', { browser, profileId })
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

export async function copyProfileBookmarks(source: ProfileWithStatus, target: ProfileWithStatus) {
  if (!isTauri()) throw new Error('请在 Windows 桌面版中使用此功能')
  return invoke<number>('copy_profile_bookmarks', {
    sourceBrowser: source.browser,
    sourceId: source.id,
    targetBrowser: target.browser,
    targetId: target.id,
  })
}

export async function exportBookmarksForImport(source: ProfileWithStatus, target: ProfileWithStatus, destination: string) {
  if (!isTauri()) throw new Error('请在 Windows 桌面版中使用此功能')
  return invoke<number>('export_bookmarks_for_import', {
    sourceBrowser: source.browser, sourceId: source.id,
    targetBrowser: target.browser, targetId: target.id, destination,
  })
}

export async function openBookmarkManager(profile: ProfileWithStatus) {
  return invoke('open_bookmark_manager', { browser: profile.browser, profileId: profile.id })
}
