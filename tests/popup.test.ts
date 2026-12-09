// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_KEY } from '../src/shared/storage'
import { DEFAULT_CONFIG } from '../src/shared/rules'

interface FakeChrome {
  data: Record<string, unknown>
  chrome: unknown
}

function installFakeChrome(tab: Record<string, unknown>): FakeChrome {
  const data: Record<string, unknown> = {}
  const local = {
    async get(keys: string | string[] | null) {
      if (keys === null) return { ...data }
      const list = Array.isArray(keys) ? keys : [keys]
      const out: Record<string, unknown> = {}
      for (const key of list) if (key in data) out[key] = data[key]
      return out
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items)
    },
  }
  const chrome = {
    storage: { local },
    tabs: { query: async () => [tab] },
  }
  ;(globalThis as Record<string, unknown>).chrome = chrome
  return { data, chrome }
}

async function renderPopup(): Promise<void> {
  vi.resetModules()
  document.body.innerHTML = '<div id="app"></div>'
  await import('../src/popup/main')
  // Let init()'s awaited promises resolve.
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function appText(): string {
  return document.getElementById('app')?.textContent ?? ''
}

describe('popup', () => {
  beforeEach(() => {
    vi.resetModules()
    document.body.innerHTML = ''
  })

  it('renders the active tab, lock status and toggles', async () => {
    installFakeChrome({
      id: 3,
      pinned: true,
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
    })
    await renderPopup()

    const text = appText()
    expect(text).toContain('example.com')
    expect(text).toContain('Pinned tab (auto-lock)')
    expect(text).toContain('● Locked')
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
    expect(text).toContain('No extra domains allowed yet.')
  })

  it('turning auto-lock off persists and unlocks the tab', async () => {
    const fake = installFakeChrome({
      id: 3,
      pinned: true,
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
    })
    await renderPopup()

    const autoToggle = document.querySelector('input[type="checkbox"]') as HTMLInputElement
    autoToggle.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const stored = fake.data[CONFIG_KEY] as { autoLockAllPinned: boolean }
    expect(stored.autoLockAllPinned).toBe(false)
    expect(appText()).toContain('○ Unlocked')
  })

  it('locks the tab manually and shows the reason', async () => {
    const fake = installFakeChrome({
      id: 3,
      pinned: false,
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
    })
    await renderPopup()
    expect(appText()).toContain('○ Unlocked')

    const lockButton = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === 'Lock this tab',
    ) as HTMLButtonElement
    lockButton.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const stored = fake.data[CONFIG_KEY] as { manualLockedTabIds: number[] }
    expect(stored.manualLockedTabIds).toEqual([3])
    expect(appText()).toContain('● Locked')
    expect(appText()).toContain('Locked manually')
  })

  it('adds and removes a whitelist domain', async () => {
    const fake = installFakeChrome({
      id: 3,
      pinned: true,
      url: 'https://example.com',
      title: 'Example',
    })
    await renderPopup()

    const input = document.querySelector('input[type="text"]') as HTMLInputElement
    input.value = 'accounts.google.com'
    const addButton = Array.from(document.querySelectorAll('.add-row button'))[0] as HTMLButtonElement
    addButton.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(appText()).toContain('accounts.google.com')
    const stored = fake.data[CONFIG_KEY] as { whitelist: string[] }
    expect(stored.whitelist).toEqual(['accounts.google.com'])

    const removeButton = document.querySelector('.remove') as HTMLButtonElement
    removeButton.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const after = fake.data[CONFIG_KEY] as { whitelist: string[] }
    expect(after.whitelist).toEqual([])
    expect(appText()).toContain('No extra domains allowed yet.')
  })

  it('rejects an invalid domain', async () => {
    installFakeChrome({ id: 3, pinned: true, url: 'https://example.com', title: 'E' })
    await renderPopup()

    const input = document.querySelector('input[type="text"]') as HTMLInputElement
    input.value = 'not a domain'
    const addButton = document.querySelector('.add-row button') as HTMLButtonElement
    addButton.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(appText()).toContain('Enter a valid domain')
  })

  it('falls back to defaults when storage is empty', async () => {
    installFakeChrome({ id: 1, pinned: true, url: 'https://example.com', title: 'E' })
    await renderPopup()
    expect(appText()).toContain('Auto mode')
    expect(DEFAULT_CONFIG.autoLockAllPinned).toBe(true)
  })
})
