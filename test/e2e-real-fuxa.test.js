'use strict';
// An end-to-end check in a real FUXA. It starts the ion-lan relay simulator and FUXA's server on
// 127.0.0.1, imports the device file the way FUXA's editor does ("Import Connections"), adds the
// scripts with add-scripts.js, and then checks, through FUXA's API:
//  - the tags the telemetry script fills in, per channel and per relay group;
//  - the events and the harmonics the events script copies;
//  - the control script, run the way a view runs it: refused commands that send nothing, manual
//    override, switching, a parameter without a value, back to the schedule;
//  - a protection trip that locks a group, and its release;
//  - an installer regrouping the channels while FUXA runs;
//  - a restart of FUXA, after which the scripts carry on;
//  - that the relay got only the requests the drivers may send.
// It stops FUXA and the simulator at the end, and removes FUXA's folder for the test.
//
// It runs only when FUXA_DIR names the folder of FUXA's server (the one that holds main.js and
// runtime/), with @ionelectricity/lan installed where FUXA's scripts find it (see the README), and
// ION_LAN_SIMULATOR names ion-lan's simulator/ion_sim.py. For example, with FUXA 1.3.5 from npm
// and the package packed in a checkout of ion-lan (npm pack in its js folder):
//
//   mkdir fuxa-real && cd fuxa-real && npm init -y
//   npm install @frangoteam/fuxa@1.3.5 /path/to/ion-lan/js/ionelectricity-lan-0.2.0.tgz
//   FUXA_DIR=$PWD/node_modules/@frangoteam/fuxa ION_LAN_SIMULATOR=/path/to/ion-lan/simulator/ion_sim.py \
//     node --test /path/to/this/repository/test/e2e-real-fuxa.test.js

const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { ALLOWED_REQUESTS, control, relayState, request, sleep, startRelay, waitFor } = require('./support');
const { device, tagId } = require('../src/device');

const ROOT = path.join(__dirname, '..');
const FUXA_DIR = process.env.FUXA_DIR && path.resolve(process.env.FUXA_DIR);
const SIMULATOR = process.env.ION_LAN_SIMULATOR;
const skip = !FUXA_DIR ? 'FUXA_DIR names no FUXA server folder'
  : !SIMULATOR ? 'ION_LAN_SIMULATOR names no simulator script' : false;

const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, 'ion-smart-relay-scripts.json'), 'utf8'));
const CONTROL = SCRIPTS.find((script) => script.name.endsWith('_Control'));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Start FUXA's server with this user folder, on 127.0.0.1 only. Resolves once its API answers. */
async function startFuxa(userDir, port, output) {
  const child = spawn(process.execPath, [path.join(FUXA_DIR, 'main.js'), '--port', String(port), '--userDir', userDir], {
    cwd: userDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const keep = (chunk) => {
    output.push(chunk.toString('utf8'));
    if (output.length > 400) output.splice(0, output.length - 400);
  };
  child.stdout.on('data', keep);
  child.stderr.on('data', keep);
  const exited = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
      await exited;
      clearTimeout(timer);
    }
  };
  try {
    await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`FUXA stopped with exit code ${child.exitCode}`);
      try {
        return (await request(port, 'GET', '/api/settings')).status === 200;
      } catch {
        return false;
      }
    }, "FUXA's API", 60000, 250);
  } catch (err) {
    await stop();
    throw err;
  }
  // FUXA gives its scripts $getTag, $setTag and $getTagId on its script manager's first check, a
  // second after it starts. A script saved before then can't use them until FUXA restarts (see
  // the README), so wait as a user would.
  await sleep(3000);
  return { stop };
}

/** The values of these tags, by name, through FUXA's API. */
async function tags(port, names) {
  const ids = names.map(tagId);
  const answer = await request(port, 'GET', `/api/getTagValue?ids=${encodeURIComponent(JSON.stringify(ids))}`);
  assert.equal(answer.status, 200, `getTagValue: ${JSON.stringify(answer.body)}`);
  return Object.fromEntries(names.map((name, i) => [name, answer.body.find((item) => item.id === ids[i])?.value]));
}

const tag = async (port, name) => (await tags(port, [name]))[name];

/** Run the control script the way a view's event runs it: the script with the event's parameter values. */
async function runControl(port, group, command) {
  const parameters = [{ name: 'group', type: 'value', value: group }, { name: 'command', type: 'value', value: command }];
  const script = { ...CONTROL, parameters };
  const answer = await request(port, 'POST', '/api/runscript', { params: { script, toLogEvent: false } });
  assert.equal(answer.status, 200, `runscript: ${JSON.stringify(answer.body)}`);
  return answer.body;
}

const tail = (output) => output.join('').split('\n').slice(-60).join('\n');

function addScripts(port) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(ROOT, 'add-scripts.js'), `http://127.0.0.1:${port}`], { timeout: 30000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

test('the files work in a real FUXA', { skip, timeout: 300000 }, async (t) => {
  // The package must be where FUXA's scripts look for it: the node_modules folders from FUXA's
  // runtime/scripts folder upwards.
  const scriptsDir = path.join(FUXA_DIR, 'runtime', 'scripts');
  assert.ok(fs.existsSync(path.join(FUXA_DIR, 'main.js')), `FUXA_DIR has no main.js: ${FUXA_DIR}`);
  const lan = require(require.resolve('@ionelectricity/lan', { paths: [scriptsDir] }));
  assert.equal(typeof lan.SmartRelay.prototype.readGroups, 'function', `FUXA finds @ionelectricity/lan ${lan.version}, older than 0.2.0`);
  t.diagnostic(`FUXA ${JSON.parse(fs.readFileSync(path.join(FUXA_DIR, 'package.json'), 'utf8')).version}, @ionelectricity/lan ${lan.version}, Node.js ${process.version}`);

  const relay = await startRelay(SIMULATOR, ['--groups', '1,1,1,2']);
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fuxa-e2e-'));
  const output = [];
  let fuxa;
  try {
    // FUXA's own settings, with its server on 127.0.0.1 and room for the test's API requests.
    fs.mkdirSync(path.join(userDir, '_appdata'));
    const defaults = path.join(FUXA_DIR, 'settings.default.js');
    fs.writeFileSync(path.join(userDir, '_appdata', 'settings.js'),
      `module.exports = Object.assign({}, require(${JSON.stringify(defaults)}), { uiHost: '127.0.0.1', apiRateLimitMax: 100000 });\n`);
    const port = await freePort();
    fuxa = await startFuxa(userDir, port, output);
    // Each step is a subtest. A failing one reports FUXA's last lines of output with its error.
    const step = (name, fn) => t.test(name, async () => {
      try {
        await fn();
      } catch (err) {
        err.message += `\nFUXA's output, last lines:\n${tail(output)}`;
        throw err;
      }
    });

    // The user sets Config_IP in the device file, then imports it: the editor sends each device
    // of the file to FUXA's project API.
    const [relayDevice] = device();
    relayDevice.tags[tagId('Config_IP')].init = `127.0.0.1:${relay.port}`;
    const imported = await request(port, 'POST', '/api/projectData', { cmd: 'set-device', data: relayDevice });
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    const added = await addScripts(port);
    assert.equal(added.code, 0, added.stderr);
    assert.equal(added.stdout.match(/^Saved the script /gm).length, 3, added.stdout);

    await step('telemetry: channels, relay groups and the device state', async () => {
      await waitFor(async () => (await tag(port, 'Device.Online')) === true, 'the first reading', 30000, 500);
      const device = await tags(port, ['Device.Online', 'Device.Stale', 'Device.Status']);
      assert.deepEqual(device, { 'Device.Online': true, 'Device.Stale': false, 'Device.Status': 'OK' });
      const channels = await tags(port, ['Channel_1.Voltage', 'Channel_1.Current', 'Channel_1.Frequency', 'Channel_1.Relay', 'Channel_4.Relay']);
      assert.ok(Math.abs(channels['Channel_1.Voltage'] - 230) < 5, JSON.stringify(channels));
      assert.ok(channels['Channel_1.Current'] > 0 && Math.abs(channels['Channel_1.Frequency'] - 50) < 0.1, JSON.stringify(channels));
      assert.deepEqual([channels['Channel_1.Relay'], channels['Channel_4.Relay']], [true, false]);
      const groups = await tags(port, ['Channel_1.Group', 'Channel_3.Group', 'Channel_4.Group', 'Group_1.Name', 'Group_1.Mode',
        'Group_2.Name', 'Group_3.Exists', 'Group_3.Name']);
      assert.deepEqual(groups, {
        'Channel_1.Group': 1, 'Channel_3.Group': 1, 'Channel_4.Group': 2, 'Group_1.Name': 'Group 1: channels 1, 2, 3',
        'Group_1.Mode': 'schedule', 'Group_2.Name': 'Group 2: channel 4', 'Group_3.Exists': false, 'Group_3.Name': '',
      });
    });

    await step('events and harmonics', async () => {
      // The events script's first run reads the harmonics and starts copying the events from then on.
      const spectrum = await waitFor(async () => {
        const text = await tag(port, 'Channel_1.FFT_V');
        return text ? JSON.parse(text) : null;
      }, 'the harmonics', 30000, 500);
      assert.equal(spectrum.length, 51);
      await sleep(4000); // the monitor's first check sets where "from then on" starts
      await control(relay.port, { pq_event: { channel: 3, type: 'DIP', duration: 70, value: 175.5, dvss: 4 } });
      await waitFor(async () => (await tag(port, 'Channel_3.PQI_Value')) === 175.5, 'the dip on channel 3', 30000, 500);
      assert.equal(await tag(port, 'Channel_3.PQI_Duration'), 70);
      const dip = JSON.parse(await tag(port, 'Events.LastPQI_Data'));
      assert.deepEqual([dip.type, dip.kind, dip.channel, dip.voltage], ['power_quality_event', 'dip', 3, 175.5]);
      assert.equal(await tag(port, 'Events.LastPQI_Index'), 1);
    });

    await step('control: a group switches only in manual override', async () => {
      assert.equal(
        await runControl(port, '1', 'off'),
        "Group 1 (schedule) doesn't take on or off in this mode: set it to manual_override first. Nothing was sent.",
      );
      assert.deepEqual((await relayState(relay.port)).commands, []);
      assert.equal(await runControl(port, '1', 'manual_override'), 'Group 1 is now in manual override.');
      const started = Date.now();
      assert.equal(await runControl(port, '1', 'off'), 'Group 1 is now off.');
      t.diagnostic(`switching off took ${Date.now() - started} ms, with the 3 s pause after the mode change`);
      assert.deepEqual((await relayState(relay.port)).on, [false, false, false, false]);
      assert.deepEqual(await tags(port, ['Group_1.Relay', 'Group_1.Mode', 'Channel_2.Relay']), {
        'Group_1.Relay': false, 'Group_1.Mode': 'manual_override', 'Channel_2.Relay': false,
      });
      // A view's parameter left without a value: FUXA passes the parameter itself.
      assert.equal(
        await runControl(port, '1', null),
        'The parameter command must be on, off, schedule, manual_override, managed or release; it was empty. Nothing was sent.',
      );
      assert.equal(await runControl(port, '1', 'schedule'), 'Group 1 now follows its schedule.');
      assert.equal((await relayState(relay.port)).modes.group_1, 'schedule');
      // A button with two events: FUXA's client sends both runs at once, and they run in turn.
      const both = await Promise.all([runControl(port, '2', 'manual_override'), runControl(port, '2', 'on')]);
      assert.deepEqual(both, ['Group 2 is now in manual override.', 'Group 2 is now on.']);
      assert.equal((await relayState(relay.port)).on[3], true);
      await waitFor(async () => (await tag(port, 'Events.LastSystem_Data')).includes('relay_changed'), 'a relay change copied', 30000, 500);
    });

    await step("the script editor's Test panel runs the scripts", async () => {
      // What the editor's Test panel posts: the script with its code and the panel's parameter
      // values, and test true. FUXA compiles it apart, with a console that only has log.
      const testRun = async (script, values = []) => {
        const parameters = script.parameters.map((p, i) => ({ name: p.name, type: p.type, value: values[i] ?? null }));
        const posted = { id: script.id, name: script.name, code: script.code, sync: false, parameters, mode: script.mode, test: true, outputId: script.id };
        const answer = await request(port, 'POST', '/api/runscript', { params: { script: posted, toLogEvent: false } });
        assert.equal(answer.status, 200, `runscript: ${JSON.stringify(answer.body)}`);
        return answer.body;
      };
      const byEnding = (ending) => SCRIPTS.find((script) => script.name.endsWith(ending));
      // A run that meets the scheduled one under way stops, and says so.
      const telemetry = new Set();
      await waitFor(async () => {
        const result = await testRun(byEnding('_Telemetry'));
        telemetry.add(result);
        return result === 'Telemetry updated';
      }, 'a test run of the telemetry script', 20000, 200);
      assert.deepEqual([...telemetry].filter((r) => r !== 'Telemetry updated' && r !== 'The last reading is still running'), []);
      assert.match(await testRun(byEnding('_Events_FFT')), /^Events: copied as they happen\. Harmonics: updated\.$/);
      assert.equal(await testRun(CONTROL, ['4', 'on']), "Group 4 has no channels, so it doesn't exist. The relay's groups: 1, 2. Nothing was sent.");
      assert.match(await tag(port, 'Device.LastCommand'), /^\d\d:\d\d:\d\d Group 4 has no channels/);
    });

    await step('a locked group, and its release', async () => {
      await control(relay.port, { fault: { 2: 'overvoltage' } });
      await waitFor(async () => (await tag(port, 'Group_2.Locked')) === true, 'the lock', 30000, 500);
      assert.deepEqual(await tags(port, ['Group_2.Mode', 'Group_2.ModeCause', 'Group_2.Switchable']), {
        'Group_2.Mode': 'fault', 'Group_2.ModeCause': 'overvoltage', 'Group_2.Switchable': false,
      });
      const sent = (await relayState(relay.port)).commands.length;
      assert.equal(
        await runControl(port, '2', 'manual_override'),
        'Group 2 (fault, overvoltage) is locked. Find out why, then release it with the command release. Nothing was sent.',
      );
      assert.equal((await relayState(relay.port)).commands.length, sent);
      assert.equal(
        await runControl(port, '2', 'release'),
        'Released group 2 (fault, overvoltage): it is now in manual override, with its relays as they were.',
      );
      assert.deepEqual(await tags(port, ['Group_2.Locked', 'Group_2.Mode', 'Group_2.ModeCause']), {
        'Group_2.Locked': false, 'Group_2.Mode': 'manual_override', 'Group_2.ModeCause': '',
      });
    });

    await step('an installer regroups the channels while FUXA runs', async () => {
      await control(relay.port, { groups: [1, 2, 3, 3] });
      await waitFor(async () => (await tag(port, 'Group_3.Name')) === 'Group 3: channels 3, 4', 'the new groups', 30000, 500);
      assert.deepEqual(await tags(port, ['Group_1.Name', 'Group_2.Name', 'Group_3.Exists', 'Channel_4.Group']), {
        'Group_1.Name': 'Group 1: channel 1', 'Group_2.Name': 'Group 2: channel 2', 'Group_3.Exists': true, 'Channel_4.Group': 3,
      });
      assert.match(output.join(''), /iON Smart Relay: the relay groups changed\. Now Group 1: channel 1; Group 2: channel 2; Group 3: channels 3, 4\./);
    });

    await step('after a restart of FUXA the scripts carry on', async () => {
      await fuxa.stop();
      fuxa = await startFuxa(userDir, port, output);
      await waitFor(async () => (await tag(port, 'Device.Online')) === true, 'a reading after the restart', 30000, 500);
      assert.deepEqual(await tags(port, ['Config_IP', 'Group_3.Name', 'Events.LastPQI_Index']), {
        'Config_IP': `127.0.0.1:${relay.port}`, 'Group_3.Name': 'Group 3: channels 3, 4', 'Events.LastPQI_Index': 0,
      });
      assert.equal(await runControl(port, '3', 'manual_override'), 'Group 3 is now in manual override.');
    });

    await step('the relay got only the requests the drivers may send', async () => {
      const requests = Object.keys((await relayState(relay.port)).requests);
      assert.deepEqual(requests.filter((key) => !ALLOWED_REQUESTS.has(key)), []);
      t.diagnostic(`requests: ${requests.join(', ')}`);
    });
  } catch (err) {
    console.error(`FUXA's output, last lines:\n${tail(output)}`);
    throw err;
  } finally {
    await fuxa?.stop();
    await relay.stop();
    fs.rmSync(userDir, { recursive: true, force: true });
  }
});
