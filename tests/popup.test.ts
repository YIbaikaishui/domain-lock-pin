// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ALL_URLS_ORIGIN } from '../src/shared/notice'
import { CONFIG_KEY, NOTICE_GUIDE_DISMISSED_KEY } from '../src/shared/storage'
import { DEFAULT_CONFIG, type LockConfig } from '../src/shared/rules'

interface PermissionState {
  granted: boolean
}

type RequestMode = 'grant' | 'deny' | 'throw' | 'manual'

interface FakeChrome {
  data: Record<string, unknown>
  chrome: unknown
  permissionsState: PermissionState
  openOptionsPage: ReturnType<typeof vi.fn>
  request: Mock<[], Promise<boolean>>
  resolveRequest: (granted: boolean) => void
}

function installFakeChrome(
  tab: Record<string, unknown>,
  granted = false,
  seed: Record<string, unknown> = {},
  requestMode: RequestMode = 'grant',
): FakeChrome {
  const data: Record<string, unknown> = { ...seed }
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
  let pendingResolve: ((granted: boolean) => void) | undefined
  const request = vi.fn(async () => {
    if (requestMode === 'throw') {
      throw new Error('This function must be called during a user gesture')
    }
    if (requestMode === 'deny') return false
    if (requestMode === 'manual') {
      return new Promise<boolean>((resolve) => {
        pendingResolve = (grantedResult) => {
          if (grantedResult) permissionsState.granted = true
          resolve(grantedResult)
        }
      })
    }
    permissionsState.granted = true
    return true
  })
  const permissions = {
    async contains() {
      return permissionsState.granted
    },
    request,
  }
  const openOptionsPage = vi.fn()
  const chrome = {
    storage: { local },
    tabs: { query: async () => [tab] },
    permissions,
    runtime: { openOptionsPage },
  }
  ;(globalThis as Record<string, unknown>).chrome = chrome
  return {
    data,
    chrome,
    permissionsState,
    openOptionsPage,
    request,
    resolveRequest: (result: boolean) => pendingResolve?.(result),
  }
}

function configSeed(patch: Partial<LockConfig> = {}): Record<string, unknown> {
  return { [CONFIG_KEY]: { ...DEFAULT_CONFIG, ...patch } }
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

function buttonByText(label: string): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll('button')).find(
    (b) => b.textContent === label,
  ) as HTMLButtonElement | undefined
}

describe('popup quick panel', () => {
  beforeEach(() => {
    vi.resetModules()
    document.body.innerHTML = ''
  })

  it('renders the active tab, lock status and policy in Chinese', async () => {
    installFakeChrome({
      id: 3,
      pinned: true,
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
    })
    await renderPopup()

    const text = appText()
    expect(text).toContain('默认拦截')
    expect(text).toContain('example.com')
    expect(text).toContain('● 已锁定')
    expect(text).toContain('已固定')
    expect(text).toContain('拦截')
    expect(text).toContain('外链会弹回原页并在新标签打开')
    expect(buttonByText('按策略锁定当前标签')).toBeTruthy()
    expect(buttonByText('打开管理页')).toBeTruthy()
    expect(text).toContain('规则与策略在管理页中配置。')
  })

  it('shows the 放行 policy when default-allow is configured', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
      configSeed({ defaultPolicy: 'allow' }),
    )
    await renderPopup()

    expect(appText()).toContain('默认放行')
    expect(appText()).toContain('已锁定')
    expect(appText()).toContain('外链不拦截')
    expect(appText()).toContain('放行')
  })

  it('explains when a source-domain rule allows the locked page', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
      configSeed({
        defaultPolicy: 'block',
        domainRules: [{ domain: 'example.com', action: 'allow' }],
      }),
    )
    await renderPopup()

    expect(appText()).toContain('命中域名规则「example.com」为放行')
    expect(appText()).toContain('外链不拦截')
    expect(appText()).toContain('放行')
  })

  it('locks the tab manually and shows the unlock action', async () => {
    const fake = installFakeChrome({
      id: 3,
      pinned: false,
      url: 'https://example.com/dashboard',
      title: 'Example Dashboard',
    })
    await renderPopup()
    expect(appText()).toContain('○ 未锁定')

    buttonByText('按策略锁定当前标签')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const stored = fake.data[CONFIG_KEY] as { manualLockedTabIds: number[] }
    expect(stored.manualLockedTabIds).toEqual([3])
    expect(appText()).toContain('● 已锁定')
    expect(buttonByText('按策略解锁当前标签')).toBeTruthy()
  })

  it('unlocks a manually locked tab', async () => {
    const fake = installFakeChrome(
      { id: 3, pinned: false, url: 'https://example.com', title: 'E' },
      false,
      configSeed({ manualLockedTabIds: [3] }),
    )
    await renderPopup()
    expect(buttonByText('按策略解锁当前标签')).toBeTruthy()

    buttonByText('按策略解锁当前标签')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    const stored = fake.data[CONFIG_KEY] as { manualLockedTabIds: number[] }
    expect(stored.manualLockedTabIds).toEqual([])
    expect(appText()).toContain('○ 未锁定')
  })

  it('opens the management page from the prominent button', async () => {
    const fake = installFakeChrome({
      id: 3,
      pinned: true,
      url: 'https://example.com',
      title: 'E',
    })
    await renderPopup()

    buttonByText('打开管理页')?.click()
    expect(fake.openOptionsPage).toHaveBeenCalledTimes(1)
  })

  it('disables locking on browser-internal pages', async () => {
    installFakeChrome({
      id: 3,
      pinned: false,
      url: 'chrome://settings',
      title: 'Settings',
    })
    await renderPopup()

    expect(appText()).toContain('浏览器页面')
    expect((buttonByText('按策略锁定当前标签') as HTMLButtonElement).disabled).toBe(true)
  })

  it('falls back to defaults when storage is empty', async () => {
    installFakeChrome({ id: 1, pinned: true, url: 'https://example.com', title: 'E' })
    await renderPopup()
    expect(appText()).toContain('默认拦截')
    expect(DEFAULT_CONFIG.defaultPolicy).toBe('block')
  })

  it('shows the permission prompt when the notice permission is missing', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
    )
    await renderPopup()

    expect(appText()).toContain('页面内提示')
    expect(appText()).not.toContain('已开启')
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('requests the permission from the button and then shows it as enabled', async () => {
    const fake = installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
    )
    await renderPopup()

    buttonByText('开启页面内提示')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fake.request).toHaveBeenCalledWith({ origins: [ALL_URLS_ORIGIN] })
    expect(fake.permissionsState.granted).toBe(true)
    expect(appText()).toContain('已开启')
    expect(buttonByText('开启页面内提示')).toBeUndefined()
  })

  it('shows a pending state and does not flip to enabled before the slow request settles', async () => {
    const fake = installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
      {},
      'manual',
    )
    await renderPopup()

    buttonByText('开启页面内提示')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fake.request).toHaveBeenCalledTimes(1)
    expect(appText()).toContain('请求中…')
    expect(appText()).not.toContain('已开启')
    expect(buttonByText('开启页面内提示')).toBeUndefined()

    fake.resolveRequest(true)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(appText()).toContain('已开启')
  })

  it('stays off and explains the denial when the user refuses', async () => {
    const fake = installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
      {},
      'deny',
    )
    await renderPopup()

    buttonByText('开启页面内提示')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(fake.permissionsState.granted).toBe(false)
    expect(appText()).not.toContain('已开启')
    expect(appText()).toContain('未获得页面访问权限')
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('explains the permission guide on first use and can dismiss it once', async () => {
    const fake = installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
    )
    await renderPopup()

    expect(document.querySelector('.permission-card.guide')).not.toBeNull()
    expect(appText()).toContain('读取所有网站')
    expect(buttonByText('暂不开启')).toBeTruthy()

    buttonByText('暂不开启')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(document.querySelector('.permission-card.guide')).toBeNull()
    expect(fake.data[NOTICE_GUIDE_DISMISSED_KEY]).toBe(true)
    // The compact prompt still offers the action.
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('does not repeat the guide once it was dismissed', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
      { [NOTICE_GUIDE_DISMISSED_KEY]: true },
    )
    await renderPopup()

    expect(document.querySelector('.permission-card.guide')).toBeNull()
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('recovers from a request that throws without a user gesture', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      false,
      {},
      'throw',
    )
    await renderPopup()

    buttonByText('开启页面内提示')?.click()
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(appText()).toContain('未获得页面访问权限')
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('shows the permission as already enabled when granted', async () => {
    installFakeChrome(
      { id: 3, pinned: true, url: 'https://example.com', title: 'E' },
      true,
    )
    await renderPopup()

    expect(appText()).toContain('已开启')
    expect(buttonByText('开启页面内提示')).toBeUndefined()
  })
})
