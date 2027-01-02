# Ledger for Android

An Android app that shows the live site, made with [Capacitor](https://capacitorjs.com). A change to the site reaches it without a new version. It only has to be built and installed again when something in this folder changes.

The address of the site is in `capacitor.config.json` and `www/offline.html`. `www/phone.js` runs on the site inside the app, and asks `PhonePlugin.java` for what a site cannot do on a phone:

- the back button closes an open form before it leaves the screen
- an exported file is saved where the person chooses
- the bars of the phone follow Ledger's own light and dark setting
- after half an hour away, the newest version of the site is loaded

The `Android app` workflow builds `app-release.apk` and keeps it as `ledger-android` on its page. On a pull request it also clicks through the app on an emulator, with `tests/app.spec.ts`.

## The signing key

A phone only installs an update that is signed with the same key as the app it has. The workflow takes the key from two Actions secrets: `ANDROID_KEY_BASE64`, a PKCS12 file with a key named `ledger`, and `ANDROID_KEY_PASSWORD`. Keep a copy of both somewhere safe, because GitHub does not show them again and a lost key cannot be replaced. Never put them in this repository. Without them the app is signed with a key made for that run, and has to be removed before another one can be installed.

## Building it on a computer

This needs Node 24, Java 21 and the Android SDK.

```
npm ci
npm run sync
cd android && ./gradlew assembleDebug
```
