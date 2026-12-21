# JoltDesk Web

JoltDesk in a browser, running in Docker on your own server. It uses the same server and interface code as the desktop app. Use it on a home network or VPN. Do not open it to the internet.

## Set up

1. Copy the repository to the server. In its folder, create the two folders that the container may use: `mkdir -p data projects`.
2. Copy `.env.example` to `.env` and set `JOLT_HOSTS` to the addresses you will open, and `JOLT_BIND` to the address to listen on.
3. Build the image: `docker compose build`.
4. Set your username and password, then start: `docker compose run --rm joltdesk node set-login.mjs && docker compose up -d`.
5. Open `http://<server>:4317`, log in, and add your model API in Settings.

To change the password, run step 4 again with `docker compose up -d --force-recreate` at the end. Enter the current password when asked, or the saved API keys are removed. To update, replace the source, run `docker compose build` and `docker compose up -d`.

## HTTPS

Over plain HTTP the password crosses your network unencrypted, and browsers do not offer to install the app. To use HTTPS with Nginx Proxy Manager, add a proxy host for port 4317 with **Websockets Support** on, limit it to your home network with an access list, and add its name to `JOLT_HOSTS`. Previews open on port 4318 over HTTP. To proxy them too, use a second host name and set `JOLT_PREVIEW_URL`.

If you get "This address is not in JOLT_HOSTS", add the name to `JOLT_HOSTS` in `.env` and run `docker compose up -d`.

## Install as an app

Open the HTTPS address, then:

- Chrome or Edge on a computer or Android: **Install app** in the JoltDesk sidebar or in the browser's menu.
- iPhone or iPad: in Safari, **Share → Add to Home Screen**.

The app needs the server. Without a connection it shows a "Can’t reach JoltDesk" page. Nothing else is stored on the device.

## What to know

- There is one account. Five wrong passwords from an address block it for up to 15 minutes. Behind a proxy all devices share that count.
- API keys are encrypted with a key that only your password unlocks. After a container restart everyone logs in again, and the keys stay locked until then.
- The agent can run any command inside the container. It can read the projects and data folders, the API key of the model it is using, and other devices on your network. It cannot reach Docker or other folders on the server.
- Work continues when you close the tab. A container restart stops running replies.
- Previews run on a separate port and see only their own project. A page must be in a project folder. Development servers are not published.

## Browser tab and web search

The Browser tab shows a Chromium that runs in the container. Its picture is streamed to your device, and your mouse, touch and keyboard go back to it. On a phone, use the ⌨ button to type. The agent uses the same browser, with the same tools and approvals as in the desktop app. After it builds a web page or game, it is told to open the page, check the console and a screenshot, and try the controls.

- Pages load from the server, so `localhost` in the Browser tab is the container. This is how to open a development server that the agent started.
- All devices share the same tabs. The page takes the size of the device that opened the tab last.
- Chromium starts when it is first needed and stops after 15 minutes without use. There is no graphics card, so 3D pages are slow. There is no sound, and it does not download files.
- Sites you sign in to stay signed in, in `data/browser-profile`. The agent can use those sign-ins, so do not sign in to accounts that matter.
- Chromium runs pages in its own sandbox. Docker normally blocks what that needs, so `compose.yaml` uses `seccomp.json`: close to Docker's rules, plus `clone`, `unshare` and `chroot`. Keep the file next to `compose.yaml`.

## Build React and Android apps

Node.js, npm, Python and git are included, so the agent can create and build React, Vite and similar projects. Vite's build output needs a server: ask the agent to start one, and open its `localhost` address in the Browser tab.

Android build tools are optional and add about 1.1 GB to the image. Google requires you to accept the [Android SDK licence](https://developer.android.com/studio/terms). If you accept it, set `JOLT_ANDROID=accept-license` in `.env`, then run `docker compose build` and `docker compose up -d`. This adds JDK 21, Gradle and the Android SDK.

- Ask the agent for a debug APK. Get it with **Download** beside the file, or with the **Files** button, then open it on your phone. Android asks you to allow installing from that app.
- A debug APK is for your own devices. Google Play needs a release build signed with your own key.
- There is no emulator, so the agent can build an app but cannot run it. There is no NDK for C++ code.
- npm and Gradle downloads are kept in `data/cache`. You can delete that folder while JoltDesk is stopped.
