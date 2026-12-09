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

function currentHost(): string {
  const parts = parseUrl(state.tab?.url)
  return parts && (parts.protocol === 'http:' || parts.protocol === 'https:')
    ? parts.hostname
    : ''
}

function lockReason(config: LockConfig): string {
  const tab = state.tab
  if (!tab) return 'No active tab'
  const host = currentHost()
  if (config.autoLockAllPinned && tab.pinned) return 'Pinned tab (auto-lock)'
  if (tab.id !== undefined && config.manualLockedTabIds.includes(tab.id)) {
    return 'Locked manually'
  }
  if (
    host &&
    config.manualLockedDomains.some(
      (d) => normalizeDomainRule(d) === host,
    )
  ) {
    return `Domain locked (${host})`
  }
  return 'Not locked'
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
    el('div', 'site-host', host || 'Browser page'),
    el('div', 'site-title', tab?.title ?? 'No title'),
  )
  site.append(favicon, siteText)
  card.append(site)

  const badges = el('div', 'badge-row')
  const lockBadge = el(
    'span',
    locked ? 'badge locked' : 'badge',
    locked ? '● Locked' : '○ Unlocked',
  )
  lockBadge.title = reason
  badges.append(lockBadge)
  if (tab?.pinned) badges.append(el('span', 'badge pinned', 'Pinned'))
  card.append(badges)
  card.append(el('div', 'lock-reason', reason))

  const row = el('div', 'btn-row')
  const manualLocked =
    tab?.id !== undefined && config.manualLockedTabIds.includes(tab.id)
  const lockButton = button(manualLocked ? 'Unlock this tab' : 'Lock this tab', 'primary')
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
  const domainButton = button(domainLocked ? 'Unlock domain' : 'Lock domain')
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
    const hint = el('div', 'footer-note', 'Auto-lock covers every pinned tab.')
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
  card.append(el('h2', 'section-title', 'Global rules'))
  card.append(
    toggleRow(
      'Auto-lock all pinned tabs',
      'Keep each pinned tab on the site it was pinned on.',
      config.autoLockAllPinned,
      (checked) => void persist({ ...config, autoLockAllPinned: checked }),
    ),
    toggleRow(
      'Allow subdomains',
      'Treat docs.example.com and example.com as one site.',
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
  card.append(el('h2', 'section-title', 'Allowed domains (SSO / OAuth)'))

  const addRow = el('div', 'add-row')
  const input = el('input')
  input.type = 'text'
  input.placeholder = 'accounts.google.com'
  input.setAttribute('aria-label', 'Domain to allow')
  const addButton = button('Add')
  addRow.append(input, addButton)
  card.append(addRow)

  const error = el('div', 'error', '')
  card.append(error)

  const submit = (): void => {
    if (!isValidDomainRule(input.value)) {
      error.textContent = 'Enter a valid domain, e.g. accounts.google.com'
      return
    }
    const next = addWhitelistEntry(config, normalizeDomainRule(input.value))
    if (next.whitelist.length === config.whitelist.length) {
      error.textContent = 'That domain is already allowed.'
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
    list.append(el('li', 'empty', 'No extra domains allowed yet.'))
  } else {
    for (const domain of config.whitelist) {
      const item = el('li')
      item.append(el('span', undefined, domain))
      const remove = button('×', 'remove')
      remove.title = `Remove ${domain}`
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
    el('span', 'mode', state.config.autoLockAllPinned ? 'Auto mode' : 'Manual mode'),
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
    statusCard(state.config),
    togglesCard(state.config),
    whitelistCard(state.config),
    el('div', 'footer-note', 'Off-site links open in a new tab.'),
  )
}

async function init(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true })
    const config = await loadConfig(area)
    state = { config, tab: tabs[0] ?? null }
  } catch (error) {
    notice = error instanceof Error ? error.message : 'Could not read the current tab.'
  }
  render()
}

void init()
