import { isRecord, normalizeOrganization, validAccountKey, type Organization } from './organization.ts'
import type { DockPosition, EdgeDockSettings } from '../hooks/useEdgeDock'

export const maxBackupBytes = 8 * 1024 * 1024
export interface SettingsBackup {
  format: 'mprofile-settings'
  version: 1
  exportedAt: string
  organization: Organization
  order: string[]
  dock: EdgeDockSettings
  dockPosition: DockPosition | null
  launchAtLogin: boolean
  autoCheckUpdates: boolean
}

export function parseBackup(value: unknown): SettingsBackup {
  if (!isRecord(value) || value.format !== 'mprofile-settings' || value.version !== 1 ||
      !isRecord(value.organization) || !Array.isArray(value.organization.groups) ||
      !isRecord(value.organization.accounts) || !Array.isArray(value.order) ||
      !isRecord(value.dock) || typeof value.dock.enabled !== 'boolean' ||
      typeof value.dock.pinned !== 'boolean' || typeof value.dock.alwaysOnTop !== 'boolean' ||
      typeof value.launchAtLogin !== 'boolean' || typeof value.autoCheckUpdates !== 'boolean') {
    throw new Error('不是有效的 mprofile 设置备份文件（版本 1）')
  }
  let dockPosition: DockPosition | null = null
  if (value.dockPosition !== null) {
    const p = value.dockPosition
    if (!isRecord(p) || typeof p.edge_x !== 'number' || typeof p.y !== 'number' ||
        !Number.isInteger(p.edge_x) || !Number.isInteger(p.y) ||
        (p.attached !== undefined && typeof p.attached !== 'boolean') ||
        (p.x !== undefined && (typeof p.x !== 'number' || !Number.isInteger(p.x) || Math.abs(p.x) > 100000)) ||
        Math.abs(p.edge_x) > 100000 || Math.abs(p.y) > 100000 || typeof p.left !== 'boolean') {
      throw new Error('备份中的吸附位置无效')
    }
    dockPosition = { edge_x: p.edge_x, y: p.y, left: p.left }
    if (typeof p.attached === 'boolean') dockPosition.attached = p.attached
    if (typeof p.x === 'number') dockPosition.x = p.x
  }
  return {
    format: 'mprofile-settings', version: 1,
    exportedAt: typeof value.exportedAt === 'string' ? value.exportedAt : '',
    organization: normalizeOrganization(value.organization),
    order: [...new Set(value.order.filter(validAccountKey).slice(0, 1000))],
    dock: { enabled: value.dock.enabled, pinned: value.dock.enabled && value.dock.pinned, alwaysOnTop: value.dock.alwaysOnTop },
    dockPosition, launchAtLogin: value.launchAtLogin, autoCheckUpdates: value.autoCheckUpdates,
  }
}
