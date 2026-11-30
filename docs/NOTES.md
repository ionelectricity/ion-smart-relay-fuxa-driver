# Notes: version 2.0.0 (November 2026)

Work notes of the November marathon (sub-agent "fuxa" of the thread "pip-npm-drivers"). Branch `marathon/pip-npm-drivers`; the user-facing description is the [README](../README.md). Built on ion-lan 0.2.0 from the ion-lan branch of the same name (its `docs/CHANGELOG.md`), tested at ion-lan `ae3e533`.

## Status

| Part | State |
|---|---|
| Codename-free names: files, device, scripts, ids, README, `add-scripts.js` | Done (47e74c8); the banned-word scan finds nothing; a stray `.DS_Store` removed (f582d79) |
| Scripts and device on ion-lan 0.2.0: channel tags, group tags, control by group, release | Done (2debd27), tested against the simulator |
| Real FUXA 1.3.5 end to end (`test/e2e-real-fuxa.test.js`) | Done (292aa6b), passes |
| README, these notes, a test over HTTPS with passcode and mTLS | Done (fa1117c) |
| Fixes from a behavioural review | Done (9f316f5), with tests |

## What changed from the files on main

- **Tags per channel** (`Channel_1.` to `Channel_4.`, were `Line_1.` to `Line_4.`): the measurements, `Relay` (the channel's relay, bit 0 of its relay byte), the new `Group` and `Frequency`, the PQI tags, and the spectrum as `FFT_V` and `FFT_I` (were `FFT.Line_N_V`). `Manual` is gone (channels have no mode in 0.2.0).
- **Tags per relay group** (`Group_1.` to `Group_4.`): `Exists`, `Name` ("Group 1: channels 1, 2, 3"), `Channels`, `Relay`, `Pending`, `Mode`, `ModeCause`, `ModePending`, `Locked`, `Switchable`. A FUXA device's tags are fixed in the file and the scripts can't add or remove tags, so all four groups have tags; a group without channels has `Exists` false and empty values, and a view can hide it. When an installer regroups, the tags follow at the next reading and FUXA's console output gets one line (`console.log`; FUXA drops a scheduled script's return value, and its own log file only takes its logger's lines).
- **`Device.Online`, `Device.Stale`, `Device.Status`, `Device.LastCommand`**: whether the telemetry script reads the relay and why not (also a package that can't be loaded or is older than 0.2.0), and the control script's last answer after the time, because FUXA's client ignores what a script returns.
- **Control script**: parameters `group` (1 to 4, or `all`, which is ion-lan's "no groups") and `command` (`on`, `off`, `schedule`, `manual_override`, `managed`, `release`; `true`/`false` also mean on/off; quotes, case, spaces and dashes don't matter). It reads the groups first and refuses, sending nothing, with FUXA-worded texts: a group that doesn't exist; a locked group (except for `release`); a group whose mode is changing (for on/off, and for a mode other than the one under way, which the relay would refuse with 409); on/off outside `manual_override` and `schedule_override`; on/off while an earlier command still moves the group the other way (ion-lan would wait for it, and give up without sending). ion-lan checks again, and its errors come back as `Control Error: …`. Timeouts get separate texts for a switch, a mode change and a command ion-lan never sent.
- **Control runs queue per relay** (a promise chain in `global.ionLanControl`): FUXA's client starts all of a widget's Run Script events at once, so a button with `manual_override` and `on` had its second run checked before the first was done.
- **Only `release` releases a lock**, as in the Node-RED nodes: `manual_override` on a locked group is refused, although ion-lan and the firmware take it as the release, so that a mode button can't clear a protection trip. `release` is `setMode(MANUAL_OVERRIDE, locked groups)`; with `all`, only the locked ones.
- **Gone**: `lineIndex`, `cmdType`, `state`, the three-phase rule, `relay.variant()`, `TimetableModeError`.
- **Sources**: the scripts' code is in `src/scripts/` (readable diffs instead of escaped JSON), the tags in `src/device.js`; `build.js` writes both import files, compiles each script as FUXA would (an async function body) and keeps the device file one tag per line. `npm test` runs `node build.js --check` first. The three scripts share `shared.js`; telemetry and control also share `reading.js` (`writeReading()`). Each script starts with `const BUILD`, the version and a hash of `src/scripts/`.
- **Events script**: the tag names, `console.log` in place of `console.error` (in a run from FUXA's script editor, FUXA replaces `console` with an object that only has `log`), and its monitor carries `${DEVICE} ${BUILD}`: FUXA keeps globals when it reloads scripts, so before, a monitor started by earlier scripts went on copying events with their code and tags after an update with `add-scripts.js`.

FUXA facts behind this, read in FUXA 1.3.5's installed sources (`runtime/scripts/msm.js`, `runtime/scripts/index.js`, `runtime/devices/index.js`, `api/scripts/index.js`, `api/command/index.js`, the client bundle) and checked in the real FUXA:

- A view's Run Script action posts `{params: {script, toLogEvent}}` to `/api/runscript`, the script carrying the event's parameter values as typed in the editor (text). The server passes a parameter whose value is null as the parameter object itself, so the control script reads objects as "empty". The client starts every event of a widget in one loop, without waiting.
- The editor's Test panel posts the script's code with `test: true`; FUXA compiles it into a module of its own, with `var console = { log }`, and returns the result.
- For an HTML select widget, FUXA fills the event's empty value parameters with the selected option's value, but the options' values are the numeric `min` of the widget's ranges. So a select can't pass `manual_override`; the README uses one button per mode (SPEC §5's "select of the three commandable modes" becomes three buttons).
- `GET /api/getTagValue?ids=[...]` reads tags from outside (the end-to-end test uses it); with security off every request is an admin's, from any host, as FUXA listens on all interfaces by default (the README's "Who can switch the relay").
- Tags are found by id across the whole project, so one project holds one relay (the README says so).

## How to test

ion-lan comes from a separate clone of its branch, never from the ion-lan agent's working copy:

```bash
git clone -b marathon/pip-npm-drivers https://github.com/ion-intelligent-electricity/ion-lan.git ../ion-lan-fuxa
(cd ../ion-lan-fuxa/js && npm ci && npm run build && npm pack)
python3 -m venv .venv && .venv/bin/pip install cryptography   # certificates for the HTTPS test, where openssl is missing
PYTHON=.venv/bin/python ION_LAN_SIMULATOR=../ion-lan-fuxa/simulator/ion_sim.py npm test
# the real FUXA:
mkdir -p ../fuxa-real && (cd ../fuxa-real && npm init -y && npm install @frangoteam/fuxa@1.3.5 ../ion-lan-fuxa/js/ionelectricity-lan-0.2.0.tgz)
FUXA_DIR=../fuxa-real/node_modules/@frangoteam/fuxa PYTHON=.venv/bin/python ION_LAN_SIMULATOR=../ion-lan-fuxa/simulator/ion_sim.py npm test
```

`npm ci` keeps ion-lan's lockfile as it is (`npm install` rewrites its licence field, which then blocks `git pull`). This sandbox has no `openssl` command, so the HTTPS test needs the venv (`.venv/` is gitignored); without it, that test is skipped.

Last run (2026-11-30, Node 22.23.4, Python 3.11.15, FUXA 1.3.5 from npm, ion-lan 0.2.0 at ae3e533): all 36 pass in about 60 s (the files run in parallel): 28 tests, and the real-FUXA test's 8 steps.

| File | Tests | Result |
|---|---|---|
| `test/scripts.test.js` | 18, against the simulator (the HTTPS one with the venv's Python) | pass |
| `test/add-scripts.test.js` | 6 | pass |
| `test/build.test.js` | 3 | pass |
| `test/e2e-real-fuxa.test.js` | 1, in 8 steps, about 35 s; switching off took 4.0 s with the pause after the mode change; the relay got only `POST /api/readInfo`, `POST /api/readFile`, `GET /api/relays/groups`, `GET`/`PATCH /api/relays` and `GET`/`PATCH /api/relays/modes` | pass |

A behavioural review of the branch at fa1117c (scratch, not committed) found ten issues: a package that can't be loaded left `Device.Status` empty; an events monitor of earlier scripts survived an update; two runs of the control script close together refused the second; a timeout text claimed a command was kept when none was sent; no security note; refusals invisible in views; "sends nothing while the mode is changing" held only for on/off; the regroup line isn't in FUXA's log file; three wording points; test gaps. 9f316f5 and the docs commit after it fixed all of them, each with a test (the mutation of the queue fails its test). Left as it is: the README's "within a minute" for a channel moved between two groups that both stay is ion-lan's group-map cache (its README says the same), not tested here, as it takes a minute.

Not tested: a real relay (none in the sandbox); FUXA in Docker; FUXA's editor and views in a browser (the end-to-end test sends what the client's Run Script action and the Test panel send, read from the client bundle); the order of a two-event button's runs when the browser sends them over two connections; `schedule_override` (a group gets there only through another client's command on firmware built for it; ion-lan's tests cover it); FUXA's security on, with users and script permissions; FUXA versions other than 1.3.5; Node.js other than 22.

## Open for Gustavo

- **Only `release` releases a lock.** The control script refuses `manual_override` for a locked group, which ion-lan and the firmware would take as the release. The conservative choice, the same as the Node-RED nodes; say if a mode button should release too.
- **Who may run the control script.** The scripts file keeps `permission: 255`, every user group (a script made in FUXA's editor has no restriction either), and the README tells installers to turn FUXA's security on and narrow the control script's permission. Shipping it narrower would make the buttons fail for operators until an administrator changes it; say if you prefer that.
- **Switch commands for `managed` groups.** Refused before sending, as ion-lan and the app do, although the firmware takes them (an override of demand management). It would need ion-lan to allow it first.
- **One relay per FUXA project.** Tag ids are fixed in the device file, FUXA looks tags up by id across the project, and the scripts find tags by the device's name. A second relay would need a second copy of the files with other ids and another device name in the scripts; a build option could make that if installers need it.
- **A select widget for the mode.** FUXA's select passes numbers, so the README uses buttons. A select could work if the control script took mode numbers (say 0 schedule, 1 manual override, 2 managed); left out as less clear.
- **Repository name and links.** The README links ion-lan's docs at `github.com/ionelectricity/ion-lan`, where its package.json says it will live; the install steps clone `ion-intelligent-electricity/ion-lan` (private) on its marathon branch.
- From October and still open: the Docker steps (`TODO(sampaio96)`), where installers get the CA file and client certificates, the scale of the harmonics.
