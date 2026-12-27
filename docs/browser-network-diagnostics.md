# Browser network diagnostics

The isolated browser and managed Vanta browser validate addresses using the
system resolver. A regular browser can use a different DNS cache, resolver or
proxy. A site loading there does not establish that Vanta's network path works.

`BROWSER_DNS_NON_PUBLIC` records a private/reserved DNS result.
`BROWSER_DNS_LOOKUP_FAILED` records an empty result or resolver error. The
diagnostic includes the hostname, observed addresses and a bounded resolver
error code, without URL query strings, credentials or resolver exception text.
It does not assert that a VPN caused the problem or that a CAPTCHA was seen.

The worker preserves these fields through both IPC protocols. The initial chat
observation preserves the same failure in model context and the timeline. Only
validation before a browser action records zero completed steps and no page
request for that action; a later validation failure cannot make those claims.

On a focused browser task, a DNS failure makes the already-enabled
`desktop_windows` and `browser_screen` definitions available immediately.
The agent can inspect a working normal browser instead of assuming that another
isolated navigation or CAPTCHA attempt will fix DNS. This does not perform input,
grant new permissions, copy a browser profile or transfer an isolated session.
Normal fresh-observation and vision requirements still apply to desktop input.

Private/reserved address checks remain active. Network settings are not changed
automatically. After the underlying network issue is corrected, make a fresh
navigation with empty steps, inspect its result and then choose current controls.
Opening a store or seeing a CAPTCHA-free page is not proof of solving a CAPTCHA.

Run `node --test tests/browser-network.test.mjs` with the installed runtime.
The worker regression uses a DNS fixture in a disposable child process and an
unavailable browser executable to prove validation happens before launch. It
does not visit a retailer or claim a live CAPTCHA test passed.
