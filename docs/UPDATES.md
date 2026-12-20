# Signed macOS updates

## Acceptance criteria

- On a packaged Apple silicon Mac, the application menu and Help both offer a working manual check. The application menu also offers automatic checks with a persistent opt-in. Writing offline and development builds need no network.
- The single release channel uses Electron's built-in Squirrel.Mac updater with a fixed HTTPS JSON feed. Only a signed app ZIP is eligible. No renderer-supplied address or shell command is accepted.
- A background check stays quiet when offline or current. A manual check reports the result. Concurrent checks share a single download. A downloaded update offers a restart or installation on normal quit.
- Restart goes through the existing document, workspace and recovery flush. Cancellation or a failed save leaves the editor open. A second attempt is possible.
- Exercise the actual native menu and a version transition with two Developer ID signed test bundles, an isolated application ID, disposable documents and a loopback feed. Confirm version, signature, retained text and no second update. Check the compact and regular editor layouts.
- Prepare release tooling for the existing GitHub downloads and Cloudflare Pages site. Version 0.4.5 is the first updater-enabled build. Older versions need one manual upgrade.

## App behavior

In **Markdown Magic → Check for Updates…**, a manual check downloads an available update. **Automatically Download Updates** starts disabled. Turning it on checks immediately, then 30 seconds after subsequent launches and once every 24 hours while open. Turning it off stops future automatic checks. A previously staged update will still install on quit. Quitting normally does not relaunch the app. Restart now uses the document close handshake first.

The main process reads the opt-in from `automatic-updates.json` in the app's local data directory. A check contacts Cloudflare Pages. Downloads come from the project's GitHub releases. No document, conversation, account token or user path is passed to the updater. The updater uses the platform code signing requirement of the running app. Keep the bundle identifier and Developer ID team unchanged.

## Release sequence

1. Prepare the next numbered beta and its matching website downloads. Follow [Apple distribution](APPLE-DISTRIBUTION.md) for a Developer ID signed, notarized and stapled app and DMG. Keep the DMG for first installations and manual recovery.
2. From the repository root, run `scripts/prepare-mac-update.sh "release/apple-X.Y.Z/mac-arm64/Markdown Magic.app"` with the actual path. The script checks identity, version, arm64, signature, stapling and Gatekeeper. It creates a fresh `release/updates/X.Y.Z/` directory with a ZIP of the stapled app, SHA-256 checksum file and Squirrel.Mac JSON feed. An existing directory is preserved. Use this ZIP instead of packaging an unstapled app.
3. Attach the ZIP and checksum to the matching GitHub release alongside the DMG. Fetch the ZIP at the exact URL in the generated feed, compare it byte for byte and verify its extracted signature and Gatekeeper status. The generated metadata includes size and SHA-256. Verify the digest independently at release time.
4. Only after checking the public download, copy the generated `releases.json` to `site/updates/mac-arm64/releases.json`. Commit it with the release website. Deploy the site and check the JSON response, content type and no-store header at `https://markdown-magic.pages.dev/updates/mac-arm64/releases.json`. Keep the previous manifest for rollback.
5. Confirm an older signed test installation upgrades and the new build reports that it is current. Existing 0.4.4 users must install the first updater-enabled DMG once. An older feed stops new upgrades but cannot undo an already staged update. Use a higher version for fixes.

Background checks and staging use [Electron autoUpdater](https://www.electronjs.org/docs/latest/api/auto-updater) and the [static macOS feed format](https://www.electronjs.org/docs/latest/tutorial/updates). The production feed URL is fixed at build time. Never ship test overrides.

## Local validation on 2026-12-19

Build, typecheck, 125 unit tests and 59 Electron tests passed. The signed integration pilot used a different application identifier, a disposable profile, an HTTP loopback feed and the final application code with the feed address redirected only in the test copy. Dialog choices were automated. The release app has no override for its feed URL.

- A manual application-menu check fetched the 1.0.1 ZIP on 1.0.0. Choosing Later, editing and quitting preserved the final sentence. The installed app passed strict code signature verification. A second check via Help reported current and did not fetch another ZIP.
- Enabling automatic downloads on 1.0.1 fetched 1.0.2. Restart now relaunched the app, kept the last edit, persisted the preference and checked the feed again without another download.
- A separate dry run on the notarized production 0.4.4 bundle passed ZIP extraction, strict signature and Gatekeeper checks, staple validation, payload comparison and digest checks. The pilot builds were signed locally. No pilot ZIP or manifest was published. See [0.4.5 distribution checks](APPLE-DISTRIBUTION.md#045-distribution-checks-2026-12-19) for the notarized production release.
