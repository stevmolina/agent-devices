# Android search regression

Run from the repository root with Node 24+, pnpm, JDK 21, Android SDK and the arm64 Pixel_8 AVD. Use only a disposable emulator. Each attempt clears the installed app. The release builds use T3's behavior probe to allow automatic pairing. Do not distribute them.

```sh
export ANDROID_HOME="$HOME/Library/Android/sdk"
export JAVA_HOME=/opt/homebrew/opt/openjdk@21
export ANDROID_SERIAL=emulator-5584
export PATH="$ANDROID_HOME/platform-tools:$JAVA_HOME/bin:$PATH"
"$ANDROID_HOME/emulator/emulator" -avd Pixel_8 -port 5584 -no-snapshot -no-audio -no-window &
```

## Build

The two revisions differ only in HomeScreen.tsx. In a fresh workspace run the following once. The checkout and outputs stay under artifacts.

```sh
mkdir -p artifacts
git clone --filter=blob:none --no-checkout https://github.com/pingdotgg/t3code artifacts/prep
(
  set -e
  cd artifacts/prep
  git checkout ed985c5854f2dd856f483d4e328dd91397910af2
  pnpm --filter 't3...' --filter '@t3tools/mobile...' --filter './scripts...' install --frozen-lockfile
  export APP_VARIANT=production EXPO_PUBLIC_T3_BEHAVIOR_PROBE=1 EXPO_NO_GIT_STATUS=1 CI=1 EXPO_NO_TELEMETRY=1
  cd apps/mobile
  pnpm exec expo prebuild --clean --platform android --no-install
  cd android
  build_apk() {
    ./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a --max-workers=5
    cp app/build/outputs/apk/release/app-release.apk "../../../../$1.apk"
  }
  build_apk after
  git show ad292400a27eaeb311a69f8a4b4c5ad41b4e0ec2:apps/mobile/src/features/home/HomeScreen.tsx > ../src/features/home/HomeScreen.tsx
  build_apk before
  git restore ../src/features/home/HomeScreen.tsx
)
```

## Pair and run

Run `node examples/qa/t3code-android/fixture.mjs prepare` once before registering the case. Register both app JSON files and **artifacts/android-fixture/search-keeps-position.json**. The tracked case is a template. The generated copy includes a private six-hour pairing URL from T3's `auth pairing create`. Keep it local, along with the database and run results. Prepare again and register the new case when it expires.

The reset command restores the same unconsumed synthetic pairing grant and 60 threads before each launch. The server uses loopback port 46871, a private HOME, T3CODE_HOME and --base-dir inside artifacts/android-fixture. The app pairs through adb reverse and a t3code://connections/new link. Run attempts sequentially. The expected scroll position is specific to the device and needs verification on the emulator.
