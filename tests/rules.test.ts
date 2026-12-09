import { describe, expect, it } from 'vitest'
import {
  DEFAULT_CONFIG,
  addUnique,
  createLoopGuard,
  decideNavigation,
  domainMatches,
  isSameOriginOrAllowed,
  isSubdomainOf,
  normalizeDomainRule,
  removeValue,
  shouldLockTab,
  type LockConfig,
} from '../src/shared/rules'

function config(patch: Partial<LockConfig> = {}): LockConfig {
  return {
    ...DEFAULT_CONFIG,
    manualLockedDomains: [],
    manualLockedTabIds: [],
    whitelist: [],
    ...patch,
  }
}

describe('normalizeDomainRule', () => {
  it('lowercases and trims a bare host', () => {
    expect(normalizeDomainRule('  Example.COM. ')).toBe('example.com')
  })

  it('extracts the host from a full URL', () => {
    expect(normalizeDomainRule('https://accounts.google.com/o/oauth2?x=1')).toBe(
      'accounts.google.com',
    )
  })

  it('strips leading dots and ports', () => {
    expect(normalizeDomainRule('.example.com:8443')).toBe('example.com')
  })
})

describe('domainMatches', () => {
  it('matches the apex exactly', () => {
    expect(domainMatches('example.com', 'example.com', false)).toBe(true)
    expect(domainMatches('example.com', 'example.com', true)).toBe(true)
  })

  it('only matches subdomains when allowSubdomains is on', () => {
    expect(domainMatches('docs.example.com', 'example.com', true)).toBe(true)
    expect(domainMatches('docs.example.com', 'example.com', false)).toBe(false)
  })

  it('does not match unrelated suffix hosts', () => {
    expect(domainMatches('notexample.com', 'example.com', true)).toBe(false)
    expect(domainMatches('example.com.evil.test', 'example.com', true)).toBe(false)
  })

  it('honours wildcard rules without matching the apex', () => {
    expect(domainMatches('docs.example.com', '*.example.com', false)).toBe(true)
    expect(domainMatches('example.com', '*.example.com', true)).toBe(false)
  })

  it('handles a rule the user typed as a URL', () => {
    expect(domainMatches('a.example.com', 'https://example.com/path', true)).toBe(true)
  })

  it('returns false for empty input', () => {
    expect(domainMatches('', 'example.com', true)).toBe(false)
    expect(domainMatches('example.com', '   ', true)).toBe(false)
  })
})

describe('isSubdomainOf', () => {
  it('detects a real subdomain', () => {
    expect(isSubdomainOf('www.example.com', 'example.com')).toBe(true)
    expect(isSubdomainOf('example.com', 'example.com')).toBe(false)
    expect(isSubdomainOf('badexample.com', 'example.com')).toBe(false)
  })
})

describe('isSameOriginOrAllowed', () => {
  it('allows the exact same origin', () => {
    expect(
      isSameOriginOrAllowed('https://example.com/a', 'https://example.com/b', config()),
    ).toBe(true)
  })

  it('blocks a different domain', () => {
    expect(
      isSameOriginOrAllowed('https://example.com', 'https://evil.test', config()),
    ).toBe(false)
  })

  it('treats a different port as a different origin', () => {
    expect(
      isSameOriginOrAllowed('http://example.com', 'http://example.com:8080', config()),
    ).toBe(false)
  })

  it('allows parent/subdomain moves when allowSubdomains is on', () => {
    expect(
      isSameOriginOrAllowed('https://example.com', 'https://docs.example.com', config()),
    ).toBe(true)
    expect(
      isSameOriginOrAllowed('https://docs.example.com', 'https://example.com', config()),
    ).toBe(true)
  })

  it('blocks subdomain moves when allowSubdomains is off', () => {
    expect(
      isSameOriginOrAllowed(
        'https://example.com',
        'https://docs.example.com',
        config({ allowSubdomains: false }),
      ),
    ).toBe(false)
  })

  it('blocks sibling subdomains even with allowSubdomains on', () => {
    expect(
      isSameOriginOrAllowed(
        'https://mail.example.com',
        'https://docs.example.com',
        config(),
      ),
    ).toBe(false)
  })

  it('allows whitelisted SSO domains', () => {
    expect(
      isSameOriginOrAllowed(
        'https://app.example.com',
        'https://accounts.google.com/signin',
        config({ whitelist: ['accounts.google.com'] }),
      ),
    ).toBe(true)
  })

  it('requires allowSubdomains for subdomains of a whitelist entry', () => {
    const pinned = 'https://app.example.com'
    const target = 'https://login.accounts.google.com/x'
    expect(
      isSameOriginOrAllowed(
        pinned,
        target,
        config({ whitelist: ['accounts.google.com'], allowSubdomains: false }),
      ),
    ).toBe(false)
    expect(
      isSameOriginOrAllowed(
        pinned,
        target,
        config({ whitelist: ['accounts.google.com'], allowSubdomains: true }),
      ),
    ).toBe(true)
  })

  it('never blocks browser-internal pages', () => {
    expect(
      isSameOriginOrAllowed('https://example.com', 'chrome://settings', config()),
    ).toBe(true)
    expect(
      isSameOriginOrAllowed('https://example.com', 'about:blank', config()),
    ).toBe(true)
  })

  it('blocks malformed targets', () => {
    expect(isSameOriginOrAllowed('https://example.com', 'not a url', config())).toBe(
      false,
    )
  })
})

describe('shouldLockTab', () => {
  it('locks pinned tabs while auto-lock is on', () => {
    expect(shouldLockTab({ id: 1, pinned: true }, config())).toBe(true)
  })

  it('does not lock pinned tabs when auto-lock is off', () => {
    expect(
      shouldLockTab({ id: 1, pinned: true }, config({ autoLockAllPinned: false })),
    ).toBe(false)
  })

  it('locks tabs manually locked by id', () => {
    expect(
      shouldLockTab({ id: 7, pinned: false }, config({ manualLockedTabIds: [7] })),
    ).toBe(true)
  })

  it('locks tabs whose domain is manually locked', () => {
    expect(
      shouldLockTab(
        { id: 7, url: 'https://app.example.com/dashboard' },
        config({ autoLockAllPinned: false, manualLockedDomains: ['example.com'] }),
      ),
    ).toBe(true)
  })

  it('does not lock a tab on another domain', () => {
    expect(
      shouldLockTab(
        { id: 7, url: 'https://other.test' },
        config({ autoLockAllPinned: false, manualLockedDomains: ['example.com'] }),
      ),
    ).toBe(false)
  })
})

describe('decideNavigation', () => {
  it('allows same-origin navigation', () => {
    expect(
      decideNavigation('https://example.com/a', 'https://example.com/b', config()),
    ).toEqual({ action: 'allow' })
  })

  it('blocks off-domain navigation and plans a restore + new tab', () => {
    expect(
      decideNavigation('https://example.com/a', 'https://evil.test/x', config()),
    ).toEqual({
      action: 'block',
      restoreUrl: 'https://example.com/a',
      openInNewTabUrl: 'https://evil.test/x',
    })
  })

  it('allows a whitelisted redirect hop', () => {
    expect(
      decideNavigation(
        'https://app.example.com',
        'https://accounts.google.com/o/oauth2',
        config({ whitelist: ['accounts.google.com'] }),
      ),
    ).toEqual({ action: 'allow' })
  })

  it('allows when URLs are missing', () => {
    expect(decideNavigation(undefined, 'https://evil.test', config())).toEqual({
      action: 'allow',
    })
    expect(decideNavigation('https://example.com', undefined, config())).toEqual({
      action: 'allow',
    })
  })
})

describe('createLoopGuard', () => {
  it('handles a key once per window', () => {
    const guard = createLoopGuard(1000)
    expect(guard.shouldHandle('1|https://evil.test', 100)).toBe(true)
    expect(guard.shouldHandle('1|https://evil.test', 500)).toBe(false)
    expect(guard.shouldHandle('1|https://evil.test', 1300)).toBe(true)
  })

  it('tracks tabs independently', () => {
    const guard = createLoopGuard(1000)
    expect(guard.shouldHandle('1|https://evil.test', 100)).toBe(true)
    expect(guard.shouldHandle('2|https://evil.test', 100)).toBe(true)
  })

  it('reset clears history', () => {
    const guard = createLoopGuard(1000)
    guard.shouldHandle('k', 100)
    guard.reset()
    expect(guard.shouldHandle('k', 200)).toBe(true)
  })
})

describe('list helpers', () => {
  it('adds unique values case-insensitively', () => {
    expect(addUnique(['a.com'], 'A.com')).toEqual(['a.com'])
    expect(addUnique(['a.com'], 'b.com')).toEqual(['a.com', 'b.com'])
    expect(addUnique(['a.com'], '  ')).toEqual(['a.com'])
  })

  it('removes values case-insensitively', () => {
    expect(removeValue(['A.com', 'b.com'], 'a.com')).toEqual(['b.com'])
  })
})
