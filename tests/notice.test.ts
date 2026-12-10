// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_URLS_ORIGIN,
  NOTICE_ELEMENT_ID,
  NOTICE_FADE_MS,
  NOTICE_TEXT,
  NOTICE_VISIBLE_MS,
  PERMISSION_RECHECK_ATTEMPTS,
  PERMISSION_RECHECK_DELAY_MS,
  RESTORE_COMPLETE_TIMEOUT_MS,
  buildNoticeInjection,
  chromePermissions,
  chromeRestoreNoticeApis,
  chromeScripting,
  chromeTabs,
  hasPageNoticePermission,
  renderNotice,
  requestPageNoticePermission,
  requestPageNoticePermissionFromChrome,
  showPageNotice,
  showPageNoticeAfterLoad,
  verifyPageNoticePermission,
  waitForTabComplete,
  type NoticePermissions,
  type NoticeScripting,
  type TabUpdatedChangeInfo,
  type TabUpdatedEvent,
  type TabUpdatedListener,
} from '../src/shared/notice'

function fakePermissions(granted: boolean): NoticePermissions {
  return {
    contains: vi.fn(async () => granted),
    request: vi.fn(async () => granted),
  }
}

function fakeApis(granted: boolean) {
  const permissions = fakePermissions(granted)
  const executeScript = vi.fn(async () => [])
  return {
    apis: { permissions, scripting: { executeScript } },
    executeScript,
    permissions,
  }
}

function noticeElement(): HTMLElement | null {
  return document.getElementById(NOTICE_ELEMENT_ID)
}

function fakeTabs(): {
  listeners: TabUpdatedListener[]
  onUpdated: TabUpdatedEvent
  emit(
    tabId: number,
    changeInfo: TabUpdatedChangeInfo,
    tab?: { url?: string },
  ): void
} {
  const listeners: TabUpdatedListener[] = []
  const onUpdated: TabUpdatedEvent = {
    addListener: vi.fn((listener: TabUpdatedListener) => {
      listeners.push(listener)
    }),
    removeListener: vi.fn((listener: TabUpdatedListener) => {
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
    }),
  }
  return {
    listeners,
    onUpdated,
    emit(
      tabId: number,
      changeInfo: TabUpdatedChangeInfo,
      tab: { url?: string } = {},
    ): void {
      for (const listener of [...listeners]) listener(tabId, changeInfo, tab)
    },
  }
}

describe('notice message and injection payload', () => {
  it('uses the expected copy and timing constants', () => {
    expect(NOTICE_TEXT).toBe('已弹回锁定页 · 链接已开到新标签')
    expect(NOTICE_VISIBLE_MS).toBe(2500)
    expect(NOTICE_FADE_MS).toBe(300)
  })

  it('builds a one-shot injection for the target tab', () => {
    const injection = buildNoticeInjection(42)
    expect(injection.target).toEqual({ tabId: 42 })
    expect(injection.func).toBe(renderNotice)
    expect(injection.args).toEqual([
      NOTICE_TEXT,
      NOTICE_VISIBLE_MS,
      NOTICE_FADE_MS,
    ])
    // Everything Chrome passes to executeScript must survive JSON transport.
    expect(JSON.parse(JSON.stringify(injection.args))).toEqual(injection.args)
  })

  it('keeps the injected function self-contained when re-created from source', () => {
    const injection = buildNoticeInjection(7)
    // This is how chrome.scripting transports `func`: its source text.
    const recreated = new Function(
      `return (${injection.func.toString()})`,
    )() as typeof renderNotice

    recreated(...injection.args)

    const node = noticeElement()
    expect(node).not.toBeNull()
    expect(node?.textContent).toBe(NOTICE_TEXT)
    expect(node?.getAttribute('role')).toBe('status')
    expect(node?.style.position).toBe('fixed')
    expect(node?.style.pointerEvents).toBe('none')
    expect(node?.style.zIndex).toBe('2147483647')
    expect(node?.style.opacity).toBe('1')
    expect(node?.parentElement).toBe(document.body)
  })
})

describe('renderNotice', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fades out and removes itself after about 2.5 seconds', () => {
    vi.useFakeTimers()
    renderNotice(NOTICE_TEXT, NOTICE_VISIBLE_MS, NOTICE_FADE_MS)

    const node = noticeElement() as HTMLElement
    expect(node).not.toBeNull()

    vi.advanceTimersByTime(NOTICE_VISIBLE_MS - 1)
    expect(noticeElement()?.style.opacity).toBe('1')

    vi.advanceTimersByTime(1)
    expect(noticeElement()?.style.opacity).toBe('0')

    vi.advanceTimersByTime(NOTICE_FADE_MS)
    expect(noticeElement()).toBeNull()
  })

  it('replaces an earlier notice instead of stacking', () => {
    renderNotice(NOTICE_TEXT, NOTICE_VISIBLE_MS, NOTICE_FADE_MS)
    renderNotice(NOTICE_TEXT, NOTICE_VISIBLE_MS, NOTICE_FADE_MS)
    expect(document.querySelectorAll(`#${NOTICE_ELEMENT_ID}`)).toHaveLength(1)
  })
})

describe('permission helpers', () => {
  it('checks the optional <all_urls> origin', async () => {
    const permissions = fakePermissions(true)
    await expect(hasPageNoticePermission(permissions)).resolves.toBe(true)
    expect(permissions.contains).toHaveBeenCalledWith({
      origins: [ALL_URLS_ORIGIN],
    })
  })

  it('treats a missing or failing permissions API as not granted', async () => {
    await expect(hasPageNoticePermission(null)).resolves.toBe(false)
    const broken: NoticePermissions = {
      contains: vi.fn(async () => {
        throw new Error('no permission api')
      }),
      request: vi.fn(async () => true),
    }
    await expect(hasPageNoticePermission(broken)).resolves.toBe(false)
  })

  it('requests the same optional origin', async () => {
    const permissions = fakePermissions(true)
    await expect(requestPageNoticePermission(permissions)).resolves.toBe(true)
    expect(permissions.request).toHaveBeenCalledWith({
      origins: [ALL_URLS_ORIGIN],
    })
    await expect(requestPageNoticePermission(null)).resolves.toBe(false)
  })

  it('reads the real APIs off the chrome global', () => {
    const permissions = fakePermissions(true)
    const executeScript = vi.fn(async () => [])
    ;(globalThis as Record<string, unknown>).chrome = {
      permissions,
      scripting: { executeScript },
    }
    expect(chromePermissions()).toBe(permissions)
    expect(chromeScripting()?.executeScript).toBe(executeScript)
    delete (globalThis as Record<string, unknown>).chrome
  })
})

describe('requesting through the live chrome namespace', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'chrome')
  })

  it('calls chrome.permissions.request with the <all_urls> origin', async () => {
    const request = vi.fn(async () => true)
    ;(globalThis as Record<string, unknown>).chrome = {
      permissions: { contains: vi.fn(async () => false), request },
    }
    await expect(requestPageNoticePermissionFromChrome()).resolves.toBe(true)
    expect(request).toHaveBeenCalledWith({ origins: [ALL_URLS_ORIGIN] })
  })

  it('returns false when the request is denied', async () => {
    ;(globalThis as Record<string, unknown>).chrome = {
      permissions: { contains: vi.fn(async () => false), request: async () => false },
    }
    await expect(requestPageNoticePermissionFromChrome()).resolves.toBe(false)
  })

  it('returns false when the permissions API or chrome global is missing', async () => {
    await expect(requestPageNoticePermissionFromChrome()).resolves.toBe(false)
    ;(globalThis as Record<string, unknown>).chrome = {}
    await expect(requestPageNoticePermissionFromChrome()).resolves.toBe(false)
  })

  it('swallows a request that throws (for example, no user gesture)', async () => {
    ;(globalThis as Record<string, unknown>).chrome = {
      permissions: {
        contains: vi.fn(async () => false),
        request: async () => {
          throw new Error('This function must be called during a user gesture')
        },
      },
    }
    await expect(requestPageNoticePermissionFromChrome()).resolves.toBe(false)
  })
})

describe('verifyPageNoticePermission', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns immediately when the grant is already visible', async () => {
    const contains = vi.fn(async () => true)
    await expect(verifyPageNoticePermission({ contains, request: vi.fn() })).resolves.toBe(true)
    expect(contains).toHaveBeenCalledTimes(1)
  })

  it('polls until contains reflects the grant that request reported', async () => {
    vi.useFakeTimers()
    let granted = false
    const contains = vi.fn(async () => granted)
    const promise = verifyPageNoticePermission(
      { contains, request: vi.fn() },
      5,
      400,
    )

    await vi.advanceTimersByTimeAsync(399)
    expect(contains).toHaveBeenCalledTimes(1)

    granted = true
    await vi.advanceTimersByTimeAsync(1)
    await expect(promise).resolves.toBe(true)
    expect(contains.mock.calls.length).toBeGreaterThan(1)
  })

  it('gives up after the bounded attempts', async () => {
    vi.useFakeTimers()
    const contains = vi.fn(async () => false)
    const promise = verifyPageNoticePermission(
      { contains, request: vi.fn() },
      3,
      400,
    )
    await vi.advanceTimersByTimeAsync(400 * 3)
    await expect(promise).resolves.toBe(false)
    expect(contains).toHaveBeenCalledTimes(4)
  })

  it('treats a missing permissions API as unverified', async () => {
    await expect(verifyPageNoticePermission(null, 1, 0)).resolves.toBe(false)
  })

  it('exposes the recheck defaults used by the UI', () => {
    expect(PERMISSION_RECHECK_ATTEMPTS).toBe(15)
    expect(PERMISSION_RECHECK_DELAY_MS).toBe(500)
  })
})

describe('showPageNotice permission branches', () => {
  it('does nothing when <all_urls> has not been granted', async () => {
    const { apis, executeScript } = fakeApis(false)
    await expect(showPageNotice(9, apis)).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('injects the notice when granted', async () => {
    const { apis, executeScript } = fakeApis(true)
    await expect(showPageNotice(9, apis)).resolves.toBe(true)
    expect(executeScript).toHaveBeenCalledTimes(1)
    expect(executeScript).toHaveBeenCalledWith(buildNoticeInjection(9))
  })

  it('swallows injection failures so the redirect is unaffected', async () => {
    const permissions = fakePermissions(true)
    const executeScript = vi.fn(async () => {
      throw new Error('Cannot access contents of the page')
    })
    await expect(
      showPageNotice(9, { permissions, scripting: { executeScript } }),
    ).resolves.toBe(false)
  })

  it('skips when the permission check itself fails', async () => {
    const executeScript = vi.fn(async () => [])
    const permissions: NoticePermissions = {
      contains: vi.fn(async () => {
        throw new Error('permissions unavailable')
      }),
      request: vi.fn(async () => true),
    }
    await expect(
      showPageNotice(9, { permissions, scripting: { executeScript } }),
    ).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('skips safely when chrome.scripting is unavailable', async () => {
    const { apis, executeScript } = fakeApis(true)
    await expect(
      showPageNotice(9, { ...apis, scripting: null }),
    ).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })
})


describe('renderNotice while loading', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'readyState')
  })

  it('waits for DOMContentLoaded before inserting, then fades as usual', () => {
    vi.useFakeTimers()
    Object.defineProperty(document, 'readyState', {
      configurable: true,
      value: 'loading',
    })

    renderNotice(NOTICE_TEXT, NOTICE_VISIBLE_MS, NOTICE_FADE_MS)
    expect(noticeElement()).toBeNull()

    document.dispatchEvent(new Event('DOMContentLoaded'))
    const node = noticeElement()
    expect(node).not.toBeNull()
    expect(node?.textContent).toBe(NOTICE_TEXT)

    vi.advanceTimersByTime(NOTICE_VISIBLE_MS + NOTICE_FADE_MS)
    expect(noticeElement()).toBeNull()
  })

  it('inserts immediately when the document is already parsed', () => {
    renderNotice(NOTICE_TEXT, NOTICE_VISIBLE_MS, NOTICE_FADE_MS)
    expect(noticeElement()).not.toBeNull()
  })
})

describe('waitForTabComplete', () => {
  it('resolves when the watched tab reports status complete', async () => {
    const tabs = fakeTabs()
    const promise = waitForTabComplete(4, { onUpdated: tabs.onUpdated })

    expect(tabs.listeners).toHaveLength(1)
    tabs.emit(4, { status: 'complete' })

    await expect(promise).resolves.toBe(true)
    expect(tabs.onUpdated.removeListener).toHaveBeenCalledTimes(1)
    expect(tabs.listeners).toHaveLength(0)
  })

  it('ignores other tabs, loading events, and URL differences', async () => {
    const tabs = fakeTabs()
    const promise = waitForTabComplete(4, { onUpdated: tabs.onUpdated })

    tabs.emit(5, { status: 'complete' })
    tabs.emit(4, { status: 'loading' })
    tabs.emit(4, {})
    await Promise.resolve()
    expect(tabs.onUpdated.removeListener).not.toHaveBeenCalled()

    // Regression: restored pages may canonicalise their URL (e.g. a search
    // query rewritten by cn.bing.com); completion must not depend on the URL.
    tabs.emit(
      4,
      { status: 'complete', url: 'https://cn.bing.com/search?q=%E6%99%BA%E9%A9%BE' },
      { url: 'https://cn.bing.com/search?q=%E6%99%BA%E9%A9%BE' },
    )
    await expect(promise).resolves.toBe(true)
  })

  it('leaves the background bookkeeping listener untouched', async () => {
    const tabs = fakeTabs()
    const existing = vi.fn()
    tabs.onUpdated.addListener(existing)

    const promise = waitForTabComplete(4, { onUpdated: tabs.onUpdated })
    expect(tabs.listeners).toHaveLength(2)

    tabs.emit(4, { status: 'complete' })
    await expect(promise).resolves.toBe(true)

    expect(existing).toHaveBeenCalledTimes(1)
    expect(tabs.listeners).toEqual([existing])
  })

  it('gives up after the timeout and cleans up the listener', async () => {
    vi.useFakeTimers()
    const tabs = fakeTabs()
    const promise = waitForTabComplete(4, { onUpdated: tabs.onUpdated }, 500)

    vi.advanceTimersByTime(500)
    await expect(promise).resolves.toBe(false)
    expect(tabs.onUpdated.removeListener).toHaveBeenCalledTimes(1)
    expect(tabs.listeners).toHaveLength(0)
  })

  it('settles only once even if complete fires again', async () => {
    const tabs = fakeTabs()
    const promise = waitForTabComplete(4, { onUpdated: tabs.onUpdated })

    tabs.emit(4, { status: 'complete' })
    tabs.emit(4, { status: 'complete' })
    await expect(promise).resolves.toBe(true)
    expect(tabs.onUpdated.removeListener).toHaveBeenCalledTimes(1)
  })

  it('returns false without a tabs API', async () => {
    await expect(waitForTabComplete(4, null)).resolves.toBe(false)
  })

  it('uses a 10 second timeout by default', () => {
    expect(RESTORE_COMPLETE_TIMEOUT_MS).toBe(10_000)
  })
})

describe('showPageNoticeAfterLoad', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function loadApis(
    granted: boolean,
    executeScript: NoticeScripting['executeScript'] = vi.fn(async () => []),
    tabs = fakeTabs(),
  ) {
    return {
      tabs,
      executeScript,
      apis: {
        permissions: fakePermissions(granted),
        scripting: { executeScript },
        tabs: { onUpdated: tabs.onUpdated },
      },
    }
  }

  it('registers the listener synchronously, before any navigation', async () => {
    const { apis, tabs, executeScript } = loadApis(true)
    const promise = showPageNoticeAfterLoad(5, apis)

    expect(tabs.listeners).toHaveLength(1)
    expect(executeScript).not.toHaveBeenCalled()

    tabs.emit(5, { status: 'complete' })
    await expect(promise).resolves.toBe(true)
  })

  it('injects only after the restored tab finishes loading', async () => {
    const { apis, tabs, executeScript } = loadApis(true)
    const promise = showPageNoticeAfterLoad(5, apis)

    await Promise.resolve()
    expect(executeScript).not.toHaveBeenCalled()

    tabs.emit(5, { status: 'complete' })

    await expect(promise).resolves.toBe(true)
    expect(executeScript).toHaveBeenCalledTimes(1)
    expect(executeScript).toHaveBeenCalledWith(buildNoticeInjection(5))
  })

  it('stays silent when the permission is missing', async () => {
    const { apis, tabs, executeScript } = loadApis(false)
    const promise = showPageNoticeAfterLoad(5, apis)

    tabs.emit(5, { status: 'complete' })

    await expect(promise).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('does not inject when the tab never finishes loading', async () => {
    vi.useFakeTimers()
    const { apis, tabs, executeScript } = loadApis(true)
    const promise = showPageNoticeAfterLoad(5, apis, 500)

    vi.advanceTimersByTime(500)
    await expect(promise).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
    expect(tabs.listeners).toHaveLength(0)
  })

  it('swallows injection failures', async () => {
    const executeScript = vi.fn(async () => {
      throw new Error('Cannot access contents of the page')
    })
    const { apis, tabs } = loadApis(true, executeScript)
    const promise = showPageNoticeAfterLoad(5, apis)

    tabs.emit(5, { status: 'complete' })
    await expect(promise).resolves.toBe(false)
  })

  it('short-circuits when scripting is unavailable', async () => {
    const tabs = fakeTabs()
    await expect(
      showPageNoticeAfterLoad(5, {
        permissions: fakePermissions(true),
        scripting: null,
        tabs: { onUpdated: tabs.onUpdated },
      }),
    ).resolves.toBe(false)
    expect(tabs.listeners).toHaveLength(0)
  })

  it('returns false without a tabs API', async () => {
    const executeScript = vi.fn(async () => [])
    await expect(
      showPageNoticeAfterLoad(5, {
        permissions: fakePermissions(true),
        scripting: { executeScript },
        tabs: null,
      }),
    ).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })
})

describe('chrome tabs accessors', () => {
  it('reads onUpdated and composes the restore APIs', () => {
    const tabs = fakeTabs()
    const permissions = fakePermissions(true)
    const executeScript = vi.fn(async () => [])
    ;(globalThis as Record<string, unknown>).chrome = {
      permissions,
      scripting: { executeScript },
      tabs: { onUpdated: tabs.onUpdated },
    }

    expect(chromeTabs()?.onUpdated).toBe(tabs.onUpdated)
    expect(chromeRestoreNoticeApis().tabs?.onUpdated).toBe(tabs.onUpdated)
    delete (globalThis as Record<string, unknown>).chrome
  })
})
