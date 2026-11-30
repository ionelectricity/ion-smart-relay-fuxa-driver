// Switches a relay group, sets its mode or releases it, when a view runs this script with two
// parameters:
// - group: the group, 1 to 4, or all for every group the relay has;
// - command: on or off to switch the group; schedule, manual_override or managed to set its mode;
//   release to release a locked group.
// A group takes on and off only in manual override. A protection trip or a switch on the relay's
// panel locks a group, which then takes only release: that puts it in manual override, with its
// relays as they are. The script checks the groups first and sends nothing to the relay when the
// command can't work. It returns what happened.
const COMMANDS = new Map([
    ['on', 'on'], ['true', 'on'], ['off', 'off'], ['false', 'off'],
    ['schedule', 'schedule'], ['manual_override', 'manual_override'], ['managed', 'managed'],
    ['release', 'release'],
]);
// A parameter's value as text. FUXA passes a parameter that has no value as the parameter itself.
const given = (value) => (value === null || value === undefined || typeof value === 'object' ? '' : String(value))
    .trim().replace(/^["']|["']$/g, '').trim().toLowerCase();
const shown = (value) => (given(value) === '' ? 'empty' : JSON.stringify(value));

const groupText = given(group);
const target = groupText === 'all' ? undefined : /^[1-4]$/.test(groupText) ? Number(groupText) : null;
if (target === null) return `The parameter group must be 1 to 4, or all; it was ${shown(group)}. Nothing was sent.`;
const action = COMMANDS.get(given(command).replace(/[\s-]+/g, '_'));
if (!action) {
    return 'The parameter command must be on, off, schedule, manual_override, managed or release; ' +
        `it was ${shown(command)}. Nothing was sent.`;
}

const and = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0]);
// "Group 2 (fault, overvoltage)", "Groups 1 (schedule) and 3 (managed)"
const listing = (groups, word = 'Group') => `${word}${groups.length > 1 ? 's' : ''} ` +
    and(groups.map((g) => `${g.group} (${g.modeCause ? `${g.mode}, ${g.modeCause}` : g.mode})`));
const DONE = {
    on: 'is now on',
    off: 'is now off',
    schedule: 'now follows its schedule',
    manual_override: 'is now in manual override',
    managed: 'is now under demand management',
};

let relay;
try {
    relay = await relayFromSettings();
} catch (e) {
    return 'Control Error: ' + e.message;
}
if (!relay) return 'IP not set. Nothing was sent.';
try {
    const current = await relay.readGroups();
    const chosen = target === undefined ? current : current.filter((g) => g.group === target);
    if (chosen.length === 0) {
        const groups = current.map((g) => g.group).join(', ') || 'none';
        return `Group ${target} has no channels, so it doesn't exist. The relay's groups: ${groups}. Nothing was sent.`;
    }
    const locked = chosen.filter((g) => g.locked);
    let reading;
    if (action === 'release') {
        if (locked.length === 0) return `${target === undefined ? 'No group is' : `Group ${target} isn't`} locked. Nothing was sent.`;
        reading = await relay.setMode(lan.RelayMode.MANUAL_OVERRIDE, locked.map((g) => g.group));
        await writeReading(reading);
        const they = locked.length > 1;
        return `Released ${listing(locked, 'group')}: ${they ? 'they are' : 'it is'} now in manual override, ` +
            `with ${they ? 'their' : 'its'} relays as they were.`;
    }
    // Only release releases a lock, so that a mode button doesn't clear a protection trip by the way.
    if (locked.length > 0) {
        const they = locked.length > 1;
        return `${listing(locked)} ${they ? 'are' : 'is'} locked. Find out why, then release ${they ? 'them' : 'it'} ` +
            'with the command release. Nothing was sent.';
    }
    if (action === 'on' || action === 'off') {
        const changing = chosen.filter((g) => g.modePending !== null);
        if (changing.length > 0) {
            return `${listing(changing)} ${changing.length > 1 ? 'are' : 'is'} changing mode. Try again in a few seconds. ` +
                'Nothing was sent.';
        }
        const refused = chosen.filter((g) => !g.switchable);
        if (refused.length > 0) {
            const they = refused.length > 1;
            return `${listing(refused)} take${they ? '' : 's'} on and off only in manual override. ` +
                `Set ${they ? 'them' : 'it'} to manual_override first. Nothing was sent.`;
        }
        // The package waits the 3 seconds the relay needs after a mode change, sends one command,
        // and finishes once the relay reports the new state, which can take up to 10 seconds.
        reading = await (action === 'on' ? relay.turnOn(target) : relay.turnOff(target));
    } else {
        // The package sends nothing when the groups have the mode already, and finishes once the
        // relay reports the new mode.
        reading = await relay.setMode(action, target);
    }
    await writeReading(reading);
    return `${target === undefined ? 'Every group' : `Group ${target}`} ${DONE[action]}.`;
} catch (e) {
    if (e.name === 'CommandTimeoutError') {
        const groups = e.groups && e.groups.length ? `${e.groups.length > 1 ? 'groups' : 'group'} ${and(e.groups)}` : 'the groups';
        return `The relay didn't report the change of ${groups} in time. It keeps the command, and may still carry it out.`;
    }
    if (e.name === 'DeviceNotReadyError') return 'The relay is still starting. Try again in a few seconds.';
    return 'Control Error: ' + e.message;
}
