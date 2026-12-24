# JoltDesk development handoff

Updated December 24, 2026.

## Songs in replies and 0.20.0 (December 24, 2026)

Released as [0.20.0](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.20.0) from commit `465ebc2` (`release-build/JoltDesk-0.20.0-win-arm64.zip`, SHA-256 `db5b26e770ab3f850652334bc78c992452ed2aa2f03fb3cba5c3bf20ed1787e6`), with Pi-Bolt 1.6.0 bundled. GitHub reports the same SHA-256. JoltDesk Web on the owner's server runs 0.20.0 too; the 0.19.0 image is kept there as `joltdesk-web:previous`.

A local server can answer with `[song](http://host/audio/<32 hex>.mp3)`, and the reply shows a player (play/pause, seek bar, times, Save) or a short message with **Try again**. The picture progress bar also follows song lines. See the two song entries in `.ai/PROJECT.md`. Files: `public/songs.mjs`, `public/pictures.mjs`, `public/app.js`, `public/chat-refinements.css`, `fetchMedia()` in `connections.mjs`, and the route and policy in `server.mjs` and `hosted.mjs`.

A playing song goes on while another chat is open and can be paused only from its own chat. The Files panel still lists the song link under Sources, like any link in a reply. All songs of an opened chat load at once, as pictures do.

Verification: new `songs.test.mjs`, `songs-ui-check` and `songs-hosted-ui-check` (Edge, 320px touch screen, both themes), with silent MP3 files made in `test/picture-server.mjs`. `npm test` passed 108 with one existing skip, including the unchanged picture tests. The `pictures`, `live-stream`, `thinking-format`, `no-answer`, `sidebar`, `ui` and `hosted-ui` (Edge) checks passed too. On the extracted zip, `packaged-check`, `window-state-check`, and `songs`, `pictures`, `steering`, `no-answer`, `sidebar`, `large-attachment`, `live-stream` and `thinking-format` (a temporary copy with the right path) passed.

Not tested: the real a16 server, audible sound, and a real phone.

In the web image, the songs, pictures, hosted, hosted-browser, browser-agent, large-attachments, chat-runtime, steering, engine, subagents and concurrent-chats tests passed (39, one existing skip).

Next: try a song from the real server.

## Doubled first word, large attachments, refused screenshots and 0.19.0 (December 23, 2026)

Released as [0.19.0](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.19.0) from commit `90e7b95` (`release-build/JoltDesk-0.19.0-win-arm64.zip`, SHA-256 `0eb55f4c310954d62b92feb831de428885e0f1bff801a2774d53709c1d211655`), with Pi-Bolt 1.6.0 bundled. GitHub reports the same SHA-256. JoltDesk Web on the owner's server ran 0.19.0 until 0.20.0.

- **Doubled first word while streaming.** `message_start` can already hold the first words, and the first delta brings them again. Both handlers that fill a placeholder (`onEvent` in `public/app.js`, `reduceBackground` in `public/chat-runtime.mjs`) now start with `content:[]`.
- **Large attached text files.** `prepareMessage()` in `server.mjs` replaces the largest files with a note (size, lines, tokens, short preview, search advice) until the rest fit: half of the free context, or three quarters of the window in Chat only (raised from a quarter at the owner's request). The rules and texts are in `attachments.mjs`; see `.ai/PROJECT.md`. A chat without the `read` tool gets an error instead, before any copy is saved. The window shows a notice through the existing `notice` event. A paused message that is sent again as a steer is now prepared again (`message-queue.mjs`), because the permission may have changed.
- **Attachments lost with the first message.** Found while testing: sending with no chat open calls `newChat()`, which cleared the attached files, so the message went out without them. `send()` now keeps them.
- **`browser_screenshot` refused with "Current display surface not available for capture".** A rejected `capturePage()` in `browser-agent.cjs` now counts as an empty image, so both fallbacks run, and the last error is part of the final message. A closed tab or a stopped request ends it at once; `hosted-browser.mjs` has `isDestroyed` for this.

Verification: new `chat-runtime.test.mjs`, `large-attachments.test.mjs`, `large-attachment-ui-check`, and new cases in `browser-agent.test.mjs` and `live-stream-ui-check`. The doubled-word and screenshot tests failed without their fixes. `npm test` passed 101 with one existing skip. `large-attachment`, `live-stream`, `browser-actions`, `browser-minimized-first`, `steering`, `thinking-format`, `parallel` and `ui` passed.

On the extracted zip, `packaged-check`, `window-state-check`, and `large-attachment`, `live-stream`, `steering`, `no-answer`, `sidebar`, `pictures` and `thinking-format` passed. The new doubled-word case in `live-stream` is skipped there, because it sends made-up events from the test's own server. `thinking-format-ui-check` ignores `BOLT_TEST_BUILD_DIR` (its path is fixed to `release/`), so a temporary copy with the right path was used.

In the web image, the hosted, hosted-browser, browser-agent, pictures, large-attachments, attachments, chat-runtime, steering, engine, subagents and concurrent-chats tests passed (33, one existing skip).

Not tested: a live model working from a note, the real display-surface error (only a fake page that refuses), and a large file in JoltDesk Web from a phone or browser.

Known limit: when a normal send is refused (for example a large file in Chat only), the message box is already empty. Edit on the message restores the text, but the file must be attached again.

Next: try a large HTML file with a real local model.

## Pictures in replies and 0.18.0 (December 21, 2026)

Released as [0.18.0](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.18.0) from commit `f8f09ef` (`release-build/JoltDesk-0.18.0-win-arm64.zip`, SHA-256 `f9d1f338e7d22274433c67d0783c7e39b138d4e125c54a8fa213c50afa4acc1f`), with Pi-Bolt 1.6.0 bundled. GitHub reports the same SHA-256. JoltDesk Web on the owner's server ran the same commit until 0.19.0.

A local server can answer with `![picture](http://host/images/<32 hex>.png)`, and the reply shows the picture with enlarge, Save and Copy, or a short message with **Try again**. See the pictures entry in `.ai/PROJECT.md`. Files: `public/pictures.mjs`, `fetchPicture()` in `connections.mjs`, the route in `server.mjs`, and `#picture-dialog` in `index.html`.

While the picture is made, a progress bar follows the thinking lines (`Step 2 of 4, about 40 s left`): “Starting” before step 1 and “Finishing” after the last.

If a chat is moved to another API, its older pictures are looked up on the new server and show as missing.

Verification: the new `pictures.test.mjs` and `pictures-ui-check`, both with the mock in `test/picture-server.mjs`. `npm test` passed 91 with one existing skip. `live-stream`, `thinking-format`, `no-answer`, `ui` and `hosted-ui-check` (in Edge) passed; `offline-api` passed before the progress bar was added. A mock picture that took 250 s, with only SSE comments meanwhile, arrived in one request. One earlier full run failed the held-keys timing test in `hosted-browser.test.mjs`; it passed alone and in the next two full runs.

On the extracted zip, `packaged-check`, `window-state-check`, and `pictures`, `live-stream`, `no-answer`, `steering` and `sidebar` passed (`BOLT_TEST_PACKAGED=1`). In the web image, the pictures, hosted and engine tests passed (14, one skip).

Next: try it with the real a16 server.

Not tested: the real a16 server, a phone, and the system clipboard (the check replaces the clipboard call).

## Pi-Bolt 1.6.0 bundled, and Android tools in JoltDesk Web (December 21, 2026)

First in the 0.18.0 desktop build. The local `engine-bundle/` (git-ignored) and `ENGINE_TAG` in the Dockerfile are `pi-bolt-v1.6.0`. On another machine, run `BOLT_ENGINE_TAG=pi-bolt-v1.6.0 npm run bundle:engine` before building the desktop app. `subagents.test.mjs` now uses a 16,384-token model.

- React and Vite builds failed in the container: the image set `NODE_ENV=production`, the agent's commands inherited it, and npm skipped dev dependencies. It is no longer set. `server.mjs` sets Express to production itself in hosted mode.
- `install-android.sh` adds Temurin JDK 21, Gradle, and Android SDK platforms 36 and 37.2, with pinned checksums for the JDK, Gradle and command-line tools. It runs only with `JOLT_ANDROID=accept-license` in `.env`, because each owner must accept Google's licence. Capacitor needs Java 21.
- The agent is told about the tools only when they are installed (`androidNote` in `approval.ts`).

Verification: `npm test` passed 86 with one existing skip, and `hosted-ui-check` passed, both on 1.6.0. In a container with the limits in `compose.yaml`, a Kotlin app built in 62 s and a Vite React app wrapped with Capacitor in 85 s, both signed debug APKs; programs used at most 1.7 GB. The real engine found the tools and built a React app through its `bash` tool. The hosted, hosted-browser, steering, engine and subagents tests passed in the image.

Not tested: installing an APK on a phone, a live model writing an Android app, and a packaged desktop build with 1.6.0 bundled.

## 0.17.1 and Pi-Bolt's new version names (December 21, 2026)

Released as 0.17.1 (`release-build/JoltDesk-0.17.1-win-arm64.zip`, SHA-256 `ea18dd07ac0729aa8a7fc88ad3c8808c59204e968ee14a679d9ef762dca49dd5`), from commit `c935b68`. Pi-Bolt 1.6.0 renamed its tags from `bolt-v…` to `pi-bolt-v…`, so the update check in 0.17.0 and earlier refuses it. `TAG` in `engine-updater.mjs` accepts both names. The signature check is unchanged, and 1.6.0 is signed with the same key. The bundled engine is still 1.2.1, also in the Dockerfile.

Engine 1.6.0 was tested in a separate copy: `npm test` passed except `subagents.test.mjs`, and eleven UI checks passed. That test uses an 8,192-token model, and 1.6.0 refuses a request that leaves too little room for output (it passes at 9,216). Raise the test's window before bundling 1.6.0 or later.

Verification of the final zip: all packaged checks passed, including `sidebar` and `steering`, plus a real install of 1.6.0 from Settings followed by a chat and an approved file write.

## Phone menu and message order (December 21, 2026)

Released in 0.17.1. In a window up to 760px wide, the sidebar's close button set `sidebar-hidden` and left `sidebar-open` on, so the menu button needed two taps to open it again. Narrow windows now use only `sidebar-open`, and `#sidebar-backdrop` closes the menu on a tap beside it.

Also fixed: messages sent quickly from one window could swap order, because each socket message looked up its engine on its own. This caused the occasional `steering.test.mjs` failure. With random delays added to `runner()`, the test failed without the fix and passed with it.

Verification: new `sidebar-ui-check`, taps in `hosted-ui-check`, `npm test` passed 86 twice with one existing skip, and `steering`, `ui` and `project-remove` passed. Run the UI checks one at a time: several at once overload the PC and fail on timing.

## JoltDesk Web phone layout (December 21, 2026)

On `main`, not in a desktop release (the desktop app is not affected). In the installed Android app, the row under the message box was off screen after returning to the app, until the phone was rotated. Chrome kept a stale `100dvh` (890px in an 834px viewport). `hosted.css` now pins `body` with `position:fixed;inset:0`, the page no longer asks for `viewport-fit=cover`, and `public/hosted.mjs` shrinks the page above an iOS keyboard. Do not use `dvh` for the page height.

Verification: reproduced on a real Android phone, then the new styles were tried live there: leaving and returning four times, the keyboard, and rotation all fit. `hosted-ui-check` passed twice with new checks; `npm test` passed 86 with one existing skip. One earlier full run failed the browser test in `hosted-browser.test.mjs`; it then passed three times alone and in the next full run. Not tested: a real iPhone.

## Messages while the agent works and 0.17.0 (December 20, 2026)

Released as 0.17.0 (`release-build/JoltDesk-0.17.0-win-arm64.zip`, SHA-256 `3696389f72ab3416f9b10659b8c4ae63786d19f430c0e1dff3f7e28419058329`), from commit `c2f13bb`. While a reply runs, Enter or the arrow steers the agent and **When done** (Alt+Enter) sends the message as a new turn afterwards. `message-queue.mjs` holds the waiting list, one change at a time per chat. Steers also wait in the engine's queue. A steer that arrives as the agent settles would stay stuck in the engine, so `settled` takes it back and starts a turn. Stop and errors mark waiting messages **Not sent**. The server tags user messages that had to wait with `fromQueue`; windows draw those when they arrive. Enter in an empty box no longer stops a reply.

Verification: `npm test` passed 86 with one existing skip, including the new `steering.test.mjs` against the real engine. `steering-ui-check`, `hosted-ui-check` (phone and laptop on one chat) and the live-stream, ui, changes, compaction, no-answer, cache-stability, skills, offline-api, project-remove, files-web, mcp and parallel checks passed. `chat-refinements-check` fails with and without this change: it looks for `.send-hint`, which `look.css` hides. On the extracted zip, `packaged-check`, `window-state-check`, a packaged browser check, `steering`, `no-answer`, `compaction` and `live-stream` passed. The steering and server browser tests also passed in the Linux container. Not tested: a live model. Waiting messages are lost if the app or server restarts.

## Held keys for the agent and 0.16.0 (December 20, 2026)

Released as 0.16.0 (`release-build/JoltDesk-0.16.0-win-arm64.zip`, SHA-256 `3e49d50901250eb6afbb2d28a4cac7fd065fce768ee95b3410edc4c67d3ba807`), from commit `3f4bd12`. A model could not test a driving game because `browser_press` only tapped. It now takes `seconds`, keys joined with `+`, and `steps` for several holds in a row (30 seconds in all, 20 steps). Letters and digits are allowed as key events only, so they cannot type into a field. The page is read before the last keys are released, and all keys are released after an error or Stop. The code is in `browser-agent.cjs`, so desktop and hosted mode share it.

Verification: `npm test` passed 85 with one existing skip; `hosted-ui-check` and the `browser-actions`, `browser`, `files-web` and `cache-stability` checks passed. In the desktop shell, held keys drove a three.js driving game and reproduced a physics bug that a tap never reached. On the extracted zip, `packaged-check`, `window-state-check`, a packaged browser check, `no-answer`, `compaction` and `live-stream` passed. Not tested: a live model using held keys. Known gap: the agent can only click numbered elements, not a point on a canvas.

## JoltDesk Web, installable app (December 19, 2026)

Added `public/pwa.js`, `public/sw.js`, `public/offline.html`, PNG and maskable icons, and an **Install app** button in the sidebar that appears when the browser offers it. `hosted-ui-check` confirms that Chromium reports the app as installable, that the offline page shows without the server, and that only that page is stored on the device. Not tested: installing on a real phone.

## JoltDesk Web, step 2: server browser and web search (December 19, 2026)

Merged to `main`. `hosted-browser.mjs` runs Chromium over a private DevTools pipe and streams the active tab over the `/browser` WebSocket. It wraps each tab as a small stand-in for Electron's `webContents`, so `browser-agent.cjs` is unchanged. `public/hosted-browser.mjs` supplies the `window.joltBrowser` bridge. `browser-common.cjs` holds code moved out of `browser-pane.cjs`; `web-tools.cjs` exports `webToolsWith` and `parsePage`. `BOLT_CHECK_PAGES` adds the "test what you build" instruction in hosted mode only. `seccomp.json` keeps Chromium's sandbox on.

Verification: `npm test` passed, including the new `hosted-browser.test.mjs`. `hosted-ui-check` passed three times in a row with the real engine. The `browser`, `browser-actions`, `browser-minimized-first`, `files-web`, `ui` and `cache-stability` desktop checks passed. In a container with the compose limits, the same browser tests passed, renderers ran in their own user namespace without `--no-sandbox`, WebGL 1 and web search worked, and the agent wrote a page, opened it and received its script error.

Not tested: a live model following the page-testing instruction, a real phone, and a packaged desktop build with these changes. Step 3 (Android SDK) needs the user's go-ahead.

## JoltDesk Web, step 1 (December 19, 2026)

Merged to `main`. Adds a hosted mode, off by default: login, encrypted API keys, server folder picker, upload, download and zip, isolated previews, reconnect, phone layout, web app manifest, Docker image and compose file. New files: `hosted.mjs`, `hosted-auth.mjs`, `set-login.mjs`, `public/hosted.mjs`, `public/hosted.css`, `public/login.*`, `public/manifest.webmanifest`, `Dockerfile`, `compose.yaml`, `docs/WEB.md`, and two tests. Changed: `server.mjs`, `public/app.js`, `bundle-engine.mjs`, `engine-updater.mjs`. New dependency: `yazl`.

Verification: `npm test` passed 82 with one existing skip, including the new `hosted.test.mjs`. `hosted-ui-check` passed in Edge with the real engine. 12 desktop UI checks passed; `chat-refinements-check` still fails as before. On a Linux x64 Docker host, a container with the compose limits ran a file write with the Linux engine and a fixture model, live viewing, a second phone-sized session, undo, and the terminal; it used about 110 MB when idle.

Not tested: a live model, a real phone, HTTPS through Nginx Proxy Manager, installing as an app, and a packaged desktop build with these changes. Next: user test, then step 2 (live server browser with the same `browser_*` tools, and web search, which needs a replacement for the Electron page parser). Step 3 (Android SDK) needs the user's go-ahead.

## Notice and Continue when a reply ends without an answer (December 16, 2026)

Released as 0.15.2 (`release-build/JoltDesk-0.15.2-win-arm64.zip`, SHA-256 `b5eb0ee06393c685571d2409d2129162c57e7c1e27f4a481f1ef4d00f1aae473`). A Qwen4 35B run ended with `stop` in the middle of its thinking and JoltDesk showed "Response complete". A finished reply with no text and no tool call now shows a notice with a Continue button (latest reply only, keeps the draft), and the status says "Stopped without an answer". Files: `public/app.js`, `public/chat-refinements.css`, `test/no-answer-ui-check.mjs`. See the PROJECT note.

Verification: the new check, `npm test` (74 passed, one existing skip) and 10 related UI checks passed. On the extracted 0.15.2 zip, `packaged-check`, `window-state-check`, `no-answer-ui-check` and `compaction-ui-check` passed (the last two with `BOLT_TEST_PACKAGED=1`). Not tested: a live model. Next: try Continue and compaction with a live local model.

## Compaction progress in the chat (December 16, 2026)

Released as 0.15.1 (`release-build/JoltDesk-0.15.1-win-arm64.zip`, SHA-256 `6024c4480fe0ab5ccee86915c6d39172e051ee8b6f4953e6b15c004d90d96c98`). The compact button only changed the small status text, and the context meter kept the old count afterwards. Now a panel in the conversation shows the percent of the conversation read, cached tokens, summary length, elapsed time and a Stop button, then the before and after sizes or the error. The meter uses the engine's estimate until the next reply. The app's 2-minute limit on compaction is now 2 hours, and sending is blocked while it runs (the draft is kept). Files: `approval.ts`, `server.mjs`, `public/chat-runtime.mjs`, `public/app.js`, `public/chat-refinements.css`, `test/compaction-ui-check.mjs`. See the PROJECT note.

Verification: the new check passed with the real engine and a fixture server; `npm test` passed 74 with one existing skip; 11 related UI checks passed. On the extracted 0.15.1 zip, `packaged-check`, `window-state-check` and `compaction-ui-check` (`BOLT_TEST_PACKAGED=1`) passed. Not tested: a live model server, the OpenAI Responses path, and automatic compaction during a reply. Next: try it with a live local model.

## Electron 45 upgrade (December 14, 2026)

Released as 0.15.0 (`release-build/JoltDesk-0.15.0-win-arm64.zip`, SHA-256 `f717976bdb42c59f68c7310309b7b78104f16a096287af952b484c39a5698dbc`). Electron went from 39.8.10 (Chromium 142) to 45.7.0 (Chromium 156) because Best Buy product pages failed in the built-in browser with `ERR_HTTP2_PROTOCOL_ERROR`. On this PC the page failed on 39 and loaded on 45 with the same browser settings. The home page loaded on both.

Changes: `package.json` and lockfile; `desktop.cjs` keeps the folder picker's last location in memory (Electron 43+ defaults to Downloads); `browser-pane.cjs` drops Electron's development security warning from the page console, because 45 no longer reports it with a `node:electron` source.

Verification: `npm test` passed 74 with one existing skip. A credential encrypted by the packaged 0.14.24 app (39.8.10) decrypted on 45.7.0. `packaged-check` and `window-state-check` passed on the extracted 0.15.0 zip, and the Best Buy page opened in its built-in browser. All UI checks passed except two that also fail on 39: `chat-refinements-check` (expects the send hint hidden since 0.14.20) and `updater-ui-check` (needs `work/latest-release.json` from `test/cache-update-fixtures.mjs`). `unsloth-thinking-ui-check` is flaky on both versions. Not tested: the folder dialog by hand, and x64. Next: try the folder picker by hand.

## MCP servers with Blender and Godot presets (December 13, 2026)

Released as 0.14.24 (`release-build/JoltDesk-0.14.24-win-arm64.zip`, SHA-256 `244d9817b7173dc37367da804cad0bdba2cd9a1e09e1a426f2a13b81f12b246e`). Added `mcp.mjs`, `public/mcp-panel.mjs`, Settings → MCP servers, and a per-chat MCP button (off by default). See the MCP entry in PROJECT.md for the engine behaviors involved.

Verification: `npm test` passed 74 with one existing skip, including the new `mcp.test.mjs`. `test/mcp-ui-check.mjs` passed with the real engine and a fixture server (setup errors, tool choice, approvals, Read/Ask/Bypass, hidden tools, a project `.pi/mcp.json` not loading, removal). The cache-stability, skills, files-web, ui, parallel and worker-progress UI checks passed. Through the real engine with a scripted model, Godot 4.8 ran a project, returned output and errors, stopped it and created a scene; Blender 5.3.1 with add-on 2.3 returned scene info, ran Python and returned a render.

A local provider (`stableTools`) ran an MCP tool, and its tool list and system prompt stayed identical after the permission was lowered to Chat only.

Packaged build: `packaged-check` passed, and in the packaged app both presets were set up in Settings and a Godot tool call returned its result through the bundled engine.

Not tested: a real model choosing these tools. Not supported: servers reached by URL, and encrypted storage of custom environment variables.

## Browser console for the agent (December 3, 2026)

Released as 0.14.23 (`release-build/JoltDesk-0.14.23-win-arm64.zip`, SHA-256 `c2ef2ca001a650c41819501cd0ec5194fb0e5a7a4a84d54e7313f0a41794a06d`). Before release, `npm test` passed 68 with one existing skip; the `ui`, `browser`, `browser-actions`, `files-web`, `cache-stability`, `changes`, `live-stream` and `prompt-progress` UI checks and `packaged-check` passed. The agent could only judge a broken page from screenshots. Added the per-tab console log, errors and warnings on every browser result and screenshot, a `browser_console` tool, and a developer-console button (F12) for the user. See the PROJECT note. Files: `browser-pane.cjs`, `browser-agent.cjs`, `approval.ts`, `rpc.mjs`, `public/index.html`, `public/browser-panel.mjs`, and two tests. Existing local-model chats declare one more tool, so their prompt cache is rebuilt once.

Verification: `browser-actions-ui-check` passed in the real desktop shell (script error, console log and warning, rejected promise, missing local script, HTTP 404, reset on navigation). `files-web-ui-check` passed (console text reaches the model through the real engine, with a fake browser). `browser`, `cache-stability` and `ui` checks passed; `ui-check` failed once in a batch run, then passed 3 of 3, cause not captured. `npm test` passed 68 with one existing skip. Not tested: the packaged app, a live model, or opening DevTools by button or F12. Next: user-test with a live model on a broken page.

## 0.14.22 icons, copy reply, window memory (December 1, 2026)

Copy and Edit on prompts are now gray icons placed just below the prompt bubble (outside it). Each finished reply has a copy icon at the start of its footer that copies only the answer text, as Markdown (no thinking or tool calls). `window-state.cjs` saves size, position and maximized state to `<data>/window-state.json` (written on resize, move, maximize and close) and `desktop.cjs` applies it on launch. A saved position on a display that is gone is dropped. The waiting line is now "Processing request · ~N tokens · awaiting streamed tokens…" and shows the estimate only after a chat's first response. Build: `release-build/JoltDesk-0.14.22-win-arm64.zip`, SHA-256 `f835dbd8e3e3dd04c560acba9475657ef065b871e079cf28d2bfa9f9acc10487`. Verification: `npm test` passed 68 with one existing skip (includes the new `window-state.test.mjs`); `ui-check` (now checks the icons and the copied Markdown), `live-stream`, `files-web`, `prompt-progress`, `thinking-format`, `cache-stability` and `changes` UI checks passed; `packaged-check` and the new `test/window-state-check.mjs` passed on the ARM64 build (it allows 3 px of frame rounding). Not checked: window memory across a display change, and the other themes with the new icons.

## 0.14.21 gray dividers (December 1, 2026)

Removed accent-colored borders and focus rings (input box, buttons, dropdowns) and made dividers neutral gray (`--rule` in `look.css`, the theme text color at 11%). Build: `release-build/JoltDesk-0.14.21-win-arm64.zip`, SHA-256 `5860ebe37af8884f68dd50c8ae2f10dea8cfa8ea1ce0031e7294dd253c576ba7` (built in `release-build` because a running app locked `release-dist`). Verification: `npm test` passed 63 with one existing skip; `ui-check`, `live-stream`, `files-web`, `prompt-progress`, `thinking-format` and `cache-stability` UI checks passed; `packaged-check` passed on the ARM64 build. Open: the user reported "two arrows in web search" and then dropped it; the cause was never found.

## 0.14.20 polish (December 1, 2026)

The reply footer shows "N prompt (M cached)" only when the server reports cached tokens, so a new chat shows none. Added a Darker theme (current Dark is unchanged), dark backgrounds for dropdown lists (the permission select was white), and a compact composer that is one line and grows to four (`field-sizing: content` in `look.css`; the send hint is hidden). Build: `release-dist/JoltDesk-0.14.20-win-arm64.zip`, SHA-256 `90cb39c722866a31d52c829bde47bde0b46303d5db2beea87a39ff8b885a6b6e`. Verification: `npm test` passed 63 with one existing skip (before the composer change), `ui-check`, `live-stream`, `files-web`, `prompt-progress` and `thinking-format` checks passed, and `packaged-check` passed on the ARM64 build. `ui-check` now checks the one-to-four-line box and that the permission options are not white.

## Prompt size estimate, draft kept on mode change, model and time per reply (December 1, 2026)

Unreleased. With ik_llama.cpp the user saw only "Processing request · awaiting streamed tokens…", with no token or cache counts. The cause is probably that the server does not stream `prompt_progress` (`return_progress` is a mainline llama.cpp field); this was not confirmed against their server. `approval.ts` now adds `promptChars` to `BOLT_REQUEST`, `server.mjs` sends `promptEstimate` (chars/4) on `generation_start`, and `app.js` `waitingText()` shows "sent ~N tokens (estimate…)" when no real progress arrives. Real progress and the final timings still take precedence. Cached-token counts still appear only if the server reports them (`timings.cache_n` after the reply, or `prompt_progress.cache`).

Changing permission from Chat only to Bypass with no open chat created a chat via `newChat()`, and `openChat` cleared the composer. The permission handler now restores the draft and attachments after creating the chat. Each reply's metrics row also shows the model and local date and time (`data-stat="when"`; uses `message.timestamp`, then `replyMetrics.completedAt`, then the time the reply started).

Also in this build (0.14.19, local only, not committed or published): a Color scheme dropdown in Settings (Dark, Light, AMOLED black, Codex dark/light, Midnight, Tokyo Night, Nord, Dracula, Gruvbox, Forest, Rosé, Solarized light, Paper), stored as `bolt-theme`. `public/themes.css` holds the palettes, and light ones also get the `light` class. The header theme button and the "Your model API"/"OpenAI API"/"On your device" label are gone. `public/look.css` gives a flatter, quieter layout (borderless sidebar rows, pill composer, muted tool lines, plain header) and recolors only the default dark theme. The "Codex" palettes are my approximation, not official colors. The reply footer now shows prompt and cached counts.

Build: `release-dist/JoltDesk-0.14.19-win-arm64.zip`, SHA-256 `c4221bc28acf7aea9057d0798a15616a14c2e4ca887900af1f4bcd3341452988`. `test/packaged-check.mjs` passed against it (`BOLT_TEST_PACKAGED=1 BOLT_TEST_BUILD_DIR=release-dist`).

Verification: `npm test` passed 63 with one existing skip (before the later look and Settings changes). `ui-check` (rerun after them), `prompt-progress-ui-check` and `thinking-format-ui-check` passed, and `changes-ui-check` passed before the later look changes. `ui-check` now saves `work/desktop-layout.png` and `work/desktop-amoled.png`. Not run after the final look changes: `npm test`, `live-stream-ui-check`, `files-web-ui-check`. The draft fix and the new metrics row have no dedicated test and were not tried in the running app. Next: user-test with ik_llama.cpp.

The reply row now also shows prompt and cached counts (`usage.input + cacheRead + cacheWrite`, cached in brackets), which the server reports when the reply ends (`prompt_tokens`, `prompt_tokens_details.cached_tokens`). A probe of the user's test endpoint returned 401 with the key they supplied, so no live request was made; whether the engine sends `stream_options.include_usage` for it was not confirmed live.

ik_llama.cpp source check (main branch, read December 1, 2026, not run): the streamed `prompt_progress` code in `examples/server/server-task.cpp` is commented out and the server never reads `return_progress`, so JoltDesk can't get live prompt or cache counts from the stream. Final `timings` (`prompt_n`, `cache_n` where present, `prompt_per_second`) do arrive with the last chunk. `GET /slots` is on by default (`--no-slots` turns it off) and returns per-slot state plus the full prompt text, but I found no prompt-processing counter in it, only `n_decoded` and `n_past` fields whose values during prefill are unverified. Progress per batch is only written to the server's verbose log. Do not build a `/slots` poll without testing it against a live server first.

Live check against the user's ThinkPad ik_llama.cpp endpoint (December 1, 2026): a streamed request with `stream_options.include_usage` returned a final chunk with `usage.prompt_tokens`, `completion_tokens`, `prompt_tokens_details.cached_tokens` and `timings` (`prompt_n`, `prompt_per_second` about 29 on a 12-token prompt). It sent no `prompt_progress` even with `return_progress: true`. `GET /slots` answered but was useless during a long prefill: each poll took 4 to 7 seconds, `state` stayed 0, and no processed-token counter appeared. Do not build a `/slots` progress poll for this server. Only the estimate and the post-reply counts are possible.

## Follow the bottom during streaming (November 27, 2026)

The chat now stays at the bottom when new blocks grow the message list, including changes that arrive after the streaming render. Scrolling up pauses following and returning to the bottom resumes it. The outer chat tracks scroll events and observes changes to the message list and viewport. `test/live-stream-ui-check.mjs` covers block growth, reading above the bottom and returning to it.

Verification: `npm test` passed 63 tests with one existing skip. The packaged streaming check passed on 0.14.18 and reproduced the lost follow on 0.14.17. The packaged smoke check also passed on Windows ARM64.

Published [JoltDesk 0.14.18](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.18) from `a48ef75`. The GitHub ZIP matches the local SHA-256 `63c19f28e3f44f4a289582ad4295e299f5a1f79ea5ba76cc49b5cc4b7b765849`.

## Attachment preflight and Ornith image marker error (November 27, 2026)

Published [JoltDesk 0.14.17](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.17) from commit `3d5266b`. The Windows ARM64 packaged smoke test passed, including immediate AVIF rejection with the draft intact and zero model requests. GitHub's ZIP SHA-256 matches the local archive, `054d3e7f35b1df20f4a4b808639dee615b8c2cab3b3cb1aa8a2d2805b18a325d`.

The Ornith ToRc process remained up, but the reply ended with the image marker error. The chat history contained five user image parts. The adjacent ToRc checkout's Qwen server takes the image rows out of the request state on first prompt expansion. After a reasoning cap, the same prompt can be expanded again with no rows. The proposed fix is to borrow the rows in `model/src/models/qwen/serve.rs` so both passes can use them. The ToRc edit was reverted and the test build removed at the user's request for a separate handoff. JoltDesk rejects unsupported files on selection, paste, or drop, validates again on the server, and keeps a provider error from turning into “Response complete” when the turn settles.

Verification: JoltDesk `npm test` passed 63 with one existing skip. `node test/files-web-ui-check.mjs` passed, including immediate AVIF rejection and draft preservation. The proposed ToRc fix built and passed its five Qwen vision unit tests before it was removed. The running apps were left in place. Next: hand off the ToRc fix for isolated reasoning-cap verification with images, and verify the attachment behavior in the user's next JoltDesk build.

## Shell guard against stalled commands (November 26, 2026, 0.14.16)

A model ran a folder listing and `find /` in one command. The listing already had the file, but nothing returned until the user pressed Stop. `approval.ts` now blocks whole-disk searches with a reason that tells the model what to do instead, gives shell calls without a `timeout` a 300-second limit, and says in the compact tool descriptions that output arrives only when the command ends. The UI display of a running command was not changed.

Verification: `npm test` passed 63 tests with one existing skip. The new `test/shell-guard.test.mjs` passed with the bundled engine, and a temporary copy passed with Pi-Bolt 1.3.1. Not tested in the packaged app, with a live model, or with the PowerShell tool through the engine (its pattern is covered). Next: user-test with a live model in 0.14.16.

Published [0.14.16](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.16) from commit `3547082`. Before publishing, `npm test` passed 63 tests with one existing skip, `test/packaged-check.mjs` passed against the ARM64 build in `release-build`, and the packaged `approval.ts` matched the source. GitHub reports SHA-256 `849198f307ad41ecf133754143e539eb526d3f9fb70aa2ce8b48bc7d378c4a3e` for the ARM64 zip, matching the local artifact.

## Studio image support before the first request (November 26, 2026, 0.14.15)

With Unsloth Studio, a vision model did not receive a `browser_screenshot`: the runner's catalog said text-only, while the saved profile later said text and image. `server.mjs` started the Studio vision check without waiting, and a busy runner keeps its old catalog. The prompt handler now awaits the check and restarts the runner before sending if support changed. A user-set context window no longer skips the vision update. This can delay a prompt by up to the 8-second status timeout when Studio does not answer.

Verification: `npm test` passed 61 tests with one existing skip. The new `test/unsloth-vision.test.mjs` uses real Pi-Bolt with a mock Studio, and both cases failed without the fix. UI checks, the packaged app and the user's live Studio were not tested. Not covered: a model that Studio has not loaded when the prompt is sent, and the composer still refuses an attachment while the saved profile says text-only. Why discovery first reported text-only is unknown. Image detection for llama.cpp servers that list several models was not investigated. Next: user-test an image and a screenshot with Studio in 0.14.15.

Published [0.14.15](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.15) from commit `c30c650`. Before publishing, `npm test` passed 61 tests with one existing skip and `test/packaged-check.mjs` passed against the ARM64 build in `release-build`. GitHub reports SHA-256 `27f3538c46d7bfc21ae674db91fabcc838ef94dfe240240fb4006487d73dba79` for the ARM64 zip, matching the local artifact.

## Inkling 2 Mini reasoning efforts (November 24, 2026)

Added Inkling 2 Mini detection for llama.cpp-style local connections and a per-chat dropdown for None, Minimal, Low, Medium, High, Extra high and Max. Pi-Bolt sends the selected value in `chat_template_kwargs.reasoning_effort`; None is labeled accurately because it does not guarantee that reasoning stops. `server.mjs` preserves the label when Pi-Bolt returns its catalog. Reconnect the saved API to refresh its catalog. Recognition requires Inkling in the server's model ID, name, root or aliases.

Verification: `npm test` passed 59 tests with one existing skip. `test/inkling-thinking-ui-check.mjs`, `test/unsloth-thinking-ui-check.mjs` and `test/ui-check.mjs` passed. The new tests cover discovery, all seven values through real Pi-Bolt and a mock server, UI, persistence and another model. The packaged 0.14.14 ARM64 app opened with an isolated profile. The user supplied a live endpoint, but it returned HTTP 401 and this environment could not decrypt the saved desktop credential. Live `/apply-template` and generation therefore remain unverified. Next: authenticate against an explicitly supplied test endpoint and confirm its Inkling template maps the selected levels, including None, then verify in the user's running app.

Published [0.14.14](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.14) from commit `1758fe8`. The Windows ARM64 ZIP's SHA-256 is `1d9910ee047a4e4221e42ffd55fae52133df82437eaba2d12e9f8edf43fa07e8`, confirmed against GitHub's uploaded asset.

## ToRc thinking, minimized screenshots and 0.14.13 (November 20, 2026)

Thinking: the user could not see thinking for Ornith on ToRc. ToRc has no `/props`, lists no reasoning flag, and the name `ornith-1.5-35b-torc` matches no thinking pattern, so JoltDesk set `reasoning: false`, which hides the thinking control and sends no `enable_thinking`. Every `owned_by: torc` model is now `reasoning: true`. Measured on the user's Ornith (port 8084): ToRc streams `reasoning_content` even with no setting, and the engine emitted thinking events with the old code too, so the missing text itself was not reproduced. With the fix the control shows and `off` gives zero thinking events. Not checked in the old screen, so if thinking text is still missing, inspect the rendering. Qwen3.6-35B and Qwen3.8-27B matched the name pattern already. Only Ornith was running for the test.

Screenshots: in the user's koi chat, `browser_screenshot` failed with "Show the JoltDesk window". Reproduced with the user's `koi.html`: it fails when JoltDesk is minimized before the page is ever opened (never drawn, so no frame to copy; a minimized window also reports a 0 by 0 content size). A CDP capture also times out there. `browser-agent.cjs` now ends with `withWindowShown()` from `browser-pane.cjs`: `showInactive()` without focus, capture, then minimize or hide again. The window flashes briefly in that case only. A page drawn before minimizing still captures without restoring the window. A full-screen cover window did not reproduce a failure.

Verification: `npm test` passed 57 tests with one existing skip (one multiple-apis failure in a parallel run passed alone and on rerun); new `test/browser-minimized-first-ui-check.mjs` passes and fails without the fix; `browser-actions-ui-check` and `ui-check` passed. Not tried in the packaged app or the user's running window. Published [0.14.13](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.13) from commit `791028c`; GitHub reports SHA-256 `76e358ee84001613e84d849ebadc6ebabf0dc9b5112f60b56eb20ca34a2cd121` for the ARM64 zip, matching the local artifact. Next: user-test thinking on ToRc after reconnecting, and a screenshot with JoltDesk minimized.

## ToRc image support and 0.14.12 (November 18, 2026)

After the user added vision to ToRc (their local fork at `Documents\Projects\ToRc`, branch `custom`, enabled with `TORC_MMPROJ=<mmproj .gguf>` in the launcher), JoltDesk still said the model could not accept images. `/v1/models` gives only the id, so there was no signal. `/torc/settings` lists `switches.TORC_MMPROJ` (value redacted to `<path>`) when a projector is configured. `torcVisionFromSettings()` in `connections.mjs` reads it, and `owned_by: torc` models then get `input: [text, image]`. The switch can be set while ToRc ignores the projector (for example a model mismatch); ToRc logs "TORC_MMPROJ ignored" at start. Existing `input_modalities` handling still applies if ToRc reports it later. A reconnect is needed after the server changes. Note for later: the launcher `Start ToRc Qwen3.8-27B.bat` runs port 8082 and sets `TORC_MAX_TOKENS=32768`.

Verification: `npm test` passed 57 tests with one existing skip; `test/launch-context.test.mjs` covers the setting parser. Discovery against the user's running ToRc on port 8081 returned text and image input with a 131072 window. The port 8082 server was not running, no image was sent through the app, and the packaged app was not launched. Published [0.14.12](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.12) from commit `a6cf3e9`; GitHub reports SHA-256 `d08e944b25b4c817634112ec8f4d8c5ef62abc230a556382e5a910f66dcba32d` for the ARM64 zip, matching the local artifact. Next: user-test an image on ToRc after reconnecting the API.

## ToRc output cap and 0.14.11 (November 18, 2026)

The user's latest ToRc chat (koi pond HTML in Downloads) failed: a `write` call stopped with `length` at exactly 4096 tokens, the engine rejected the truncated call, and the retry arrived without `content`. Cause: `torc-server` uses `DEFAULT_MAX = 4096` when a request has no `max_tokens`, and Auto output deletes `max_tokens` (`BOLT_AUTO_OUTPUT`). ToRc clamps a larger value to the context left, so catalog models from an `owned_by: torc` server now carry `torc: true` and `usesDefaultOutputCap()` in `server.mjs` keeps `max_tokens` (the model limit) for that connection, in both the runner and the one-shot helper. Saved connections need a reconnect to gain the flag. Separately, ToRc streams reasoning but sends a tool call as one chunk when it is complete (first `tool_calls` delta about 23 s into a probe), so a file being written cannot be shown live. After 5 s with no stream event the activity line says "Still generating". Live write content needs ToRc to stream tool-call argument deltas; that would be an upstream request.

Verification: `npm test` passed 56 tests with one existing skip; the new `test/torc-output.test.mjs` checks that ToRc receives an explicit `max_tokens` and other servers receive none; `ui-check` passed. The "Still generating" line was not seen in the running app, the packaged app was not launched, and the full koi pond write was not rerun against ToRc. Published [0.14.11](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.11) from commit `2a042da`; GitHub reports SHA-256 `e153de0dadd7f261f772a6dcacab05f8f2ef4095ec4aefe1401e2a42e8e3ed4e` for the ARM64 zip, matching the local artifact. Next: user-test a long file write on ToRc after reconnecting the API.

## ToRc context window and 0.14.10 (November 18, 2026)

The user added the [ToRc](https://github.com/Rendeverance/ToRc) engine, started from `Start ToRc Qwen3.6-35B (fast).bat` (`torc-server <model> 8081 auto 131072 qwen3.6-35b-torc`). JoltDesk showed no context limit for it: `torc-server` lists only the model name at `/v1/models` (`owned_by: torc`), and no endpoint reports the window, so it was an unconfirmed estimate and the meter hides those. Added `torcContextFromCommandLine()` and `torcLaunchContext()` in `connections.mjs`. For a loopback URL on Windows, PowerShell finds the listening process and the 4th launch argument is the window. It runs only when a model is `owned_by: torc` and no Context window override is set. A remote ToRc or a non-Windows host still needs the override. An upstream `context_length` field in ToRc's `/v1/models` would make this unnecessary.

Verification: `npm test` passed 55 tests with one existing skip; `test/launch-context.test.mjs` covers the parser and the loopback-only rule. A stand-in process named `torc-server.exe` returned 131072 for its port and null for an unused port. Not tried against the user's real ToRc server, and the packaged app was not launched. Published [0.14.10](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.10) from commit `8151f91`; GitHub reports SHA-256 `bc0359b5482c0a8737df1d3f38cc749979b6de632f1c894de185c12177131879` for the ARM64 zip, matching the local artifact. Next: user-test with the ToRc launcher and reconnect the API.

## Router context window and 0.14.9 (November 17, 2026)

The user's llama.cpp switcher (`--models-preset models.ini`, one endpoint for several models) showed 262144 for Ornith although the preset launches it with `ctx-size = 131072`. The router's `/v1/models` lists `context_length` as the trained maximum, and an unloaded model has no `meta.n_ctx`, so JoltDesk fell through to it. Added `launchContext()` in `connections.mjs`, which reads `--ctx-size`/`-c` from each model's `status.args` (present loaded or not) and ranks it after the runtime `n_ctx` values and before `context_length`. A model with no `ctx-size` still falls back to the trained value. Reconnecting refreshes the window.

Verification: `test/launch-context.test.mjs` added; it and the local-connection, multiple-apis and unsloth-context tests passed. The full `npm test` and the UI checks were not rerun for this one-function change. The packaged app was checked to contain the fix but was not launched with an isolated profile; the user ran it against their switcher and confirmed it works. Published [0.14.9](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.9) from commit `c34af9f`; GitHub reports SHA-256 `1045a425b862956bb5b9d8d7a81ec1b80562ed9f2b3daa03e9c1343967b03a31` for the ARM64 zip, matching the local artifact. Next: none pending.

## Worker progress and 0.14.8 (November 12, 2026)

Added a live worker panel showing each configured model’s task, prompt-processing progress when provided, thinking/writing/tool/approval state, a short answer preview, and cumulative generated tokens. A tilde marks estimated streaming counts; reported usage replaces estimates at message completion. Worker progress is kept per chat and restored from the runner on reload. The user confirmed general-chat workers worked and requested publication of the combined feature as 0.14.8.

Verification: `npm test` passed 52 tests with one existing skip; `worker-progress-ui-check`, `ui-check`, `changes-ui-check`, `files-web-ui-check`, and `cache-stability-ui-check` passed. The worker UI check covers two mock workers, live tokens and preview, reload recovery, and exact final usage. Its screenshot was inspected. Published [0.14.8](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.8) from commit `6e1119a`; GitHub reports SHA-256 `97342e25f3d52a56209183692034719829309de8d30ea65d7bb2adb617bba940` for the ARM64 zip, matching the local artifact. The packaged app started with an isolated profile. Next: user-test live worker progress with their model servers.

## Question workers (November 12, 2026)

General chats can now delegate independent questions to enabled workers without Git or worktrees. The lead uses `delegate_tasks` with `mode: questions` (the default) and supplies each worker’s task and needed context; workers are tool-free and cannot read files, browse, or delegate. Coding mode retains clean committed Git worktrees and requires Ask/Bypass. The Workers dialog explains both modes. Results are shown in the same review panel. Built `release-build/JoltDesk-0.14.7-win-arm64.zip` (SHA-256 `0cb6ad50466370cccf87eff467f5d135e856896542e6eedfb9ccddaa9f17267a`); the packaged app started with an isolated profile. Version 0.14.7 is a local test build only.

Verification: `npm test` passed 52 tests with one existing skip, including general-chat delegation to two isolated mock servers, no tools or worktrees for question workers, and rejection of coding in Chat-only mode. `ui-check` passed. `cache-stability-ui-check` hit its previously observed model-switch dialog race once and passed on rerun. Next: test against the user’s live models, including whether the lead chooses the right delegation mode.

## Worker controls (November 12, 2026)

Worker model dropdown options now use the main model picker’s theme colors. Each saved worker has an Enabled checkbox; disabling it preserves the selected model but excludes it from delegation, and disabling every worker removes the tool from the lead. Older slots without an enabled field remain enabled. UI and end-to-end tests cover saving/reopening toggles, theme colors, disabled routing, and all-disabled behavior. `npm test` passed 51 tests with one existing skip; `ui-check` passed. Built `release-build/JoltDesk-0.14.6-win-arm64.zip` (SHA-256 `912c62a4fa3a68e315a6980a9b3b564aab41786da62a9f5707c6c5e0478fee22`); the packaged app started with an isolated profile. Version 0.14.6 is a local test build and has not been published.

## Worker delegation test build (November 12, 2026)

Implemented an optional Workers dialog per chat, with up to three saved connection/model slots. The lead can invoke `delegate_tasks` in Ask/Bypass; separate Pi-Bolt processes use those connections and parallel detached Git worktrees. Worker approvals are routed through the parent chat, results and bounded diffs/new-file content are reviewable in the dialog, and nothing is automatically merged or applied. The project must be a clean Git repository with a commit; ignored files are absent. Worktrees are not OS sandboxes, and worker commands retain the chat’s permissions. Results are archived on chat deletion; worktrees are deliberately retained. Version 0.14.5 is a local test build only.

Verification: `npm test` passed 51 tests with one existing skip; `ui-check`, `files-web-ui-check`, `changes-ui-check`, and `cache-stability-ui-check` passed. `test/subagents.test.mjs` uses three isolated mock APIs and real Pi-Bolt to check two workers, separate model connections and worktrees, and serialized Ask approvals; `worker-worktrees.test.mjs` covers concurrent worktrees, dirty-project refusal, new-file review, and cancellation. The Workers dialog screenshot was inspected. Built `release-build/JoltDesk-0.14.5-win-arm64.zip` (SHA-256 `d117757e127bbaa2fae86b91933a6f5a3d2448d463e97333dccbd0e9257697b3`); the packaged app started with an isolated profile. The feature has not been tested against the user’s live model servers. Next: user-test model delegation and review, and consider support for safely carrying dirty project state into worktrees.

## Browser, prompt actions and timing (November 12, 2026)

The user’s koi chat had Web off; the agent had no browser tools, invoked PowerShell Start-Process and opened the default browser. It edited a same-named workspace file, not the attached original. Browser tools are now offered in file-enabled modes even with Web off, limited to local file pages; external web access still requires Web. Guidance tells the model to use browser tools and the attachment’s exact path. Existing approval/checkpoint rules remain. Copy and Edit controls on user messages copy the prompt or place it in the composer; attachments must be reattached. Reply time now spans the whole turn including tools and approvals, while rate and token count stay per model response. Older saved timings cannot be reconstructed. Version 0.14.4 was published to GitHub after the user tested the browser scenario.

Verification: `npm test` passed 48 tests with one existing skip; `ui-check`, `files-web-ui-check`, `browser-actions-ui-check`, `cache-stability-ui-check`, `changes-ui-check` and `prompt-progress-ui-check` passed. The cache check initially failed at its model-switch dialog under parallel UI execution, then passed sequentially. Published [0.14.4](https://github.com/nikunjsingh93/JoltDesk/releases/tag/v0.14.4) from commit `bab0c86`, with `JoltDesk-0.14.4-win-arm64.zip` (SHA-256 `d3c3444448be6292633a69ae6701d6e414461fe568ff62bd1e164a1481ece8f9`); GitHub reports the same asset digest and the packaged app started with an isolated profile. The user confirmed browser control worked. Next: investigate the repeated screenshot prompt processing only if requested.

## Unsloth loading indicator (November 12, 2026)

During a pending request for an identified Unsloth Studio model, JoltDesk polls `/api/inference/status` and shows “Loading model…” when its `loading` list contains that model. It falls back to the existing request label when status is unavailable, and prompt progress or streamed output takes precedence. Added unit coverage and expanded `prompt-progress-ui-check` with an isolated mock load followed by prompt processing. `npm test` passed 47 tests with one existing skip; `prompt-progress-ui-check` and `ui-check` passed. This has not been verified against the user’s live Studio version; older Studio versions can omit or fail to report the loading state. Next: verify the behavior against that Studio and rebuild a test zip if requested.

## Attachment paths (November 12, 2026)

Desktop attachments now carry their Electron file path. `attachments.mjs` verifies size and SHA-256 before using it; attachments without a verified original are saved per chat under the working folder and archived on deletion. The model receives the path and inline text or image. The composer labels the source folder or saved copy. Browser-mode and in-memory images use copies. Existing permission and checkpoint flows are unchanged.

Verification: `npm test` passed 46 tests with one existing skip. `files-web-ui-check`, `ui-check`, and `changes-ui-check` passed. The files/web check exercises a real selected file and an in-memory pasted image through the model request; `test/attachments.test.mjs` covers original verification, sanitized copies, and per-chat archival. The Electron checks and full suite required execution outside the sandbox to start local processes. Next: test Explorer clipboard paste and Chrome Copy image manually in the packaged desktop app.

## Current state

The latest desktop release is 0.17.1 (Windows ARM64, zip only). `main` also has JoltDesk Web (hosted mode, live server browser, installable app). The desktop app does not load the hosted files. JoltDesk Web is deployed from source with Docker; see `docs/WEB.md`.

## Recently completed

- 0.14.3 also fixes screenshots while JoltDesk is hidden or minimized, which happened in the user's koi-pond chat. It shows screenshot images in the chat instead of an empty box, and keeps the context meter from dropping to zero between agent steps.
- Lean prompt (released in 0.14.3): Pi documentation pointers are removed, built-in and browser tool descriptions shortened, and declared tools grow per chat (a new Chat-only chat sends none). That is about 1,130 fewer fixed tokens with all tools, or about 3,000 fewer for a new Chat-only chat. The user asked for this after a 13K-token first message, which was about 6.6K of attached HTML plus about 3.8K of fixed instructions and tools. Also fixed a Terminal tab race where a command started during the tab's snapshot load disappeared.
- Prompt-cache stability for local models: a fixed tool list and system prompt, a permission note at the tail, and enforcement at call time. Added a warning before switching a long chat to another local model, with the measured prompt speed. The user asked for both after a 14-minute full reprocess. Released in 0.14.2.
- 0.14.1: fixed a repeated full prompt reprocess. A model whose limit was unconfirmed went to the engine with a 32,768 guess, so the engine auto-compacted a ~33K chat, at 90% of the window, and resent everything. This is from the user's Ornith chat `2d7a68b0`. Unconfirmed windows now go to the engine as 131,072, and real overflows use the engine's overflow recovery. Releases are now the zip only: the portable exe and installer assets were removed from the 0.14.0 release at the user's request.
- Startup speed: the window no longer waits for API discovery, because saved models are used and the API is refreshed in the background. Added an installer build next to the portable. The user reported 5–10 s starts and a black window. The portable launcher alone measured 27 s here, and the unpacked app about 1 s.
- 0.14.0: added agent browser actions (`browser_click`, `browser_type`, `browser_press`, `browser_scroll`, `browser_screenshot`, and numbered elements in `browser_read`/`browser_open`), with approval once per chat and a password-field refusal. `browser_open` now opens localhost and local files, with file permission. This responds to the user's Amazon search and koi-pond requests, where the model could not interact with a page or view its own HTML file. Unsloth Studio context now comes from `/v1/status`. The user's Zenbook Ornith model has a 128K context but showed ~32K. Unknown limits are hidden. Edit-tool arguments stream as readable lines. Added a prompt-processing percent while waiting, an Unsloth context check during processing (not only after the reply), and a version label next to the sidebar title. Image attachments were silently refused for Unsloth models, because all were saved as text-only, including Qwen3-VL. Unsloth vision is now detected, and a text-only model gives a clear message that keeps the draft.
- Fixed: chats whose API was offline, such as a stopped Unsloth server, or whose saved API had been removed, could not be opened. They now open with their history and a notice, and picking a working model continues them. The rebuilt asset replaced the original in the 0.13.0 release, but the `v0.13.0` tag still points to `ccd3c77`. The fix is commit `bef9011` on main. Moving a published tag needs a force push, which was not done without the user's approval.
- Added **Skills** (Agent Skills format). Settings → Skills manages personal skills (new from a template, import a folder, open, on/off, remove to trash). The Files tab lists the chat's skills and has a per-project "Use project skills" opt-in for `.agents/skills`, `.claude/skills`, and `.pi/skills`. Typing `/` in the composer suggests active skills, and Enter or Tab completes `/skill:name`. The engine gets `--skill` per active skill while discovery stays off.
- Test reliability: each UI check now uses its own Electron profile, and startup buttons are disabled until the app is ready. This removed the intermittent drag-resize and Settings-click failures.
- Added **Remove project** to a new ⋯ menu on each project row. A confirmation shows the folder and the number of chats. Chats are archived to trash through the shared `archiveChat()`, and the folder is not touched. Removal is refused while a chat in the project is running. Released 0.12.0.
- Verified that Pi-Bolt already loads project AGENTS.md/CLAUDE.md, including from parent folders. Added an Instructions list to the Files tab with Open and ＋ Create AGENTS.md, and Settings → Personal instructions, written to each chat's agent folder.
- Added a **Terminal** tab. Your commands run in the chat's folder with live output, Stop, stdin, `cd`, history, and Clear. The agent's bash and PowerShell commands are mirrored live, and Stop on one aborts the reply. A badge counts running commands. Panel tabs wrap to two rows at narrow widths.
- Added a **Git** tab (Files | Changes | Git | Browser) for a project chat's repository. It shows the branch, ahead/behind, changed files with checkboxes and diffs against HEAD, and recent commits. **✨ Write message** asks the chat's model through a separate one-shot engine process. Commit includes only the ticked files and waits for the agent to finish. Push or Publish sets the upstream when it is missing. Untracked files show U and conflicts show !. `diff.mjs` now also exports `diffView`, which the Changes and Git tabs share.
- Added a **Changes** tab to the side panel (Files | Changes | Browser). Each request that used `write` or `edit` is listed with its files, +/− counts, and an expandable line diff. **Undo** restores the request's files, and later requests' edits to them. **Revert** restores one file. Both confirm first and confirm again for outside edits. The agent gets a hidden note on the next prompt. The tab badge counts requests that can still be undone.
- Added a built-in browser as the **Browser** tab of the right side panel, next to **Files**. It has tabs, back, forward, reload or stop, an address bar that also searches DuckDuckGo, open in the default browser, and **＋ Chat**, which attaches the page text as a Markdown attachment.
- Links in replies and Sources open in the built-in browser. Ctrl or Shift click opens the default browser.
- Added agent tools `browser_open` (public URLs only, new tab marked ϟ, waits for load and reads the rendered text) and `browser_read` (reads the active tab). Both require the chat's Web toggle and the desktop app.
- Fixed a flaky assertion in `test/files-web-ui-check.mjs`. The UI shows `new Date(mtimeMs)` but the test compared against Node's rounded `stat.mtime`.
- Released 0.11.0.
- Earlier: rename to JoltDesk, MIT license and bundled notices, opt-in live discovery check, shared agent instructions, README screenshots, and portable taskbar registration.

## Important files

- `terminal.mjs` (`createTerminals`) and the `/api/chats/:id/terminal` routes (`run`, `clear`, `:entry/input`, `:entry/stop`) send `{type:'terminal', op}` events over the chat socket. `public/terminal-panel.mjs` and `public/terminal.css` provide the tab. `server.mjs` adds `instructionFiles()` and the `/api/instructions` and `/api/chats/:id/instructions[/open|/create]` routes. `public/instructions.mjs` provides the UI.
- `git.mjs` handles status, fileChange, commit, push, and changeSummary. `server.mjs` adds `/api/chats/:id/git`, `/git/file`, `/git/commit`, `/git/push`, and `/git/message`, plus `oneShot()`. `public/git-panel.mjs` and `public/git.css` provide the Git tab.
- `checkpoints.mjs` stores per-request checkpoints under `<data>/checkpoints/<chatId>/<turnId>.json` and handles begin, snapshot, finish, list, file, restore, and remove. `server.mjs` adds `GET /api/chats/:id/checkpoints`, `GET …/:turn/file?path=`, and `POST …/:turn/restore {path?, force?}`. Restore is refused while the chat is running.
- `approval.ts` adds the snapshot in `tool_call` and the `bolt-note` command.
- `public/side-panel.mjs` owns panel tabs (`data-panel-tab` / `data-panel-view`). `public/changes-panel.mjs`, `public/diff.mjs`, and `public/changes.css` provide the Changes tab.
- `browser-pane.cjs` handles main-process tabs, layout, the IPC sender check, agent open and read, and address normalization.
- `desktop-preload.cjs` exposes `window.joltBrowser` with `command` and `onEvent`.
- `desktop.cjs` loads the preload and creates the pane. `native.browser.agent` serves the agent tools.
- `public/browser-panel.mjs`, `public/browser.css`, and the `#work-panel` markup in `public/index.html` provide the panel UI. `public/app.js` keeps a separate width for each panel mode.
- `server.mjs` routes `browser-*` kinds through `/internal/chats/:id/web`. `rpc.mjs` and `approval.ts` register the tools when `BOLT_BROWSER=1`.
- `package.json` adds the two new `.cjs` files to the build files.
- A running portable locks its own `release/*.exe`. Close it, or build a new version name, before running `npm run portable`.
- `test/browser-ui-check.mjs` checks the real `desktop.cjs` with an isolated profile and a loopback page fixture. `BOLT_BROWSER_HOME` overrides the home page.

## Verification

- Screenshots and context: `test/browser-actions-ui-check.mjs` now also covers screenshots with the Files tab showing, the window minimized, both together, and a view detached from the window. The detached case hung before the 3 s cap. `files-web-ui-check` checks that the screenshot renders as an image in the chat. `prompt-progress-ui-check` checks the meter shows the server's 1,000-token prompt while it is read. `npm test` passed 45 tests, and the ui, live-stream, cache-stability, browser, browser-actions, terminal, multiple-apis, thinking-format, parallel, unsloth-thinking, and offline-api checks passed.
- Lean prompt: `test/cache-stability-ui-check.mjs` now checks that a new chat sends no tools and no `<docs>`, that raising permissions adds `read` and `web_search` but not `write`, the compact wording, an identical prefix after lowering and raising again, a declared-but-disallowed `read` blocked, and the saved `declaredMode` `read` and `declaredWeb` true. It passed. `npm test` passed 45 tests, and the files-web, ui, unsloth-thinking, splash-thinking, live-stream, prompt-progress, multiple-apis, skills, changes, and offline-api checks passed. The terminal check failed twice from the snapshot race, then passed 3 of 3 after the fix.
- 0.14.2 release: built as a zip from commit `6e14a2e` with the verified bundled engine bolt-v1.2.1, and published as the latest release. Its asset SHA-256 is `e52ed92e64072ad6c3a827a4c373a78ca09444a593d56d84663892fd438625a7`. The changes were verified before the release, as described in the cache-stability entry below.
- Cache stability: the new `test/cache-stability-ui-check.mjs` passed. Across chat, Web, and Read modes, the tool names and system messages are identical, earlier messages are unchanged, the permission state is at the tail, a disallowed `write` is blocked with "not allowed right now" and no file is written, and the switch warning shows "about 32K tokens" and "about 15 minutes" at 37 t/s, with cancel and confirm. `npm test` passed 45 tests, and the unsloth-thinking, splash-thinking, live-stream, prompt-progress, multiple-apis, offline-api, ui, files-web, skills, terminal, and thinking-format checks passed.
- 0.14.1: `npm test` passed 44 tests with 0 failures, including the new assumed-window test in `startup-refresh.test.mjs`, which reads the chat's engine `models.json`. `unsloth-thinking.test.mjs` now expects the 131,072 fallback. The ui, prompt-progress, multiple-apis, and unsloth-thinking checks passed.
- Startup: `test/startup-refresh.test.mjs` passed. A saved API that takes 8 s still starts JoltDesk in under 4 s with saved models, then the background refresh adds the new model. `npm test` passed 44 tests, and the multiple-apis, offline-api, ui, parallel, chat-settings, project-tree, live-stream, and prompt-progress checks passed. `updater-ui-check` needs a `work/latest-release.json` fixture that is missing, and it fails the same way without these changes.
- Prompt progress and version: `node test/prompt-progress-ui-check.mjs` passed. It uses a mock Studio whose status names the model only after a request starts, and that streams `prompt_progress`. It covers the version label, no guessed limit, "Processing prompt · 43% (430 / 1,000 tokens, 120 cached)" while waiting, 128,640 shown during processing, the saved window and vision, and `return_progress` sent. `npm test` passed 43 tests, and the live-stream, unsloth-thinking, splash-thinking, multiple-apis, ui, offline-api, thinking-format, and parallel checks passed. 0.14.0 is not published yet: publishing was blocked pending the user's go-ahead.
- 0.14.0: `npm test` passed 42 tests with 0 failures, including `unsloth-context.test.mjs` and `browser-agent.test.mjs`. The new `test/browser-actions-ui-check.mjs` passed in the real desktop shell. It covers type and Enter search, the click running page JavaScript, the password and stale-element refusals, scroll, the End key, a screenshot, a local file with and without permission, and LAN and ftp blocks. `files-web-ui-check` passed through the real engine, with the approval dialog, routed actions, a screenshot image reaching the model, and all tools offered. The browser, offline-api, ui, thinking-format, live-stream, multiple-apis, unsloth-thinking, splash-thinking, and chat-settings checks passed. The user's local Unsloth server needs a key, so its `/v1/status` schema was read from its public `openapi.json` rather than queried live.
- Offline API fix: `npm test` passed 38 tests with 0 failures. The new `node test/offline-api-ui-check.mjs` passed. It uses a stoppable local OpenAI-compatible server. An offline chat opens with history, the notice, and its own model selected, and continues on OpenAI with the earlier context. A chat whose API was removed opens from the session file, with `offline.kind` `engine`, and continues elsewhere. The multiple-apis, parallel, ui, chat-settings, and project-tree checks passed. The portable was rebuilt into `release-build/`, because the user's running copy locked `release/`. The new 0.13.0 asset SHA-256 is `bbca31afff51ef9c87bd1f128418fe028dc842e4a329bca44b19ad9054cc4126`.
- 0.13.0 release: the portable was built from the tested skills commit with the verified bundled engine. At the user's request, no packaged check was run again for this build. The first 0.13.0 asset (SHA-256 `bcf1afa7…`) was replaced by the offline-API fix build.
- Skills: `npm test` passed 38 tests with 0 failures, including `skills.test.mjs`. It covers frontmatter parsing and validation, personal and opt-in project discovery, duplicate names, disabled skills, create, import (skipping `node_modules`), and remove. `node test/skills-ui-check.mjs` passed with the real engine. It covers create and import, automatic listing in Read mode, the project opt-in, turning a skill off, `/` suggestions, `/skill:deploy to staging` reaching the model with the skill body and arguments, open, and remove. A full UI run then passed all 15 runs: skills, terminal, git, changes, browser, files-web, ui, project-remove, project-tree, chat-settings, multiple-apis, and thinking-format and parallel twice each. Screenshots of the `/` menu, the Files tab skills, and Settings → Skills were checked. Nothing is packaged or tested by hand yet.
- 0.12.0 release: `npm test` passed 35 tests with 0 failures. The new `node test/project-remove-ui-check.mjs` passed. It covers the menu, the confirmation details, cancel, the 409 refusal while a reply runs, archived chats, the untouched folder, the other project remaining, and a reload. The project-tree, ui, and terminal checks passed. In `parallel-ui-check`, the known intermittent sidebar drag step failed once, then passed 3 of 3 reruns. The ARM64 portable packaged check passed, and a packaged check of the new features passed with the app reporting 0.12.0 on arm64. The user tested the 0.12.0 test build by hand before Remove project was added. The local asset SHA-256 is `9c8b7845b4abff302fbb0c7ae31fc590124d1f08914819b9b414708539a2d87b`.
- Terminal and instructions: `npm test` passed 35 tests with 0 failures, including `terminal.test.mjs`, which covers running, `cd`, exit codes, stdin, stopping a 60-second command, agent mirroring, and ANSI and carriage-return cleanup. `node test/terminal-ui-check.mjs` passed with the real engine. It covers project and personal instructions reaching the model, an instruction change applying to an already open chat, opening and creating AGENTS.md, terminal commands, `cd`, history, Stop, live agent output, and Clear. A final sequential run passed all nine UI checks: terminal, git, changes, browser, files-web, ui, parallel, project-tree, and thinking-format. The sidebar drag step in `parallel-ui-check` failed twice intermittently, then passed five runs, including the same test order. A direct layout probe showed that resizing the sidebar works with every panel tab and width. Screenshots of the Terminal tab and the Instructions list were checked. Nothing is packaged or tested by hand yet.
- Git tab: `npm test` passed 31 tests with 0 failures, including `git.test.mjs`. It covers a missing repository, first commit, selective commits with untracked files, renames, deletions, and pushing to a new and an existing upstream. `node test/git-ui-check.mjs` passed with the real engine. It covers the non-repository message, project status, diffs, an AI commit message that leaves the conversation unchanged and includes only the selected files, a selective commit, push, and upstream tracking. The changes, browser, files-web, ui, and parallel UI checks passed again. A screenshot of the Git tab was checked. It is not yet packaged or tested by hand.
- Changes tab: `npm test` passed 28 tests with 0 failures, including the new `checkpoints.test.mjs` and `diff.test.mjs`. The real-engine `node test/changes-ui-check.mjs` passed. It covers write and edit checkpoints, diffs, file revert, undoing a request together with later ones, the hidden note reaching the model but not the chat, the outside-edit confirmation, and reload. `ui-check`, `files-web-ui-check`, `browser-ui-check`, `parallel-ui-check`, and `project-tree-ui-check` passed. A screenshot of the Changes tab was checked. It is not yet packaged or tested by hand.
- `npm test`: 21 passed, 1 skipped (the signed real-release check), 0 failed.
- `node test/browser-ui-check.mjs` passed 4 of 5 runs. The first failure came before the start-up wait was added and has not happened since. The check covers address normalization, tabs, navigation, reading script-rendered text, attachments, load errors, Files/Browser switching, chat-link opening, hiding behind dialogs, and refusing commands from other origins.
- `node test/files-web-ui-check.mjs` passed 3 of 3 runs after the mtime fix. It now also routes `browser_open` and `browser_read`.
- `parallel-ui-check`, `thinking-format-ui-check`, and `ui-check` passed.
- A captured view showed the fixture page rendering at the viewport's size.
- The user tested a packaged ARM64 build by hand with real sites, chat links, attachments, and the agent tools, and reported that everything worked.
- Release `v0.11.0`: the ARM64 portable packaged check passed. It covers the bundled engine, the update check, streaming, and tool approval. A packaged browser check also passed, with the app reporting 0.11.0 on arm64. The app, Highlight.js, and Pi-Bolt license files are in the package. The local asset SHA-256 is `768c8c61125aa7e0a02085339f9e9d818fb1b695b560b2f5222c2098747799ce`.

## Next step

User-test JoltDesk Web with a live model: page testing after a build, reasoning levels, a real phone and the installed app. Also user-test steering, and held keys on a game, with a live model. Step 3 of JoltDesk Web (Android SDK in the container) needs the user's go-ahead.

Release process: `npm version <x> --no-git-tag-version`, commit, push, `node verify-bundle.mjs`, then `npx electron-builder --win zip --arm64 --config.directories.output=release-dist` in the background (the zip step takes several minutes). Publish with `gh release create v<x> release-dist/JoltDesk-<x>-win-arm64.zip`. Publish only when the user asks. The safety check blocks releases they did not request.

## Open work

Desktop app:

- Release a desktop version with Pi-Bolt 1.6.0 bundled, and run the packaged checks on it.
- The agent cannot click a point on a canvas, only numbered elements.
- `chat-refinements-check` fails because it looks for `.send-hint`, which `look.css` hides. Update the check.
- Not yet confirmed with a live model: Continue after a reply without an answer (0.15.2), compaction progress including automatic compaction (0.15.1), MCP tools (0.14.24), and workers.
- Try the folder picker by hand on Electron 45.
- The Windows build is unsigned, and only ARM64 is released. Windows x64, macOS and Linux builds are not made or tested.
- Browser tabs are not restored after a restart.
- Undo does not cover files changed by shell commands.
- The terminal has no pseudo-terminal, so full-screen programs do not work.
- MCP: servers reached by URL are not supported, and custom environment variables are not stored encrypted.
- Tests: `chat-refinements-check` still expects the send hint hidden since 0.14.20, `updater-ui-check` needs fixtures from `test/cache-update-fixtures.mjs`, `unsloth-thinking-ui-check` is flaky, and the sidebar drag step in `parallel-ui-check` can fail.
- A verified per-reply budget for Unsloth's OpenAI-compatible API.

JoltDesk Web:

- No sound in the Browser tab: it would need an audio sink in the container and an audio stream next to the pictures.
- Slow 3D in the Browser tab: passing the server's render device into the container could help, but it shares the graphics card with model servers and gives the agent's container access to the driver. Ask first.
- Previews open on their own port, so behind HTTPS they need a second proxy host and `JOLT_PREVIEW_URL`.

Keep platform claims limited to verified releases.
