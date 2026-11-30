// Reads the relay and writes the tags of its channels, its relay groups and the Device tags.
// FUXA runs this script every 3 seconds. While the relay doesn't answer, a reading can take 10 s,
// longer than the 3 s between runs: a run that finds the last one still going stops, so readings
// don't pile up.
const running = global.ionLanRunning || (global.ionLanRunning = new Set());
if (running.has('telemetry')) return 'The last reading is still running';
running.add('telemetry');
try {
    const relay = await relayFromSettings();
    if (!relay) {
        await setTag('Device.Online', false);
        await setTag('Device.Status', 'IP not set');
        return 'IP not set';
    }
    const reading = await relay.read();
    await writeReading(reading);
    await setTag('Device.Stale', reading.stale);
    await setTag('Device.Online', true);
    await setTag('Device.Status', 'OK');
    return 'Telemetry updated';
} catch (e) {
    await setTag('Device.Online', false);
    await setTag('Device.Status', 'Error: ' + e.message);
    return 'Error: ' + e.message;
} finally {
    running.delete('telemetry');
}
