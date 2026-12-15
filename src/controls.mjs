export const actions = {
    v: 'inspect',
    f: 'hide',
    r: 'restore',
    p: 'pin',
    e: 'edit',
    o: 'original',
    s: 'compact',
    u: 'undo',
};

// Internal action names stay compatible with 0.3 session settings.
export const labels = {
    v: 'Inspect',
    f: 'Forget',
    r: 'Restore',
    p: 'Protect',
    e: 'Edit',
    o: 'Original',
    s: 'Summarize',
    u: 'Undo',
    '?': 'Help',
};

export function shortcut(key) {
    return { '\r': 'v', '\n': 'v', enter: 'v', Enter: 'v', Tab: 'tab', x: 'f', c: 's', ' ': 'f' }[key] ?? key;
}

export function controls(key, block) {
    const label = key === 'p' && block?.pinned ? 'Unprotect' : labels[key];
    return [key === 'v' ? 'Enter' : key, label];
}

export const help = [
    'Context Tower',
    'Up/Down or k/j   Select or scroll',
    'Enter or v   Inspect',
    'Tab   Active / Forgotten',
    'Esc   Back or cancel',
    '',
    'f twice   Forget the entire turn',
    'r twice   Restore a forgotten turn',
    'p   Protect / unprotect the original turn',
    'e   Edit text',
    'o twice   Restore original text',
    's   Summarize through the selected turn',
    'u   Undo the last change',
    '',
    'The tower fills from the bottom. Empty space is available capacity. Labels can move to keep small blocks selectable.',
    'P   Protected original',
    '*   Edited text',
    'Counts and matching prefix are estimates.',
].join('\n');
