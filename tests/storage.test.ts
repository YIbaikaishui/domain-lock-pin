import { describe, expect, it } from 'vitest'
import {
  CONFIG_KEY,
  NOTICE_GUIDE_DISMISSED_KEY,
  ONBOARDING_KEY,
  addDomainRule,
  addWhitelistEntry,
  createMemoryArea,
  loadConfig,
  loadNoticeGuideDismissed,
  loadOnboardingCompleted,
  lockDomain,
  lockTabId,
  normalizeConfig,
  removeDomainRule,
  removeWhitelistEntry,
  saveConfig,
  saveNoticeGuideDismissed,
  saveOnboardingCompleted,
  setDefaultPolicy,
  unlockDomain,
  unlockTabId,
  updateConfig,
  updateDomainRule,
} from '../src/shared/storage'
import { DEFAULT_CONFIG } from '../src/shared/rules'

describe('config storage', () => {
  it('returns defaults when nothing is stored', async () => {
    const area = createMemoryArea()
    expect(await loadConfig(area)).toEqual(DEFAULT_CONFIG)
  })

  it('round-trips a saved config', async () => {
    const area = createMemoryArea()
    const saved = await saveConfig(area, {
      ...DEFAULT_CONFIG,
      whitelist: ['accounts.google.com'],
      autoLockAllPinned: false,
    })
    expect(saved.whitelist).toEqual(['accounts.google.com'])
    expect(await loadConfig(area)).toEqual(saved)
    expect(await area.get(CONFIG_KEY)).toHaveProperty(CONFIG_KEY)
  })

  it('repairs malformed stored values', () => {
    expect(
      normalizeConfig({
        autoLockAllPinned: 'yes',
        allowSubdomains: false,
        manualLockedDomains: ['ok.com', 42],
        manualLockedTabIds: ['1', 2],
        whitelist: null,
      }),
    ).toEqual({
      autoLockAllPinned: DEFAULT_CONFIG.autoLockAllPinned,
      allowSubdomains: false,
      manualLockedDomains: ['ok.com'],
      manualLockedTabIds: [2],
      whitelist: [],
      defaultPolicy: 'block',
      domainRules: [],
    })
  })

  it('falls back to defaults for non-objects', () => {
    expect(normalizeConfig(null)).toEqual(DEFAULT_CONFIG)
    expect(normalizeConfig('nope')).toEqual(DEFAULT_CONFIG)
  })

  it('patches part of the config', async () => {
    const area = createMemoryArea()
    const next = await updateConfig(area, { allowSubdomains: false })
    expect(next.allowSubdomains).toBe(false)
    expect(next.autoLockAllPinned).toBe(true)
  })
})

describe('config mutations', () => {
  const base = { ...DEFAULT_CONFIG }

  it('adds and removes whitelist entries', () => {
    const withEntry = addWhitelistEntry(base, 'accounts.google.com')
    expect(withEntry.whitelist).toEqual(['accounts.google.com'])
    expect(addWhitelistEntry(withEntry, 'ACCOUNTS.google.com').whitelist).toEqual([
      'accounts.google.com',
    ])
    expect(removeWhitelistEntry(withEntry, 'accounts.google.com').whitelist).toEqual(
      [],
    )
  })

  it('locks and unlocks a tab id', () => {
    const locked = lockTabId(base, 12)
    expect(locked.manualLockedTabIds).toEqual([12])
    expect(lockTabId(locked, 12).manualLockedTabIds).toEqual([12])
    expect(unlockTabId(locked, 12).manualLockedTabIds).toEqual([])
  })

  it('locks and unlocks a domain', () => {
    const locked = lockDomain(base, 'example.com')
    expect(locked.manualLockedDomains).toEqual(['example.com'])
    expect(unlockDomain(locked, 'example.com').manualLockedDomains).toEqual([])
  })
})

describe('default policy and domain rules', () => {
  const base = { ...DEFAULT_CONFIG }

  it('defaults new fields for legacy configs and coerces bad values', () => {
    const normalized = normalizeConfig({
      autoLockAllPinned: false,
      defaultPolicy: 'sometimes',
      domainRules: [
        { domain: '  Example.COM ', action: 'allow' },
        { domain: 'example.com', action: 'block' },
        { domain: '', action: 'block' },
        { domain: 42 },
        'not an object',
        { domain: '*.docs.test' },
      ],
    })
    expect(normalized.defaultPolicy).toBe('block')
    expect(normalized.domainRules).toEqual([
      { domain: 'example.com', action: 'allow' },
      { domain: '*.docs.test', action: 'block' },
    ])
  })

  it('sets the default policy', () => {
    expect(setDefaultPolicy(base, 'allow').defaultPolicy).toBe('allow')
  })

  it('adds rules, updates an existing action in place, and ignores empties', () => {
    const added = addDomainRule(base, 'Example.com', 'block')
    expect(added.domainRules).toEqual([{ domain: 'example.com', action: 'block' }])

    const updated = addDomainRule(added, 'example.com', 'allow')
    expect(updated.domainRules).toEqual([{ domain: 'example.com', action: 'allow' }])
    expect(addDomainRule(updated, 'example.com', 'allow')).toBe(updated)

    expect(addDomainRule(base, '   ', 'block').domainRules).toEqual([])
  })

  it('renames and re-actions a rule, de-duplicating the list', () => {
    const config = {
      ...base,
      domainRules: [
        { domain: 'a.test', action: 'block' as const },
        { domain: 'b.test', action: 'allow' as const },
      ],
    }
    const renamed = updateDomainRule(config, 'a.test', { domain: 'b.test' })
    expect(renamed.domainRules).toEqual([{ domain: 'b.test', action: 'block' }])

    const reActionResult = updateDomainRule(config, 'a.test', { action: 'allow' })
    expect(reActionResult.domainRules).toEqual([
      { domain: 'a.test', action: 'allow' },
      { domain: 'b.test', action: 'allow' },
    ])

    expect(updateDomainRule(config, 'missing.test', { action: 'allow' })).toBe(config)
    expect(updateDomainRule(config, 'a.test', { domain: '' })).toBe(config)
  })

  it('removes a rule by domain, case-insensitively', () => {
    const config = addDomainRule(base, 'example.com', 'block')
    expect(removeDomainRule(config, 'EXAMPLE.com').domainRules).toEqual([])
  })
})

describe('onboarding marker', () => {
  it('is false until the guide is completed', async () => {
    const area = createMemoryArea()
    expect(await loadOnboardingCompleted(area)).toBe(false)
    await saveOnboardingCompleted(area)
    expect(await loadOnboardingCompleted(area)).toBe(true)
    expect(await area.get(ONBOARDING_KEY)).toHaveProperty(ONBOARDING_KEY, true)
  })
})

describe('page-notice permission guide marker', () => {
  it('is false until the guide is dismissed, then stays dismissed', async () => {
    const area = createMemoryArea()
    expect(await loadNoticeGuideDismissed(area)).toBe(false)
    await saveNoticeGuideDismissed(area)
    expect(await loadNoticeGuideDismissed(area)).toBe(true)
    expect(await area.get(NOTICE_GUIDE_DISMISSED_KEY)).toHaveProperty(
      NOTICE_GUIDE_DISMISSED_KEY,
      true,
    )
  })
})
