#!/usr/bin/env node
'use strict';

// Writes the two files that users import into FUXA, from the sources in src/:
//  - ion-smart-relay-device.json: the device and its tags, from src/device.js;
//  - ion-smart-relay-scripts.json: the three server scripts. FUXA compiles each script on its own,
//    so each one's code is the parts listed in SCRIPTS below, from src/scripts/, joined in order.
//    Each part is a piece of a script's body: FUXA wraps the code in an async function, so it may
//    use await and return at its top level.
//
// After changing src/, run `npm run build` and commit the two files with the change.
// `node build.js --check` fails when they differ from what the sources give; so does npm test.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { device, sections } = require('./src/device');
const { version } = require('./package.json');

const DEVICE_FILE = path.join(__dirname, 'ion-smart-relay-device.json');
const SCRIPTS_FILE = path.join(__dirname, 'ion-smart-relay-scripts.json');

const SCRIPTS = [
  {
    id: 's_ion_relay_telemetry',
    name: 'iON_Smart_Relay_Telemetry',
    parts: ['shared', 'reading', 'telemetry'],
    parameters: [],
    scheduling: { mode: 'interval', interval: 3, schedules: [] },
  },
  {
    id: 's_ion_relay_events_fft',
    name: 'iON_Smart_Relay_Events_FFT',
    parts: ['shared', 'events'],
    parameters: [],
    scheduling: { mode: 'interval', interval: 10, schedules: [] },
  },
  {
    id: 's_ion_relay_control',
    name: 'iON_Smart_Relay_Control',
    parts: ['shared', 'reading', 'control'],
    parameters: ['group', 'command'],
    scheduling: { mode: 'none', interval: 0, schedules: [] },
  },
];

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
const PARTS_DIR = path.join(__dirname, 'src', 'scripts');

/**
 * The version and a hash of every part: what the scripts keep in BUILD. What a script leaves
 * running in FUXA, such as the events script's monitor, carries it, so that scripts of another
 * build replace it instead of using it.
 */
function build() {
  const hash = crypto.createHash('sha256');
  for (const name of fs.readdirSync(PARTS_DIR).filter((file) => file.endsWith('.js')).sort()) {
    hash.update(`${name}\n${fs.readFileSync(path.join(PARTS_DIR, name), 'utf8')}\n`);
  }
  return `${version}+${hash.digest('hex').slice(0, 10)}`;
}

/** The scripts file's content: a list of FUXA scripts, as FUXA's editor saves them. */
function scripts() {
  const header = `// iON Smart Relay for FUXA ${version}\nconst BUILD = '${build()}';`;
  return SCRIPTS.map((script) => {
    const parts = script.parts.map((part) => fs.readFileSync(path.join(PARTS_DIR, `${part}.js`), 'utf8').trimEnd());
    const code = [header, ...parts].join('\n\n');
    try {
      // Compiles the code the way FUXA does, as the body of an async function, without running it.
      new AsyncFunction(...script.parameters, code); // eslint-disable-line no-new
    } catch (err) {
      throw new Error(`The script ${script.name} doesn't compile: ${err.message}`);
    }
    return {
      id: script.id,
      name: script.name,
      mode: 'SERVER',
      parameters: script.parameters.map((name) => ({ name, type: 'value', value: null })),
      scheduling: script.scheduling,
      permission: 255,
      code,
    };
  });
}

/** JSON on one line, with spaces after the colons and commas. */
function inline(value) {
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${inline(item)}`);
    return entries.length > 0 ? `{ ${entries.join(', ')} }` : '{}';
  }
  return JSON.stringify(value);
}

/** The device file, one tag per line, with a blank line between the groups of tags. */
function deviceText() {
  const [relay] = device();
  const head = Object.entries(relay).filter(([key]) => key !== 'tags').map(([key, value]) => `    ${JSON.stringify(key)}: ${inline(value)},`);
  const tags = sections().map((section) => section.map((tag) => `      ${JSON.stringify(tag.id)}: ${inline(tag)}`).join(',\n'));
  const text = `[\n  {\n${head.join('\n')}\n    "tags": {\n${tags.join(',\n\n')}\n    }\n  }\n]\n`;
  if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(device())) throw new Error('The device file came out wrong.');
  return text;
}

function scriptsText() {
  return `${JSON.stringify(scripts(), null, 2)}\n`;
}

/** The two files and the text each should hold. */
function outputs() {
  return [[DEVICE_FILE, deviceText()], [SCRIPTS_FILE, scriptsText()]];
}

if (require.main === module) {
  const check = process.argv.includes('--check');
  let stale = 0;
  for (const [file, text] of outputs()) {
    const name = path.basename(file);
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (current === text) {
      console.log(`${name} is up to date.`);
    } else if (check) {
      console.error(`${name} differs from what src/ gives: run npm run build.`);
      stale += 1;
    } else {
      fs.writeFileSync(file, text);
      console.log(`Wrote ${name}.`);
    }
  }
  process.exitCode = stale > 0 ? 1 : 0;
}

module.exports = { outputs, scripts, SCRIPTS };
