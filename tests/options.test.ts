// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { ALL_URLS_ORIGIN } from '../src/shared/notice'
import {
  CONFIG_KEY,
  NOTICE_GUIDE_DISMISSED_KEY,
  ONBOARDING_KEY,
} from '../src/shared/storage'
import { DEFAULT_CONFIG, type LockConfig } from '../src/shared/rules'

type RequestMode = 'grant' | 'deny' | 'throw' | 'manual'

interface FakeChrome {
  data: Record<string, unknown>
  permissionsState: { granted: boolean }
  request: Mock<[], Promise<boolean>>
  resolveRequest: (granted: boolean) => void
}

function installFakeChrome(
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
  const permissionsState = { granted }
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
  ;(globalThis as Record<string, unknown>).chrome = {
    storage: { local },
    permissions,
  }
  return {
    data,
    permissionsState,
    request,
    resolveRequest: (result: boolean) => pendingResolve?.(result),
  }
}

function configSeed(patch: Partial<LockConfig> = {}): Record<string, unknown> {
  return { [CONFIG_KEY]: { ...DEFAULT_CONFIG, ...patch } }
}

async function renderOptions(): Promise<void> {
  vi.resetModules()
  document.body.innerHTML = '<div id="app"></div>'
  await import('../src/options/main')
  await new Promise((resolve) => setTimeout(resolve, 0))
}

async function tick(): Promise<void> {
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

function storedConfig(fake: FakeChrome): LockConfig {
  return fake.data[CONFIG_KEY] as LockConfig
}

function ruleRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.rule-row'))
}

describe('options management page', () => {
  beforeEach(() => {
    vi.resetModules()
    document.body.innerHTML = ''
  })

  it('shows the first-run guide when no onboarding marker exists', async () => {
    installFakeChrome()
    await renderOptions()

    expect(document.querySelector('.guide')).not.toBeNull()
    expect(appText()).toContain('首次使用引导')
    expect(appText()).toContain('你想锁哪类页面')
    expect(buttonByText('跳过引导')).toBeTruthy()
    expect(buttonByText('下一步')).toBeTruthy()
    expect(document.querySelectorAll('.steps li')).toHaveLength(3)
  })

  it('walks through the three steps and writes the marker on finish', async () => {
    const fake = installFakeChrome()
    await renderOptions()

    buttonByText('下一步')?.click()
    await tick()
    expect(appText()).toContain('锁定后外链怎么处理')

    buttonByText('下一步')?.click()
    await tick()
    expect(appText()).toContain('完成')
    expect(buttonByText('完成设置')).toBeTruthy()

    buttonByText('完成设置')?.click()
    await tick()

    expect(fake.data[ONBOARDING_KEY]).toBe(true)
    expect(document.querySelector('.guide')).toBeNull()
  })

  it('skipping the guide also writes the marker', async () => {
    const fake = installFakeChrome()
    await renderOptions()

    buttonByText('跳过引导')?.click()
    await tick()

    expect(fake.data[ONBOARDING_KEY]).toBe(true)
    expect(document.querySelector('.guide')).toBeNull()
  })

  it('does not show the guide once the marker is stored', async () => {
    installFakeChrome(false, { [ONBOARDING_KEY]: true })
    await renderOptions()

    expect(document.querySelector('.guide')).toBeNull()
    expect(appText()).toContain('默认外链策略')
  })

  it('renders the default policy choices and persists a switch to allow', async () => {
    const fake = installFakeChrome()
    await renderOptions()

    const radios = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[name="default-policy"]'),
    )
    expect(radios.map((r) => r.value)).toEqual(['block', 'allow'])
    expect(appText()).toContain('默认拦截')
    expect(appText()).toContain('默认放行')

    const allow = radios.find((r) => r.value === 'allow') as HTMLInputElement
    allow.click()
    await tick()

    expect(storedConfig(fake).defaultPolicy).toBe('allow')
  })

  it('rejects an invalid domain rule without persisting', async () => {
    const fake = installFakeChrome()
    await renderOptions()

    const input = document.querySelector(
      'input[placeholder="example.com 或 *.example.com"]',
    ) as HTMLInputElement
    input.value = 'not a domain'
    buttonByText('添加规则')?.click()
    await tick()

    expect(appText()).toContain('请输入有效域名')
    expect(fake.data[CONFIG_KEY]).toBeUndefined()
  })

  it('adds a source-domain rule with its action', async () => {
    const fake = installFakeChrome()
    await renderOptions()

    const input = document.querySelector(
      'input[placeholder="example.com 或 *.example.com"]',
    ) as HTMLInputElement
    input.value = 'Example.com'
    const action = document.querySelector(
      'select[aria-label="新规则的默认处理方式"]',
    ) as HTMLSelectElement
    action.value = 'allow'
    buttonByText('添加规则')?.click()
    await tick()

    expect(storedConfig(fake).domainRules).toEqual([
      { domain: 'example.com', action: 'allow' },
    ])
    expect(ruleRows()).toHaveLength(1)
    const rowSelect = document.querySelector('.rule-row select') as HTMLSelectElement
    expect(rowSelect.value).toBe('allow')
  })

  it('edits a rule action and its domain in place', async () => {
    const fake = installFakeChrome(
      false,
      configSeed({ domainRules: [{ domain: 'example.com', action: 'block' }] }),
    )
    await renderOptions()

    const action = document.querySelector('.rule-row select') as HTMLSelectElement
    action.value = 'allow'
    action.dispatchEvent(new Event('change'))
    await tick()
    expect(storedConfig(fake).domainRules).toEqual([
      { domain: 'example.com', action: 'allow' },
    ])

    const domain = document.querySelector('.rule-row input[type="text"]') as HTMLInputElement
    domain.value = 'docs.example.com'
    domain.dispatchEvent(new Event('change'))
    await tick()
    expect(storedConfig(fake).domainRules).toEqual([
      { domain: 'docs.example.com', action: 'allow' },
    ])
  })

  it('deletes a rule', async () => {
    const fake = installFakeChrome(
      false,
      configSeed({ domainRules: [{ domain: 'example.com', action: 'block' }] }),
    )
    await renderOptions()

    ;(document.querySelector('.rule-row .remove') as HTMLButtonElement).click()
    await tick()

    expect(storedConfig(fake).domainRules).toEqual([])
    expect(appText()).toContain('还没有域名规则')
  })

  it('explains subdomain matching semantics', async () => {
    installFakeChrome(false, { [ONBOARDING_KEY]: true })
    await renderOptions()
    expect(appText()).toContain('子域名匹配')
    expect(appText()).toContain('*.example.com')
  })

  it('toggles the global switches', async () => {
    const fake = installFakeChrome()
    await renderOptions()

    const toggles = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    )
    expect(toggles).toHaveLength(2)

    toggles[0]!.click()
    await tick()
    expect(storedConfig(fake).autoLockAllPinned).toBe(false)

    const refreshed = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    )
    refreshed[1]!.click()
    await tick()
    expect(storedConfig(fake).allowSubdomains).toBe(false)
  })

  it('adds and removes whitelist domains', async () => {
    const fake = installFakeChrome()
    await renderOptions()

    const input = document.querySelector(
      'input[placeholder="accounts.google.com"]',
    ) as HTMLInputElement
    input.value = 'accounts.google.com'
    buttonByText('添加')?.click()
    await tick()
    expect(storedConfig(fake).whitelist).toEqual(['accounts.google.com'])

    ;(document.querySelector('.whitelist-list .remove') as HTMLButtonElement).click()
    await tick()
    expect(storedConfig(fake).whitelist).toEqual([])
    expect(appText()).toContain('尚未添加其它放行的域名。')
  })

  it('requests the page-notice permission from the options page', async () => {
    const fake = installFakeChrome(false, { [ONBOARDING_KEY]: true })
    await renderOptions()

    buttonByText('开启页面内提示')?.click()
    await tick()

    expect(fake.request).toHaveBeenCalledWith({ origins: [ALL_URLS_ORIGIN] })
    expect(fake.permissionsState.granted).toBe(true)
    expect(appText()).toContain('已开启')
  })

  it('does not flip to enabled while the permission request is still pending', async () => {
    const fake = installFakeChrome(
      false,
      { [ONBOARDING_KEY]: true },
      'manual',
    )
    await renderOptions()

    buttonByText('开启页面内提示')?.click()
    await tick()

    expect(fake.request).toHaveBeenCalledTimes(1)
    expect(appText()).toContain('请求中…')
    expect(appText()).not.toContain('已开启')

    fake.resolveRequest(true)
    await tick()
    expect(appText()).toContain('已开启')
  })

  it('stays off and explains when the permission request is denied', async () => {
    installFakeChrome(false, { [ONBOARDING_KEY]: true }, 'deny')
    await renderOptions()

    buttonByText('开启页面内提示')?.click()
    await tick()

    expect(appText()).not.toContain('已开启')
    expect(appText()).toContain('未获得页面访问权限')
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('shows the permission guide on first use and remembers dismissal', async () => {
    const fake = installFakeChrome(false, { [ONBOARDING_KEY]: true })
    await renderOptions()

    expect(document.querySelector('.notice-row.notice-guide')).not.toBeNull()
    expect(appText()).toContain('读取所有网站')
    expect(buttonByText('暂不开启')).toBeTruthy()

    buttonByText('暂不开启')?.click()
    await tick()

    expect(document.querySelector('.notice-row.notice-guide')).toBeNull()
    expect(fake.data[NOTICE_GUIDE_DISMISSED_KEY]).toBe(true)
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('does not repeat the permission guide once dismissed', async () => {
    installFakeChrome(false, {
      [ONBOARDING_KEY]: true,
      [NOTICE_GUIDE_DISMISSED_KEY]: true,
    })
    await renderOptions()

    expect(document.querySelector('.notice-row.notice-guide')).toBeNull()
    expect(buttonByText('开启页面内提示')).toBeTruthy()
  })

  it('shows the permission as enabled when already granted', async () => {
    installFakeChrome(true, { [ONBOARDING_KEY]: true })
    await renderOptions()
    expect(appText()).toContain('已开启')
    expect(buttonByText('开启页面内提示')).toBeUndefined()
  })
})
