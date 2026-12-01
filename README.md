# iON Smart Relay for FUXA

These files connect an iON Smart Relay to [FUXA](https://github.com/frangoteam/FUXA), the web-based SCADA and HMI software. FUXA reads the relay's measurements, the state of its relay groups and its events over your local network, and your views can switch the relay groups and set their modes. You need neither Node-RED nor an MQTT broker.

FUXA reaches the relay through the [@ionelectricity/lan](https://github.com/ionelectricity/ion-lan) package. So it works over plain HTTP or HTTPS, with the relay's passcode, and with client certificates.

The repository holds two files that you import into FUXA:

- **The device file**, `ion-smart-relay-device.json`: a FUXA device with the relay's settings and the tags that the scripts fill in.
- **The scripts file**, `ion-smart-relay-scripts.json`, with three server scripts:
  - `iON_Smart_Relay_Telemetry` reads the relay every 3 seconds;
  - `iON_Smart_Relay_Events_FFT` copies the relay's events into the tags as they happen, and reads its harmonics every 10 seconds;
  - `iON_Smart_Relay_Control` switches a relay group, sets its mode or releases it, when a view runs it.

## Relay groups

The relay measures four channels, and switches their relays in relay groups. Each channel is in one group, the channels of a group switch together, and each group has a mode, which says what drives it. An installer sets the groups up, in the iON app or on the relay's own web page; as the relay leaves the factory, each channel is a group of its own. A group exists while a channel is in it, so a relay has one to four groups, numbered 1 to 4.

| Mode | What drives the group |
|---|---|
| `schedule` | The relay's schedule. |
| `manual_override` | Commands: the only mode in which the group takes on and off. |
| `managed` | The relay's demand management, within the limits it was given. |
| `schedule_override` | A command on top of the schedule, until the schedule's next event. Only on firmware built for it. |
| `timetable` | The timetable of the relay's measuring chip. |
| `local_control` | Someone switched the group by hand on the relay's panel. The group is locked. |
| `fault` | A protection tripped. The group is locked. |
| `unknown` | A mode that the package doesn't know. |

Your views can choose the first three. The relay only reports the others.

## Requirements

- FUXA 1.3.5. The files rely on how FUXA runs server scripts and keeps tag values, so test them again after you update FUXA.
- Node.js 18 or newer for FUXA's server. FUXA's Docker image has Node.js 22.
- The package `@ionelectricity/lan`, version 0.2.0 or newer, on FUXA's server.
- A relay that FUXA's server can reach on the network.

One FUXA project reads one relay: the scripts find their tags by the device's name, and FUXA tells tags apart by their ids across the whole project.

## Install the package

FUXA compiles its server scripts in a way that keeps a plain `require()` from finding the packages in FUXA's folders. So the scripts load the package with Node.js's `createRequire()`, which looks in the `node_modules` folders of FUXA's server folder and of every folder above it. Install the package in one of these places:

- **FUXA from its source or a release download:** in the folder that holds FUXA's `server` folder. That folder gets its own `node_modules`, `package.json` and `package-lock.json`. FUXA's own package files stay as they are, so updating FUXA doesn't remove the package.

  ```bash
  npm install --prefix /path/to/FUXA @ionelectricity/lan
  ```

- **FUXA installed with npm** (`npm install -g --unsafe-perm @frangoteam/fuxa`): next to FUXA, in npm's global folder.

  ```bash
  npm install -g @ionelectricity/lan
  ```

- **FUXA in Docker:** in `/usr/src/app/FUXA`, the folder that holds FUXA's `server` folder in the image. A container keeps only its volumes when it's recreated, so build an image of your own from this `Dockerfile`:

  ```dockerfile
  FROM frangoteam/fuxa:latest
  RUN npm install --prefix /usr/src/app/FUXA --no-audit --no-fund @ionelectricity/lan
  ```

  Build it with `docker build -t fuxa-ion .`, and run `fuxa-ion` in place of `frangoteam/fuxa:latest`, with the same ports and volumes.

<!-- TODO(sampaio96): try the Docker steps with FUXA's image. -->

The package isn't on npm yet. Until it is, build it from the ion-lan repository. This makes the file `ionelectricity-lan-0.2.0.tgz` in `ion-lan/js`:

```bash
git clone -b marathon/pip-npm-drivers https://github.com/ion-intelligent-electricity/ion-lan.git
cd ion-lan/js && npm install && npm pack
```

Then give that file's path in place of `@ionelectricity/lan` in the commands above. For Docker, copy the file next to your `Dockerfile`, add the line `COPY ionelectricity-lan-0.2.0.tgz /tmp/` before the `RUN` line, and install `/tmp/ionelectricity-lan-0.2.0.tgz`. (Once ion-lan's branch is merged, leave out `-b marathon/pip-npm-drivers`.)

A script that can't load the package writes why into the tag `Device.Status`: a message that starts with "Can't load @ionelectricity/lan", or one that names the older version it found. After you install a newer version of the package, restart FUXA, because Node.js keeps the version it loaded first.

## Set up the device

The device's tags whose names start with `Config_` hold the relay's settings, as their initial values:

| Tag | Initial value |
|---|---|
| `Config_IP` | The relay's IP address, such as `192.168.1.50`. A port can follow it, as in `192.168.1.50:8080`. |
| `Config_Passcode` | The relay's 8-digit passcode, if it asks for one. |
| `Config_HTTPS` | Empty to detect: HTTPS, or plain HTTP when nothing answers on the HTTPS port. `true` for HTTPS only, `false` for plain HTTP only. |
| `Config_CA_File` | The file of the certificate authority that signed the relay's HTTPS certificate. |
| `Config_Client_Cert_File` | Your client certificate's file, for a relay that only accepts clients with a certificate. |
| `Config_Client_Key_File` | That certificate's key file. |

File paths are paths on FUXA's server. With FUXA in Docker, they are paths in the container, such as files in one of its volumes.

<!-- TODO(sampaio96): say where installers get the CA file and client certificates. -->

1. Set the settings in the device file, as each tag's `init` value. You can also change them later in FUXA, as each tag's **Init value**. FUXA's server applies a change when it loads the device again, for example when it restarts. Loading the device also sets all its other tags back to their initial values.
2. In FUXA's editor, open the **Connections settings** page, open its menu (⋮), choose **Import Connections**, and pick the device file. Don't choose **Import Connections with template**: it gives the device a new name, and the scripts find their tags by the device's name. For the same reason, keep the device's name.
3. The device appears in the **Devices list** view of that page. The devices diagram doesn't show devices of this type.

## Add the scripts

FUXA's editor can't import scripts. So this repository has a command, `add-scripts.js`, that adds them to a running FUXA through FUXA's API, the way the editor saves a script. It needs Node.js 18 or newer on the computer that runs it: FUXA's server, or any computer that reaches FUXA. Run it in this repository's folder, with FUXA's address:

```bash
node add-scripts.js http://192.168.1.10:1881
```

- Without an address, it uses `http://localhost:1881`.
- If FUXA's security is on, give it an administrator's user name and password, or a key from FUXA's **API Keys** settings:

  ```bash
  FUXA_USER=admin FUXA_PASSWORD='your password' node add-scripts.js http://192.168.1.10:1881
  FUXA_API_KEY='your key' node add-scripts.js http://192.168.1.10:1881
  ```

  In Windows' Command Prompt, set each variable first, as in `set FUXA_USER=admin`.
- For FUXA on HTTPS with a certificate that your computer doesn't trust, set `NODE_EXTRA_CA_CERTS` to the file of the certificate authority that signed it.

The command adds the three scripts, or replaces them if they're already there, and leaves the rest of the project as it is. Run it again when you download a newer version of the scripts. FUXA's server starts the scripts at once. Reload FUXA's editor in your browser, so that it shows them too.

If one script of yours both starts FUXA and runs the command, wait a few seconds between the two. Scripts that FUXA gets in its first second can't read or write tags until FUXA restarts.

## Tags

The scripts fill in the device's tags, which your views and FUXA's alarms can use. The telemetry script updates the channel, group and `Device.` tags every 3 seconds, and the control script updates the channel and group tags after each command.

### Channels

Each of the relay's four channels has these tags, named from `Channel_1.` to `Channel_4.`, as in `Channel_1.Voltage`.

| Tag | Value |
|---|---|
| `Voltage` | RMS voltage, in V |
| `Current` | RMS current, in A |
| `ActivePower` | Active power, in W. It's negative while the channel exports, for example behind a solar inverter. |
| `ApparentPower` | Apparent power, in VA |
| `PowerFactor` | -1 to 1, negative while the channel exports |
| `Frequency` | In Hz |
| `EnergyImport`, `EnergyExport` | The channel's energy counters, in Wh |
| `THD_V`, `THD_I` | Total harmonic distortion of the voltage and of the current, as a ratio: 0.05 is 5 % |
| `Relay` | `true` while the channel's relay is on, so that power flows |
| `Group` | The relay group the channel is in, 1 to 4 |
| `PQI_State` | The kind of the channel's latest power-quality event, for 2 seconds after the relay reports it: 1 for an interruption, 2 for a dip, 3 for a swell, 4 for a rapid voltage change. Otherwise 0. An alarm on this tag fires once per event. |
| `PQI_Value` | That event's voltage, in V: the residual voltage of a dip or an interruption, the peak of a swell, or the largest change of a rapid voltage change |
| `PQI_Duration` | That event's duration, in milliseconds |
| `FFT_V`, `FFT_I` | The spectrum of the channel's voltage and of its current, as a JSON list of 51 numbers: the DC component, then harmonics 1 to 50, so index 1 is the fundamental. They are magnitudes on the relay's own scale, from 0 to 1. Divide a harmonic by index 1 to get it as a share of the fundamental. |

The events script fills in the `PQI_` and `FFT_` tags; the telemetry script, the others.

### Relay groups

Each of the four possible relay groups has these tags, named from `Group_1.` to `Group_4.`, as in `Group_1.Mode`. A group that has no channels doesn't exist: its `Exists` tag is `false` and its other tags are empty, so that a view can hide it.

| Tag | Value |
|---|---|
| `Exists` | `true` while a channel is in the group |
| `Name` | The group and its channels, such as `Group 1: channels 1, 2, 3`, for a view's label |
| `Channels` | The group's channels, such as `1, 2, 3` |
| `Relay` | `true` while the group's relays are on |
| `Pending` | `on` or `off` while a command is still moving the group's relays, otherwise empty |
| `Mode` | The group's mode, as in [Relay groups](#relay-groups) |
| `ModeCause` | Why demand management acted or a protection tripped, such as `demandcontrol` or `overvoltage`. Otherwise empty. |
| `ModePending` | The mode that a mode change is still on its way to, otherwise empty |
| `Locked` | `true` while the group is locked: in `fault` or `local_control` |
| `Switchable` | `true` while the group takes on and off: in `manual_override` or `schedule_override` |

When an installer regroups the channels while FUXA runs, the tags follow at the next reading, and FUXA's server prints one line on its console output (the terminal, the service's journal or `docker logs`), such as `iON Smart Relay: the relay groups changed. Now Group 1: channels 1, 2; Group 2: channels 3, 4.` A channel moved between two groups that both stay shows in its new group within a minute.

### The relay and its events

| Tag | Value |
|---|---|
| `Device.Online` | `true` while the telemetry script reads the relay. An alarm on it tells you when FUXA loses the relay. |
| `Device.Stale` | `true` when the relay's measurements are more than 30 seconds old, which points to a fault inside the relay |
| `Device.Status` | `OK`, or why the last reading failed, such as `Error: …` or `IP not set` |
| `Device.LastCommand` | What the control script answered last, after the time on FUXA's server, such as `14:02:31 Group 1 is now off.` A view can show it, since FUXA's views don't show what a script returns. |
| `Events.LastPQI_Data` | The latest power-quality event, as JSON. Its fields include `kind`, `channel` (1 to 4), `voltage` in V, `duration` in seconds, and `start` and `time` as ISO 8601 times in UTC. The ion-lan package's [data model](https://github.com/ionelectricity/ion-lan/blob/main/docs/data-model.md#events) describes every field. |
| `Events.LastSystem_Data` | The latest other event, as JSON: relays that switched (`relay_changed`), or the relay powering up or setting its clock (`device_event`) |
| `Events.LastPQI_Index`, `Events.LastSystem_Index` | How far the events script has copied each of the relay's two event logs. When the script has to start again after an error, it carries on from there. FUXA sets them back to 0 when it restarts, and the script then copies the events from that time on. Events that the relay logged while FUXA was stopped stay in the relay's logs only. |

## Switch a relay group from a view

The control script switches a relay group, sets its mode or releases it, when a view runs it. It takes two parameters:

| Parameter | Value |
|---|---|
| `group` | The group, `1` to `4`, or `all` for every group the relay has |
| `command` | `on` or `off` to switch the group; `schedule`, `manual_override` or `managed` to set its mode; `release` to release a locked group |

The control script switches a group only in manual override (or in a schedule override, which other apps can start on firmware built for it). For example, to switch group 1 with an On and an Off button:

1. In a view, add a button. Open its settings. On its **Events** tab, add an event of the **Type** **Click**, choose the **Action** **Run Script**, and choose the control script.
2. Give the script's parameters these values: `group` `1` and `command` `manual_override`. This button gives group 1 to your commands.
3. Add an On button and an Off button the same way, with `command` `on` and `off`.
4. Add a button with `command` `schedule`, to give the group back to its schedule. One with `managed` gives it to the relay's demand management.
5. To show the group's state, bind widgets that display a value to the device's `Group_1.Relay`, `Group_1.Mode` and `Group_1.ModeCause` tags, and use `Group_1.Name` as the label. Bind one to `Device.LastCommand` too, to show what the control script did.

The control script checks the groups before it sends anything, and sends nothing when the command can't work: a group that doesn't exist; a locked group, except for `release`; `on` or `off` for a group that doesn't take them in its mode, or that an earlier command still moves the other way; a command for a group whose mode is still changing to another one.

Runs that come together, such as the two events of a button that runs the script with `manual_override` and then with `on`, run one after the other, in the order that FUXA's server gets them, which is normally the order of the events.

### A locked group

A protection that trips (`fault`) or a switch on the relay's panel (`local_control`) locks a group: its `Locked` tag is `true`. A locked group takes no command, and the control script refuses even `manual_override`, so that a mode button can't clear a protection trip by the way. Find out why the group locked, then run the control script with `command` `release`, from a button of its own. The group goes to manual override, with its relays as they are, and takes your commands again. With `group` `all`, `release` releases only the groups that are locked.

### What to expect

- A switch can take up to 10 seconds, because the control script waits until the relay reports the group's new state. After a mode change, the relay needs 3 seconds before it takes a switch command, and the script waits for those as well. A mode change also waits until the relay reports the new mode.
- A view doesn't show what the control script returns, so the script also writes it into `Device.LastCommand`. You can also run the script from FUXA's script editor, in its **Test** panel. It returns texts such as `Group 1 is now off.`, or `Group 1 (schedule) doesn't take on or off in this mode: set it to manual_override first. Nothing was sent.` A test run of the telemetry script that meets the scheduled one under way says `The last reading is still running`.
- If the relay doesn't report a switch in time, the script says so: the relay keeps the command and may still carry it out. A command that another one still held up wasn't sent at all, and the script says that instead.

### Who can switch the relay

The control script switches the relay's groups and releases their locks for anyone who can run it. With FUXA's defaults, security off and its server listening on every network interface, that is anyone who reaches FUXA's port, through FUXA's API as well as through its views. Before you add control buttons:

- turn FUXA's security on, and give the people who may switch the relay accounts of their own;
- in FUXA's list of scripts, narrow the control script's permission to them: the scripts file lets every user group run it;
- keep FUXA's port off networks you don't trust.

## Changes in version 2.0.0

Version 2.0.0 follows the relay's current firmware, which switches its relays in relay groups. The device's tags and the control script's parameters change, so views made for earlier files need new bindings.

- **Relay groups.** The tags of the four groups, `Group_1.` to `Group_4.`, hold each group's state, mode, cause and lock. The control script takes a group and a command (`on`, `off`, `schedule`, `manual_override`, `managed` or `release`) in place of `lineIndex`, `cmdType` and `state`. Locked groups and their release are new. The three-phase rule, which switched every line together, is gone: groups do that now.
- **Channels.** The `Line_1.` to `Line_4.` tags are now `Channel_1.` to `Channel_4.`, with the new tags `Frequency` and `Group`. `Manual` is gone: a group's mode is in its `Mode` tag. The spectrum tags `FFT.Line_1_V` and the like are now `Channel_1.FFT_V` and the like.
- **The relay.** The new tags `Device.Online`, `Device.Stale` and `Device.Status` say whether FUXA reads the relay, and `Device.LastCommand` what the control script did last.
- **Names.** The files, the device (now `iON Smart Relay`, id `d_ion_smart_relay`), the scripts (now `iON_Smart_Relay_Telemetry`, `iON_Smart_Relay_Events_FFT` and `iON_Smart_Relay_Control`) and the tags have new names and ids. Importing them adds a new device and new scripts: delete the earlier device and scripts in FUXA's editor first.

Version 2.0.0 also has what changed in October, after the first files, which did nothing in FUXA 1.3.5: FUXA's server didn't run devices of their type, and their scripts stopped at their first line, because FUXA's scripts can't load axios with `require()`.

- The device has the type of FUXA's own server device, whose tags FUXA's server keeps, and tags for all the relay's settings.
- The scripts reach the relay through the ion-lan package, so they work over HTTPS, with the relay's passcode and with client certificates. They need the package on FUXA's server, and no longer use axios.
- A command finishes when the relay reports the change, and the control script checks its parameters and sends nothing when one is wrong.
- The spectrum tags hold 51 values each, the DC component then harmonics 1 to 50. `Events.LastPQI_Data` and `Events.LastSystem_Data` hold the package's events as JSON, and the events script copies every event as the relay logs it.
- Views run the control script on a click. The earlier steps used a change event, which FUXA's views don't have.

## Test the files

| Test | What it checks |
|---|---|
| `test/scripts.test.js` | The three scripts against a simulated relay from the ion-lan repository, in a stand-in for FUXA's server that compiles the scripts and keeps their tags the way FUXA 1.3.5 does. Readings, groups and a regroup, switching and modes, locks and their release, refused commands that send nothing, runs that come together, a timeout, a relay that is starting or out of reach, a package that is missing or too old, HTTPS with the passcode and a client certificate, events and harmonics, and an update of the scripts while FUXA runs. Each test also checks that the scripts named only tags that the device file has, and sent the relay only the requests that the drivers may send. |
| `test/e2e-real-fuxa.test.js` | The files in a real FUXA, end to end: FUXA's server and the simulated relay on 127.0.0.1, the device imported as the editor does, the scripts added with `add-scripts.js`, then the tags, the control script run the way a view runs it (also a button with two events), the scripts run from the editor's Test panel, the events, a lock and its release, a regroup and a restart of FUXA. |
| `test/add-scripts.test.js` | The command, against a stand-in for FUXA's API. |
| `test/build.test.js` | That the two files are what `build.js` makes from `src/`. |

The tests need Node.js 18 or newer, and the simulated relay needs Python 3. Get the ion-lan repository next to this one and build its package, then run the tests in this repository's folder:

```bash
git clone -b marathon/pip-npm-drivers https://github.com/ion-intelligent-electricity/ion-lan.git ../ion-lan
(cd ../ion-lan/js && npm install && npm run build)
ION_LAN_SIMULATOR=../ion-lan/simulator/ion_sim.py npm test
```

Without `ION_LAN_SIMULATOR`, the tests of the scripts are skipped. The test over HTTPS makes throwaway certificates with the ion-lan repository's `simulator/make_certs.py`, which needs the `openssl` command or Python's `cryptography` package: set `PYTHON` to a Python that has it, or that test is skipped. The test in a real FUXA also needs `FUXA_DIR`, the folder of FUXA's server, with the package installed where FUXA's scripts find it:

```bash
mkdir ../fuxa-real && cd ../fuxa-real && npm init -y
(cd ../ion-lan/js && npm pack)
npm install @frangoteam/fuxa@1.3.5 ../ion-lan/js/ionelectricity-lan-0.2.0.tgz
cd - && FUXA_DIR=../fuxa-real/node_modules/@frangoteam/fuxa ION_LAN_SIMULATOR=../ion-lan/simulator/ion_sim.py npm test
```

It starts FUXA and the simulated relay itself, and stops both at the end. The files haven't been tried with a real relay yet, with FUXA in Docker, or in FUXA's editor in a browser.

## Change the files

The two files are made from the sources in `src/`: the device's tags in `src/device.js`, and the scripts' code in `src/scripts/`. FUXA compiles each script on its own, so each script is made of several of those parts, which `build.js` lists. After a change in `src/`, run `npm run build`, and commit the two files with the change. `npm test` fails when they don't match.

## Licence

AGPL-3.0-only. See [LICENSE.md](LICENSE.md).
