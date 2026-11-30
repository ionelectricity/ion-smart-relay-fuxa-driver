'use strict';
// Runs the FUXA scripts against the ion-lan relay simulator, in a stand-in for FUXA's server.
//
// The stand-in does with the two files users import what FUXA's server does with them:
//  - It keeps the device file's tags the way FUXA's server device type (FuxaServer) does. Each tag
//    starts at its init value, converted to the tag's type, and $setTag converts again.
//  - It compiles the scripts file the way FUXA's server/runtime/scripts/msm.js does: one CommonJS
//    module compiled from <server>/runtime/scripts/msm-scripts.js, each script an async function,
//    with $getTagId, $getTag and $setTag as globals.
// Then it runs the scripts against a simulated iON Smart Relay and checks the tags and the
// simulator. Each test also checks that the scripts named only tags the device file has, and
// sent the relay only the requests the drivers may send. The tests run only when
// ION_LAN_SIMULATOR names the simulator script, simulator/ion_sim.py in the ion-lan repository,
// whose js/ folder holds the built package. The simulator needs Python 3: python3, or the
// interpreter that PYTHON names.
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

// The requests the drivers may send the relay: SPEC section 2. Everything else, such as the old
// command routes, grouping, settings and firmware updates, stays out.
const ALLOWED_REQUESTS = new Set([
  'GET /api/deviceInfo', 'POST /api/readInfo', 'POST /api/readFile', 'GET /api/relays/groups',
  'GET /api/relays', 'PATCH /api/relays', 'GET /api/relays/modes', 'PATCH /api/relays/modes',
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Start a simulated relay on a free local port. Resolves to { port, stop() }. */
function startRelay(extraArgs = []) {
  return new Promise((resolve, reject) => {
    const args = [SIMULATOR, 'relay', '--refresh', '0.5', '--apply-delay', '0.2', ...extraArgs];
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

/** Send the simulated relay a request: its test interface, or its API as another app would. */
function request(port, method, pathname, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
    const options = { host: '127.0.0.1', port, method, path: pathname, headers, agent: false };
    const req = http.request(options, (answer) => {
      let text = '';
      answer.setEncoding('utf8');
      answer.on('data', (chunk) => { text += chunk; });
      answer.once('end', () => resolve({ status: answer.statusCode, body: text ? JSON.parse(text) : null }));
    });
    req.once('error', reject);
    req.end(data);
  });
}

/** Drive the simulated relay through its test interface. */
async function control(port, actions) {
  const answer = await request(port, 'POST', '/__sim/control', actions);
  if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`);
}

/** The simulated relay's state, as its test interface reports it. */
async function relayState(port) {
  return (await request(port, 'GET', '/__sim/state')).body;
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
// and the same rules in _parseValue in server/runtime/devices/fuxaserver/index.js (FUXA 1.3.5).
// A string tag keeps the value as it is.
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
  // Names the scripts asked for that the device file lacks: FUXA answers null, and the scripts
  // then skip the tag without a word, so the tests catch them here.
  const unknownTags = new Set();
  global.$getTagId = (name, deviceName) => {
    for (const [id, { device, tag }] of tags) if (tag.name === name && (!deviceName || device.name === deviceName)) return id;
    unknownTags.add(`${deviceName}: ${name}`);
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
  const deviceName = devices[0].name;
  return {
    unknownTags,
    /** Run the script whose name ends with `ending`, with these parameters. */
    run: (ending, ...params) => scripts[Object.keys(scripts).find((name) => name.endsWith(ending))](...params),
    /** A tag's value, by tag name: null when FUXA holds none. */
    tag: (name) => global.$getTag(global.$getTagId(name, deviceName)),
    /** Several tags' values, by the end of their names: tags('Group_1.', ['Mode', 'Locked']). */
    tags: async (prefix, names) => Object.fromEntries(
      await Promise.all(names.map(async (name) => [name, await global.$getTag(global.$getTagId(prefix + name, deviceName))])),
    ),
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

/**
 * Run `body({ relay, fuxa })` with a simulated relay (the simulator's `args`) and a stand-in FUXA
 * whose Config_IP points at it (more init values in `inits`). Then check that the scripts named
 * only tags the device file has, and sent only the requests the drivers may send.
 */
async function withRelay({ args = [], inits = {} }, body) {
  const relay = await startRelay(args);
  let fuxa;
  let requests;
  try {
    fuxa = startFuxa({ Config_IP: `127.0.0.1:${relay.port}`, ...inits });
    await body({ relay, fuxa });
    requests = Object.keys((await relayState(relay.port)).requests);
  } finally {
    await fuxa?.stop();
    await relay.stop();
  }
  assert.deepEqual([...fuxa.unknownTags], [], 'the scripts named tags that the device file lacks');
  assert.deepEqual(requests.filter((key) => !ALLOWED_REQUESTS.has(key)), [], 'requests the drivers may not send');
}

/** The commands the simulated relay received: PATCH requests to /api/relays and its modes. */
const commands = async (port) => (await relayState(port)).commands;

const GROUP_TAGS = ['Exists', 'Name', 'Channels', 'Relay', 'Pending', 'Mode', 'ModeCause', 'ModePending', 'Locked', 'Switchable'];

test('the telemetry script loads its package the way FUXA lets it', { skip }, async () => {
  await withRelay({}, async ({ fuxa }) => {
    // In a FUXA script a plain require() searches only Node's global folders, never the server's
    // node_modules (see compileScripts), so a script that loads a package that way fails.
    const result = await fuxa.run('_Telemetry');
    assert.doesNotMatch(String(result), /MODULE_NOT_FOUND|Cannot find module|Can't load|need @ionelectricity/);
    assert.equal(result, 'Telemetry updated');
  });
});

test('the telemetry script publishes the channels, the relay groups and the device state', { skip }, async () => {
  await withRelay({}, async ({ fuxa }) => {
    const result = await fuxa.run('_Telemetry');
    assert.equal(typeof (await fuxa.tag('Channel_1.Voltage')), 'number', `no reading: the script returned ${result}`);
    for (let n = 1; n <= 4; n++) {
      const voltage = await fuxa.tag(`Channel_${n}.Voltage`);
      assert.ok(Math.abs(voltage - 230) < 5, `Channel_${n} reads ${voltage} V`);
      const frequency = await fuxa.tag(`Channel_${n}.Frequency`);
      assert.ok(Math.abs(frequency - 50) < 0.1, `Channel_${n} reads ${frequency} Hz`);
      for (const name of ['Current', 'ActivePower', 'ApparentPower', 'PowerFactor', 'EnergyImport', 'EnergyExport', 'THD_V', 'THD_I']) {
        assert.equal(typeof (await fuxa.tag(`Channel_${n}.${name}`)), 'number', `Channel_${n}.${name}`);
      }
      // As the relay leaves the factory, each channel is a group of its own.
      assert.equal(await fuxa.tag(`Channel_${n}.Group`), n);
    }
    // The simulated relay starts with channels 1 and 2 on, and every group on its schedule.
    const relays = await Promise.all([1, 2, 3, 4].map((n) => fuxa.tag(`Channel_${n}.Relay`)));
    assert.deepEqual(relays, [true, true, false, false]);
    assert.deepEqual(await fuxa.tags('Group_1.', GROUP_TAGS), {
      Exists: true, Name: 'Group 1: channel 1', Channels: '1', Relay: true, Pending: '', Mode: 'schedule',
      ModeCause: '', ModePending: '', Locked: false, Switchable: false,
    });
    assert.equal(await fuxa.tag('Group_4.Name'), 'Group 4: channel 4');
    assert.equal(await fuxa.tag('Group_4.Relay'), false);
    assert.deepEqual(await fuxa.tags('Device.', ['Online', 'Stale', 'Status']), { Online: true, Stale: false, Status: 'OK' });
    assert.ok((await fuxa.tag('Channel_2.ActivePower')) < 0, 'channel 2 exports');
  });
});

test('the group tags follow the relay groups, also when an installer regroups', { skip }, async () => {
  await withRelay({ args: ['--groups', '1,1,1,2'] }, async ({ relay, fuxa }) => {
    assert.equal(await fuxa.run('_Telemetry'), 'Telemetry updated');
    assert.deepEqual(await Promise.all([1, 2, 3, 4].map((n) => fuxa.tag(`Channel_${n}.Group`))), [1, 1, 1, 2]);
    assert.deepEqual(await fuxa.tags('Group_1.', ['Exists', 'Name', 'Channels', 'Relay']), {
      Exists: true, Name: 'Group 1: channels 1, 2, 3', Channels: '1, 2, 3', Relay: true,
    });
    assert.deepEqual(await fuxa.tags('Group_2.', ['Exists', 'Name', 'Channels']), { Exists: true, Name: 'Group 2: channel 4', Channels: '4' });
    // A group without channels doesn't exist: its tags are empty, so a view can hide it.
    assert.deepEqual(await fuxa.tags('Group_3.', GROUP_TAGS), {
      Exists: false, Name: '', Channels: '', Relay: false, Pending: '', Mode: '', ModeCause: '', ModePending: '',
      Locked: false, Switchable: false,
    });

    // An installer regroups the channels while FUXA runs: the next reading shows it, and FUXA's
    // log gets one line.
    const lines = [];
    const log = console.log;
    console.log = (...items) => { lines.push(items.join(' ')); };
    try {
      await control(relay.port, { groups: [1, 2, 3, 3] });
      assert.equal(await fuxa.run('_Telemetry'), 'Telemetry updated');
      assert.equal(await fuxa.run('_Telemetry'), 'Telemetry updated');
    } finally {
      console.log = log;
    }
    assert.deepEqual(await Promise.all([1, 2, 3].map((n) => fuxa.tag(`Group_${n}.Name`))), [
      'Group 1: channel 1', 'Group 2: channel 2', 'Group 3: channels 3, 4',
    ]);
    assert.equal(await fuxa.tag('Group_3.Exists'), true);
    assert.equal(await fuxa.tag('Channel_4.Group'), 3);
    assert.deepEqual(lines, [
      'iON Smart Relay: the relay groups changed. Now Group 1: channel 1; Group 2: channel 2; Group 3: channels 3, 4.',
    ]);
  });
});

test('the control script switches a group only in manual override', { skip }, async () => {
  await withRelay({}, async ({ relay, fuxa }) => {
    // Group 1 starts on its schedule, which ignores switch commands: nothing goes to the relay.
    assert.equal(
      await fuxa.run('_Control', 1, 'off'),
      'Group 1 (schedule) takes on and off only in manual override. Set it to manual_override first. Nothing was sent.',
    );
    assert.deepEqual(await commands(relay.port), []);
    assert.equal((await relayState(relay.port)).on[0], true);

    // The parameters come from a view as text; numbers and booleans work too.
    assert.equal(await fuxa.run('_Control', '1', 'manual_override'), 'Group 1 is now in manual override.');
    assert.equal((await relayState(relay.port)).modes.group_1, 'manual_override');
    assert.deepEqual(await fuxa.tags('Group_1.', ['Mode', 'Switchable', 'ModePending']), { Mode: 'manual_override', Switchable: true, ModePending: '' });

    // The package waits the 3 seconds the relay needs after a mode change, and finishes once the
    // relay reports the new state.
    assert.equal(await fuxa.run('_Control', '1', 'OFF'), 'Group 1 is now off.');
    assert.equal((await relayState(relay.port)).on[0], false);
    assert.deepEqual(await fuxa.tags('Group_1.', ['Relay', 'Pending']), { Relay: false, Pending: '' });
    assert.equal(await fuxa.tag('Channel_1.Relay'), false);
    assert.equal(await fuxa.run('_Control', 1, true), 'Group 1 is now on.');
    assert.equal((await relayState(relay.port)).on[0], true);
    assert.equal(await fuxa.tag('Group_1.Relay'), true);

    assert.equal(await fuxa.run('_Control', '"1"', '"schedule"'), 'Group 1 now follows its schedule.');
    assert.equal((await relayState(relay.port)).modes.group_1, 'schedule');
    assert.deepEqual(await fuxa.tags('Group_1.', ['Mode', 'Switchable']), { Mode: 'schedule', Switchable: false });
    // Only group 1 got commands: one mode change, two switches, one mode change.
    const sent = await commands(relay.port);
    assert.deepEqual(sent.map((c) => [c.method, c.path, c.body]), [
      ['PATCH', '/api/relays/modes', { group_1: 'manual_override' }],
      ['PATCH', '/api/relays', { desired: { group_1: false } }],
      ['PATCH', '/api/relays', { desired: { group_1: true } }],
      ['PATCH', '/api/relays/modes', { group_1: 'schedule' }],
    ]);
  });
});

test('the control script takes all for every group', { skip }, async () => {
  await withRelay({ args: ['--groups', '1,1,2,2'] }, async ({ relay, fuxa }) => {
    assert.equal(await fuxa.run('_Control', 'all', 'on'), 'Groups 1 (schedule) and 2 (schedule) take on and off only in manual override. Set them to manual_override first. Nothing was sent.');
    assert.equal(await fuxa.run('_Control', 'ALL', 'manual_override'), 'Every group is now in manual override.');
    assert.equal(await fuxa.run('_Control', 'all', 'off'), 'Every group is now off.');
    assert.deepEqual((await relayState(relay.port)).on, [false, false, false, false]);
    assert.deepEqual(await Promise.all([1, 2].map((n) => fuxa.tag(`Group_${n}.Relay`))), [false, false]);
    assert.equal(await fuxa.run('_Control', 'all', 'on'), 'Every group is now on.');
    assert.deepEqual((await relayState(relay.port)).on, [true, true, true, true]);
    const sent = await commands(relay.port);
    assert.deepEqual(sent.map((c) => c.body), [
      { group_1: 'manual_override', group_2: 'manual_override' },
      { desired: { group_1: false, group_2: false } },
      { desired: { group_1: true, group_2: true } },
    ]);
  });
});

test('the control script sets demand management, and refuses to switch a managed group', { skip }, async () => {
  await withRelay({}, async ({ relay, fuxa }) => {
    assert.equal(await fuxa.run('_Control', 2, 'managed'), 'Group 2 is now under demand management.');
    assert.equal((await relayState(relay.port)).modes.group_2, 'managed');
    assert.deepEqual(await fuxa.tags('Group_2.', ['Mode', 'ModePending', 'Switchable']), { Mode: 'managed', ModePending: '', Switchable: false });
    // Demand management acts for a reason, which the relay reports as the mode's cause.
    await control(relay.port, { chip_mode: { 2: 'managed_demandcontrol' } });
    await fuxa.run('_Telemetry');
    assert.deepEqual(await fuxa.tags('Group_2.', ['Mode', 'ModeCause']), { Mode: 'managed', ModeCause: 'demandcontrol' });
    const before = (await commands(relay.port)).length;
    assert.equal(
      await fuxa.run('_Control', 2, 'on'),
      'Group 2 (managed, demandcontrol) takes on and off only in manual override. Set it to manual_override first. Nothing was sent.',
    );
    assert.equal((await commands(relay.port)).length, before);
    assert.equal(await fuxa.run('_Control', 2, 'manual-override'), 'Group 2 is now in manual override.');
    assert.equal((await relayState(relay.port)).modes.group_2, 'manual_override');
  });
});

test('a locked group shows its lock, and only release releases it', { skip }, async () => {
  await withRelay({}, async ({ relay, fuxa }) => {
    // A protection trips on group 2 and opens its relays; someone switches group 3 on the panel.
    await control(relay.port, { fault: { 2: 'overvoltage' }, local_control: { 3: true } });
    await fuxa.run('_Telemetry');
    assert.deepEqual(await fuxa.tags('Group_2.', ['Mode', 'ModeCause', 'Locked', 'Switchable', 'Relay']), {
      Mode: 'fault', ModeCause: 'overvoltage', Locked: true, Switchable: false, Relay: false,
    });
    assert.deepEqual(await fuxa.tags('Group_3.', ['Mode', 'ModeCause', 'Locked', 'Relay']), {
      Mode: 'local_control', ModeCause: '', Locked: true, Relay: true,
    });

    // Neither switching nor a mode clears the lock: nothing goes to the relay.
    const locked = 'Group 2 (fault, overvoltage) is locked. Find out why, then release it with the command release. Nothing was sent.';
    assert.equal(await fuxa.run('_Control', 2, 'on'), locked);
    assert.equal(await fuxa.run('_Control', 2, 'manual_override'), locked);
    assert.equal(
      await fuxa.run('_Control', 'all', 'schedule'),
      'Groups 2 (fault, overvoltage) and 3 (local_control) are locked. Find out why, then release them with the command release. Nothing was sent.',
    );
    assert.equal(await fuxa.run('_Control', 1, 'release'), "Group 1 isn't locked. Nothing was sent.");
    assert.deepEqual(await commands(relay.port), []);

    assert.equal(
      await fuxa.run('_Control', 2, 'release'),
      'Released group 2 (fault, overvoltage): it is now in manual override, with its relays as they were.',
    );
    assert.equal((await relayState(relay.port)).modes.group_2, 'manual_override');
    assert.deepEqual(await fuxa.tags('Group_2.', ['Mode', 'ModeCause', 'Locked', 'Switchable', 'Relay']), {
      Mode: 'manual_override', ModeCause: '', Locked: false, Switchable: true, Relay: false,
    });
    // all releases only the groups that are locked.
    assert.equal(
      await fuxa.run('_Control', 'all', 'release'),
      'Released group 3 (local_control): it is now in manual override, with its relays as they were.',
    );
    assert.equal(await fuxa.run('_Control', 'all', 'release'), 'No group is locked. Nothing was sent.');
    assert.deepEqual((await commands(relay.port)).map((c) => c.body), [{ group_2: 'manual_override' }, { group_3: 'manual_override' }]);
    assert.equal(await fuxa.run('_Control', 2, 'on'), 'Group 2 is now on.');
    assert.equal((await relayState(relay.port)).on[1], true);
  });
});

test('the control script waits for a mode change that another app started', { skip }, async () => {
  await withRelay({}, async ({ relay, fuxa }) => {
    // Another app asks for demand management, and the relay's measuring chip doesn't get there yet.
    await control(relay.port, { stuck: [1] });
    assert.equal((await request(relay.port, 'PATCH', '/api/relays/modes', { group_1: 'managed' })).status, 202);
    assert.equal(
      await fuxa.run('_Control', 1, 'on'),
      'Group 1 (schedule) is changing mode. Try again in a few seconds. Nothing was sent.',
    );
    await fuxa.run('_Telemetry');
    assert.deepEqual(await fuxa.tags('Group_1.', ['Mode', 'ModePending']), { Mode: 'schedule', ModePending: 'managed' });
    assert.equal((await commands(relay.port)).length, 1); // only the other app's
  });
});

test('the control script reports a switch the relay does not carry out in time', { skip }, async () => {
  await withRelay({}, async ({ relay, fuxa }) => {
    assert.equal(await fuxa.run('_Control', 1, 'manual_override'), 'Group 1 is now in manual override.');
    await control(relay.port, { stuck: [1] }); // the measuring chip ignores the commands for group 1
    assert.equal(
      await fuxa.run('_Control', 1, 'off'),
      "The relay didn't report the change of group 1 in time. It keeps the command, and may still carry it out.",
    );
  });
});

test('the control script sends nothing when a parameter is wrong', { skip }, async () => {
  await withRelay({ args: ['--groups', '1,1,1,2'] }, async ({ relay, fuxa }) => {
    // FUXA passes a parameter that has no value as the parameter itself.
    const unset = { name: 'group', type: 'value', value: null };
    const cases = [
      [[5, 'on'], 'The parameter group must be 1 to 4, or all; it was 5. Nothing was sent.'],
      [['', 'on'], 'The parameter group must be 1 to 4, or all; it was empty. Nothing was sent.'],
      [[unset, 'on'], 'The parameter group must be 1 to 4, or all; it was empty. Nothing was sent.'],
      [['0', 'on'], 'The parameter group must be 1 to 4, or all; it was "0". Nothing was sent.'],
      [[1, 'toggle'], 'The parameter command must be on, off, schedule, manual_override, managed or release; it was "toggle". Nothing was sent.'],
      [[1, 'constructor'], 'The parameter command must be on, off, schedule, manual_override, managed or release; it was "constructor". Nothing was sent.'],
      [[1, undefined], 'The parameter command must be on, off, schedule, manual_override, managed or release; it was empty. Nothing was sent.'],
      [[3, 'on'], "Group 3 has no channels, so it doesn't exist. The relay's groups: 1, 2. Nothing was sent."],
      [[4, 'release'], "Group 4 has no channels, so it doesn't exist. The relay's groups: 1, 2. Nothing was sent."],
    ];
    for (const [params, expected] of cases) {
      assert.equal(await fuxa.run('_Control', ...params), expected, JSON.stringify(params));
    }
    assert.deepEqual(await commands(relay.port), []);
  });
});

test('the telemetry script reports a relay it cannot reach, and one that is still starting', { skip }, async () => {
  await withRelay({ args: ['--not-ready', '60'] }, async ({ fuxa }) => {
    // The relay answers 503 until it has read its relays after starting; the package asks a few
    // times before it gives up.
    const result = await fuxa.run('_Telemetry');
    assert.match(result, /^Error: /);
    assert.deepEqual(await fuxa.tags('Device.', ['Online', 'Status']), { Online: false, Status: result });
    assert.equal(await fuxa.run('_Control', 1, 'on'), 'The relay is still starting. Try again in a few seconds.');
  });
  await withRelay({ inits: { Config_IP: '127.0.0.1:1' } }, async ({ fuxa }) => {
    const result = await fuxa.run('_Telemetry');
    assert.match(result, /^Error: .*127\.0\.0\.1/);
    assert.deepEqual(await fuxa.tags('Device.', ['Online', 'Status']), { Online: false, Status: result });
  });
  await withRelay({ inits: { Config_IP: '' } }, async ({ fuxa }) => {
    assert.equal(await fuxa.run('_Telemetry'), 'IP not set');
    assert.deepEqual(await fuxa.tags('Device.', ['Online', 'Status']), { Online: false, Status: 'IP not set' });
    assert.equal(await fuxa.run('_Control', 1, 'on'), 'IP not set. Nothing was sent.');
  });
});

test('the events script copies the relay events into the tags', { skip }, async () => {
  // The simulated relay logs two system events as it starts, a power-up and a clock
  // synchronisation, so a copy that stopped after them saved system record 2 as the next.
  const inits = { 'Events.LastSystem_Index': '2', 'Events.LastPQI_Index': '0' };
  await withRelay({ inits }, async ({ relay, fuxa }) => {
    await control(relay.port, {
      pq_event: { channel: 3, type: 'DIP', duration: 70, value: 175.5, dvss: 4 },
      timetable: { 1: false }, // group 1 follows its schedule, which now switches it off
    });
    const result = await fuxa.run('_Events_FFT');
    assert.match(String(result), /^Events: monitor started, from the saved position\. Harmonics: updated\.$/);
    // Harmonics: the spectrum of each channel, 51 values from the DC component to harmonic 50.
    for (const n of [1, 2, 3, 4]) {
      const voltage = JSON.parse(await fuxa.tag(`Channel_${n}.FFT_V`));
      const current = JSON.parse(await fuxa.tag(`Channel_${n}.FFT_I`));
      assert.equal(voltage.length, 51);
      assert.equal(current.length, 51);
      assert.ok(voltage[1] > 0.3 && voltage[1] < 0.4, `Channel_${n} fundamental ${voltage[1]}`);
    }
    // PQI_State shows the event's kind for 2 seconds: 2 is a dip.
    await waitFor(async () => (await fuxa.tag('Channel_3.PQI_State')) === 2, 'the dip on Channel_3');
    assert.equal(await fuxa.tag('Channel_3.PQI_Value'), 175.5); // V
    assert.equal(await fuxa.tag('Channel_3.PQI_Duration'), 70); // ms
    const dip = JSON.parse(await fuxa.tag('Events.LastPQI_Data'));
    assert.deepEqual([dip.type, dip.kind, dip.channel, dip.voltage], ['power_quality_event', 'dip', 3, 175.5]);
    // The index tags hold the next record to read from each log.
    await waitFor(async () => (await fuxa.tag('Events.LastSystem_Index')) === 3, 'the relay change copied');
    assert.equal(await fuxa.tag('Events.LastPQI_Index'), 1);
    const change = JSON.parse(await fuxa.tag('Events.LastSystem_Data'));
    assert.deepEqual([change.type, change.before[0], change.after[0]], ['relay_changed', true, false]);
    assert.deepEqual(change.changes, [{ channel: 1, on: false }]);
    assert.match(String(await fuxa.run('_Events_FFT')), /^Events: copied as they happen\./);
    await waitFor(async () => (await fuxa.tag('Channel_3.PQI_State')) === 0, 'PQI_State back to 0');
  });
});

test('without a saved position the events script copies only new events', { skip }, async () => {
  await withRelay({}, async ({ relay, fuxa }) => {
    // A swell logged before the copy starts stays out of the tags.
    await control(relay.port, { pq_event: { channel: 3, type: 'SWELL', duration: 40, value: 253.1, dvss: 2 } });
    assert.match(String(await fuxa.run('_Events_FFT')), /^Events: monitor started, with the events from now on\./);
    await sleep(1500); // the monitor's first check sets where "now" is
    await control(relay.port, { pq_event: { channel: 4, type: 'INTERRUPT', duration: 1200, value: 0, dvss: 0 } });
    // 1 is an interruption.
    await waitFor(async () => (await fuxa.tag('Channel_4.PQI_State')) === 1, 'the interruption on Channel_4');
    assert.equal(await fuxa.tag('Channel_4.PQI_Duration'), 1200);
    assert.equal(await fuxa.tag('Channel_3.PQI_State'), 0);
    assert.equal(await fuxa.tag('Channel_3.PQI_Value'), 0);
    await waitFor(async () => (await fuxa.tag('Events.LastPQI_Index')) === 2, 'the saved position after the interruption');
  });
});
