'use strict';

// Tests add-scripts.js against a stand-in for FUXA's API, which answers the
// way FUXA 1.3.5's server does: POST /api/signin, and POST /api/projectData
// with an admin's token or API key when FUXA's security is on.

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const COMMAND = path.join(ROOT, 'add-scripts.js');
const SCRIPTS_FILE = fs.readdirSync(ROOT).find((name) => name.endsWith('-scripts.json'));
const SCRIPTS = JSON.parse(fs.readFileSync(path.join(ROOT, SCRIPTS_FILE), 'utf8'));

function startFuxa({ secure = false, users = {}, apiKeys = [] } = {}) {
  const saved = new Map();
  const requests = [];
  const tokens = new Set();
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8');
      const body = text ? JSON.parse(text) : undefined;
      requests.push({ url: req.url, headers: req.headers, body });
      const json = (status, value) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (req.method === 'POST' && req.url.endsWith('/api/signin')) {
        if (users[body.username] !== undefined && users[body.username] === body.password) {
          const token = `token-${tokens.size + 1}`;
          tokens.add(token);
          return json(200, { status: 'success', message: 'user found!!!', data: { username: body.username, groups: -1, token } });
        }
        return json(401, { status: 'error', message: 'Invalid email/password!!!', data: null });
      }
      if (req.method === 'POST' && req.url.endsWith('/api/projectData')) {
        const key = req.headers['x-api-key'];
        if (secure && key !== undefined && !apiKeys.includes(key)) {
          return json(401, { error: 'unauthorized_error', message: 'Invalid API Key' });
        }
        if (secure && key === undefined && !tokens.has(req.headers['x-access-token'])) {
          return json(401, { error: 'unauthorized_error', message: 'Unauthorized!' });
        }
        if (body.cmd !== 'set-script') {
          return json(400, { error: 'unexpected_error', message: `unexpected command ${body.cmd}` });
        }
        saved.set(body.data.id, body.data);
        res.writeHead(200);
        return res.end();
      }
      res.writeHead(404);
      return res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      address: `127.0.0.1:${server.address().port}`,
      saved,
      requests,
      close: () => new Promise((done) => server.close(done)),
    }));
  });
}

// Runs the command with only the given variables, so none of FUXA_* leaks in
// from the environment that runs the tests.
function run(args, env = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [COMMAND, ...args], { env: { PATH: process.env.PATH, ...env }, timeout: 20000 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, stdout, stderr });
    });
  });
}

test('adds the scripts to a FUXA without security, and updates them when run again', async (t) => {
  const fuxa = await startFuxa();
  t.after(() => fuxa.close());

  for (let round = 1; round <= 2; round += 1) {
    const result = await run([`http://${fuxa.address}`]);
    assert.equal(result.code, 0, result.stderr);
    for (const script of SCRIPTS) {
      assert.match(result.stdout, new RegExp(`Saved the script ${script.name}\\.`));
    }
    assert.equal(fuxa.requests.length, SCRIPTS.length * round);
  }
  assert.deepEqual([...fuxa.saved.values()], SCRIPTS);
  for (const request of fuxa.requests) {
    assert.equal(request.url, '/api/projectData');
    assert.equal(request.body.cmd, 'set-script');
    assert.equal(request.headers['content-type'], 'application/json');
    assert.equal(request.headers['x-api-key'], undefined);
    assert.equal(request.headers['x-access-token'], undefined);
  }
});

test('signs in first when FUXA_USER and FUXA_PASSWORD are set', async (t) => {
  const fuxa = await startFuxa({ secure: true, users: { admin: 'a secret' } });
  t.after(() => fuxa.close());

  const result = await run([fuxa.address], { FUXA_USER: 'admin', FUXA_PASSWORD: 'a secret' });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(fuxa.requests[0].url, '/api/signin');
  assert.deepEqual(fuxa.requests[0].body, { username: 'admin', password: 'a secret' });
  assert.deepEqual(fuxa.requests.slice(1).map((request) => request.headers['x-access-token']), SCRIPTS.map(() => 'token-1'));
  assert.equal(fuxa.saved.size, SCRIPTS.length);

  const refused = await run([fuxa.address], { FUXA_USER: 'admin', FUXA_PASSWORD: 'wrong' });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /FUXA refused the sign-in as admin \(Invalid email\/password!!!\)\./);
  assert.equal(fuxa.requests.at(-1).url, '/api/signin');

  const noPassword = await run([fuxa.address], { FUXA_USER: 'admin' });
  assert.equal(noPassword.code, 1);
  assert.match(noPassword.stderr, /set FUXA_PASSWORD too/);
});

test('sends FUXA_API_KEY as an API key', async (t) => {
  const fuxa = await startFuxa({ secure: true, apiKeys: ['key-1'] });
  t.after(() => fuxa.close());

  const result = await run([fuxa.address], { FUXA_API_KEY: 'key-1' });
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(fuxa.requests.map((request) => request.headers['x-api-key']), SCRIPTS.map(() => 'key-1'));

  const refused = await run([fuxa.address], { FUXA_API_KEY: 'key-2' });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /\(Invalid API Key\)\. Use an enabled API key/);
});

test('explains what to set when FUXA refuses a request without credentials', async (t) => {
  const fuxa = await startFuxa({ secure: true });
  t.after(() => fuxa.close());

  const result = await run([fuxa.address]);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /\(Unauthorized!\)\. FUXA's security is on: set FUXA_API_KEY, or FUXA_USER and FUXA_PASSWORD\./);
  assert.equal(fuxa.requests.length, 1);
  assert.equal(fuxa.saved.size, 0);
});

test('keeps a path in the address, for FUXA behind a reverse proxy', async (t) => {
  const fuxa = await startFuxa();
  t.after(() => fuxa.close());

  const result = await run([`http://${fuxa.address}/fuxa`]);
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(fuxa.requests.map((request) => request.url), SCRIPTS.map(() => '/fuxa/api/projectData'));
});

test('reports a FUXA it cannot reach, and a wrong address', async () => {
  const unreachable = await run(['http://127.0.0.1:1']);
  assert.equal(unreachable.code, 1);
  assert.match(unreachable.stderr, /Can't reach FUXA at http:\/\/127\.0\.0\.1:1/);

  const wrongScheme = await run(['ftp://127.0.0.1']);
  assert.equal(wrongScheme.code, 1);
  assert.match(wrongScheme.stderr, /must start with http:\/\/ or https:\/\//);

  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage: node add-scripts\.js \[FUXA address\]/);
});
