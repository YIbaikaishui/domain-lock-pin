import { describe, expect, it } from 'vitest'
import {
  CONFIG_KEY,
  addWhitelistEntry,
  createMemoryArea,
  loadConfig,
  lockDomain,
  lockTabId,
  normalizeConfig,
  removeWhitelistEntry,
  saveConfig,
  unlockDomain,
  unlockTabId,
  updateConfig,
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
