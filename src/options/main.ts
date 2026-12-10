/**
 * Full-page management UI (options.html).
 *
 * Everything that used to be crammed into the popup lives here: the default
 * link policy, ordered per-source-domain rules, the global switches and the
 * SSO whitelist. The first visit shows a three-step guide that can be skipped;
 * finishing it writes a marker so it never reappears.
 */
import {
  chromePermissions,
  hasPageNoticePermission,
  requestPageNoticePermissionFromChrome,
  verifyPageNoticePermission,
} from '../shared/notice'
import {
  DEFAULT_CONFIG,
  isValidDomainRule,
  normalizeDomainRule,
  type LinkPolicy,
  type LockConfig,
} from '../shared/rules'
import {
  addDomainRule,
  addWhitelistEntry,
  chromeStorageArea,
  loadConfig,
  loadNoticeGuideDismissed,
  loadOnboardingCompleted,
  removeDomainRule,
  removeWhitelistEntry,
  saveConfig,
  saveNoticeGuideDismissed,
  saveOnboardingCompleted,
  setDefaultPolicy,
  updateDomainRule,
  type StorageArea,
} from '../shared/storage'

interface OptionsState {
  config: LockConfig
  noticeEnabled: boolean
  /** A permission request is in flight; keep the button from flipping early. */
  noticePending: boolean
  /** The one-time permission guide has been dismissed. */
  guideDismissed: boolean
  onboardingCompleted: boolean
}

interface GuideStep {
  title: string
  body: string
}

const GUIDE_STEPS: GuideStep[] = [
  {
    title: '你想锁哪类页面',
    body: '固定标签默认自动锁定；也可以在快捷面板里锁定当前标签或整个域名。锁定的页面会被当作你的「工作台」，不会随手点开的外链带走。',
  },
  {
    title: '锁定后外链怎么处理',
    body: '默认拦截：点到站外链接时，当前页弹回原位，链接在新标签打开。也可以改成默认放行，只对下面指定「拦截」的来源域名生效。',
  },
  {
    title: '完成',
    body: '下面可以按来源域名逐条配置「拦截 / 放行」，规则优先于默认策略。这些设置随时都能回来修改。',
  },
]

const root = document.getElementById('app') as HTMLDivElement
const area: StorageArea = chromeStorageArea()

const state: OptionsState = {
  config: { ...DEFAULT_CONFIG },
  noticeEnabled: false,
  noticePending: false,
  guideDismissed: false,
  onboardingCompleted: true,
}

let guideStep = 0
let message = ''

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
  const node = el('button', className, label)
  node.type = 'button'
  return node
}

function logo(): HTMLElement {
  const mark = el('div', 'logo')
  mark.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M7 10V7a5 5 0 0 1 10 0v3" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>' +
    '<rect x="5" y="10" width="14" height="10" rx="2.5" fill="#ffffff"/>' +
    '</svg>'
  return mark
}

async function persist(next: LockConfig): Promise<void> {
  state.config = await saveConfig(area, next)
  render()
}

async function completeOnboarding(): Promise<void> {
  await saveOnboardingCompleted(area)
  state.onboardingCompleted = true
  render()
}

function chip(policy: LinkPolicy): HTMLElement {
  return el(
    'span',
    `chip ${policy}`,
    policy === 'block' ? '拦截' : '放行',
  )
}

/* --------------------------- first-run guide --------------------------- */

function guideCard(): HTMLElement {
  const card = el('section', 'card guide')

  const head = el('div', 'card-head')
  head.append(el('h2', undefined, '首次使用引导'))
  const skip = button('跳过引导', 'ghost')
  skip.addEventListener('click', () => void completeOnboarding())
  head.append(el('span', 'badge-soft', '3 步'), skip)
  card.append(head)

  const steps = el('ul', 'steps')
  GUIDE_STEPS.forEach((_, index) => {
    const bar = el('li', index <= guideStep ? 'active' : '')
    steps.append(bar)
  })
  card.append(steps)

  const step = GUIDE_STEPS[guideStep] ?? GUIDE_STEPS[0]!
  const body = el('div', 'step-card')
  body.append(
    el('div', 'step-num', String(guideStep + 1)),
  )
  const copy = el('div', 'step-body')
  copy.append(el('strong', undefined, step.title), el('p', undefined, step.body))
  body.append(copy)
  card.append(body)

  const actions = el('div', 'guide-actions')
  if (guideStep > 0) {
    const back = button('上一步')
    back.addEventListener('click', () => {
      guideStep -= 1
      render()
    })
    actions.append(back)
  }
  actions.append(el('span', 'spacer'))
  const next = button(guideStep === GUIDE_STEPS.length - 1 ? '完成设置' : '下一步', 'primary')
  next.addEventListener('click', () => {
    if (guideStep === GUIDE_STEPS.length - 1) {
      void completeOnboarding()
    } else {
      guideStep += 1
      render()
    }
  })
  actions.append(next)
  card.append(actions)

  return card
}

/* --------------------------- default policy --------------------------- */

function policyCard(config: LockConfig): HTMLElement {
  const card = el('section', 'card')
  const head = el('div', 'card-head')
  head.append(
    el('h2', undefined, '默认外链策略'),
    el('span', 'hint', '没有命中下方域名规则时生效'),
  )
  card.append(head)
  card.append(
    el('p', 'section-sub', '锁定页里点到站外链接，默认该拦截弹回，还是直接放行？'),
  )

  const group = el('div', 'choice-group')
  const options: Array<{ policy: LinkPolicy; title: string; desc: string }> = [
    {
      policy: 'block',
      title: '默认拦截',
      desc: '弹回原页，链接在新标签打开。适合把仪表盘、文档、搜索页当成工作台。',
    },
    {
      policy: 'allow',
      title: '默认放行',
      desc: '不拦截外链；只有下方标为「拦截」的来源域名才会弹回。',
    },
  ]

  for (const option of options) {
    const selected = config.defaultPolicy === option.policy
    const label = el('label', selected ? 'choice selected' : 'choice')
    const input = el('input')
    input.type = 'radio'
    input.name = 'default-policy'
    input.value = option.policy
    input.checked = selected
    input.addEventListener('change', () => {
      if (input.checked) {
        void persist(setDefaultPolicy(config, option.policy))
      }
    })

    const copy = el('div', 'choice-body')
    const title = el('strong')
    title.append(document.createTextNode(option.title), chip(option.policy))
    copy.append(title, el('span', undefined, option.desc))
    label.append(input, copy)
    group.append(label)
  }

  card.append(group)
  return card
}

/* --------------------------- domain rules --------------------------- */

function ruleRow(config: LockConfig, domain: string, action: LinkPolicy): HTMLElement {
  const row = el('li', 'rule-row')

  const domainInput = el('input')
  domainInput.type = 'text'
  domainInput.value = domain
  domainInput.setAttribute('aria-label', `来源域名 ${domain}`)
  domainInput.addEventListener('change', () => {
    const typed = domainInput.value
    if (!isValidDomainRule(typed)) {
      message = `「${typed.trim()}」不是有效域名，规则未保存。`
      render()
      return
    }
    const normalized = normalizeDomainRule(typed)
    if (normalized === domain) {
      render()
      return
    }
    void persist(updateDomainRule(config, domain, { domain: normalized }))
  })

  const actionSelect = el('select')
  actionSelect.setAttribute('aria-label', `${domain} 的处理方式`)
  for (const [value, label] of [
    ['block', '拦截'],
    ['allow', '放行'],
  ] as Array<[LinkPolicy, string]>) {
    const opt = el('option', undefined, label)
    opt.value = value
    if (action === value) opt.selected = true
    actionSelect.append(opt)
  }
  actionSelect.addEventListener('change', () => {
    const value: LinkPolicy = actionSelect.value === 'allow' ? 'allow' : 'block'
    void persist(updateDomainRule(config, domain, { action: value }))
  })

  const remove = button('×', 'remove')
  remove.title = `删除 ${domain} 的规则`
  remove.setAttribute('aria-label', `删除 ${domain} 的规则`)
  remove.addEventListener('click', () => {
    void persist(removeDomainRule(config, domain))
  })

  row.append(domainInput, actionSelect, remove)
  return row
}

function rulesCard(config: LockConfig): HTMLElement {
  const card = el('section', 'card')
  const head = el('div', 'card-head')
  head.append(
    el('h2', undefined, '按来源域名配置'),
    el('span', 'hint', '来源域名 → 拦截 / 放行 · 优先于默认策略'),
  )
  card.append(head)

  const addRow = el('div', 'add-row')
  const input = el('input')
  input.type = 'text'
  input.placeholder = 'example.com 或 *.example.com'
  input.setAttribute('aria-label', '要添加的来源域名')
  const actionSelect = el('select')
  actionSelect.setAttribute('aria-label', '新规则的默认处理方式')
  for (const [value, label] of [
    ['block', '拦截'],
    ['allow', '放行'],
  ] as Array<[LinkPolicy, string]>) {
    const opt = el('option', undefined, label)
    opt.value = value
    actionSelect.append(opt)
  }
  const add = button('添加规则', 'primary')
  addRow.append(input, actionSelect, add)
  card.append(addRow)

  const error = el('div', 'error', '')
  card.append(error)

  const submit = (): void => {
    if (!isValidDomainRule(input.value)) {
      error.textContent = '请输入有效域名，例如 example.com 或 *.example.com'
      return
    }
    error.textContent = ''
    message = ''
    const normalized = normalizeDomainRule(input.value)
    const action: LinkPolicy = actionSelect.value === 'allow' ? 'allow' : 'block'
    input.value = ''
    void persist(addDomainRule(config, normalized, action))
  }
  add.addEventListener('click', submit)
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit()
  })

  const list = el('ul', 'rule-list')
  if (config.domainRules.length === 0) {
    list.append(el('li', 'empty', '还没有域名规则。默认策略会应用到所有锁定页面。'))
  } else {
    for (const rule of config.domainRules) {
      list.append(ruleRow(config, rule.domain, rule.action))
    }
  }
  card.append(list)

  const note = el('p', 'note')
  note.append(
    el('strong', undefined, '子域名匹配：'),
    document.createTextNode(
      '开启「允许子域名」时，example.com 也会匹配 docs.example.com；写成 *.example.com 则只匹配子域名，不匹配主域。',
    ),
  )
  card.append(note)
  return card
}

/* --------------------------- global toggles --------------------------- */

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
  const head = el('div', 'card-head')
  head.append(
    el('h2', undefined, '锁定范围'),
    el('span', 'hint', '哪些标签会被当作锁定页面'),
  )
  card.append(head)
  card.append(
    toggleRow(
      '自动锁定所有固定标签',
      '每个固定标签停留在它被固定时的网站。',
      config.autoLockAllPinned,
      (checked) => void persist({ ...config, autoLockAllPinned: checked }),
    ),
    toggleRow(
      '允许子域名',
      '把 docs.example.com 与 example.com 视为同一站点，不误伤。',
      config.allowSubdomains,
      (checked) => void persist({ ...config, allowSubdomains: checked }),
    ),
  )
  return card
}

/* --------------------------- SSO whitelist --------------------------- */

function whitelistCard(config: LockConfig): HTMLElement {
  const card = el('section', 'card')
  const head = el('div', 'card-head')
  head.append(
    el('h2', undefined, '登录放行名单 · SSO / OAuth'),
    el('span', 'hint', '这些目标域名无论策略如何都直接放行'),
  )
  card.append(head)

  const addRow = el('div', 'add-row')
  const input = el('input')
  input.type = 'text'
  input.placeholder = 'accounts.google.com'
  input.setAttribute('aria-label', '要放行的目标域名')
  const add = button('添加')
  addRow.append(input, add)
  card.append(addRow)

  const error = el('div', 'error', '')
  card.append(error)

  const submit = (): void => {
    if (!isValidDomainRule(input.value)) {
      error.textContent = '请输入有效域名，例如 accounts.google.com'
      return
    }
    const normalized = normalizeDomainRule(input.value)
    const next = addWhitelistEntry(config, normalized)
    if (next.whitelist.length === config.whitelist.length) {
      error.textContent = '该域名已在放行名单中。'
      return
    }
    error.textContent = ''
    input.value = ''
    void persist(next)
  }
  add.addEventListener('click', submit)
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') submit()
  })

  const list = el('ul', 'whitelist-list')
  if (config.whitelist.length === 0) {
    list.append(el('li', 'empty', '尚未添加其它放行的域名。'))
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

/* --------------------------- page notice --------------------------- */

function noticeCard(): HTMLElement {
  const fullGuide = !state.noticeEnabled && !state.guideDismissed
  const card = el(
    'section',
    fullGuide ? 'card notice-row notice-guide' : 'card notice-row',
  )

  const copy = el('div', 'notice-copy')
  copy.append(el('strong', undefined, '页面内提示'))
  copy.append(
    el(
      'span',
      undefined,
      fullGuide
        ? '开启后，外链弹回锁定页时会在右下角提示一句，免得误以为浏览器故障。需要授予「读取所有网站」权限，只用于显示这句提示，不上传任何数据。'
        : '弹回锁定页时在右下角提示一句，避免误以为浏览器故障。',
    ),
  )
  card.append(copy)

  if (state.noticeEnabled) {
    card.append(el('span', 'pill', '已开启'))
    return card
  }
  if (state.noticePending) {
    card.append(el('span', 'pill pending', '请求中…'))
    return card
  }

  const actions = el('div', 'notice-actions')
  const enable = button('开启页面内提示', 'primary')
  enable.addEventListener('click', () => enablePageNotice())
  actions.append(enable)
  if (fullGuide) {
    const dismiss = button('暂不开启', 'ghost')
    dismiss.addEventListener('click', () => void dismissNoticeGuide())
    actions.append(dismiss)
  }
  card.append(actions)
  return card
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
  message = ''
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
  message = confirmed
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

/* --------------------------- render --------------------------- */

function render(): void {
  root.replaceChildren()

  const hero = el('header', 'hero')
  const text = el('div', 'hero-text')
  text.append(
    el('h1', undefined, '标签防跳出锁'),
    el('p', undefined, '把标签钉在自己的网站上，外链按你的策略处理。'),
  )
  hero.append(logo(), text)
  root.append(hero)

  if (!state.onboardingCompleted) root.append(guideCard())

  // Keep the one-time permission guide near the top so it is visible on first
  // entry; once granted or dismissed it collapses into the setting row.
  const noticeOnTop = !state.noticeEnabled && !state.guideDismissed
  if (noticeOnTop) root.append(noticeCard())

  if (message) {
    root.append(el('div', 'error', message))
    message = ''
  }

  root.append(
    policyCard(state.config),
    rulesCard(state.config),
    togglesCard(state.config),
    whitelistCard(state.config),
  )
  if (!noticeOnTop) root.append(noticeCard())
  root.append(
    el(
      'footer',
      undefined,
      '配置只保存在本机 chrome.storage.local · 无网络请求、不上传任何数据',
    ),
  )
}

async function init(): Promise<void> {
  try {
    const [config, onboardingCompleted, noticeEnabled, guideDismissed] =
      await Promise.all([
        loadConfig(area),
        loadOnboardingCompleted(area),
        hasPageNoticePermission(chromePermissions()),
        loadNoticeGuideDismissed(area),
      ])
    state.config = config
    state.onboardingCompleted = onboardingCompleted
    state.noticeEnabled = noticeEnabled
    state.guideDismissed = guideDismissed
  } catch (error) {
    message = error instanceof Error ? error.message : '读取配置失败。'
  }
  render()
}

void init()
