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
/** How long to wait for the restored document to commit before giving up. */
export const RESTORE_COMMIT_TIMEOUT_MS = 10_000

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

export interface NavigationCommitDetails {
  tabId: number
  frameId: number
  url: string
}

/** Minimal slice of `chrome.webNavigation.onCommitted` used by this extension. */
export interface NavigationCommitEvent {
  addListener(listener: (details: NavigationCommitDetails) => void): void
  removeListener(listener: (details: NavigationCommitDetails) => void): void
}

export interface WebNavigationEvents {
  onCommitted: NavigationCommitEvent
}

export interface RestoreNoticeApis extends NoticeApis {
  navigation: WebNavigationEvents | null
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

/** Returns the real `chrome.webNavigation` API, or null outside an extension. */
export function chromeWebNavigation(): WebNavigationEvents | null {
  const api = chromeGlobal()?.webNavigation
  return api ? (api as unknown as WebNavigationEvents) : null
}

export function chromeRestoreNoticeApis(): RestoreNoticeApis {
  return {
    ...chromeNoticeApis(),
    navigation: chromeWebNavigation(),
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
 * Compares URLs after browser normalisation (trailing slash, default port).
 * The fragment is ignored because Chrome may drop it while restoring.
 */
export function sameDocumentUrl(
  left: string | undefined,
  right: string | undefined,
): boolean {
  if (!left || !right) return false
  try {
    const a = new URL(left)
    const b = new URL(right)
    a.hash = ''
    b.hash = ''
    return a.href === b.href
  } catch {
    return left === right
  }
}

/**
 * Resolves true when the main frame of `tabId` commits `restoreUrl`.
 *
 * Register this BEFORE `chrome.tabs.update(tabId, { url: restoreUrl })`: the
 * restore can commit before the update promise resolves, so a listener added
 * afterwards would miss the event. One-shot: the listener is removed and the
 * timeout cleared on the first match or on timeout.
 */
export function waitForRestoreCommit(
  tabId: number,
  restoreUrl: string,
  navigation: WebNavigationEvents | null,
  timeoutMs: number = RESTORE_COMMIT_TIMEOUT_MS,
): Promise<boolean> {
  if (!navigation) return Promise.resolve(false)
  const onCommitted = navigation.onCommitted

  return new Promise((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    function finish(committed: boolean): void {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      onCommitted.removeListener(listener)
      resolve(committed)
    }

    function listener(details: NavigationCommitDetails): void {
      if (details.tabId !== tabId || details.frameId !== 0) return
      if (!sameDocumentUrl(details.url, restoreUrl)) return
      finish(true)
    }

    onCommitted.addListener(listener)
    timer = setTimeout(() => finish(false), timeoutMs)
  })
}

/**
 * Waits for the restored document to commit before injecting the notice.
 *
 * The restore navigation replaces the document, which would otherwise wipe a
 * notice injected into the old one. Call this (without awaiting) right before
 * `chrome.tabs.update(..., { url: restoreUrl })`, then await the returned
 * promise afterwards; the commit listener is registered synchronously here.
 */
export async function showPageNoticeAfterRestore(
  tabId: number,
  restoreUrl: string,
  apis: RestoreNoticeApis,
  timeoutMs: number = RESTORE_COMMIT_TIMEOUT_MS,
): Promise<boolean> {
  if (!apis.scripting) return false
  const committed = waitForRestoreCommit(
    tabId,
    restoreUrl,
    apis.navigation,
    timeoutMs,
  )
  if (!(await committed)) return false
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
