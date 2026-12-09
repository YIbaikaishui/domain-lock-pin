import {
  chromePermissions,
  hasPageNoticePermission,
  requestPageNoticePermission,
} from '../shared/notice'
import {
  normalizeDomainRule,
  parseUrl,
  shouldLockTab,
  type LockConfig,
} from '../shared/rules'
import {
  addWhitelistEntry,
  chromeStorageArea,
  loadConfig,
  lockDomain,
  lockTabId,
  removeWhitelistEntry,
  saveConfig,
  unlockDomain,
  unlockTabId,
} from '../shared/storage'

const root = document.getElementById('app') as HTMLDivElement
const area = chromeStorageArea()

interface State {
  config: LockConfig
  tab: chrome.tabs.Tab | null
  /** Whether the optional `<all_urls>` permission is granted. */
  noticeEnabled: boolean
}

let state: State = {
  config: {
    autoLockAllPinned: true,
    allowSubdomains: true,
    manualLockedDomains: [],
    manualLockedTabIds: [],
    whitelist: [],
  },
  tab: null,
  noticeEnabled: false,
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

async function enablePageNotice(): Promise<void> {
  const granted = await requestPageNoticePermission(chromePermissions())
  state.noticeEnabled = granted
  if (!granted) {
    notice = '未获得页面访问权限，页面内提示保持关闭。'
  }
  render()
}

function currentHost(): string {
  const parts = parseUrl(state.tab?.url)
  return parts && (parts.protocol === 'http:' || parts.protocol === 'https:')
    ? parts.hostname
    : ''
}

function lockReason(config: LockConfig): string {
  const tab = state.tab
  if (!tab) return '无活动标签页'
  const host = currentHost()
  if (config.autoLockAllPinned && tab.pinned) return '固定标签（自动锁定）'
  if (tab.id !== undefined && config.manualLockedTabIds.includes(tab.id)) {
    return '已手动锁定'
  }
  if (
    host &&
    config.manualLockedDomains.some(
      (d) => normalizeDomainRule(d) === host,
    )
  ) {
    return `域名已锁定（${host}）`
  }
  return '未锁定'
}

function permissionCard(): HTMLElement {
  const card = el('section', 'card permission-card')

  const copy = el('div', 'permission-copy')
  copy.append(
    el('strong', undefined, '页面内提示'),
    el('span', undefined, '弹回锁定页时在右下角提示，避免误以为浏览器故障。'),
  )
  card.append(copy)

  if (state.noticeEnabled) {
    card.append(el('span', 'permission-status on', '已开启'))
  } else {
    const enable = button('开启页面内提示', 'primary permission-button')
    enable.addEventListener('click', () => {
      void enablePageNotice()
    })
    card.append(enable)
  }
  return card
}

function statusCard(config: LockConfig): HTMLElement {
  const tab = state.tab
  const host = currentHost()
  const locked = tab
    ? shouldLockTab({ id: tab.id, pinned: tab.pinned, url: tab.url }, config)
    : false
  const reason = lockReason(config)
  const usable = Boolean(host) && tab?.id !== undefined

  const card = el('section', 'card')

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
  const lockBadge = el(
    'span',
    locked ? 'badge locked' : 'badge',
    locked ? '● 已锁定' : '○ 未锁定',
  )
  lockBadge.title = reason
  badges.append(lockBadge)
  if (tab?.pinned) badges.append(el('span', 'badge pinned', '已固定'))
  card.append(badges)
  card.append(el('div', 'lock-reason', reason))

  const row = el('div', 'btn-row')
  const manualLocked =
    tab?.id !== undefined && config.manualLockedTabIds.includes(tab.id)
  const lockButton = button(manualLocked ? '解锁当前标签' : '锁定当前标签', 'primary')
  lockButton.disabled = !usable
  lockButton.addEventListener('click', () => {
    if (!usable || tab?.id === undefined) return
    const next = manualLocked
      ? unlockTabId(config, tab.id)
      : lockTabId(config, tab.id)
    void persist(next)
  })

  const domainLocked =
    !!host &&
    config.manualLockedDomains.some((d) => normalizeDomainRule(d) === host)
  const domainButton = button(domainLocked ? '解锁整个域名' : '锁定整个域名')
  domainButton.disabled = !usable
  domainButton.addEventListener('click', () => {
    if (!usable) return
    void persist(
      domainLocked
        ? unlockDomain(config, host)
        : lockDomain(config, host),
    )
  })
  row.append(lockButton, domainButton)
  card.append(row)

  if (config.autoLockAllPinned && tab?.pinned && !manualLocked) {
    const hint = el('div', 'footer-note', '自动锁定已覆盖所有固定标签。')
    hint.style.marginTop = '8px'
    hint.style.textAlign = 'left'
    card.append(hint)
  }

  return card
}

function toggleRow(
  label: string,
  description: string,
  checked: boolean,
  onChange: (checked: boolean) => void,
): HTMLElement {
  const row = el('div', 'toggle-row')
  const copy = el('div', 'toggle-copy')
  copy.append(el('strong', undefined, label), el('span', undefined, description))
  const input = el('input')
  input.type = 'checkbox'
  input.checked = checked
  input.setAttribute('role', 'switch')
  input.addEventListener('change', () => onChange(input.checked))
  row.append(copy, input)
  return row
}

function togglesCard(config: LockConfig): HTMLElement {
  const card = el('section', 'card')
  card.append(el('h2', 'section-title', '全局规则'))
  card.append(
    toggleRow(
      '自动锁定所有固定标签',
      '让每个固定标签停留在它被固定时的网站。',
      config.autoLockAllPinned,
      (checked) => void persist({ ...config, autoLockAllPinned: checked }),
    ),
    toggleRow(
      '允许子域名',
      '将 docs.example.com 与 example.com 视为同一站点。',
      config.allowSubdomains,
      (checked) => void persist({ ...config, allowSubdomains: checked }),
    ),
  )
  return card
}

function isValidDomainRule(raw: string): boolean {
  const value = normalizeDomainRule(raw)
  if (!value) return false
  const base = value.startsWith('*.') ? value.slice(2) : value
  if (base === 'localhost') return true
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(base)
}

function whitelistCard(config: LockConfig): HTMLElement {
  const card = el('section', 'card whitelist')
  card.append(el('h2', 'section-title', '允许的域名 · SSO/OAuth'))

  const addRow = el('div', 'add-row')
  const input = el('input')
  input.type = 'text'
  input.placeholder = 'accounts.google.com'
  input.setAttribute('aria-label', '要允许的域名')
  const addButton = button('添加')
  addRow.append(input, addButton)
  card.append(addRow)

  const error = el('div', 'error', '')
  card.append(error)

  const submit = (): void => {
    if (!isValidDomainRule(input.value)) {
      error.textContent = '请输入有效域名，例如 accounts.google.com'
      return
    }
    const next = addWhitelistEntry(config, normalizeDomainRule(input.value))
    if (next.whitelist.length === config.whitelist.length) {
      error.textContent = '该域名已在允许列表中。'
      return
    }
    error.textContent = ''
    void persist(next)
  }
  addButton.addEventListener('click', submit)
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit()
  })

  const list = el('ul', 'list')
  if (config.whitelist.length === 0) {
    list.append(el('li', 'empty', '尚未添加其它允许的域名。'))
  } else {
    for (const domain of config.whitelist) {
      const item = el('li')
      item.append(el('span', undefined, domain))
      const remove = button('×', 'remove')
      remove.title = `移除 ${domain}`
      remove.addEventListener('click', () => {
        void persist(removeWhitelistEntry(config, domain))
      })
      item.append(remove)
      list.append(item)
    }
  }
  card.append(list)
  return card
}

function render(): void {
  root.replaceChildren()

  const header = el('header')
  header.append(
    el('h1', undefined, 'Domain Lock Pin'),
    el('span', 'mode', state.config.autoLockAllPinned ? '自动模式' : '手动模式'),
  )
  root.append(header)

  if (notice) {
    const line = el('div', 'error', notice)
    line.style.minHeight = '0'
    line.style.margin = '0'
    root.append(line)
    notice = ''
  }

  root.append(
    permissionCard(),
    statusCard(state.config),
    togglesCard(state.config),
    whitelistCard(state.config),
    el('div', 'footer-note', '外站链接自动开新标签。'),
  )
}

async function init(): Promise<void> {
  try {
    const [tabs, config, noticeEnabled] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      loadConfig(area),
      hasPageNoticePermission(chromePermissions()),
    ])
    state = { config, tab: tabs[0] ?? null, noticeEnabled }
  } catch (error) {
    notice = error instanceof Error ? error.message : '读取当前标签页失败。'
  }
  render()
}

void init()
