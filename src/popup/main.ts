/**
 * Quick panel (popup.html).
 *
 * Shows whether the active tab is locked, what the configured policy would do
 * for this page, a one-click lock toggle, and a prominent shortcut to the
 * full management page. All policy editing itself lives on options.html.
 */
import {
  chromePermissions,
  hasPageNoticePermission,
  requestPageNoticePermissionFromChrome,
  verifyPageNoticePermission,
} from '../shared/notice'
import {
  parseUrl,
  resolveDomainPolicy,
  shouldLockTab,
  type LockConfig,
} from '../shared/rules'
import {
  chromeStorageArea,
  loadConfig,
  loadNoticeGuideDismissed,
  lockTabId,
  saveConfig,
  saveNoticeGuideDismissed,
  unlockTabId,
} from '../shared/storage'

const root = document.getElementById('app') as HTMLDivElement
const area = chromeStorageArea()

interface State {
  config: LockConfig
  tab: chrome.tabs.Tab | null
  /** Whether the optional `<all_urls>` permission is granted. */
  noticeEnabled: boolean
  /** A permission request is in flight; keep the button from flipping early. */
  noticePending: boolean
  /** The one-time permission guide has been dismissed. */
  guideDismissed: boolean
}

let state: State = {
  config: {
    autoLockAllPinned: true,
    allowSubdomains: true,
    manualLockedDomains: [],
    manualLockedTabIds: [],
    whitelist: [],
    defaultPolicy: 'block',
    domainRules: [],
  },
  tab: null,
  noticeEnabled: false,
  noticePending: false,
  guideDismissed: false,
}

let notice = ''

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function button(label: string, className?: string): HTMLButtonElement {
  const b = el('button', className, label)
  b.type = 'button'
  return b
}

async function persist(next: LockConfig): Promise<void> {
  state.config = await saveConfig(area, next)
  render()
}

/**
 * Starts the optional-permission request.
 *
 * Chrome consumes the user gesture at the first `await`, so the request is
 * fired synchronously here, before any render or storage work. The pending
 * flag keeps the UI from showing "enabled" until the grant is confirmed.
 */
function enablePageNotice(): void {
  if (state.noticePending) return
  const request = requestPageNoticePermissionFromChrome()
  state.noticePending = true
  notice = ''
  render()
  void settleNoticeRequest(request)
}

async function settleNoticeRequest(request: Promise<boolean>): Promise<void> {
  let granted = false
  try {
    granted = await request
  } catch {
    granted = false
  }
  const permissions = chromePermissions()
  // A granted request can reach `contains` seconds later (service worker
  // cold start), so poll instead of trusting the return value. A denial is
  // reported immediately.
  const confirmed = granted
    ? await verifyPageNoticePermission(permissions)
    : await hasPageNoticePermission(permissions)
  state.noticePending = false
  state.noticeEnabled = confirmed
  notice = confirmed
    ? ''
    : '未获得页面访问权限，页面内提示保持关闭。可在扩展详情页手动开启「网站访问权限」。'
  render()
}

async function dismissNoticeGuide(): Promise<void> {
  state.guideDismissed = true
  render()
  try {
    await saveNoticeGuideDismissed(area)
  } catch {
    // Best effort: the guide may reappear next launch, which is harmless.
  }
}

function openOptions(): void {
  try {
    chrome.runtime?.openOptionsPage?.()
  } catch {
    // Ignore: the management page is optional, never break the panel.
  }
}

function currentHost(): string {
  const parts = parseUrl(state.tab?.url)
  return parts && (parts.protocol === 'http:' || parts.protocol === 'https:')
    ? parts.hostname
    : ''
}

function isManualLocked(config: LockConfig): boolean {
  return (
    state.tab?.id !== undefined && config.manualLockedTabIds.includes(state.tab.id)
  )
}

function policyChip(policy: 'block' | 'allow'): HTMLElement {
  return el('span', `chip ${policy}`, policy === 'block' ? '拦截' : '放行')
}

function policySummary(config: LockConfig, host: string, locked: boolean): string {
  const resolved = resolveDomainPolicy(host, config)
  if (!locked) return '未锁定，外链不会被拦截。'
  if (resolved.policy === 'allow') {
    return resolved.matchedRule
      ? `已锁定，但命中域名规则「${resolved.matchedRule}」为放行，外链不拦截。`
      : '已锁定，但当前默认策略为放行，外链不拦截。'
  }
  return resolved.matchedRule
    ? `已锁定，命中域名规则「${resolved.matchedRule}」，外链会弹回原页并在新标签打开。`
    : '已锁定，按默认策略拦截，外链会弹回原页并在新标签打开。'
}

function statusCard(config: LockConfig): HTMLElement {
  const tab = state.tab
  const host = currentHost()
  const locked = tab
    ? shouldLockTab({ id: tab.id, pinned: tab.pinned, url: tab.url }, config)
    : false
  const manualLocked = isManualLocked(config)
  const usable = Boolean(host) && tab?.id !== undefined
  const resolved = resolveDomainPolicy(host, config)

  const card = el('section', 'card status-card')

  const site = el('div', 'status-site')
  const favicon = el('div', 'favicon', (host[0] ?? '?').toUpperCase())
  const siteText = el('div', 'site-text')
  siteText.append(
    el('div', 'site-host', host || '浏览器页面'),
    el('div', 'site-title', tab?.title ?? '无标题'),
  )
  site.append(favicon, siteText)
  card.append(site)

  const badges = el('div', 'badge-row')
  badges.append(
    el('span', locked ? 'badge locked' : 'badge', locked ? '● 已锁定' : '○ 未锁定'),
  )
  if (tab?.pinned) badges.append(el('span', 'badge pinned', '已固定'))
  badges.append(policyChip(resolved.policy))
  card.append(badges)

  const summary = el('div', 'policy-line', policySummary(config, host, locked))
  card.append(summary)

  const lockButton = button(
    manualLocked ? '按策略解锁当前标签' : '按策略锁定当前标签',
    'primary wide',
  )
  lockButton.disabled = !usable
  lockButton.addEventListener('click', () => {
    if (!usable || tab?.id === undefined) return
    void persist(
      manualLocked
        ? unlockTabId(config, tab.id)
        : lockTabId(config, tab.id),
    )
  })
  card.append(lockButton)

  if (config.autoLockAllPinned && tab?.pinned && !manualLocked) {
    card.append(el('div', 'footer-note', '已由固定标签自动锁定。'))
  }

  return card
}

function manageButton(): HTMLElement {
  const button = el('button', 'primary manage-button', '打开管理页')
  button.type = 'button'
  button.addEventListener('click', openOptions)
  return button
}

function permissionCard(): HTMLElement {
  const fullGuide = !state.noticeEnabled && !state.guideDismissed
  const card = el(
    'section',
    fullGuide ? 'card permission-card guide' : 'card permission-card compact',
  )

  const copy = el('div', 'permission-copy')
  copy.append(el('strong', undefined, '页面内提示'))
  copy.append(
    el(
      'span',
      undefined,
      fullGuide
        ? '开启后，外链弹回锁定页时会在右下角提示一句，免得误以为浏览器出故障。需要授予「读取所有网站」权限，只用于显示这句提示，不上传任何数据。'
        : '弹回时右下角提示一句。',
    ),
  )
  card.append(copy)

  if (state.noticeEnabled) {
    card.append(el('span', 'permission-status on', '已开启'))
    return card
  }
  if (state.noticePending) {
    card.append(el('span', 'permission-status pending', '请求中…'))
    return card
  }

  const actions = el('div', 'permission-actions')
  const enable = button('开启页面内提示', 'permission-button')
  enable.addEventListener('click', () => enablePageNotice())
  actions.append(enable)
  if (fullGuide) {
    const dismiss = button('暂不开启', 'ghost permission-dismiss')
    dismiss.addEventListener('click', () => void dismissNoticeGuide())
    actions.append(dismiss)
  }
  card.append(actions)
  return card
}

function render(): void {
  root.replaceChildren()

  const header = el('header')
  header.append(
    el('h1', undefined, '标签防跳出锁'),
    el(
      'span',
      'mode',
      state.config.defaultPolicy === 'block' ? '默认拦截' : '默认放行',
    ),
  )
  root.append(header)

  if (notice) {
    const line = el('div', 'error', notice)
    line.style.minHeight = '0'
    line.style.margin = '0'
    root.append(line)
    notice = ''
  }

  // Keep the one-time permission guide at the top so it is visible without
  // scrolling; once granted or dismissed it collapses into the status row.
  const noticeOnTop = !state.noticeEnabled && !state.guideDismissed
  if (noticeOnTop) root.append(permissionCard())

  root.append(statusCard(state.config), manageButton())
  if (!noticeOnTop) root.append(permissionCard())
  root.append(el('div', 'footer-note', '规则与策略在管理页中配置。'))
}

async function init(): Promise<void> {
  try {
    const [tabs, config, noticeEnabled, guideDismissed] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      loadConfig(area),
      hasPageNoticePermission(chromePermissions()),
      loadNoticeGuideDismissed(area),
    ])
    state = {
      config,
      tab: tabs[0] ?? null,
      noticeEnabled,
      noticePending: false,
      guideDismissed,
    }
  } catch (error) {
    notice = error instanceof Error ? error.message : '读取当前标签页失败。'
  }
  render()
}

void init()
