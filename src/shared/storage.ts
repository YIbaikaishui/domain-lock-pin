/**
 * Config persistence. The active area defaults to `chrome.storage.local`,
 * but a plain object area can be injected for tests.
 */
import {
  DEFAULT_CONFIG,
  addUnique,
  removeValue,
  type LockConfig,
} from './rules'

export const CONFIG_KEY = 'domainLockPin.config'

export interface StorageArea {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>
  set(items: Record<string, unknown>): Promise<void>
}

/** In-memory area for tests and for environments without chrome.storage. */
export function createMemoryArea(initial: Record<string, unknown> = {}): StorageArea {
  const data: Record<string, unknown> = { ...initial }
  return {
    async get(keys) {
      if (keys === null) return { ...data }
      const list = Array.isArray(keys) ? keys : [keys]
      const out: Record<string, unknown> = {}
      for (const key of list) {
        if (key in data) out[key] = data[key]
      }
      return out
    },
    async set(items) {
      Object.assign(data, items)
    },
  }
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is string => typeof item === 'string')
}

function numberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is number => typeof item === 'number')
}

/** Coerces anything read from storage into a complete, valid config. */
export function normalizeConfig(value: unknown): LockConfig {
  if (typeof value !== 'object' || value === null) return { ...DEFAULT_CONFIG }
  const raw = value as Record<string, unknown>
  return {
    autoLockAllPinned:
      typeof raw.autoLockAllPinned === 'boolean'
        ? raw.autoLockAllPinned
        : DEFAULT_CONFIG.autoLockAllPinned,
    allowSubdomains:
      typeof raw.allowSubdomains === 'boolean'
        ? raw.allowSubdomains
        : DEFAULT_CONFIG.allowSubdomains,
    manualLockedDomains: stringArray(raw.manualLockedDomains),
    manualLockedTabIds: numberArray(raw.manualLockedTabIds),
    whitelist: stringArray(raw.whitelist),
  }
}

export async function loadConfig(area: StorageArea): Promise<LockConfig> {
  const stored = await area.get(CONFIG_KEY)
  return normalizeConfig(stored[CONFIG_KEY])
}

export async function saveConfig(
  area: StorageArea,
  config: LockConfig,
): Promise<LockConfig> {
  const next = normalizeConfig(config)
  await area.set({ [CONFIG_KEY]: next })
  return next
}

export async function updateConfig(
  area: StorageArea,
  patch: Partial<LockConfig>,
): Promise<LockConfig> {
  const current = await loadConfig(area)
  return saveConfig(area, { ...current, ...patch })
}

export function addWhitelistEntry(
  config: LockConfig,
  domain: string,
): LockConfig {
  return { ...config, whitelist: addUnique(config.whitelist, domain) }
}

export function removeWhitelistEntry(
  config: LockConfig,
  domain: string,
): LockConfig {
  return { ...config, whitelist: removeValue(config.whitelist, domain) }
}

export function lockTabId(config: LockConfig, tabId: number): LockConfig {
  if (config.manualLockedTabIds.includes(tabId)) return config
  return { ...config, manualLockedTabIds: [...config.manualLockedTabIds, tabId] }
}

export function unlockTabId(config: LockConfig, tabId: number): LockConfig {
  return {
    ...config,
    manualLockedTabIds: config.manualLockedTabIds.filter((id) => id !== tabId),
  }
}

export function lockDomain(config: LockConfig, domain: string): LockConfig {
  return { ...config, manualLockedDomains: addUnique(config.manualLockedDomains, domain) }
}

export function unlockDomain(config: LockConfig, domain: string): LockConfig {
  return {
    ...config,
    manualLockedDomains: removeValue(config.manualLockedDomains, domain),
  }
}

/** The real Chrome storage area, guarded so tests can import this module. */
export function chromeStorageArea(): StorageArea {
  const area = chrome.storage.local
  return {
    get: (keys) => area.get(keys as string | string[] | null) as Promise<Record<string, unknown>>,
    set: (items) => area.set(items) as Promise<void>,
  }
}
