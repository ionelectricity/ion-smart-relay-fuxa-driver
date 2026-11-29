# iON Smart Relay for FUXA

These files connect an iON Smart Relay to [FUXA](https://github.com/frangoteam/FUXA), the web-based SCADA and HMI software. FUXA reads the relay's measurements and events over your local network, and your views can switch the relay's lines. You need neither Node-RED nor an MQTT broker.

FUXA reaches the relay through the [@ionelectricity/lan](https://github.com/ionelectricity/ion-lan) package. So it works over plain HTTP or HTTPS, with the relay's passcode, and with client certificates.

The repository holds two files that you import into FUXA:

- **The device file**, whose name ends in `-device.json`: a FUXA device with the relay's settings and the tags that the scripts fill in.
- **The scripts file**, whose name ends in `-scripts.json`, with three server scripts:
  - the telemetry script, whose name ends in `_Telemetry`, reads the relay every 3 seconds;
  - the events script, ending in `_Events_FFT`, copies the relay's events into the tags as they happen, and reads its harmonics every 10 seconds;
  - the control script, ending in `_Control`, switches a line or sets its mode when a view runs it.

## Requirements

- FUXA 1.3.5. The files rely on how FUXA runs server scripts and keeps tag values, so test them again after you update FUXA.
- Node.js 18 or newer for FUXA's server. FUXA's Docker image has Node.js 22.
- A relay that FUXA's server can reach on the network.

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

The package isn't on npm yet. Until it is, build it from the ion-lan repository. This makes the file `ionelectricity-lan-0.1.0.tgz` in `ion-lan/js`:

```bash
git clone https://github.com/ionelectricity/ion-lan
cd ion-lan/js && npm install && npm pack
```

Then give that file's path in place of `@ionelectricity/lan` in the commands above. For Docker, copy the file next to your `Dockerfile`, add the line `COPY ionelectricity-lan-0.1.0.tgz /tmp/` before the `RUN` line, and install `/tmp/ionelectricity-lan-0.1.0.tgz`.

A script that can't load the package returns a message that starts with "Can't load @ionelectricity/lan". After you install a newer version of the package, restart FUXA, because Node.js keeps the version it loaded first.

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

The scripts fill in the device's tags, which your views and FUXA's alarms can use. Each of the relay's four lines has these tags, named from `Line_1.` to `Line_4.`, as in `Line_1.Voltage`. The telemetry script updates them every 3 seconds, and the control script updates `Relay` and `Manual` after each command.

| Tag | Value |
|---|---|
| `Voltage` | RMS voltage, in V. On a three-phase relay, line 4 reads neutral to earth. |
| `Current` | RMS current, in A |
| `ActivePower` | Active power, in W. It's negative while the line exports, for example behind a solar inverter. |
| `ApparentPower` | Apparent power, in VA |
| `PowerFactor` | -1 to 1, negative while the line exports |
| `EnergyImport`, `EnergyExport` | The line's energy counters, in Wh |
| `THD_V`, `THD_I` | Total harmonic distortion of the voltage and of the current, as a ratio: 0.05 is 5 % |
| `Relay` | `true` while the line's relay is on, so that power flows |
| `Manual` | `true` while the line takes switch commands, `false` while it follows its timetable |
| `PQI_State` | The kind of the line's latest power-quality event, for 2 seconds after the relay reports it: 1 for an interruption, 2 for a dip, 3 for a swell, 4 for a rapid voltage change. Otherwise 0. An alarm on this tag fires once per event. |
| `PQI_Value` | That event's voltage, in V: the residual voltage of a dip or an interruption, the peak of a swell, or the largest change of a rapid voltage change |
| `PQI_Duration` | That event's duration, in milliseconds |

The events script fills in these tags as the relay logs its events:

| Tag | Value |
|---|---|
| `Events.LastPQI_Data` | The latest power-quality event, as JSON. Its fields include `kind`, `channel` (1 to 4), `voltage` in V, `duration` in seconds, and `start` and `time` as ISO 8601 times in UTC. The ion-lan package's [data model](https://github.com/ionelectricity/ion-lan/blob/main/docs/data-model.md#events) describes every field. |
| `Events.LastSystem_Data` | The latest other event, as JSON: relays that switched (`relay_changed`), or the relay powering up or setting its clock (`device_event`) |
| `Events.LastPQI_Index`, `Events.LastSystem_Index` | How far the events script has copied each of the relay's two event logs. When the script has to start again after an error, it carries on from there. FUXA sets them back to 0 when it restarts, and the script then copies the events from that time on. Events that the relay logged while FUXA was stopped stay in the relay's logs only. |
| `FFT.Line_1_V` to `FFT.Line_4_V`, `FFT.Line_1_I` to `FFT.Line_4_I` | The spectrum of each line's voltage and current, as a JSON list of 51 numbers: the DC component, then harmonics 1 to 50, so index 1 is the fundamental. They are magnitudes on the relay's own scale, from 0 to 1. Divide a harmonic by index 1 to get it as a share of the fundamental. The events script reads them every 10 seconds. |

## Switch a line from a view

The control script switches a line, or sets whether the line takes switch commands, when a view runs it. It takes three parameters:

| Parameter | Value |
|---|---|
| `lineIndex` | The line: `0` for Line 1, up to `3` for Line 4 |
| `cmdType` | `relay` to switch the line on or off, or `manual` to set whether it takes switch commands |
| `state` | `true` or `false`: on or off for `relay`, manual or timetable for `manual` |

For example, to switch Line 1 with an On and an Off button:

1. In a view, add two buttons.
2. Open the first button's settings. On its **Events** tab, add an event of the **Type** **Click**, choose the **Action** **Run Script**, and choose the control script.
3. Give the script's parameters these values: `lineIndex` `0`, `cmdType` `relay` and `state` `true`.
4. Do the same for the second button, with `state` `false`.
5. To show whether the line is on, bind a widget that displays a value to the device's `Line_1.Relay` tag.

A line that follows its timetable ignores switch commands, so the control script sends it none. Add a button that runs the control script with `cmdType` `manual` and `state` `true`: from then on, the line takes switch commands, until a button with `state` `false` gives it back to its timetable.

- A switch can take up to 10 seconds, because the control script waits until the relay reports the line's new state. After a mode change, the relay needs 3 seconds before it takes a switch command, and the script waits for those as well.
- On a three-phase relay, the lines switch together, so every `lineIndex` switches the whole relay.
- A view doesn't show what the control script returns. To see it, run the script from FUXA's script editor, in its **Test** panel. It returns texts such as `Line 1 is now off`, or `Line 1 follows its timetable: set it to manual first. Nothing was sent.`

## Changes from earlier versions

Version 2.0.0 renames the files, the device (now `iON Smart Relay`, id `d_ion_smart_relay`) and the scripts (now `iON_Smart_Relay_Telemetry`, `iON_Smart_Relay_Events_FFT` and `iON_Smart_Relay_Control`), and gives them new ids. Importing them adds a new device and new scripts: delete the earlier device and scripts in FUXA's editor first.

These files replace the earlier ones in this repository. In FUXA 1.3.5, the earlier ones did nothing. FUXA's server doesn't run devices of the type that the earlier device file used, so its tags had no values. And each script stopped at its first line, because FUXA's scripts can't load axios with `require()`.

- The device now has the type of FUXA's own server device, whose tags FUXA's server keeps. It has five more tags for the relay's settings: `Config_Passcode`, `Config_HTTPS`, `Config_CA_File`, `Config_Client_Cert_File` and `Config_Client_Key_File`.
- The scripts reach the relay through the ion-lan package, so they work over HTTPS, with the relay's passcode and with client certificates. They need the package on FUXA's server, and no longer use axios.
- A switch finishes when the relay reports the line's new state, and the control script sends no switch to a line that follows its timetable, which the relay would ignore. Before, the script returned as soon as it had sent a command.
- The control script checks its parameters and sends nothing when one is wrong. Before, `state` `false` typed in a view switched the line on, because the script took any text as true.
- The `FFT.` tags hold 51 values each, the DC component then harmonics 1 to 50, also over HTTPS. A value of 1 or more, which the relay sends as a negative number, is corrected.
- `Events.LastPQI_Data` and `Events.LastSystem_Data` hold the package's events as JSON, with channels from 1, voltages in V, durations in seconds and ISO 8601 times. Before, they held the relay's own records.
- The events script copies every event as the relay logs it. Before, it copied one record from each log every 10 seconds, and interruptions left `PQI_State` at 0.
- Views run the control script on a click. The earlier steps used a change event, which FUXA's views don't have.

## Test the files

- `test/scripts.test.js` runs the three scripts against a simulated relay from the ion-lan repository. It runs them in a stand-in for FUXA's server, which compiles the scripts and keeps their tags the way FUXA 1.3.5 does.
- `test/add-scripts.test.js` checks the command against a stand-in for FUXA's API.

The tests need Node.js 18 or newer, and the simulated relay needs Python 3. Get the ion-lan repository next to this one and build its package, then run the tests in this repository's folder:

```bash
git clone https://github.com/ionelectricity/ion-lan ../ion-lan
(cd ../ion-lan/js && npm install && npm run build)
ION_LAN_SIMULATOR=../ion-lan/simulator/ion_sim.py node --test test/scripts.test.js test/add-scripts.test.js
```

Without `ION_LAN_SIMULATOR`, the tests of the scripts are skipped.

The files have also been tried in FUXA 1.3.5 on Node.js 24, against the simulated relay: the readings, switching, the events and a restart of FUXA. They haven't been tried with a real relay yet, or with FUXA in Docker.
