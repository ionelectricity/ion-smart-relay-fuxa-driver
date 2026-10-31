'use strict';
// Runs the FUXA scripts against the ion-lan relay simulator, in a stand-in for FUXA's server.
//
// The stand-in does with the two files users import what FUXA's server does with them:
//  - It keeps the device file's tags the way FUXA's server device type (FuxaServer) does. Each tag
//    starts at its init value, converted to the tag's type, and $setTag converts again.
//  - It compiles the scripts file the way FUXA's server/runtime/scripts/msm.js does: one CommonJS
//    module compiled from <server>/runtime/scripts/msm-scripts.js, each script an async function,
//    with $getTagId, $getTag and $setTag as globals.
// Then it runs the scripts against a simulated iON Smart Relay and checks the tags. The tests run
// only when ION_LAN_SIMULATOR names the simulator script, simulator/ion_sim.py in the ion-lan
// repository. The simulator needs Python 3: python3, or the interpreter that PYTHON names.
//
//   ION_LAN_SIMULATOR=/path/to/ion-lan/simulator/ion_sim.py node --test test/scripts.test.js

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '..');
const SIMULATOR = process.env.ION_LAN_SIMULATOR;
const skip = SIMULATOR ? false : 'ION_LAN_SIMULATOR names no simulator script';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Start a simulated four-channel relay on a free local port. Resolves to { port, stop() }. */
function startRelay() {
  return new Promise((resolve, reject) => {
    const args = [SIMULATOR, 'relay', '--refresh', '0.5', '--apply-delay', '0.2'];
    const child = spawn(process.env.PYTHON || 'python3', args, { stdio: ['ignore', 'pipe', 'inherit'] });
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error(`the simulator stopped with exit code ${code}`)));
    readline.createInterface({ input: child.stdout }).once('line', (line) => {
      let port;
      try {
        ({ port } = JSON.parse(line));
      } catch {
        child.kill();
        reject(new Error(`the simulator didn't start: ${line}`));
        return;
      }
      const stop = async () => {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, 'exit');
          child.kill();
          await exited;
        }
      };
      resolve({ port, stop });
    });
  });
}

/** Drive the simulated relay through its test interface. */
function control(port, actions) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(actions);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) };
    const options = { host: '127.0.0.1', port, method: 'POST', path: '/__sim/control', headers, agent: false };
    const request = http.request(options, (answer) => {
      answer.resume();
      answer.once('end', () => (answer.statusCode === 200 ? resolve() : reject(new Error(`HTTP ${answer.statusCode}`))));
    });
    request.once('error', reject);
    request.end(body);
  });
}

/** The simulated relay's state, as its test interface reports it. */
function relayState(port) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: '/__sim/state', agent: false }, (answer) => {
      let text = '';
      answer.setEncoding('utf8');
      answer.on('data', (chunk) => { text += chunk; });
      answer.once('end', () => resolve(JSON.parse(text)));
    }).once('error', reject);
  });
}

/** Wait until check() returns something truthy, and return that. */
async function waitFor(check, what, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

// How FUXA converts a value to a tag's type: parseValue in server/runtime/devices/device-utils.js,
// and the same rules in _parseValue in server/runtime/devices/fuxaserver/index.js (FUXA master,
// 2026-10-31). A string tag keeps the value as it is.
function parseValue(value, type) {
  if (type === 'number') return parseFloat(value);
  if (type === 'boolean') {
    if (value === null || value === undefined || value === '') return false;
    if (typeof value === 'string') {
      const lower = value.toLowerCase().trim();
      return lower === 'true' || lower === '1';
    }
    return Boolean(value);
  }
  return value;
}

// The two files users import into FUXA, found by the end of their names.
const exportFile = (ending) => path.join(ROOT, fs.readdirSync(ROOT).find((name) => name.endsWith(ending)));
const DEVICE_FILE = exportFile('-device.json');
const SCRIPTS_FILE = exportFile('-scripts.json');

/** Compile the scripts the way FUXA's msm.js does: one module, from <server>/runtime/scripts/msm-scripts.js. */
function compileScripts(scripts, serverDir) {
  let functions = '';
  let exported = '';
  for (const script of scripts) {
    const params = script.parameters.map((p) => p.name).join(',');
    functions += `${script.sync ? '' : 'async'} function ${script.name} (${params}) { try { ${script.code} \n} catch (fuxaError) { console.log(fuxaError); return JSON.stringify(fuxaError); } }`;
    exported += `${script.name}: ${script.name}, `;
  }
  const source = `const path = require('path');  ${functions} module.exports = { ${exported} };`;
  const compiled = new module.constructor();
  compiled._compile(source, path.join(serverDir, 'runtime', 'scripts', 'msm-scripts.js'));
  return compiled.exports;
}

/**
 * A stand-in for FUXA's server, with the device file's tags and the scripts file's scripts.
 * `inits` replaces tags' init values by tag name, as a user does in the device file before importing.
 */
function startFuxa(inits = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxa-'));
  fs.mkdirSync(path.join(dir, 'runtime', 'scripts'), { recursive: true });
  // The ion-lan package, installed in the server folder as the README says: here, a link to the
  // package in the ion-lan repository, next to the simulator.
  fs.mkdirSync(path.join(dir, 'node_modules', '@ionelectricity'), { recursive: true });
  fs.symlinkSync(path.resolve(path.dirname(SIMULATOR), '..', 'js'), path.join(dir, 'node_modules', '@ionelectricity', 'lan'), 'dir');

  // FUXA's server runs only devices of its server type, which hold their tags' values. A tag
  // starts at its init value, converted to its type, or at false, 0 or ''. For a device of any
  // other type, such as internal, $getTag finds no value and $setTag stores nothing.
  const devices = JSON.parse(fs.readFileSync(DEVICE_FILE, 'utf8'));
  const tags = new Map(devices.flatMap((device) => Object.values(device.tags).map((tag) => [tag.id, { device, tag }])));
  const values = new Map();
  for (const [id, { device, tag }] of tags) {
    if (device.type !== 'FuxaServer') continue;
    const init = tag.name in inits ? inits[tag.name] : tag.init;
    const fallback = { boolean: false, number: 0, string: '' }[tag.type];
    values.set(id, init !== undefined && init !== null && init !== '' ? parseValue(init, tag.type) : fallback ?? null);
  }
  global.$getTagId = (name, deviceName) => {
    for (const [id, { device, tag }] of tags) if (tag.name === name && (!deviceName || device.name === deviceName)) return id;
    return null;
  };
  global.$getTag = async (id) => (values.has(id) ? values.get(id) : null);
  global.$setTag = async (id, value) => {
    if (!values.has(id)) return null;
    values.set(id, parseValue(value, tags.get(id).tag.type));
    return true;
  };

  const globalsBefore = new Set(Object.keys(global));
  const scripts = compileScripts(JSON.parse(fs.readFileSync(SCRIPTS_FILE, 'utf8')), dir);
  return {
    /** Run the script whose name ends with `ending`, with these parameters. */
    run: (ending, ...params) => scripts[Object.keys(scripts).find((name) => name.endsWith(ending))](...params),
    /** A tag's value, by tag name: null when FUXA holds none. */
    tag: (name) => global.$getTag(global.$getTagId(name)),
    stop: async () => {
      // FUXA keeps what its scripts store in globals until it restarts, and each test starts a
      // fresh FUXA. So stop what the scripts left running (an entry's stop()), close the relay
      // connections they kept, and forget their globals.
      const kept = Object.keys(global).filter((key) => !globalsBefore.has(key));
      const entries = kept.flatMap((key) => (global[key] instanceof Map ? [...global[key].values()] : []));
      for (const entry of entries) await entry?.stop?.();
      for (const relay of new Set(entries.map((entry) => entry?.relay).filter(Boolean))) relay.close();
      for (const key of kept) Reflect.deleteProperty(global, key);
      // Remove the link first, so that removing the folder can't reach the package it points to.
      fs.unlinkSync(path.join(dir, 'node_modules', '@ionelectricity', 'lan'));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('the telemetry script loads its package the way FUXA lets it', { skip }, async () => {
  const relay = await startRelay();
  const fuxa = startFuxa({ Config_IP: `127.0.0.1:${relay.port}` });
  try {
    // In a FUXA script a plain require() searches only Node's global folders, never the server's
    // node_modules (see compileScripts), so a script that loads a package that way fails.
    const result = await fuxa.run('_Telemetry');
    assert.doesNotMatch(String(result), /MODULE_NOT_FOUND|Cannot find module|Can't load/);
  } finally {
    await fuxa.stop();
    await relay.stop();
  }
});

test('the telemetry script publishes the relay readings', { skip }, async () => {
  const relay = await startRelay();
  const fuxa = startFuxa({ Config_IP: `127.0.0.1:${relay.port}` });
  try {
    const result = await fuxa.run('_Telemetry');
    assert.equal(typeof (await fuxa.tag('Line_1.Voltage')), 'number', `no reading: the script returned ${result}`);
    for (let n = 1; n <= 4; n++) {
      const voltage = await fuxa.tag(`Line_${n}.Voltage`);
      assert.ok(Math.abs(voltage - 230) < 5, `Line_${n} reads ${voltage} V`);
      // Every channel starts in timetable mode.
      assert.equal(await fuxa.tag(`Line_${n}.Manual`), false, `Line_${n}.Manual`);
      for (const name of ['Current', 'ActivePower', 'ApparentPower', 'PowerFactor', 'EnergyImport', 'EnergyExport', 'THD_V', 'THD_I']) {
        assert.equal(typeof (await fuxa.tag(`Line_${n}.${name}`)), 'number', `Line_${n}.${name}`);
      }
    }
    // The simulated relay starts with channels 1 and 2 on.
    const relays = await Promise.all([1, 2, 3, 4].map((n) => fuxa.tag(`Line_${n}.Relay`)));
    assert.deepEqual(relays, [true, true, false, false]);
  } finally {
    await fuxa.stop();
    await relay.stop();
  }
});

const MANUAL = 1; // a channel's mode in the simulator's state: 0 is timetable, 1 is manual

test('the control script refuses to switch a line that follows its timetable', { skip }, async () => {
  const relay = await startRelay();
  const fuxa = startFuxa({ Config_IP: `127.0.0.1:${relay.port}` });
  try {
    // Channel 1 starts on and follows its timetable, which ignores switch commands.
    const before = await relayState(relay.port);
    const result = await fuxa.run('_Control', 0, 'relay', false);
    assert.match(String(result), /Line 1 follows its timetable: set it to manual first/);
    const after = await relayState(relay.port);
    assert.equal(after.commands.length, before.commands.length, 'a command reached the relay');
    assert.equal(after.on[0], true);
  } finally {
    await fuxa.stop();
    await relay.stop();
  }
});

test('the control script takes manual control of a line and switches it', { skip }, async () => {
  const relay = await startRelay();
  const fuxa = startFuxa({ Config_IP: `127.0.0.1:${relay.port}` });
  try {
    assert.match(String(await fuxa.run('_Control', 0, 'manual', true)), /Line 1 now takes manual commands/);
    assert.equal((await relayState(relay.port)).modes[0], MANUAL);
    assert.equal(await fuxa.tag('Line_1.Manual'), true);
    // The script waits the 3 seconds the relay needs after a mode change, and finishes once the
    // relay reports the change. The parameters may come as numbers, booleans or text.
    assert.match(String(await fuxa.run('_Control', '0', 'relay', 'false')), /Line 1 is now off/);
    assert.equal((await relayState(relay.port)).on[0], false);
    assert.equal(await fuxa.tag('Line_1.Relay'), false);
    assert.match(String(await fuxa.run('_Control', 0, '"relay"', 1)), /Line 1 is now on/);
    assert.equal((await relayState(relay.port)).on[0], true);
    assert.equal(await fuxa.tag('Line_1.Relay'), true);
    assert.match(String(await fuxa.run('_Control', 0, 'manual', 'OFF')), /Line 1 follows its timetable again/);
    assert.equal((await relayState(relay.port)).modes[0], 0);
    assert.equal(await fuxa.tag('Line_1.Manual'), false);
  } finally {
    await fuxa.stop();
    await relay.stop();
  }
});

test('the control script sends nothing when a parameter is wrong', { skip }, async () => {
  const relay = await startRelay();
  const fuxa = startFuxa({ Config_IP: `127.0.0.1:${relay.port}` });
  try {
    const before = (await relayState(relay.port)).commands.length;
    assert.match(String(await fuxa.run('_Control', 4, 'relay', true)), /lineIndex must be 0 to 3/);
    assert.match(String(await fuxa.run('_Control', '', 'relay', true)), /lineIndex must be 0 to 3/);
    assert.match(String(await fuxa.run('_Control', 0, 'toggle', true)), /cmdType must be relay or manual/);
    assert.match(String(await fuxa.run('_Control', 0, 'manual', 'maybe')), /state must be true or false/);
    assert.equal((await relayState(relay.port)).commands.length, before);
  } finally {
    await fuxa.stop();
    await relay.stop();
  }
});

test('the three scripts load the package and reach the relay with the same code', () => {
  // FUXA compiles each script on its own, so each carries the loading block and the settings
  // helper. They must stay the same, or the scripts stop sharing one connection per relay.
  const shared = (code) => {
    const start = code.indexOf('let SmartRelay;');
    const end = code.indexOf('\n}\n', code.indexOf('async function relayFromSettings('));
    return start >= 0 && end > start ? code.slice(start, end + 2) : null;
  };
  const blocks = JSON.parse(fs.readFileSync(SCRIPTS_FILE, 'utf8')).map((script) => shared(script.code));
  assert.equal(blocks.length, 3);
  assert.ok(blocks[0], 'the first script has no shared block');
  for (const block of blocks) assert.equal(block, blocks[0]);
});

test('the events script copies the relay events into the tags', { skip }, async () => {
  const relay = await startRelay();
  // The simulated relay logs two system events as it starts, a power-up and a clock
  // synchronisation, so a copy that stopped after them saved system record 2 as the next.
  const fuxa = startFuxa({
    Config_IP: `127.0.0.1:${relay.port}`, 'Events.LastSystem_Index': '2', 'Events.LastPQI_Index': '0',
  });
  try {
    await control(relay.port, {
      pq_event: { channel: 3, type: 'DIP', duration: 70, value: 175.5, dvss: 4 },
      timetable: { 1: false }, // channel 1 follows its timetable, which now switches it off
    });
    const result = await fuxa.run('_Events_FFT');
    assert.match(String(result), /^Events: monitor started, from the saved position\. Harmonics: updated\.$/);
    // Harmonics: the spectrum of each line, 51 values from the DC component to harmonic 50.
    for (const n of [1, 2, 3, 4]) {
      const voltage = JSON.parse(await fuxa.tag(`FFT.Line_${n}_V`));
      const current = JSON.parse(await fuxa.tag(`FFT.Line_${n}_I`));
      assert.equal(voltage.length, 51);
      assert.equal(current.length, 51);
      assert.ok(voltage[1] > 0.3 && voltage[1] < 0.4, `Line_${n} fundamental ${voltage[1]}`);
    }
    // PQI_State shows the event's kind for 2 seconds: 2 is a dip.
    await waitFor(async () => (await fuxa.tag('Line_3.PQI_State')) === 2, 'the dip on Line_3');
    assert.equal(await fuxa.tag('Line_3.PQI_Value'), 175.5); // V
    assert.equal(await fuxa.tag('Line_3.PQI_Duration'), 70); // ms
    const dip = JSON.parse(await fuxa.tag('Events.LastPQI_Data'));
    assert.deepEqual([dip.type, dip.kind, dip.channel, dip.voltage], ['power_quality_event', 'dip', 3, 175.5]);
    // The index tags hold the next record to read from each log.
    await waitFor(async () => (await fuxa.tag('Events.LastSystem_Index')) === 3, 'the relay change copied');
    assert.equal(await fuxa.tag('Events.LastPQI_Index'), 1);
    const change = JSON.parse(await fuxa.tag('Events.LastSystem_Data'));
    assert.deepEqual([change.type, change.before[0], change.after[0]], ['relay_changed', true, false]);
    assert.match(String(await fuxa.run('_Events_FFT')), /^Events: copied as they happen\./);
    await waitFor(async () => (await fuxa.tag('Line_3.PQI_State')) === 0, 'PQI_State back to 0');
  } finally {
    await fuxa.stop();
    await relay.stop();
  }
});

test('without a saved position the events script copies only new events', { skip }, async () => {
  const relay = await startRelay();
  const fuxa = startFuxa({ Config_IP: `127.0.0.1:${relay.port}` });
  try {
    // A swell logged before the copy starts stays out of the tags.
    await control(relay.port, { pq_event: { channel: 3, type: 'SWELL', duration: 40, value: 253.1, dvss: 2 } });
    assert.match(String(await fuxa.run('_Events_FFT')), /^Events: monitor started, with the events from now on\./);
    await sleep(1500); // the monitor's first check sets where "now" is
    await control(relay.port, { pq_event: { channel: 4, type: 'INTERRUPT', duration: 1200, value: 0, dvss: 0 } });
    // 1 is an interruption, which the old script never reported.
    await waitFor(async () => (await fuxa.tag('Line_4.PQI_State')) === 1, 'the interruption on Line_4');
    assert.equal(await fuxa.tag('Line_4.PQI_Duration'), 1200);
    assert.equal(await fuxa.tag('Line_3.PQI_State'), 0);
    assert.equal(await fuxa.tag('Line_3.PQI_Value'), 0);
    await waitFor(async () => (await fuxa.tag('Events.LastPQI_Index')) === 2, 'the saved position after the interruption');
  } finally {
    await fuxa.stop();
    await relay.stop();
  }
});
