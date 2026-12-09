// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_KEY } from '../src/shared/storage'
import { DEFAULT_CONFIG } from '../src/shared/rules'

interface PermissionState {
  granted: boolean
}

interface FakeChrome {
  data: Record<string, unknown>
  chrome: unknown
  permissionsState: PermissionState
}

function installFakeChrome(
  tab: Record<string, unknown>,
  granted = false,
): FakeChrome {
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
  const permissionsState: PermissionState = { granted }
  const permissions = {
    async contains() {
      return permissionsState.granted
    },
    async request() {
      permissionsState.granted = true
      return true
    },
  }
  const chrome = {
    storage: { local },
    tabs: { query: async () => [tab] },
    permissions,
  }
  ;(globalThis as Record<string, unknown>).chrome = chrome
  return { data, chrome, permissionsState }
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

  it('renders the active tab, lock status and toggles in Chinese', async () => {
    installFakeChrome({
      id: 3,
      pinned: true,
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
    })
    await renderPopup()

    const text = appText()
    expect(text).toContain('自动模式')
    expect(text).toContain('example.com')
    expect(text).toContain('固定标签（自动锁定）')
    expect(text).toContain('● 已锁定')
    expect(text).toContain('已固定')
    expect(text).toContain('自动锁定所有固定标签')
    expect(text).toContain('外站链接自动开新标签。')
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(2)
    expect(text).toContain('尚未添加其它允许的域名。')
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
    expect(appText()).toContain('○ 未锁定')
    expect(appText()).toContain('手动模式')
  })

  it('locks the tab manually and shows the reason', async () => {
    const fake = installFakeChrome({
      id: 3,
      pinned: false,
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
    })
    await renderPopup()
    expect(appText()).toContain('○ 未锁定')

    const lockButton = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === '锁定当前标签',
    ) as HTMLButtonElement
    lockButton.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const stored = fake.data[CONFIG_KEY] as { manualLockedTabIds: number[] }
    expect(stored.manualLockedTabIds).toEqual([3])
    expect(appText()).toContain('● 已锁定')
    expect(appText()).toContain('已手动锁定')
    expect(appText()).toContain('解锁当前标签')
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
    expect(addButton.textContent).toBe('添加')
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
    expect(appText()).toContain('尚未添加其它允许的域名。')
  })

  it('rejects an invalid domain', async () => {
    installFakeChrome({ id: 3, pinned: true, url: 'https://example.com', title: 'E' })
    await renderPopup()

    const input = document.querySelector('input[type="text"]') as HTMLInputElement
    input.value = 'not a domain'
    const addButton = document.querySelector('.add-row button') as HTMLButtonElement
    addButton.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(appText()).toContain('请输入有效域名')
  })

  it('falls back to defaults when storage is empty', async () => {
    installFakeChrome({ id: 1, pinned: true, url: 'https://example.com', title: 'E' })
    await renderPopup()
    expect(appText()).toContain('自动模式')
    expect(DEFAULT_CONFIG.autoLockAllPinned).toBe(true)
  })

  it('shows the permission prompt when the notice permission is missing', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
    )
    await renderPopup()

    expect(appText()).toContain('页面内提示')
    expect(appText()).not.toContain('已开启')
    const enable = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === '开启页面内提示',
    ) as HTMLButtonElement
    expect(enable).toBeTruthy()
  })

  it('requests the permission from the button and then shows it as enabled', async () => {
    const fake = installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
    )
    await renderPopup()

    const enable = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent === '开启页面内提示',
    ) as HTMLButtonElement
    enable.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fake.permissionsState.granted).toBe(true)
    expect(appText()).toContain('已开启')
    expect(
      Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent === '开启页面内提示',
      ),
    ).toBe(false)
  })

  it('shows the permission as already enabled when granted', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      true,
    )
    await renderPopup()

    expect(appText()).toContain('已开启')
    expect(
      Array.from(document.querySelectorAll('button')).some(
        (b) => b.textContent === '开启页面内提示',
      ),
    ).toBe(false)
  })
})
