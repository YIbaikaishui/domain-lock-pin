// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_URLS_ORIGIN,
  NOTICE_ELEMENT_ID,
  NOTICE_FADE_MS,
  NOTICE_TEXT,
  NOTICE_VISIBLE_MS,
  RESTORE_COMMIT_TIMEOUT_MS,
  buildNoticeInjection,
  chromePermissions,
  chromeRestoreNoticeApis,
  chromeScripting,
  chromeWebNavigation,
  hasPageNoticePermission,
  renderNotice,
  requestPageNoticePermission,
  sameDocumentUrl,
  showPageNotice,
  showPageNoticeAfterRestore,
  waitForRestoreCommit,
  type NavigationCommitDetails,
  type NavigationCommitEvent,
  type NoticePermissions,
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

function fakeNavigation(): {
  listeners: Array<(details: NavigationCommitDetails) => void>
  onCommitted: NavigationCommitEvent
  emit(details: NavigationCommitDetails): void
} {
  const listeners: Array<(details: NavigationCommitDetails) => void> = []
  const onCommitted: NavigationCommitEvent = {
    addListener: vi.fn((listener: (details: NavigationCommitDetails) => void) => {
      listeners.push(listener)
    }),
    removeListener: vi.fn((listener: (details: NavigationCommitDetails) => void) => {
      const index = listeners.indexOf(listener)
      if (index >= 0) listeners.splice(index, 1)
    }),
  }
  return {
    listeners,
    onCommitted,
    emit(details: NavigationCommitDetails): void {
      for (const listener of [...listeners]) listener(details)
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

describe('sameDocumentUrl', () => {
  it('normalises trailing slashes and ignores fragments', () => {
    expect(sameDocumentUrl('https://example.com', 'https://example.com/')).toBe(true)
    expect(
      sameDocumentUrl('https://example.com/a#one', 'https://example.com/a#two'),
    ).toBe(true)
  })

  it('distinguishes different paths, hosts and protocols', () => {
    expect(sameDocumentUrl('https://example.com/a', 'https://example.com/b')).toBe(
      false,
    )
    expect(sameDocumentUrl('https://example.com', 'https://evil.test')).toBe(false)
    expect(sameDocumentUrl('http://example.com', 'https://example.com')).toBe(false)
  })

  it('returns false for missing input and compares raw strings when unparsable', () => {
    expect(sameDocumentUrl(undefined, 'https://example.com')).toBe(false)
    expect(sameDocumentUrl('https://example.com', undefined)).toBe(false)
    expect(sameDocumentUrl('not a url', 'not a url')).toBe(true)
  })
})

describe('waitForRestoreCommit', () => {
  it('resolves when the restored URL commits in the main frame', async () => {
    const navigation = fakeNavigation()
    const promise = waitForRestoreCommit(4, 'https://example.com/home', {
      onCommitted: navigation.onCommitted,
    })

    expect(navigation.listeners).toHaveLength(1)
    navigation.emit({ tabId: 4, frameId: 0, url: 'https://example.com/home' })

    await expect(promise).resolves.toBe(true)
    expect(navigation.onCommitted.removeListener).toHaveBeenCalledTimes(1)
    expect(navigation.listeners).toHaveLength(0)
  })

  it('ignores other tabs, sub-frames and unrelated URLs', async () => {
    const navigation = fakeNavigation()
    const promise = waitForRestoreCommit(4, 'https://example.com/home', {
      onCommitted: navigation.onCommitted,
    })

    navigation.emit({ tabId: 5, frameId: 0, url: 'https://example.com/home' })
    navigation.emit({ tabId: 4, frameId: 2, url: 'https://example.com/home' })
    navigation.emit({ tabId: 4, frameId: 0, url: 'https://evil.test/x' })
    await Promise.resolve()

    expect(navigation.onCommitted.removeListener).not.toHaveBeenCalled()
    expect(navigation.listeners).toHaveLength(1)

    navigation.emit({ tabId: 4, frameId: 0, url: 'https://example.com/home' })
    await expect(promise).resolves.toBe(true)
  })

  it('treats a normalised restore URL as a match', async () => {
    const navigation = fakeNavigation()
    const promise = waitForRestoreCommit(4, 'https://example.com/', {
      onCommitted: navigation.onCommitted,
    })

    navigation.emit({ tabId: 4, frameId: 0, url: 'https://example.com' })
    await expect(promise).resolves.toBe(true)
  })

  it('gives up after the timeout and cleans up the listener', async () => {
    vi.useFakeTimers()
    const navigation = fakeNavigation()
    const promise = waitForRestoreCommit(
      4,
      'https://example.com/home',
      { onCommitted: navigation.onCommitted },
      500,
    )

    vi.advanceTimersByTime(500)
    await expect(promise).resolves.toBe(false)
    expect(navigation.onCommitted.removeListener).toHaveBeenCalledTimes(1)
    expect(navigation.listeners).toHaveLength(0)
  })

  it('settles only once even if more commits arrive', async () => {
    const navigation = fakeNavigation()
    const promise = waitForRestoreCommit(4, 'https://example.com/home', {
      onCommitted: navigation.onCommitted,
    })

    navigation.emit({ tabId: 4, frameId: 0, url: 'https://example.com/home' })
    navigation.emit({ tabId: 4, frameId: 0, url: 'https://example.com/home' })
    await expect(promise).resolves.toBe(true)
    expect(navigation.onCommitted.removeListener).toHaveBeenCalledTimes(1)
  })

  it('returns false without webNavigation access', async () => {
    await expect(
      waitForRestoreCommit(4, 'https://example.com/home', null),
    ).resolves.toBe(false)
  })

  it('uses a 10 second timeout by default', () => {
    expect(RESTORE_COMMIT_TIMEOUT_MS).toBe(10_000)
  })
})

describe('showPageNoticeAfterRestore', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('waits for the commit listener to be registered before navigating', () => {
    const navigation = fakeNavigation()
    const executeScript = vi.fn(async () => [])
    const promise = showPageNoticeAfterRestore(5, 'https://example.com/home', {
      permissions: fakePermissions(true),
      scripting: { executeScript },
      navigation: { onCommitted: navigation.onCommitted },
    })

    // Registered synchronously so a fast restore cannot commit before us.
    expect(navigation.listeners).toHaveLength(1)
    expect(executeScript).not.toHaveBeenCalled()
    void promise
  })

  it('injects only after the restored document commits', async () => {
    const navigation = fakeNavigation()
    const executeScript = vi.fn(async () => [])
    const promise = showPageNoticeAfterRestore(5, 'https://example.com/home', {
      permissions: fakePermissions(true),
      scripting: { executeScript },
      navigation: { onCommitted: navigation.onCommitted },
    })

    await Promise.resolve()
    expect(executeScript).not.toHaveBeenCalled()

    navigation.emit({ tabId: 5, frameId: 0, url: 'https://example.com/home' })

    await expect(promise).resolves.toBe(true)
    expect(executeScript).toHaveBeenCalledTimes(1)
    expect(executeScript).toHaveBeenCalledWith(buildNoticeInjection(5))
  })

  it('stays silent when the permission is missing', async () => {
    const navigation = fakeNavigation()
    const executeScript = vi.fn(async () => [])
    const promise = showPageNoticeAfterRestore(5, 'https://example.com/home', {
      permissions: fakePermissions(false),
      scripting: { executeScript },
      navigation: { onCommitted: navigation.onCommitted },
    })

    navigation.emit({ tabId: 5, frameId: 0, url: 'https://example.com/home' })

    await expect(promise).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('does not inject when the restore never commits', async () => {
    vi.useFakeTimers()
    const navigation = fakeNavigation()
    const executeScript = vi.fn(async () => [])
    const promise = showPageNoticeAfterRestore(
      5,
      'https://example.com/home',
      {
        permissions: fakePermissions(true),
        scripting: { executeScript },
        navigation: { onCommitted: navigation.onCommitted },
      },
      500,
    )

    vi.advanceTimersByTime(500)
    await expect(promise).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })

  it('swallows injection failures', async () => {
    const navigation = fakeNavigation()
    const executeScript = vi.fn(async () => {
      throw new Error('Cannot access contents of the page')
    })
    const promise = showPageNoticeAfterRestore(5, 'https://example.com/home', {
      permissions: fakePermissions(true),
      scripting: { executeScript },
      navigation: { onCommitted: navigation.onCommitted },
    })

    navigation.emit({ tabId: 5, frameId: 0, url: 'https://example.com/home' })
    await expect(promise).resolves.toBe(false)
  })

  it('short-circuits when scripting is unavailable', async () => {
    const navigation = fakeNavigation()
    await expect(
      showPageNoticeAfterRestore(5, 'https://example.com/home', {
        permissions: fakePermissions(true),
        scripting: null,
        navigation: { onCommitted: navigation.onCommitted },
      }),
    ).resolves.toBe(false)
    expect(navigation.listeners).toHaveLength(0)
  })

  it('returns false without webNavigation access', async () => {
    const executeScript = vi.fn(async () => [])
    await expect(
      showPageNoticeAfterRestore(5, 'https://example.com/home', {
        permissions: fakePermissions(true),
        scripting: { executeScript },
        navigation: null,
      }),
    ).resolves.toBe(false)
    expect(executeScript).not.toHaveBeenCalled()
  })
})

describe('chrome webNavigation accessors', () => {
  it('reads onCommitted and composes the restore APIs', () => {
    const navigation = fakeNavigation()
    const permissions = fakePermissions(true)
    const executeScript = vi.fn(async () => [])
    ;(globalThis as Record<string, unknown>).chrome = {
      permissions,
      scripting: { executeScript },
      webNavigation: { onCommitted: navigation.onCommitted },
    }

    expect(chromeWebNavigation()?.onCommitted).toBe(navigation.onCommitted)
    expect(chromeRestoreNoticeApis().navigation?.onCommitted).toBe(
      navigation.onCommitted,
    )
    delete (globalThis as Record<string, unknown>).chrome
  })
})
