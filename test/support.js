'use strict';

// What the tests share: the ion-lan relay simulator and a few helpers.

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const readline = require('node:readline');

// The requests the drivers may send the relay: SPEC section 2. Everything else, such as the old
// command routes, grouping, settings and firmware updates, stays out.
const ALLOWED_REQUESTS = new Set([
  'GET /api/deviceInfo', 'POST /api/readInfo', 'POST /api/readFile', 'GET /api/relays/groups',
  'GET /api/relays', 'PATCH /api/relays', 'GET /api/relays/modes', 'PATCH /api/relays/modes',
]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Start the simulator (`simulator`, ion-lan's simulator/ion_sim.py) as a relay on a free local
 * port, with these extra arguments. Resolves to { port, stop() }.
 */
function startRelay(simulator, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const args = [simulator, 'relay', '--refresh', '0.5', '--apply-delay', '0.2', ...extraArgs];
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

/**
 * An HTTP request to 127.0.0.1 with a JSON body. Resolves to { status, body }, the body parsed when
 * it is JSON. With `tls` ({ ca, cert, key }: file names), an HTTPS request with a client certificate.
 */
function request(port, method, pathname, body, tls) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? '' : JSON.stringify(body);
    const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) };
    const options = { host: '127.0.0.1', port, method, path: pathname, headers, agent: false };
    if (tls) Object.assign(options, { ca: fs.readFileSync(tls.ca), cert: fs.readFileSync(tls.cert), key: fs.readFileSync(tls.key) });
    const req = (tls ? https : http).request(options, (answer) => {
      let text = '';
      answer.setEncoding('utf8');
      answer.on('data', (chunk) => { text += chunk; });
      answer.once('end', () => {
        let parsed = text;
        try {
          parsed = text ? JSON.parse(text) : null;
        } catch {
          // not JSON: keep the text
        }
        resolve({ status: answer.statusCode, body: parsed });
      });
    });
    req.once('error', reject);
    req.end(data);
  });
}

/** Drive the simulated relay through its test interface. */
async function control(port, actions, tls) {
  const answer = await request(port, 'POST', '/__sim/control', actions, tls);
  if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`);
}

/** The simulated relay's state, as its test interface reports it. */
async function relayState(port, tls) {
  return (await request(port, 'GET', '/__sim/state', undefined, tls)).body;
}

/** Wait until check() returns something truthy, and return that. */
async function waitFor(check, what, timeoutMs = 20000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(intervalMs);
  }
}

module.exports = { ALLOWED_REQUESTS, control, relayState, request, sleep, startRelay, waitFor };
