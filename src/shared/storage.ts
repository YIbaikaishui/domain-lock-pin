/**
 * Config persistence. The active area defaults to `chrome.storage.local`,
 * but a plain object area can be injected for tests.
 */
import {
  DEFAULT_CONFIG,
  addUnique,
  normalizeDomainRule,
  removeValue,
  type DomainRule,
  type LinkPolicy,
  type LockConfig,
} from './rules'

export const CONFIG_KEY = 'domainLockPin.config'
/** Set once the first-run guide on the options page has been completed or skipped. */
export const ONBOARDING_KEY = 'domainLockPin.onboardingCompleted'
/** Set once the user has dismissed the one-time page-notice permission guide. */
export const NOTICE_GUIDE_DISMISSED_KEY = 'domainLockPin.noticeGuideDismissed'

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

function linkPolicy(value: unknown, fallback: LinkPolicy): LinkPolicy {
  return value === 'allow' || value === 'block' ? value : fallback
}

function domainRuleArray(value: unknown): DomainRule[] {
  if (!Array.isArray(value)) return []
  const out: DomainRule[] = []
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue
    const raw = item as Record<string, unknown>
    if (typeof raw.domain !== 'string') continue
    const domain = normalizeDomainRule(raw.domain)
    if (!domain) continue
    if (out.some((rule) => rule.domain === domain)) continue
    out.push({ domain, action: raw.action === 'allow' ? 'allow' : 'block' })
  }
  return out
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
    defaultPolicy: linkPolicy(raw.defaultPolicy, DEFAULT_CONFIG.defaultPolicy),
    domainRules: domainRuleArray(raw.domainRules),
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

export function setDefaultPolicy(
  config: LockConfig,
  policy: LinkPolicy,
): LockConfig {
  return { ...config, defaultPolicy: policy }
}

/**
 * Adds a domain rule, or updates the action in place when the same domain is
 * already present (so adding an existing host never creates a duplicate).
 */
export function addDomainRule(
  config: LockConfig,
  domain: string,
  action: LinkPolicy,
): LockConfig {
  const normalized = normalizeDomainRule(domain)
  if (!normalized) return config
  const existing = config.domainRules.find((rule) => rule.domain === normalized)
  if (existing) {
    if (existing.action === action) return config
    return updateDomainRule(config, existing.domain, { action })
  }
  return { ...config, domainRules: [...config.domainRules, { domain: normalized, action }] }
}

/**
 * Edits an existing rule by its current domain. Returns the config unchanged
 * when no rule matches. A renamed domain keeps its position in the list; if the
 * new domain already exists, that duplicate is dropped so the list stays unique.
 */
export function updateDomainRule(
  config: LockConfig,
  currentDomain: string,
  patch: { domain?: string; action?: LinkPolicy },
): LockConfig {
  const current = normalizeDomainRule(currentDomain)
  const index = config.domainRules.findIndex((rule) => rule.domain === current)
  if (index < 0) return config

  const nextDomain =
    patch.domain === undefined ? current : normalizeDomainRule(patch.domain)
  if (!nextDomain) return config
  const nextAction = patch.action ?? config.domainRules[index]!.action

  // Replace the edited row in place, then drop any other row that now shares
  // its domain, so the list never holds duplicate rules.
  const rebuilt = config.domainRules.map((rule, i) =>
    i === index ? { domain: nextDomain, action: nextAction } : rule,
  )
  const deduped = rebuilt.filter(
    (rule, i) => i === index || rule.domain !== nextDomain,
  )
  return { ...config, domainRules: deduped }
}

export function removeDomainRule(
  config: LockConfig,
  domain: string,
): LockConfig {
  const normalized = normalizeDomainRule(domain)
  return {
    ...config,
    domainRules: config.domainRules.filter((rule) => rule.domain !== normalized),
  }
}

/** First-run guide marker: absent/false means the guide still needs showing. */
export async function loadOnboardingCompleted(area: StorageArea): Promise<boolean> {
  const stored = await area.get(ONBOARDING_KEY)
  return stored[ONBOARDING_KEY] === true
}

export async function saveOnboardingCompleted(
  area: StorageArea,
  completed = true,
): Promise<void> {
  await area.set({ [ONBOARDING_KEY]: completed })
}

/** Whether the one-time page-notice permission guide has been dismissed. */
export async function loadNoticeGuideDismissed(
  area: StorageArea,
): Promise<boolean> {
  const stored = await area.get(NOTICE_GUIDE_DISMISSED_KEY)
  return stored[NOTICE_GUIDE_DISMISSED_KEY] === true
}

export async function saveNoticeGuideDismissed(
  area: StorageArea,
  dismissed = true,
): Promise<void> {
  await area.set({ [NOTICE_GUIDE_DISMISSED_KEY]: dismissed })
}

/** The real Chrome storage area, guarded so tests can import this module. */
export function chromeStorageArea(): StorageArea {
  const area = chrome.storage.local
  return {
    get: (keys) => area.get(keys as string | string[] | null) as Promise<Record<string, unknown>>,
    set: (items) => area.set(items) as Promise<void>,
  }
}
