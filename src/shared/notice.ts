/**
 * In-page "bounced back" notice.
 *
 * The notice is injected as a one-shot content script so it can share the page
 * without any persistent content script or extra install-time warning. When the
 * optional `<all_urls>` host permission has not been granted we stay silent.
 */

export const ALL_URLS_ORIGIN = '<all_urls>'
export const NOTICE_TEXT = '已弹回锁定页 · 链接已开到新标签'
export const NOTICE_VISIBLE_MS = 2500
export const NOTICE_FADE_MS = 300
export const NOTICE_ELEMENT_ID = 'domain-lock-pin-notice'
/** How long to wait for the restored tab to finish loading before giving up. */
export const RESTORE_COMPLETE_TIMEOUT_MS = 10_000
/** Bounded re-check of `contains` while a freshly granted permission propagates. */
export const PERMISSION_RECHECK_ATTEMPTS = 15
export const PERMISSION_RECHECK_DELAY_MS = 500

export interface PermissionQuery {
  origins?: string[]
  permissions?: string[]
}

/** Minimal slice of `chrome.permissions` used by this extension. */
export interface NoticePermissions {
  contains(query: PermissionQuery): Promise<boolean>
  request(query: PermissionQuery): Promise<boolean>
}

/**
 * The function Chrome serialises into the page. It must not reference anything
 * from module scope, otherwise `executeScript` cannot rebuild it.
 */
export type InjectionFunc = (
  text: string,
  visibleMs: number,
  fadeMs: number,
) => void

export interface ExecuteScriptInjection {
  target: { tabId: number }
  func: InjectionFunc
  args: [string, number, number]
}

/** Minimal slice of `chrome.scripting` used by this extension. */
export interface NoticeScripting {
  executeScript(injection: ExecuteScriptInjection): Promise<unknown>
}

export interface NoticeApis {
  permissions: NoticePermissions | null
  scripting: NoticeScripting | null
}

export interface TabUpdatedChangeInfo {
  status?: string
  url?: string
}

export type TabUpdatedListener = (
  tabId: number,
  changeInfo: TabUpdatedChangeInfo,
  tab: { url?: string },
) => void

/** Minimal slice of `chrome.tabs.onUpdated` used by this extension. */
export interface TabUpdatedEvent {
  addListener(listener: TabUpdatedListener): void
  removeListener(listener: TabUpdatedListener): void
}

export interface TabsEvents {
  onUpdated: TabUpdatedEvent
}

export interface RestoreNoticeApis extends NoticeApis {
  tabs: TabsEvents | null
}

function chromeGlobal(): typeof chrome | undefined {
  return typeof chrome === 'undefined' ? undefined : chrome
}

/** Returns the real `chrome.permissions` API, or null outside an extension. */
export function chromePermissions(): NoticePermissions | null {
  const api = chromeGlobal()?.permissions
  return api ? (api as unknown as NoticePermissions) : null
}

/** Returns the real `chrome.scripting` API, or null outside an extension. */
export function chromeScripting(): NoticeScripting | null {
  const api = chromeGlobal()?.scripting
  return api ? (api as unknown as NoticeScripting) : null
}

export function chromeNoticeApis(): NoticeApis {
  return { permissions: chromePermissions(), scripting: chromeScripting() }
}

/** Returns the real `chrome.tabs` API, or null outside an extension. */
export function chromeTabs(): TabsEvents | null {
  const api = chromeGlobal()?.tabs
  return api ? (api as unknown as TabsEvents) : null
}

export function chromeRestoreNoticeApis(): RestoreNoticeApis {
  return {
    ...chromeNoticeApis(),
    tabs: chromeTabs(),
  }
}

/**
 * Builds the one-shot injection payload. Kept as a pure function so tests can
 * inspect exactly what is handed to `chrome.scripting.executeScript`.
 */
export function buildNoticeInjection(tabId: number): ExecuteScriptInjection {
  return {
    target: { tabId },
    func: renderNotice,
    args: [NOTICE_TEXT, NOTICE_VISIBLE_MS, NOTICE_FADE_MS],
  }
}

/**
 * Runs inside the target page. Self-contained on purpose: Chrome serialises
 * this function with `Function.prototype.toString()` and passes `args` in.
 */
export function renderNotice(text: string, visibleMs: number, fadeMs: number): void {
  const insert = (): void => {
    const existing = document.getElementById('domain-lock-pin-notice')
    if (existing) existing.remove()

    const notice = document.createElement('div')
    notice.id = 'domain-lock-pin-notice'
    notice.setAttribute('role', 'status')
    notice.setAttribute('aria-live', 'polite')
    notice.textContent = text

    const style = notice.style
    style.position = 'fixed'
    style.right = '18px'
    style.bottom = '18px'
    style.zIndex = '2147483647'
    style.pointerEvents = 'none'
    style.maxWidth = '320px'
    style.padding = '10px 14px'
    style.borderRadius = '10px'
    style.background = 'rgba(23, 30, 42, 0.92)'
    style.color = '#ffffff'
    style.fontFamily = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    style.fontSize = '13px'
    style.lineHeight = '1.4'
    style.boxShadow = '0 6px 20px rgba(0, 0, 0, 0.28)'
    style.wordBreak = 'break-word'
    style.opacity = '1'
    style.transition = `opacity ${fadeMs}ms ease`

    const host = document.body ?? document.documentElement
    host.append(notice)

    setTimeout(() => {
      notice.style.opacity = '0'
      setTimeout(() => notice.remove(), fadeMs)
    }, visibleMs)
  }

  // Belt-and-braces: if the injection still lands while the document is
  // parsing, wait for the DOM instead of inserting into a half-built tree.
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', insert, { once: true })
  } else {
    insert()
  }
}

/** True only when the optional `<all_urls>` permission is currently granted. */
export async function hasPageNoticePermission(
  permissions: NoticePermissions | null,
): Promise<boolean> {
  if (!permissions) return false
  try {
    return await permissions.contains({ origins: [ALL_URLS_ORIGIN] })
  } catch {
    return false
  }
}

/**
 * Asks for the optional `<all_urls>` permission. Must be called from a user
 * gesture (a popup button click) for Chrome to show the prompt.
 */
export async function requestPageNoticePermission(
  permissions: NoticePermissions | null,
): Promise<boolean> {
  if (!permissions) return false
  try {
    return await permissions.request({ origins: [ALL_URLS_ORIGIN] })
  } catch {
    return false
  }
}

/**
 * Requests `<all_urls>` through the live `chrome.permissions` namespace.
 *
 * Call this synchronously from the click handler: Chrome drops the user
 * gesture at the first `await`, and a request made without it resolves
 * `false` without ever showing the prompt. The property chain is kept on
 * `chrome.permissions` (instead of extracting the object first) so the built
 * bundle still contains a `permissions.request` call.
 */
export async function requestPageNoticePermissionFromChrome(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) {
    return false
  }
  try {
    return await chrome.permissions.request({ origins: [ALL_URLS_ORIGIN] })
  } catch {
    return false
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Confirms the grant after a request.
 *
 * `permissions.request` may resolve before `permissions.contains` reflects the
 * new grant (observed taking seconds while the service worker cold-starts), so
 * poll a bounded number of times instead of trusting the request's return
 * value or optimistically flipping the UI.
 */
export async function verifyPageNoticePermission(
  permissions: NoticePermissions | null,
  attempts: number = PERMISSION_RECHECK_ATTEMPTS,
  delayMs: number = PERMISSION_RECHECK_DELAY_MS,
): Promise<boolean> {
  if (await hasPageNoticePermission(permissions)) return true
  for (let i = 0; i < attempts; i += 1) {
    await sleep(delayMs)
    if (await hasPageNoticePermission(permissions)) return true
  }
  return false
}

/**
 * Resolves true when `chrome.tabs.onUpdated` reports status "complete" for
 * `tabId`.
 *
 * Load completion is URL-agnostic, so a restore that re-canonicalises its URL
 * (for example a search page rewriting its query) is still detected, unlike an
 * onCommitted URL match. Register this BEFORE
 * `chrome.tabs.update(tabId, { url: restoreUrl })` so a fast page cannot finish
 * before the listener exists. One-shot: the listener is removed and the timeout
 * cleared on the first matching completion or on timeout. Other `onUpdated`
 * listeners (such as the background's lastCommitted bookkeeping) are untouched.
 */
export function waitForTabComplete(
  tabId: number,
  tabs: TabsEvents | null,
  timeoutMs: number = RESTORE_COMPLETE_TIMEOUT_MS,
): Promise<boolean> {
  if (!tabs) return Promise.resolve(false)
  const onUpdated = tabs.onUpdated

  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    function finish(loaded: boolean): void {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      onUpdated.removeListener(listener)
      resolve(loaded)
    }

    function listener(
      updatedTabId: number,
      changeInfo: TabUpdatedChangeInfo,
    ): void {
      if (updatedTabId !== tabId || changeInfo.status !== 'complete') return
      finish(true)
    }

    onUpdated.addListener(listener)
    timer = setTimeout(() => finish(false), timeoutMs)
  })
}

/**
 * Waits for the restored tab to finish loading before injecting the notice.
 *
 * The restore navigation replaces the document, which would otherwise wipe a
 * notice injected into the old one. Call this (without awaiting) right before
 * `chrome.tabs.update(..., { url: restoreUrl })`, then await the returned
 * promise afterwards; the completion listener is registered synchronously here.
 */
export async function showPageNoticeAfterLoad(
  tabId: number,
  apis: RestoreNoticeApis,
  timeoutMs: number = RESTORE_COMPLETE_TIMEOUT_MS,
): Promise<boolean> {
  if (!apis.scripting) return false
  const loaded = waitForTabComplete(tabId, apis.tabs, timeoutMs)
  if (!(await loaded)) return false
  return showPageNotice(tabId, apis)
}

/**
 * Injects the notice when allowed. Returns true only when a notice was
 * injected; every failure (missing permission, restricted page, service worker
 * error) is swallowed so the redirect itself is never affected.
 */
export async function showPageNotice(
  tabId: number,
  apis: NoticeApis,
): Promise<boolean> {
  if (!apis.scripting) return false
  if (!(await hasPageNoticePermission(apis.permissions))) return false
  try {
    await apis.scripting.executeScript(buildNoticeInjection(tabId))
    return true
  } catch {
    return false
  }
}
