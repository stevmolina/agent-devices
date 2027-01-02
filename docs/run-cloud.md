# Run Cloud

[Run Cloud](https://run.cloud) gives Shiply iPhone simulators and Android emulators. They are not physical phones.

## Set up

Set `RUN_CLOUD_API_KEY` on the server. Create a lasting key with `runcloud token create`. A key from `runcloud login` ends after 7 days. The provider is off without the key. The usual switches and limits in [deploy](deploy.md#shared-booking-limits) apply.

## What it does

| Works                                        | Does not work                                 |
| -------------------------------------------- | --------------------------------------------- |
| iPhone 17e simulator, Pixel phone emulator   | iPad, Apple Watch, tablet, foldable           |
| `install-url`, `launch`, `open-url`          | `exec`, `read`, `write`                       |
| `screen`, `inspect`, `elements`, `info`      | `record`. The whole session is already filmed |
| `tap`, `drag`, `scroll`, `type`, `press-key` |                                               |

A request for something in the right column goes to another provider that has it. Shiply picks the cheapest one that fits, see [routing](routing.md).

- Coordinates are points on iPhone and pixels on Android, as with Limrun.
- On Android, `type` pastes the exact text into the focused field. Without a focused field it fails with `NO_FOCUSED_FIELD`. Key events lost letters and rejected accents in live tests.
- On an iPhone, `type` pastes too, then checks that a field changed. The keyboard drops text while it opens, so an unseen paste is sent once more. After that it fails with `TEXT_NOT_ENTERED`.
- An iPhone app has no readable controls in its first seconds. Shiply waits up to 12 seconds, then answers `SCREEN_NOT_READY`. Safari can take longer on its first page.
- For `install-url` the server downloads the app, up to 150 MB, from a public HTTPS name. It refuses IP addresses, private networks and other ports, also after a redirect. An iPhone app must be a zipped simulator `.app`, not an IPA. Shiply deletes the copy at Run Cloud after the install.

## Booking and release

Shiply tags each device with a hash of the booking and sends the same idempotency key if a reply is lost, so one booking never makes two devices. The device ends by itself at the booked time. Release counts only after Run Cloud reports the device released. The replay is the video of the whole session. Run Cloud keeps its copy for 7 days.

## Price

2 US cents a minute, billed by the second, [checked January 2, 2027](https://run.cloud/pricing). A reservation adds one spare minute: 5 minutes hold 13 cents, including 2 seconds of start. After the release Shiply records the metered cost at list price, rounded up to a cent, even if free credit paid for it.

The rate in the code expires on April 2, 2027 UTC. Check the price and move the date, or bookings stop.

## Test

`pnpm exec tsx --test test/run-cloud.test.ts` uses the official SDK with a fake service. It books nothing.
