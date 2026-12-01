const DEVICE = 'iON Smart Relay';
const getTag = async (name) => { const id = await $getTagId(name, DEVICE); return id ? await $getTag(id) : null; };
const setTag = async (name, value) => { const id = await $getTagId(name, DEVICE); if (id) await $setTag(id, value); };

// FUXA compiles its scripts in a way that lets a plain require() find packages only in Node's
// global folders. So this loads the ion-lan package from FUXA's server folder, where the README
// says to install it. When that fails, Device.Status says why.
let lan;
let failure = null;
try {
    lan = require('module').createRequire(__filename)('@ionelectricity/lan');
} catch (e) {
    failure = "Can't load @ionelectricity/lan. Install it in FUXA's server folder: " + e.message.split('\n')[0];
}
if (!failure && typeof lan.SmartRelay?.prototype?.readGroups !== 'function') {
    failure = `These scripts need @ionelectricity/lan 0.2.0 or newer, and FUXA's server has ${lan.version || 'an older one'}. ` +
        'Install the newer one, then restart FUXA.';
}
if (failure) {
    await setTag('Device.Online', false);
    await setTag('Device.Status', failure);
    return failure;
}
const { SmartRelay } = lan;

// The scripts share one connection per relay, so the relay gets one request at a time.
async function relayFromSettings() {
    const address = await getTag('Config_IP');
    if (!address || address === '0') return null;
    const https = String((await getTag('Config_HTTPS')) || '').trim().toLowerCase();
    const options = {};
    const passcode = await getTag('Config_Passcode');
    if (passcode) options.passcode = String(passcode);
    if (https === 'true' || https === 'false') options.https = https === 'true';
    const files = { caCert: 'Config_CA_File', clientCert: 'Config_Client_Cert_File', clientKey: 'Config_Client_Key_File' };
    for (const [option, tag] of Object.entries(files)) {
        const file = await getTag(tag);
        if (file) options[option] = String(file);
    }
    const relays = global.ionLanRelays || (global.ionLanRelays = new Map());
    const key = JSON.stringify([String(address), options]);
    let shared = relays.get(String(address));
    if (!shared || shared.key !== key) {
        if (shared) shared.relay.close();
        shared = { key, relay: new SmartRelay(String(address), options) };
        relays.set(String(address), shared);
    }
    return shared.relay;
}
