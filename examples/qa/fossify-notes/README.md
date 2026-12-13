# Fossify Notes 1.7.0

Download the official Fossify release and verify its SHA-256 from the repository root.

```sh
mkdir -p artifacts
curl -fL https://github.com/FossifyOrg/Notes/releases/download/1.7.0/notes-13-foss-release.apk -o artifacts/notes.apk
echo '5a56e0e39cc488e1f3b947d3801006d3b7450ec73c67f03195c64c5fd3b6bced  artifacts/notes.apk' | shasum -a 256 -c -
export ANDROID_HOME="$HOME/Library/Android/sdk"
export ANDROID_SERIAL=emulator-5584
export QA_DISPOSABLE_EMULATOR="$ANDROID_SERIAL"
export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$PATH" # apkanalyzer
"$ANDROID_HOME/emulator/emulator" -avd Pixel_8 -port 5584 -no-snapshot -no-audio &
```

Register app.json and edit-note.json for android-emulator. Use a disposable AVD because each run clears Notes data. The case checks the typed text before force-stop and editor visibility after relaunch. It does not assume an unsaved draft survives.
