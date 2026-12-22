# InstaBox

InstaBox rents cloud machines by the second. Shiply can book two kinds from it:
a Linux VM and an Android phone. No live InstaBox machine has been tested yet.
The adapter (`src/instabox.ts`) is tested against a fake API only.

## Set up

1. Make an InstaBox workspace used only for Shiply (see Isolation).
2. Create an API key there with the scopes `machines:read`, `machines:write` and
   `machines:delete`.
3. Set `INSTABOX_API_KEY` in the server's deploy environment and redeploy.

To turn it off, remove `INSTABOX_API_KEY` and redeploy. Release open leases
first: without the key Shiply cannot check or delete their machines. InstaBox
still deletes them by itself (see Cleanup).

## What it can do

|                | Linux (`linux`, `vm`)                      | Android (`android`, `container`, `phone`)                                           |
| -------------- | ------------------------------------------ | ----------------------------------------------------------------------------------- |
| Commands       | on the VM, up to 180 seconds               | inside Android (`adb shell`)                                                        |
| Files          | simple names in `/data/home`, up to 80 KiB | simple names in `/data/local/tmp`                                                   |
| Screenshot     | 1280 x 800 desktop                         | phone screen                                                                        |
| Apps and input | no                                         | install, launch, open a link, read the screen text, tap, drag, scroll, keys, typing |

A booking lasts 1 to 15 minutes.

## Android limits

- It is Android 14 in a container, x86_64 only. An app that ships only ARM code
  is refused before it is installed.
- No Google Play and no Google services. Sign-in, maps or push that need them do
  not fully work.
- Graphics are drawn in software, so games and heavy 3D are slow.
- No screen recording.
- Typing takes printable ASCII only. Key names are limited, with no modifiers.
- Downloading an app takes an `https` link and at most 200 MB.

To get this Android for an emulator request, the caller must say what the app
needs: `android: {nativeAbis, playServices}`. `nativeAbis` lists the folders
under `lib/` in the APK, empty if there are none.

## Price

Checked 2026-12-22.

- The default size, 4 vCPU and 8 GiB, is $0.034 an hour, billed per second only
  while running.
- The Pro plan is $20 a month and comes with $20 of credits. The fee is not
  counted per task.
- Past the plan's included starts, an extra start can cost $0.05, only if
  the workspace allows extra starts. The 10-cent reservation covers it, the
  expected cost does not.
- Egress (data sent to the internet) beyond the plan is $0.02 per GiB.

The cost Shiply shows after a task is vCPU and memory time at list price,
rounded up to a whole cent. It leaves out egress and disk. On a free workspace
it shows 0.

## Cleanup

Shiply deletes the machine on release and counts it gone only when InstaBox
answers "not found". Every machine is also created with `deleteAfterSeconds` set
to the booked time plus 5 minutes, so it goes away even if Shiply does not.
Shiply only deletes machines that carry its own `shiply-allocation` label.

## Isolation

- Each booking is a new machine with no vault and no secrets.
- A paid workspace gives every machine one shared folder, `/insta_volume` (old
  name `/insta_drive`), with no per-machine off switch. It appears a few seconds
  after the machine is ready.
- Shiply unmounts it after create and again before every Linux command. If it
  will not unmount, the command is refused.
- This stops one task from sharing files with another by accident. It does not
  stop a determined user: a command with `sudo` can mount the folder again. So
  Shiply needs a workspace of its own, with nothing private in that folder.

## Known limits

- Never run against a real machine. The first live test should check the Linux
  screenshot, passwordless `sudo`, the unmount, `adb` and app install.
- Command output is cut at 1 MiB per stream, and the reply says so.
- The plan limits how many machines run at once and how many start per minute,
  hour and day. A refused start books nothing.

## Official pages

- [API overview](https://instabox.sh/docs/api.md)
- [Machines](https://instabox.sh/docs/api/machines.md)
- [Android](https://instabox.sh/docs/android.md)
- [Desktop](https://instabox.sh/docs/desktop.md)
- [Pricing](https://instabox.sh/docs/pricing.md)
- [Limits](https://instabox.sh/docs/limits.md)
- [Errors](https://instabox.sh/docs/errors.md)
