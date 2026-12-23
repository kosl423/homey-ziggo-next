# Ziggo Next for Homey

Control your Ziggo Mediabox Next or Next Mini from Homey Pro, and use it in your Flows. No additional bridge is required.

This is an independent community integration. It is not an official Ziggo app, and no endorsement by Ziggo or Athom is claimed.

**[Install from the Homey App Store](https://homey.app/a/nl.koos.ziggonextpoc/)** · [Homey Community topic](https://community.homey.app/t/160299) · [Report an issue](https://github.com/kosl423/homey-ziggo-next/issues)

## Kort in het Nederlands

Bedien je Ziggo Mediabox Next of Next Mini vanuit Homey Pro. Installeer de app via de [Homey App Store](https://homey.app/a/nl.koos.ziggonextpoc/). Voeg daarna je mediabox toe via **Apparaten** en meld je aan met je Ziggo-account. Vragen en ervaringen zijn welkom in het [Homey Community-topic](https://community.homey.app/t/160299).

## Features

- Turn the Mediabox on and off, and follow its on/off status when you use the original Ziggo remote.
- Remote control buttons: channel up/down, digits, navigation, OK and Back.
- Flow action **Go to channel**: select a channel by number.
- Flow action **Return to live TV**: leave an app or menu and return to the last watched TV channel. The Mediabox must already be on.
- Automatic session renewal and reconnection.
- Pairing, repair, settings and messages in English and Dutch.

## Requirements and supported models

- Homey Pro with Homey 10 or newer. Homey Cloud is not supported.
- Internet access and a Ziggo Netherlands account with at least one assigned Mediabox.

| Model | Experience |
|---|---|
| Mediabox Next Mini | Primary tested model |
| Mediabox Next | Based on reports from community users; not tested by the developer. Control works for several users, but an incorrect on/off status has also been reported. |
| Other models | Not validated |
| Accounts with more than one Mediabox | In development: add each Mediabox separately. Not yet tested with two real Mediaboxes. Not available in v0.0.41. |

## Installation

### App Store

1. Open the [Homey App Store page](https://homey.app/a/nl.koos.ziggonextpoc/) and install the app on your Homey Pro.
2. In Homey, choose **Devices → Add device → Ziggo Next → Ziggo Next Mini → Connect**.
3. Sign in with your Ziggo account. Your password is used only to sign in and is not stored.
4. Turn the Mediabox on or off once with the original Ziggo remote, so that Homey receives its status.

You do not need GitHub, Node.js or the Homey CLI to use the app.

### Test version

Testers can install the version that is currently being tested from the [Test page](https://homey.app/a/nl.koos.ziggonextpoc/test/). A test version may contain problems. Please share your findings in the [community topic](https://community.homey.app/t/160299).

## Versions

| Version | Status on 23 December 2026 | Source |
|---|---|---|
| v0.0.31 | Earlier Live version | tag `v0.0.31` |
| v0.0.39 | Earlier Live version | tag `v0.0.39` |
| v0.0.41 | **Live** in the Homey App Store | branch `main`, tag `v0.0.41` |

- **Live version:** certified by Athom and available to everyone. The `main` branch contains its source code.
- **Test version:** available through the Test page for testers.
- **Development version:** work in progress in the source code. It may not have been published anywhere.

The [App Store page](https://homey.app/a/nl.koos.ziggonextpoc/) always shows the version that is currently Live.

## Known points of attention

### Retained remote-control commands

Versions up to and including v0.0.34, including the earlier Live version v0.0.31, publish remote-control commands to the Ziggo server as *retained* MQTT messages. The server can keep the last command and deliver it again when the Mediabox reconnects. This may cause the Mediabox to turn on or off unexpectedly.

From v0.0.35, and therefore also in the current Live version v0.0.41, remote-control commands are no longer published as retained messages. This prevents the app from leaving new commands behind.

**Updating does not remove a command that was retained earlier.** If your Mediabox still turns on or off unexpectedly after updating, please report it in the [community topic](https://community.homey.app/t/160299). Mention your app version, Mediabox model and the time at which it happened.

### On/off status after a restart

After an app restart, repair or lost connection, Homey first needs a current status from the Mediabox. Until then, on/off control from Homey is not available. Turn the Mediabox on or off with the original Ziggo remote and wait for Homey to follow.

### Turning on from Eco mode

Turning the Mediabox on from Homey may fail when it is in Eco mode. Setting the Mediabox to Fast start is recommended. This is based on measurements by one user with a Mediabox Next.

### Channel selection

When the Mediabox is on, it is not always ready to receive a channel number yet. The app sends the digits but cannot confirm that the channel was actually selected. Add a delay in your Flow if necessary; no single delay works for every installation.

### Television and receiver

The app follows the Mediabox, not your television or receiver. Their behaviour depends on your equipment, HDMI-CEC settings and Flows.

### Moving from a manually installed version

The App Store version and a version installed with the Homey CLI have the same app ID, so they replace each other. **Do not remove the app or device as a routine update step.** Removing the device breaks the Flow cards that use it, even if you add the device again with the same name.

## Privacy and security

The app communicates with Ziggo's online services. Session data is stored on your Homey, and diagnostics are not sent to the developer automatically. See [PRIVACY.md](PRIVACY.md).

Never share passwords, tokens, cookies or complete device data in an issue or forum post.

## Information for developers

This section is only relevant if you want to work on the source code.

| Branch or tag | Purpose |
|---|---|
| `main` | Source code of the Live version |
| `develop` | Current test or development version |
| `vX.Y.Z` | Fixed source code of a published version |

Use Node.js 24 or newer for the development tools:

```sh
npm ci
npm test
npx --no-install homey app validate --level publish
```

`homey app install` replaces the app that is already installed on the selected Homey, including an App Store version. Check the selected Homey first, and do not use `--clean`, because that removes the app's data.

The app ID is `nl.koos.ziggonextpoc`. Release history is available in [.homeychangelog.json](.homeychangelog.json) and under [Releases](https://github.com/kosl423/homey-ziggo-next/releases). The `RELEASE-*`, `DEVELOPMENT-*`, `STATUSINITIALISATIE-*`, `STORE-PREPARATION.md` and `SECURITY-REVIEW.md` files are historical records and describe the situation on their own date.

## Licence

The source code is available under the [MIT License](LICENSE). Photographs and third-party trademarks are not automatically covered by it; see [ASSETS.md](ASSETS.md) and [NOTICE.txt](NOTICE.txt).
