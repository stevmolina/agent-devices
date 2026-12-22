# Studio map

What a person comes to do, and where it lives. Four places, every old page still reachable at its old address.

| Place    | A person comes to                                                     | Pages                                                       |
| -------- | --------------------------------------------------------------------- | ----------------------------------------------------------- |
| Devices  | Start a phone, see the price and why, watch it, take control, stop it | `#live`                                                     |
| History  | Replay a recording, see the last screen, open an old task             | `#history`                                                  |
| Tests    | Check a website or an app, read a test report, open browser previews  | `#linux`, `#qa`, `#sandboxes`, `#templates`                 |
| Settings | Set once: names, costs, limits, accounts, sign out                    | `#general`, `#usage`, `#limits`, `#billing`, `#connections` |

## Shown only when needed

- "Installing your own app?" Only for Android. Not answering keeps the safe default.
- Other providers and their prices. One line says why; the list opens on request.
- Linux: Studio shows the price. Only an agent can start one.
- Mac: an agent starts it on the person's own Namespace account.
- Typing, recording and taking control: only on a running device.
- Project switch: only in Tests and Settings. Devices do not belong to a project.

## Always visible

- Before a start: expected cost, the most that can be reserved, 5 minutes and Start. Start opens a confirmation with the same cost. Only that second press books.
- While running: time left, cost, Stop.

## Words

| Before                                    | Now                                            |
| ----------------------------------------- | ---------------------------------------------- |
| Live devices, Native sessions, My devices | Devices                                        |
| Private recordings, My tasks              | History                                        |
| Sandboxes                                 | Browser previews                               |
| Linux QA                                  | Linux checks                                   |
| QA report                                 | Test report                                    |
| Plan & billing                            | Costs                                          |
| Stop and release                          | Stop                                           |
| No native code, or includes x86_64        | Any phone                                      |
| ARM only                                  | ARM phones only                                |
| Usable, not chosen: ranked lower          | Also works, costs more or starts less reliably |
| Reservation exceeds your cost limit       | Costs more                                     |

`device-flow.js` holds all booking, watching and control logic. `devices.js` and `history.js` only draw.
