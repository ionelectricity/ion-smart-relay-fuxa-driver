// Copies the relay's events into the tags as they happen, and reads each channel's harmonics.
// FUXA runs this script every 10 seconds.
//
// The relay logs its events, so a monitor kept running between runs passes each new one to the
// tags, in order. Each tag holds the latest event of its kind.
const PQI_STATES = { interruption: 1, dip: 2, swell: 3, rapid_voltage_change: 4 };

async function copyEvent(entry, event) {
    if (event.type === 'power_quality_event') {
        await setTag('Events.LastPQI_Data', JSON.stringify(event));
        const state = PQI_STATES[event.kind];
        if (state) {
            const channel = `Channel_${event.channel}.`;
            await setTag(channel + 'PQI_Value', event.voltage);
            await setTag(channel + 'PQI_Duration', Math.round(event.duration * 1000));
            await setTag(channel + 'PQI_State', state);
            // PQI_State shows the event for 2 seconds, so an alarm on it fires once per event.
            clearTimeout(entry.timers.get(channel));
            entry.timers.set(channel, setTimeout(() => {
                entry.timers.delete(channel);
                setTag(channel + 'PQI_State', 0).catch(() => {});
            }, 2000));
        }
    } else {
        await setTag('Events.LastSystem_Data', JSON.stringify(event));
    }
    // Where the copy has got to: the next record to read from each of the relay's two logs.
    await setTag('Events.LastSystem_Index', event.cursor.system);
    await setTag('Events.LastPQI_Index', event.cursor.powerQuality);
}

// A monitor keeps running when FUXA reloads its scripts, and copies the events with the code and
// the tags of the scripts that started it. So scripts of another build, or for another device,
// replace it, as after add-scripts.js installs a newer version.
const OWNER = `${DEVICE} ${BUILD}`;

async function monitorEvents(relay) {
    const address = String(await getTag('Config_IP'));
    const monitors = global.ionLanMonitors || (global.ionLanMonitors = new Map());
    const current = monitors.get(address);
    if (current && current.relay === relay && current.owner === OWNER && !current.error) return 'copied as they happen';
    const after = current && current.error ? ` after it stopped (${current.error})`
        : current && current.owner !== OWNER ? ' in place of one that other scripts started' : '';
    if (current) await current.stop();
    // FUXA starts the index tags at 0, so above 0 they say where the copy stopped while FUXA ran.
    const system = Number(await getTag('Events.LastSystem_Index')) || 0;
    const powerQuality = Number(await getTag('Events.LastPQI_Index')) || 0;
    const start = system > 0 || powerQuality > 0 ? { system, powerQuality } : undefined;
    const entry = { relay, owner: OWNER, error: null, timers: new Map(), copying: Promise.resolve() };
    entry.monitor = relay.monitor({ readings: false, start, intervalSeconds: 3 });
    entry.monitor.on('event', (event) => {
        // console.log only: in FUXA's script editor, a test run's console has nothing else.
        entry.copying = entry.copying.then(() => copyEvent(entry, event)).catch((e) => console.log(`${DEVICE} events: ${e.message}`));
    });
    // A monitor stops on an error that waiting won't fix, and the next run starts it again. An
    // error nothing listens for would end FUXA's server process.
    entry.monitor.on('error', (e) => { entry.error = e.message; });
    entry.stop = async () => {
        await entry.monitor.stop();
        await entry.copying;
        for (const [channel, timer] of entry.timers) {
            clearTimeout(timer);
            await setTag(channel + 'PQI_State', 0);
        }
        entry.timers.clear();
    };
    monitors.set(address, entry);
    return `monitor started${after}, ${start ? 'from the saved position' : 'with the events from now on'}`;
}

// Harmonics: the spectrum of each channel's voltage and current, through the package like the
// rest, so they work over HTTPS, with the passcode and with client certificates too.
async function readHarmonics(relay) {
    let harmonics;
    try {
        harmonics = await relay.readHarmonics();
    } catch (e) {
        return 'not read: ' + e.message;
    }
    for (const channel of harmonics.channels) {
        await setTag(`Channel_${channel.channel}.FFT_V`, JSON.stringify(channel.voltage));
        await setTag(`Channel_${channel.channel}.FFT_I`, JSON.stringify(channel.current));
    }
    return 'updated';
}

// A run that finds the last one still going stops.
const running = global.ionLanRunning || (global.ionLanRunning = new Set());
if (running.has('events')) return 'The last run is still going';
running.add('events');
try {
    const relay = await relayFromSettings();
    if (!relay) return 'IP not set';
    return `Events: ${await monitorEvents(relay)}. Harmonics: ${await readHarmonics(relay)}.`;
} catch (e) {
    return 'Error: ' + e.message;
} finally {
    running.delete('events');
}
