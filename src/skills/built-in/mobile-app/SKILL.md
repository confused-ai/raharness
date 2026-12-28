---
description: Build a phone app for iPhone and Android with Expo and React Native, or one that installs from the browser. Use when the user wants a mobile app, an iOS or Android app, or to get one into a store.
metadata:
  keywords: "mobile app, phone app, iphone, ipad, ios, android, react native, expo, app store, play store, app for my phone, app on my phone, app for iphone, for my phone, apk, testflight, swift app, flutter"
---

1. Decide with the user what kind it has to be:
   - Installs from the browser (PWA): no store, no fees, one code for all. Enough for lists, trackers, forms, reading. Build it with the skill web-app, plus a manifest, icons of 192 and 512 pixels, and a service worker that shows the last data without internet.
   - Expo with React Native: for a store, or for sensors, background work, widgets, smooth lists. It needs an Expo account for builds, 99 USD a year for Apple and 25 USD once for Google; look up the current prices.
2. Write down the screens (at most five at first), how one gets from one to the next, what is saved on the phone and what on a server, and what happens without internet.
3. Start with Expo: commands here have no internet, so ask the user to run in their own terminal `npx create-expo-app@latest <name>`, and later `npx expo install <package>` for each package, which picks the version that fits. Read `package.json` for the version, and look at the documentation of exactly that version with fetch_url (`https://docs.expo.dev`): it changes often, and what you remember may be old.
4. Build:
   - TypeScript and Expo Router: the files in `app/` are the screens. Keep logic out of them, so that it can be tested.
   - Lists that can grow: FlatList or FlashList, with a stable key, never `map` in a ScrollView.
   - Animations with Reanimated, only on transform and opacity. Pictures with expo-image.
   - Safe areas on all edges, a keyboard that covers no field, text that grows with the system setting, dark mode.
   - Things to tap are at least 44 points high, with a label for screen readers and an answer that one sees at once.
   - Secrets of the user in expo-secure-store; no key of your server in the app, because everybody can read it.
   - Ask for camera, place or messages only when they are needed, say why, and work without them.
5. Each platform has its habits: the back gesture of Android, tabs below, sheets, the share menu. Follow them instead of drawing your own.
6. Check: `npx tsc --noEmit`, tests of the logic, `npx expo export` if it works offline. You cannot see the phone: ask the user to scan the code with Expo Go or to start the simulator, and give them a list of what to try, also in airplane mode and with large text. Ask for screenshots and look at them.
7. For the store: icon of 1024 pixels without transparency, screenshots, a description, a privacy page, what data is collected, a test account for the reviewers, a way to delete the account. Prepare all of it; the user sends it in.
