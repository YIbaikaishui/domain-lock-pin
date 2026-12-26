<img src="assets/readme/hero.svg" width="100%" alt="Domain Lock Pin: pinned tabs stay on their own domain">

# Domain Lock Pin

A tiny Chrome extension (Manifest V3) that keeps a pinned tab on its own site.
When a pinned tab tries to navigate to another domain, the tab snaps back and
the destination opens in a new tab instead — so a pinned dashboard, webmail, or
docs tab never drifts away.

No backend, no accounts, no network requests. TypeScript + Vite + Vitest.

## Features

- **Auto-lock all pinned tabs** (on by default): every pinned tab is locked to
  the domain it was pinned on.
- **Manual lock** per tab or per domain from the popup.
- **Subdomain handling** (`Allow subdomains`, default on): `docs.example.com`
  and `example.com` count as the same site; siblings such as
  `mail.example.com` → `docs.example.com` are still blocked.
- **Whitelist for SSO/OAuth**: add domains like `accounts.google.com` so login
  redirects are not interrupted. Domain rules accept `example.com`,
  `*.example.com`, `.example.com`, or a pasted URL.
- **Redirect safety**: one redirect action per tab+target inside a short
  debounce window, and a blocked target can never become the new baseline, so
  restore loops cannot happen.
- Config is stored in `chrome.storage.local`.

## Develop

```sh
npm install
npm test          # Vitest: domain matching, subdomain/whitelist rules, redirect decisions, storage
npx tsc --noEmit  # typecheck
npm run build     # typecheck + Vite build -> dist/
```

## Load in Chrome

1. `npm run build`
2. Open `chrome://extensions`
3. Turn on **Developer mode**
4. **Load unpacked** → select the `dist/` folder
5. Pin any tab you want protected, then click the toolbar icon to review or
   change locks and the whitelist.

## Layout

```
src/shared/rules.ts      pure rules engine: URL parsing, domain matching,
                         lock decisions, redirect plan, loop guard
src/shared/storage.ts    chrome.storage.local persistence + config helpers
src/background/index.ts  MV3 service worker (webNavigation + tabs listeners)
src/popup/               360x440 popup (status card, toggles, whitelist)
tests/                   Vitest unit tests for rules and storage
public/manifest.json     copied to dist/manifest.json by Vite
```

Permissions: `tabs`, `webNavigation`, `storage` — nothing else.

## Known limits (MVP)

- Subdomain grouping is string-based (no public-suffix list), so multi-part
  TLDs such as `co.uk` groups are not resolved to a registrable domain. The
  same host and its direct subdomain chain still work correctly.
- Pinned tab tracking is in-memory in the service worker and rebuilt from tab
  events; a worker restart falls back to the tab's current URL.
- No options page, sync, or per-site rules beyond the flat whitelist.

## Privacy

Everything the extension knows lives in `chrome.storage.local` on your machine.
No analytics, no remote config, no network requests — the only host it ever
talks to is the tab it is restoring.

## License

MIT — see [LICENSE](./LICENSE).

