// Writes a reading to the tags: each channel's measurements, and each relay group's state and
// mode. A group exists while a channel is in it. The tags of a group without channels are
// emptied, and its Exists tag is false, so that a view can hide it.
const groupName = (g) => `Group ${g.group}: channel${g.channels.length > 1 ? 's' : ''} ${g.channels.join(', ')}`;

async function writeReading(reading) {
    for (const channel of reading.channels) {
        const tag = `Channel_${channel.channel}.`;
        await setTag(tag + 'Voltage', channel.voltage);
        await setTag(tag + 'Current', channel.current);
        await setTag(tag + 'ActivePower', channel.activePower);
        await setTag(tag + 'ApparentPower', channel.apparentPower);
        await setTag(tag + 'PowerFactor', channel.powerFactor);
        await setTag(tag + 'Frequency', channel.frequency);
        await setTag(tag + 'EnergyImport', channel.energyImported);
        await setTag(tag + 'EnergyExport', channel.energyExported);
        await setTag(tag + 'THD_V', channel.voltageThd);
        await setTag(tag + 'THD_I', channel.currentThd);
        await setTag(tag + 'Relay', channel.relayOn);
        await setTag(tag + 'Group', channel.group);
    }
    for (const n of [1, 2, 3, 4]) {
        const g = reading.groups.find((candidate) => candidate.group === n);
        const tag = `Group_${n}.`;
        await setTag(tag + 'Exists', Boolean(g));
        await setTag(tag + 'Name', g ? groupName(g) : '');
        await setTag(tag + 'Channels', g ? g.channels.join(', ') : '');
        await setTag(tag + 'Relay', g ? g.on : false);
        await setTag(tag + 'Pending', !g || g.pending === null ? '' : g.pending ? 'on' : 'off');
        await setTag(tag + 'Mode', g ? g.mode : '');
        await setTag(tag + 'ModeCause', (g && g.modeCause) || '');
        await setTag(tag + 'ModePending', (g && g.modePending) || '');
        await setTag(tag + 'Locked', g ? g.locked : false);
        await setTag(tag + 'Switchable', g ? g.switchable : false);
    }
    // An installer can regroup the channels while FUXA runs. The tags follow, and FUXA's log
    // gets one line.
    const layout = reading.groups.map(groupName).join('; ');
    const layouts = global.ionLanGroupLayouts || (global.ionLanGroupLayouts = new Map());
    const before = layouts.get(DEVICE);
    if (before !== undefined && before !== layout) console.log(`${DEVICE}: the relay groups changed. Now ${layout}.`);
    layouts.set(DEVICE, layout);
}
