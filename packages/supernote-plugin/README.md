# Supernote Agent plugin

A Supernote NOTE/DOC plugin that is the device front end for the bridge's
review and request API. It uses the official Supernote plugin SDK
(`sn-plugin-lib`, React Native 0.79.2) and talks only to the configured bridge
with the device token.

## What it does

- **Reviews** toolbar button: lists `pending` and `changes_requested` reviews
  with their title, version and age. Tapping a review opens its document with
  `PluginFileAPI.openFile`. Pending reviews can be approved or sent back with an
  optional note. Approval is final, even when the document has annotations. A
  `changes_requested` review is shown read-only because the bridge only accepts
  a decision for a `pending` review; the agent's next version arrives as a new
  `pending` review.
- **Send to agent** toolbar button: sends the current page (1-based) or the
  whole notebook/document to `POST /api/v1/requests` with an optional
  instruction, then shows recent requests and their status.
- **Config button**: sets the bridge URL (default
  `https://supernote-bridge-teeny.williscloud.org`) and the device token. The
  token is masked and stored only in the plugin's private directory.

The Reviews screen always shows this rule:

> Feedback for an agent must be written as a highlight inside the document.
> Margin writing is not visible to agents.

## SDK APIs used

| Purpose                        | API                                                                                                                      |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Initialise, buttons and config | `PluginManager.init`, `registerButton`, `registerButtonListener`, `registerConfigButton`, `registerConfigButtonListener` |
| Show/close the plugin UI       | `PluginManager.showPluginView`, `closePluginView`                                                                        |
| Current file                   | `PluginCommAPI.getCurrentFilePath()`                                                                                     |
| Current page                   | `PluginCommAPI.getCurrentPageNum()`                                                                                      |
| Open a review document         | `PluginFileAPI.openFile(devicePath, -1)`                                                                                 |
| Private config directory       | `PluginManager.getPluginDirPath()`                                                                                       |
| Permissions                    | `PluginManager.hasPermission`, `requestPermission`                                                                       |

`getCurrentPageNum()` is zero-based. The bridge API is 1-based, so the plugin
sends `page + 1`. `openFile(..., -1)` keeps the file's last viewed page.

## Permissions

`PluginConfig.json` declares:

- `plugin.permission.INTERNET` — required before the first bridge request.
- `plugin.permission.FILE:READ` — required before reading the current file/page
  and opening review documents.

The plugin checks with `hasPermission` and calls `requestPermission` only when
needed. If the user picks "Allow this time only", the permission is requested
again on the next plugin session. A denial is shown with the plugin-settings
remediation.

## Path mapping

The bridge reports OPC paths. The plugin reverses the bridge's
`internal/api/paths.go` mapping before calling `openFile`:

| OPC path                 | Device path                          |
| ------------------------ | ------------------------------------ |
| `/NOTE/Note/...`         | `/storage/emulated/0/Note/...`       |
| `/DOCUMENT/Document/...` | `/storage/emulated/0/Document/...`   |
| `/NOTE/MyStyle/...`      | `/storage/emulated/0/MyStyle/...`    |
| `/INBOX/...`             | `/storage/emulated/0/INBOX/...`      |
| `/EXPORT/...`            | `/storage/emulated/0/EXPORT/...`     |
| `/SCREENSHOT/...`        | `/storage/emulated/0/Screenshot/...` |
| other `/Folder/...`      | `/storage/emulated/0/Folder/...`     |

Paths with `..`, relative paths, the storage root itself and empty paths are
rejected. The mapping is unit-tested against the same cases as the bridge's Go
tests.

## Config storage

`sn-plugin-lib` does not expose a general file read/write API. The plugin ships
a tiny Kotlin old-architecture `ReactPackage` (`SupernotePluginConfigPackage`)
that reads and writes `supernote-agent-config.json` under
`PluginManager.getPluginDirPath()`. The native module canonicalises the path and
rejects anything outside the host's `filesDir/plugins`, so it cannot become a
general filesystem write primitive. No token is written to `Note`, `Document`,
`INBOX` or any other shared-storage directory.

## Build

The plugin is Android-only. The JS bundle is pure React Native; `app.npk`
contains only the small config module. `sn-plugin-lib`'s Android/C++ project is
excluded from autolinking because PluginHost already provides its native
modules (`react-native.config.js`).

### From the flake dev shell

```sh
nix develop .#supernote-plugin
cd packages/supernote-plugin
./buildPlugin.sh
```

Output: `packages/supernote-plugin/build/outputs/supernote-plugin.snplg`.

### From the pinned builder package

```sh
nix run .#supernote-plugin -- ./dist
```

Output: `./dist/supernote-plugin.snplg`. The builder copies the tracked source
to a temporary directory, runs `npm ci`, then the template's `buildPlugin.sh`.

### Why the actual Gradle build is not a pure Nix sandbox build

`.#supernote-plugin` pins Node 22, JDK 21, Gradle, and a composed Android SDK
(platform 35, build-tools 35.0.0, NDK 27.1.12297006) from the flake. The
Android build itself still needs network access for Gradle's Maven/Google
repositories and for the npm install; React Native's Gradle plugin and Android
Gradle Plugin are not vendored in this repository. A fully sandboxed build
would require vendoring the Gradle distribution, Maven artifacts, and the npm
dependency tree. The template's `buildPlugin.sh` uses the Gradle wrapper and
`npm ci`; the builder package therefore runs that build with the pinned
toolchain instead of pretending it is a pure derivation. The npm dependency
tree is fixed by `package-lock.json`, and the Gradle wrapper is fixed at 8.13.

## Checks

From `packages/supernote-plugin` (or inside the dev shell):

```sh
npm ci
npm run lint
npm run typecheck
npm test
```

The tests cover:

- The API client against a real local HTTP fake server: auth header, review and
  request endpoints, page/notebook bodies, 401, other HTTP errors, unreachable
  bridge, invalid JSON and timeout.
- OPC-to-device path mapping, including the bridge's canonical cases and
  traversal/relative-path rejection.
- URL normalisation, config JSON round-tripping, token masking, ages/status
  labels and request sorting.

## Install and on-device test checklist

1. Copy `build/outputs/supernote-plugin.snplg` to the device's `MyStyle`
   directory.
2. Settings → Apps → Plugins → Add Plugin, select the package, install.
3. Open the plugin config button, enter the bridge URL and the device token,
   save, reopen the config, and confirm the token is masked. Restart the plugin
   and confirm the values persist.
4. In NOTE and DOC, tap **Reviews**; grant INTERNET and FILE:READ. Confirm
   pending and changes-requested reviews show title, version and age.
5. Use a review whose document is in `Note`, `Document` and `INBOX` (`/NOTE`,
   `/DOCUMENT/Document`, `/INBOX`). Tap it and confirm the correct document
   opens.
6. Approve a pending review with and without a note; confirm it leaves the
   list and the bridge records `approved`. Confirm approval is final even with
   annotations.
7. Request changes with a note; confirm `changes_requested` is recorded. Add a
   highlight in the document and confirm the agent can read it; confirm margin
   writing is not visible to the agent.
8. In NOTE and DOC, tap **Send to agent**, choose this page and send; confirm
   the bridge request has the 1-based page and the path is a device path.
   Send a whole notebook/document and confirm the request has no page.
9. Confirm recent requests and statuses update after sending, including
   claimed/done/failed.
10. Test failure paths: a wrong token gives HTTP 401 and points to Settings; an
    unreachable bridge shows a retryable error; an empty list shows the empty
    state; denying a permission shows the plugin-settings guidance.
11. Confirm the UI is high contrast, has no animation, and all primary tap
    targets are at least 56 dp.

Not verified here: a real Supernote device, the host's `openFile` view
transition, the native config module loading inside PluginHost, permission
dialogs, and the exact toolbar icon rendering. The build produces a valid
`.snplg` (bundle + `PluginConfig.json` + `app.npk` containing the config
module), but those behaviors need the checklist above on hardware.
