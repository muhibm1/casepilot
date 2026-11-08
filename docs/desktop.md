# CasePilot desktop

An app around the same core as the command line: a case queue, the agent's draft and proposed writes, an Approve / Reject step that asks for a person's name, the audit trail, and settings. On first run it works on the sample data (Meridian Fleet) with a scripted model, so it needs no key, no network and no terminal.

## Install from the dmg

1. Open `CasePilot-<version>-arm64.dmg` and drag CasePilot to Applications.
2. The build is not signed. The first time, on current macOS open System Settings, Privacy & Security, and choose Open Anyway; or run `xattr -dr com.apple.quarantine /Applications/CasePilot.app` once.

## First run

The app starts the core in the background and shows the queue. A banner reads "Sample data: Meridian Fleet, scripted model, nothing leaves this computer". Pick a case, run the agent, read the triage and the drafted reply, then approve or reject each proposed write. Writes the policy refused are listed with the rule that stopped them; they cannot be approved. Approve and Reject each open a native confirmation naming the case, the write and you, so the page alone cannot decide. Nothing changes in the sample org until you confirm, and the change is recorded in the case's audit trail.

## Switching to a real org

The app reads its connection from environment variables, or from one optional file, `casepilot.config.json`, in the data folder:

```json
{ "salesforce": "rest", "env": { "SF_LOGIN_URL": "https://login.salesforce.com", "SF_CLIENT_ID": "...", "SF_CLIENT_SECRET": "..." } }
```

Real environment variables win over the file. Use the integration user described in `docs/admin-guide.md` and run `casepilot check-org` first. Restart the app after editing the file. The banner changes when the app is connected to an org. The model route stays "scripted" in this version; the settings screen shows it read-only.

## Where data lives

In the data folder: `proposals/`, `audit/`, `runs/`, the sample org's state in `fixture-org.json`, and the optional config file. The default is the app's own folder (`~/Library/Application Support/casepilot-desktop`). Settings has a button to choose another folder; the app restarts the core there. Deleting the folder resets the sample data.

## How it is built

The window never sees the access token. The main process starts `dist/cli.js serve` with the app's own binary running as plain Node (`ELECTRON_RUN_AS_NODE=1`), reads the port and token from the one JSON line it prints, waits for `/health`, and relays the page's requests over IPC for an allowlist of routes. The page runs with context isolation, no Node integration, a sandbox and a content policy that allows no network requests. The core itself has no Electron code: `casepilot serve [--port n]` is a local HTTP API on 127.0.0.1 with a random token and a Host check, the same locks as `casepilot review`.

## What has been verified

- The core API: automated tests for health, the token and Host checks, run then approve, the name requirement, refused writes never approvable, read-only settings, and the core exiting when its parent closes stdin.
- The shell: it compiles, the dmg builds, and `electron . --smoke` (also the packaged binary) starts the core, checks `/health` and the token rule, and exits 0. The core child is gone after the app quits.
- Not yet done: a person has not looked at the windows, and the data folder switch and the confirmation dialogs have not been tried by hand.

## Build the dmg from source

```
cd desktop
npm ci
CSC_IDENTITY_AUTO_DISCOVERY=false npm run dist
```

`npm start`, `npm run smoke` and `npm run dist` build the core in the repository root first when `dist/cli.js` is missing (installing its dependencies if needed), so a fresh checkout needs no separate root build. The dmg lands in `desktop/dist/`. `npm run dist` builds the shell, installs the core's production dependencies from its lockfile into `desktop/stage/`, and packs `dist/`, `fixtures/`, `policy/` and those modules next to the app. `npm run smoke` starts the core without a window, checks `/health` and the token rule, and exits 0.
