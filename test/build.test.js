'use strict';

// Checks that the two files users import are what build.js makes from src/, so that nobody
// changes one without the other, and that the device file holds what the README describes.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { outputs } = require('../build');

test('the device and scripts files are what build.js makes from src/', () => {
  for (const [file, text] of outputs()) {
    assert.equal(fs.readFileSync(file, 'utf8'), text, `${path.basename(file)} differs from src/: run npm run build`);
  }
});

test('the device file has the tags of the channels, the groups and the settings', () => {
  const [[, deviceText]] = outputs();
  const devices = JSON.parse(deviceText);
  assert.equal(devices.length, 1);
  const [device] = devices;
  assert.deepEqual([device.id, device.name, device.type], ['d_ion_smart_relay', 'iON Smart Relay', 'FuxaServer']);
  const tags = Object.values(device.tags);
  for (const [id, tag] of Object.entries(device.tags)) assert.equal(tag.id, id);
  assert.equal(new Set(tags.map((tag) => tag.name)).size, tags.length, 'tag names repeat');
  const names = tags.map((tag) => tag.name);
  const prefixes = [...new Set(names.map((name) => (name.startsWith('Config_') ? 'Config' : name.split('.')[0])))];
  assert.deepEqual(prefixes, ['Config', 'Device', 'Events', 'Channel_1', 'Channel_2', 'Channel_3', 'Channel_4', 'Group_1', 'Group_2', 'Group_3', 'Group_4']);
  assert.equal(names.filter((name) => name.startsWith('Channel_1.')).length, 17);
  assert.equal(names.filter((name) => name.startsWith('Group_1.')).length, 10);
  for (const tag of tags) {
    assert.ok(['number', 'boolean', 'string'].includes(tag.type), `${tag.name} has the type ${tag.type}`);
    assert.equal(typeof tag.description, 'string');
    assert.deepEqual(tag.daq, { enabled: false, interval: 60 });
  }
});

test('the scripts file has the three scripts, each compiled whole', () => {
  const [, [, scriptsText]] = outputs();
  const scripts = JSON.parse(scriptsText);
  assert.deepEqual(scripts.map((s) => [s.name, s.mode, s.scheduling.mode, s.scheduling.interval]), [
    ['iON_Smart_Relay_Telemetry', 'SERVER', 'interval', 3],
    ['iON_Smart_Relay_Events_FFT', 'SERVER', 'interval', 10],
    ['iON_Smart_Relay_Control', 'SERVER', 'none', 0],
  ]);
  assert.deepEqual(scripts[2].parameters, [{ name: 'group', type: 'value', value: null }, { name: 'command', type: 'value', value: null }]);
  // Each script carries the code that loads the package and reaches the relay, the same in all three.
  const shared = fs.readFileSync(path.join(__dirname, '..', 'src', 'scripts', 'shared.js'), 'utf8').trimEnd();
  for (const script of scripts) assert.ok(script.code.includes(shared), `${script.name} lacks the shared code`);
  // Neither the old command routes nor channel keys: the scripts reach the relay only through ion-lan.
  for (const script of scripts) {
    assert.doesNotMatch(script.code, /channel_\d|enableRelay|relayComand|axios|fetch\(|http\.request/i, script.name);
  }
});
