#!/usr/bin/env node
'use strict';

// Adds the relay's server scripts to a running FUXA, or updates them, through
// FUXA's project API: the request that FUXA's editor sends when you save a
// script. It needs Node.js 18 or newer and nothing else.

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');

const DEFAULT_ADDRESS = 'http://localhost:1881';
const TIMEOUT_MS = 30000;

const USAGE = `Usage: node add-scripts.js [FUXA address]

Adds the relay's server scripts to a running FUXA, or updates them.
The address defaults to ${DEFAULT_ADDRESS}.
With FUXA's security on, set FUXA_API_KEY to one of FUXA's API keys, or
FUXA_USER and FUXA_PASSWORD to an administrator's user name and password.`;

// The scripts file is the one file next to this command whose name ends in
// -scripts.json.
function findScriptsFile(folder) {
  const names = fs.readdirSync(folder).filter((name) => name.endsWith('-scripts.json'));
  if (names.length !== 1) {
    throw new Error(`Expected one file whose name ends in -scripts.json in ${folder}, found ${names.length}.`);
  }
  return path.join(folder, names[0]);
}

function readScripts(file) {
  const scripts = JSON.parse(fs.readFileSync(file, 'utf8'));
  const valid = Array.isArray(scripts) && scripts.length > 0 && scripts.every(
    (script) => script && typeof script.id === 'string' && typeof script.name === 'string' && typeof script.code === 'string',
  );
  if (!valid) {
    throw new Error(`${path.basename(file)} isn't a list of FUXA scripts.`);
  }
  return scripts;
}

// The address may leave out http://, and may end in a path when FUXA runs
// behind a reverse proxy.
function baseUrl(address) {
  const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `http://${address}`);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`FUXA's address must start with http:// or https://, not ${url.protocol}//.`);
  }
  if (!url.pathname.endsWith('/')) {
    url.pathname += '/';
  }
  url.search = '';
  url.hash = '';
  return url;
}

function post(url, body, headers) {
  return new Promise((resolve, reject) => {
    const data = Buffer.from(JSON.stringify(body));
    const client = url.protocol === 'https:' ? https : http;
    const request = client.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, ...headers },
      timeout: TIMEOUT_MS,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(`no answer within ${TIMEOUT_MS / 1000} s`)));
    request.on('error', (err) => reject(new Error(`Can't reach FUXA at ${url.origin}: ${err.message}`)));
    request.end(data);
  });
}

// FUXA's error answers are JSON with a message, such as {"message": "Unauthorized!"}.
function reason(response) {
  try {
    const answer = JSON.parse(response.text);
    return answer.message || answer.error || `status ${response.status}`;
  } catch {
    return response.text.trim() || `status ${response.status}`;
  }
}

async function authHeaders(base, env) {
  if (env.FUXA_API_KEY) {
    return { 'x-api-key': env.FUXA_API_KEY };
  }
  if (!env.FUXA_USER) {
    return {};
  }
  if (!env.FUXA_PASSWORD) {
    throw new Error('FUXA_USER is set: set FUXA_PASSWORD too.');
  }
  const response = await post(new URL('api/signin', base), { username: env.FUXA_USER, password: env.FUXA_PASSWORD }, {});
  let token;
  try {
    token = JSON.parse(response.text).data.token;
  } catch {
    token = undefined;
  }
  if (response.status !== 200 || typeof token !== 'string') {
    throw new Error(`FUXA refused the sign-in as ${env.FUXA_USER} (${reason(response)}).`);
  }
  return { 'x-access-token': token };
}

async function main(args, env, print) {
  if (args.includes('-h') || args.includes('--help')) {
    print(USAGE);
    return;
  }
  if (args.length > 1) {
    throw new Error(`Give at most one address.\n\n${USAGE}`);
  }
  const base = baseUrl(args[0] || DEFAULT_ADDRESS);
  const scripts = readScripts(findScriptsFile(__dirname));
  const headers = await authHeaders(base, env);
  for (const script of scripts) {
    const response = await post(new URL('api/projectData', base), { cmd: 'set-script', data: script }, headers);
    if (response.status === 401 && Object.keys(headers).length === 0) {
      throw new Error(`FUXA refused the script ${script.name} (${reason(response)}). FUXA's security is on: set FUXA_API_KEY, or FUXA_USER and FUXA_PASSWORD. Run with --help for details.`);
    }
    if (response.status === 401) {
      throw new Error(`FUXA refused the script ${script.name} (${reason(response)}). Use an enabled API key, or an administrator's user name and password.`);
    }
    if (response.status !== 200) {
      throw new Error(`FUXA didn't save the script ${script.name} (${reason(response)}).`);
    }
    print(`Saved the script ${script.name}.`);
  }
  print("Reload FUXA's editor in your browser to see the scripts there.");
}

main(process.argv.slice(2), process.env, (line) => console.log(line)).catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
