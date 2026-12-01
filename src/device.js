'use strict';

// The FUXA device that holds the relay's tags. build.js writes it to ion-smart-relay-device.json,
// the file users import with FUXA's "Import Connections".
//
// The device has the type of FUXA's own server device (FuxaServer), whose tags FUXA's server keeps,
// so that the scripts can read and write them. A tag starts at its init value whenever FUXA loads
// the device, or else at false, 0 or ''. The scripts find the tags by the device's name and the
// tags' names, so neither may change without the scripts.

const NAME = 'iON Smart Relay';
const CHANNELS = [1, 2, 3, 4];
const GROUPS = [1, 2, 3, 4];

// [name, type, description, init]
const SETTINGS = [
  ['Config_IP', 'string', "The relay's IP address, optionally with a port", '192.168.1.50'],
  ['Config_Passcode', 'string', "The relay's 8-digit passcode, if it asks for one", ''],
  ['Config_HTTPS', 'string', 'Empty to detect, true for HTTPS only, false for plain HTTP only', ''],
  ['Config_CA_File', 'string', "File of the CA that signed the relay's HTTPS certificate", ''],
  ['Config_Client_Cert_File', 'string', 'File of the client certificate, for a relay that asks for one', ''],
  ['Config_Client_Key_File', 'string', "File of the client certificate's key", ''],
];

const DEVICE = [
  ['Device.Online', 'boolean', 'true while the telemetry script reads the relay'],
  ['Device.Stale', 'boolean', "true when the relay's measurements are more than 30 s old"],
  ['Device.Status', 'string', "OK, or why the telemetry script's last reading failed"],
  ['Device.LastCommand', 'string', "The control script's last answer, after the time on FUXA's server"],
];

const EVENTS = [
  ['Events.LastPQI_Index', 'number', 'Next record to copy from the power-quality log', '0'],
  ['Events.LastPQI_Data', 'string', 'The latest power-quality event, as JSON'],
  ['Events.LastSystem_Index', 'number', 'Next record to copy from the system log', '0'],
  ['Events.LastSystem_Data', 'string', 'The latest relay change or device event, as JSON'],
];

const CHANNEL = [
  ['Voltage', 'number', 'RMS voltage, V'],
  ['Current', 'number', 'RMS current, A'],
  ['ActivePower', 'number', 'Active power, W, negative while the channel exports'],
  ['ApparentPower', 'number', 'Apparent power, VA'],
  ['PowerFactor', 'number', 'Power factor, -1 to 1, negative while the channel exports'],
  ['Frequency', 'number', 'Frequency, Hz'],
  ['EnergyImport', 'number', 'Energy import counter, Wh'],
  ['EnergyExport', 'number', 'Energy export counter, Wh'],
  ['THD_V', 'number', 'Total harmonic distortion of the voltage, as a ratio'],
  ['THD_I', 'number', 'Total harmonic distortion of the current, as a ratio'],
  ['Relay', 'boolean', "true while the channel's relay is on"],
  ['Group', 'number', 'The relay group the channel is in, 1 to 4'],
  ['PQI_State', 'number', 'Latest power-quality event for 2 s: 1 interruption, 2 dip, 3 swell, 4 rapid change', '0'],
  ['PQI_Value', 'number', "That event's voltage, V", '0'],
  ['PQI_Duration', 'number', "That event's duration, ms", '0'],
  ['FFT_V', 'string', "The voltage's spectrum: JSON list of 51 values, DC then harmonics 1 to 50"],
  ['FFT_I', 'string', "The current's spectrum: JSON list of 51 values, DC then harmonics 1 to 50"],
];

const GROUP = [
  ['Exists', 'boolean', 'true while a channel is in the group'],
  ['Name', 'string', 'Group N: channels ..., or empty while the group has no channels'],
  ['Channels', 'string', "The group's channels, such as 1, 2, 3"],
  ['Relay', 'boolean', "true while the group's relays are on"],
  ['Pending', 'string', 'on or off while a switch command is under way, else empty'],
  ['Mode', 'string', 'schedule, manual_override, managed, schedule_override, timetable, local_control, fault or unknown'],
  ['ModeCause', 'string', 'Why demand management acted or a protection tripped, such as overvoltage'],
  ['ModePending', 'string', 'The mode a mode change is on its way to, else empty'],
  ['Locked', 'boolean', 'true while a protection trip or the panel holds the group: release it first'],
  ['Switchable', 'boolean', 'true while the group takes on and off commands'],
];

/** FUXA's tag id for a tag name: Channel_1.Voltage is t_channel_1_voltage. */
function tagId(name) {
  return `t_${name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
}

function tag([name, type, description, init]) {
  const result = { id: tagId(name), name, type };
  if (init !== undefined) result.init = init;
  result.description = description;
  result.daq = { enabled: false, interval: 60 };
  return result;
}

/** The tags in the order the device file lists them, in sections. */
function sections() {
  return [
    SETTINGS,
    DEVICE,
    EVENTS,
    ...CHANNELS.map((n) => CHANNEL.map(([name, ...rest]) => [`Channel_${n}.${name}`, ...rest])),
    ...GROUPS.map((n) => GROUP.map(([name, ...rest]) => [`Group_${n}.${name}`, ...rest])),
  ].map((section) => section.map(tag));
}

/** The device file's content: a list with the one device, as FUXA exports connections. */
function device() {
  const tags = {};
  for (const section of sections()) {
    for (const t of section) tags[t.id] = t;
  }
  return [{ id: 'd_ion_smart_relay', name: NAME, enabled: true, type: 'FuxaServer', polling: 1000, property: {}, tags }];
}

module.exports = { NAME, device, sections, tagId };
