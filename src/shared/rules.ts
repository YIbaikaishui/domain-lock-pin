/**
 * Pure rules engine for Domain Lock Pin.
 *
 * Nothing in this file touches `chrome.*` so every rule is testable in Vitest.
 */

/** What to do with an off-site link opened from a locked page. */
export type LinkPolicy = 'block' | 'allow'

/** A per-source-domain override of the default link policy. */
export interface DomainRule {
  /** Source domain the rule applies to; accepts example.com or *.example.com. */
  domain: string
  action: LinkPolicy
}

export interface LockConfig {
  /** When true, every pinned tab is locked to its current site. */
  autoLockAllPinned: boolean
  /** When true, sibling subdomains of the pinned host count as the same site. */
  allowSubdomains: boolean
  /** Domains locked manually from the popup. */
  manualLockedDomains: string[]
  /** Tab ids locked manually from the popup. */
  manualLockedTabIds: number[]
  /** Extra domains always allowed (SSO / OAuth hops such as accounts.google.com). */
  whitelist: string[]
  /** Policy for off-site links when no domain rule matches the locked page. */
  defaultPolicy: LinkPolicy
  /** Per-source-domain rules, higher priority than `defaultPolicy`. */
  domainRules: DomainRule[]
}

export const DEFAULT_CONFIG: LockConfig = {
  autoLockAllPinned: true,
  allowSubdomains: true,
  manualLockedDomains: [],
  manualLockedTabIds: [],
  whitelist: [],
  // Preserve the original behaviour: locked pages bounce off-site links.
  defaultPolicy: 'block',
  domainRules: [],
}

export interface UrlParts {
  protocol: string
  hostname: string
  /** Port as written by URL, '' when the default port applies. */
  port: string
}

export interface TabLike {
  id?: number
  pinned?: boolean
  url?: string
}

export function parseUrl(raw: string | undefined | null): UrlParts | null {
  if (!raw) return null
  try {
    const url = new URL(raw)
    return {
      protocol: url.protocol.toLowerCase(),
      hostname: url.hostname.toLowerCase().replace(/\.$/, ''),
      port: url.port,
    }
  } catch {
    return null
  }
}

function isHttpish(protocol: string): boolean {
  return protocol === 'http:' || protocol === 'https:'
}

/**
 * Turn a user-typed rule into a bare lowercase host.
 * Accepts `example.com`, `.example.com`, `*.example.com`,
 * `https://example.com/login`, and `Example.COM.`.
 */
export function normalizeDomainRule(rule: string): string {
  let value = rule.trim().toLowerCase()
  if (!value) return ''
  if (value.includes('://')) {
    const parsed = parseUrl(value)
    if (parsed) value = parsed.hostname
  }
  value = value.replace(/^[a-z]+:\/\//, '')
  value = value.replace(/[/?#].*$/, '')
  value = value.replace(/:\d+$/, '')
  value = value.replace(/^\.+/, '')
  value = value.replace(/\.$/, '')
  return value
}

function stripWildcard(rule: string): { base: string; wildcard: boolean } {
  if (rule.startsWith('*.')) return { base: rule.slice(2), wildcard: true }
  return { base: rule.replace(/^\.+/, ''), wildcard: false }
}

/**
 * Loose validation for a domain rule typed by the user. Accepts what
 * `normalizeDomainRule` accepts (bare host, wildcard, pasted URL) and rejects
 * obvious typos such as spaces or a lone word without a dot.
 */
export function isValidDomainRule(raw: string): boolean {
  const value = normalizeDomainRule(raw)
  if (!value) return false
  const base = value.startsWith('*.') ? value.slice(2) : value
  if (base === 'localhost') return true
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(
    base,
  )
}

/**
 * True when `host` matches a user rule.
 * - `example.com` matches the apex, and subdomains when allowSubdomains is on.
 * - `*.example.com` matches subdomains only (never the apex).
 */
export function domainMatches(
  host: string,
  rule: string,
  allowSubdomains: boolean,
): boolean {
  const normalizedHost = host.trim().toLowerCase().replace(/\.$/, '')
  const normalizedRule = normalizeDomainRule(rule)
  if (!normalizedHost || !normalizedRule) return false

  const { base, wildcard } = stripWildcard(normalizedRule)
  if (!base) return false
  if (normalizedHost === base) return !wildcard
  return (wildcard || allowSubdomains) && normalizedHost.endsWith(`.${base}`)
}

export function isSubdomainOf(host: string, base: string): boolean {
  return host !== base && host.endsWith(`.${base}`)
}

/** Wildcard base, used to rank how specific a rule is. */
function ruleBase(rule: string): string {
  return normalizeDomainRule(rule).replace(/^\*\./, '')
}

export interface PolicyResolution {
  policy: LinkPolicy
  /**
   * The rule domain that decided the policy, or null when the default policy
   * applied. Domain rules only override the default; they never add a
   * same-site allowance (that stays in `isSameOriginOrAllowed`).
   */
  matchedRule: string | null
}

/**
 * Resolves the link policy for a locked page based on its source host.
 *
 * Domain rules win over `defaultPolicy`. When several rules match the same
 * source host the most specific one wins (longest host), and on a tie the
 * earliest rule in the list wins — matching the order shown in the options
 * page. `allowSubdomains` applies, so `example.com` covers `docs.example.com`.
 */
export function resolveDomainPolicy(
  sourceHost: string | undefined | null,
  config: LockConfig,
): PolicyResolution {
  const host = normalizeDomainRule(sourceHost ?? '')
  if (host) {
    let best: { rule: DomainRule; base: string } | null = null
    for (const rule of config.domainRules) {
      const normalizedRule = normalizeDomainRule(rule.domain)
      const base = ruleBase(normalizedRule)
      if (!base) continue
      if (!domainMatches(host, normalizedRule, config.allowSubdomains)) continue
      // Longest base wins; equal-length keeps the earlier rule.
      if (!best || base.length > best.base.length) best = { rule, base }
    }
    if (best) return { policy: best.rule.action, matchedRule: best.rule.domain }
  }
  return { policy: config.defaultPolicy, matchedRule: null }
}

/**
 * Allows the navigation when it stays on the pinned origin, moves between a
 * host and its subdomain (when enabled), or lands on a whitelisted domain.
 *
 * Non-http(s) targets (chrome://, about:, file:) are never blocked so browser
 * chrome and internal pages keep working.
 */
export function isSameOriginOrAllowed(
  pinnedUrl: string | undefined,
  targetUrl: string | undefined,
  config: LockConfig,
): boolean {
  const pinned = parseUrl(pinnedUrl)
  const target = parseUrl(targetUrl)
  if (!target) return false
  if (!isHttpish(target.protocol)) return true
  // An origin we cannot understand should not trap the user.
  if (!pinned) return true
  if (!isHttpish(pinned.protocol)) return true

  if (
    pinned.protocol === target.protocol &&
    pinned.hostname === target.hostname &&
    pinned.port === target.port
  ) {
    return true
  }

  const sameSite =
    pinned.protocol === target.protocol &&
    pinned.port === target.port &&
    (isSubdomainOf(target.hostname, pinned.hostname) ||
      isSubdomainOf(pinned.hostname, target.hostname))

  if (sameSite && config.allowSubdomains) return true

  return config.whitelist.some((rule) =>
    domainMatches(target.hostname, rule, config.allowSubdomains),
  )
}

/** Decides whether this tab should be treated as locked right now. */
export function shouldLockTab(tab: TabLike, config: LockConfig): boolean {
  if (config.autoLockAllPinned && tab.pinned) return true
  if (tab.id !== undefined && config.manualLockedTabIds.includes(tab.id)) {
    return true
  }
  const parts = parseUrl(tab.url)
  if (!parts) return false
  return config.manualLockedDomains.some((domain) =>
    domainMatches(parts.hostname, domain, config.allowSubdomains),
  )
}

export type NavigationDecision =
  | { action: 'allow' }
  | { action: 'block'; restoreUrl: string; openInNewTabUrl: string }

/**
 * Core redirect plan for a locked page.
 *
 * Same-site, subdomain and whitelisted targets are always allowed (they are not
 * "off-site"). For a genuinely off-site target the configurable policy decides:
 * the source-domain rule wins over the default. `block` pins the tab back to its
 * original URL and sends the target to a fresh tab; `allow` lets the navigation
 * through untouched.
 */
export function decideNavigation(
  pinnedUrl: string | undefined,
  targetUrl: string | undefined,
  config: LockConfig,
): NavigationDecision {
  if (!pinnedUrl || !targetUrl) return { action: 'allow' }
  if (pinnedUrl === targetUrl) return { action: 'allow' }
  if (isSameOriginOrAllowed(pinnedUrl, targetUrl, config)) {
    return { action: 'allow' }
  }
  const sourceHost = parseUrl(pinnedUrl)?.hostname
  if (resolveDomainPolicy(sourceHost, config).policy === 'allow') {
    return { action: 'allow' }
  }
  return {
    action: 'block',
    restoreUrl: pinnedUrl,
    openInNewTabUrl: targetUrl,
  }
}

export interface LoopGuard {
  /** True the first time a key is seen inside the window; false for repeats. */
  shouldHandle(key: string, now?: number): boolean
  reset(): void
}

/** Keeps a restored tab from re-triggering the same redirect forever. */
export function createLoopGuard(windowMs = 1500): LoopGuard {
  const seen = new Map<string, number>()
  return {
    shouldHandle(key: string, now: number = Date.now()): boolean {
      for (const [existingKey, at] of seen) {
        if (now - at > windowMs) seen.delete(existingKey)
      }
      const previous = seen.get(key)
      if (previous !== undefined && now - previous <= windowMs) return false
      // Only handled keys extend suppression; repeated duplicates do not.
      seen.set(key, now)
      return true
    },
    reset(): void {
      seen.clear()
    },
  }
}

export function addUnique(list: string[], value: string): string[] {
  const trimmed = value.trim()
  if (!trimmed) return list
  if (list.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
    return list
  }
  return [...list, trimmed]
}

export function removeValue(list: string[], value: string): string[] {
  const target = value.trim().toLowerCase()
  return list.filter((item) => item.toLowerCase() !== target)
}
