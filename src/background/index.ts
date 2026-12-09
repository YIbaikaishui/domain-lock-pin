/**
 * MV3 service worker: watches main-frame navigations and keeps locked tabs
 * from leaving their pinned site. Off-site targets are opened in a new tab.
 */
import {
  chromeRestoreNoticeApis,
  showPageNoticeAfterRestore,
} from '../shared/notice'
import {
  createLoopGuard,
  decideNavigation,
  shouldLockTab,
  type LockConfig,
} from '../shared/rules'
import { chromeStorageArea, loadConfig, type StorageArea } from '../shared/storage'

const guard = createLoopGuard()
const lastCommitted = new Map<number, string>()
/** Targets we just redirected away from, so a late commit cannot become the new baseline. */
const blockedTargets = new Map<string, { restoreUrl: string; at: number }>()
const BLOCKED_TTL_MS = 5000

let area: StorageArea | null = null
function storageArea(): StorageArea {
  if (!area) area = chromeStorageArea()
  return area
}

async function getConfig(): Promise<LockConfig> {
  return loadConfig(storageArea())
}

function rememberUrl(tabId: number, url: string | undefined): void {
  if (url && /^https?:/i.test(url)) lastCommitted.set(tabId, url)
}

function noteBlockedTarget(tabId: number, targetUrl: string, restoreUrl: string): void {
  const now = Date.now()
  for (const [key, value] of blockedTargets) {
    if (now - value.at > BLOCKED_TTL_MS) blockedTargets.delete(key)
  }
  blockedTargets.set(`${tabId}|${targetUrl}`, { restoreUrl, at: now })
}

/** Returns true when this URL change is the commit of a navigation we already blocked. */
function consumeBlockedTarget(tabId: number, url: string | undefined): boolean {
  if (!url) return false
  const key = `${tabId}|${url}`
  const hit = blockedTargets.get(key)
  if (!hit) return false
  if (Date.now() - hit.at > BLOCKED_TTL_MS) {
    blockedTargets.delete(key)
    return false
  }
  blockedTargets.delete(key)
  return true
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url) {
    if (!consumeBlockedTarget(tabId, changeInfo.url)) {
      rememberUrl(tabId, changeInfo.url)
    }
    return
  }
  if (changeInfo.status === 'complete' && !consumeBlockedTarget(tabId, tab.url)) {
    rememberUrl(tabId, tab.url)
  }
})

chrome.tabs.onRemoved.addListener((tabId) => {
  lastCommitted.delete(tabId)
})

async function handleNavigate(
  tabId: number,
  frameId: number,
  targetUrl: string,
): Promise<void> {
  if (frameId !== 0) return
  if (!/^https?:/i.test(targetUrl)) return

  const tab = await chrome.tabs.get(tabId).catch(() => undefined)
  if (!tab || tab.id === undefined) return

  const config = await getConfig()
  const pinnedUrl = lastCommitted.get(tabId) ?? tab.url
  const locked = shouldLockTab(
    { id: tab.id, pinned: tab.pinned, url: pinnedUrl },
    config,
  )
  if (!locked) return

  const decision = decideNavigation(pinnedUrl, targetUrl, config)
  if (decision.action === 'allow') return

  // Loop / redirect-chain protection: only act once per tab+target.
  if (!guard.shouldHandle(`${tabId}|${targetUrl}`)) return

  noteBlockedTarget(tabId, targetUrl, decision.restoreUrl)
  lastCommitted.set(tabId, decision.restoreUrl)

  try {
    // Start listening before the restore so a fast commit cannot slip past us.
    const notice = showPageNoticeAfterRestore(
      tabId,
      decision.restoreUrl,
      chromeRestoreNoticeApis(),
    )
    // Open the destination in the background: the user stays on the locked tab.
    await chrome.tabs.create({ url: decision.openInNewTabUrl, active: false })
    await chrome.tabs.update(tabId, { url: decision.restoreUrl })
    // Best-effort, permission-gated hint, injected into the restored document.
    await notice
  } catch (error) {
    console.warn('[domain-lock-pin] redirect failed', error)
  }
}

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  void handleNavigate(details.tabId, details.frameId, details.url)
})

chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
  if (details.frameId !== 0) return
  void (async () => {
    const baseline = lastCommitted.get(details.tabId)
    if (!baseline) return
    const config = await getConfig()
    const decision = decideNavigation(baseline, details.url, config)
    if (decision.action === 'allow') return
    if (!guard.shouldHandle(`${details.tabId}|${details.url}`)) return
    noteBlockedTarget(details.tabId, details.url, decision.restoreUrl)
    lastCommitted.set(details.tabId, decision.restoreUrl)
    const notice = showPageNoticeAfterRestore(
      details.tabId,
      decision.restoreUrl,
      chromeRestoreNoticeApis(),
    )
    await chrome.tabs.update(details.tabId, { url: decision.restoreUrl }).catch(() => undefined)
    await chrome.tabs.create({ url: decision.openInNewTabUrl, active: false }).catch(() => undefined)
    await notice
  })()
})
