# Telemetry

Verity collects product analytics only on the public website, `verity.build`.
The server, mobile app, and self-hosted installations send no analytics.

The website loads the cookieless Umami tag from a Heey-operated instance at
`stats.heey.global`, using a site-specific public ID. It records page paths,
referrers, and basic browser/device information. It does not receive prompts,
repository data, agent output, credentials, account identities, or error logs.

The tag is loaded with `defer` and respects the browser’s Do Not Track signal.
It does not set cookies or write browser storage. It checks the
`umami.disabled` local storage flag if a visitor has set it to opt out.

Inter is served from the website's own origin. The page no longer contacts
Google Fonts.

To verify the deployment, load `verity.build` with browser developer tools
open and inspect its network requests, cookies, and storage.
