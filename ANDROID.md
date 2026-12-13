# Huerta Demo · Android
Snapshot fb0ec5c. Synthetic data only. Requires Node 26, pnpm 12, Android SDK 36, Java and a disposable emulator. Use an empty folder. No production services or credentials.
1. Run `pnpm install --frozen-lockfile`.
2. Run `pnpm api` and leave it running on port 4179.
3. In a second terminal run `EXPO_PUBLIC_API_URL=http://127.0.0.1:4179 pnpm start` for Metro on port 8081.
4. In a third terminal with only the test emulator connected, run `adb reverse tcp:4179 tcp:4179` and `adb reverse tcp:8081 tcp:8081`. Run `pnpm exec expo run:android --no-bundler --device` and select that emulator. Open the development server at http://127.0.0.1:8081 if prompted.
5. As Malena, choose Reservar sala, Sala Patio, confirm, return to Hoy, open the booking and cancel. Check credits 9 to 7 to 9. Stop Metro and API and remove the two reverse mappings after testing.
This handoff is a source snapshot. End-to-end native Android QA is still pending.
